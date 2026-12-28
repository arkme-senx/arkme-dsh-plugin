import { CALL_MEDIA, CALL_PHASE, safeString, safeNumber, createVoiceVolumeDiagThrottler } from "./bridge-protocol.js";

export function createTrtcSession(deps) {
  const {
    TencentChat,
    createIMBridge,
    import_call_engine_lite_js,
    state,
    pendingHostPermissionRequests,
    callerProfileCache,
    TERMINAL_CAMERA_CLOSE_TIMEOUT_MS,
    ENGINE_DESTROY_TIMEOUT_MS,
    HANGUP_SIGNALING_WAIT_MS,
    CALL_ENGINE_READY_TIMEOUT_MS,
    CALLER_PROFILE_LOOKUP_TIMEOUT_MS,
    bridge,
    domView,
    media
  } = deps;
  let sharedIM;
  const voiceVolumeDiagThrottler = createVoiceVolumeDiagThrottler({ minIntervalMs: 1000 });
  const {
    diagLog,
    summarizeDiagPayload,
    safeJsonStringify,
    trimDiagText,
    parseUserData,
    withTimeout,
    resolveMediaType,
    resolveRoomId,
    resolveCallSessionKey,
    getFlutterHasActiveCall,
    postToFlutter,
    setStatusText,
    clearSessionNotice,
    emitStateSnapshot,
    isPermissionError,
    emitPermissionDenied,
    emitFatalError
  } = bridge;
  const render = () => domView().render();
  const captureRuntimeSnapshot = (extra) => domView().captureRuntimeSnapshot(extra);
  const clearTickTimer = () => domView().clearTickTimer();
  const ensureTickTimer = () => domView().ensureTickTimer();
  const stopTickTimer = () => domView().stopTickTimer();
  const getTRTCCloudInstance = (engine) => media().getTRTCCloudInstance(engine);
  const syncSpeakerOutputState = () => media().syncSpeakerOutputState();
  const syncSpeakerOutputStateToEngine = () => media().syncSpeakerOutputStateToEngine();
  const configureTRTCAutoplayHandling = () => media().configureTRTCAutoplayHandling();
  const applyDeviceInventory = (payload) => media().applyDeviceInventory(payload);
  const isCurrentUser = (userId) => media().isCurrentUser(userId);
  const attachRemoteView = (userId) => media().attachRemoteView(userId);
  const stopRemoteView = (opts) => media().stopRemoteView(opts);
  const cleanupActiveMedia = (opts) => media().cleanupActiveMedia(opts);
  const markCameraPipelineTainted = (reason, msg, opts) => media().markCameraPipelineTainted(reason, msg, opts);
  const invokeRealEngineCloseCamera = (engine) => media().invokeRealEngineCloseCamera(engine);
  const shouldAttemptLocalCamera = () => media().shouldAttemptLocalCamera();
  const shouldAttemptLocalMicrophone = () => media().shouldAttemptLocalMicrophone();
  const ensureLocalMediaActive = (opts) => media().ensureLocalMediaActive(opts);
  const prepareIncomingVideoPreview = (key, gen) => media().prepareIncomingVideoPreview(key, gen);
function resolveCallEngineExport() {
  const candidates = [
    {
      source: "named_export",
      value: import_call_engine_lite_js.TUICallEngine
    },
    {
      source: "default_module_named",
      value: import_call_engine_lite_js.default?.TUICallEngine
    },
    {
      source: "default_module_default",
      value: import_call_engine_lite_js.default?.default
    },
    {
      source: "default_module",
      value: import_call_engine_lite_js.default
    }
  ];
  for (const candidate of candidates) {
    if (candidate.value && typeof candidate.value.createInstance === "function") {
      return candidate;
    }
  }
  const exportShape = candidates.map((candidate) => ({
    source: candidate.source,
    type: typeof candidate.value,
    hasCreateInstance: Boolean(
      candidate.value && typeof candidate.value.createInstance === "function"
    ),
    keys: candidate.value && typeof candidate.value === "object" ? Object.keys(candidate.value).sort().slice(0, 20) : []
  }));
  throw new Error(
    `call-engine-lite-js export shape unsupported: ${safeJsonStringify(exportShape)}`
  );
}
async function waitForCallEngineReady(callEngineExport) {
  const engineExport = callEngineExport?.value;
  if (!engineExport) {
    return;
  }
  if (engineExport.isWasmReady === true) {
    diagLog("bootstrap_engine_ready_already", {
      source: callEngineExport.source
    });
    return;
  }
  if (typeof engineExport.once !== "function") {
    diagLog("bootstrap_engine_ready_skip_no_once", {
      source: callEngineExport.source,
      isWasmReady: engineExport.isWasmReady === true
    });
    return;
  }
  diagLog("bootstrap_engine_ready_wait_start", {
    source: callEngineExport.source,
    isWasmReady: engineExport.isWasmReady === true
  });
  await new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(
        new Error(`call-engine-lite-js ready timeout after ${CALL_ENGINE_READY_TIMEOUT_MS}ms`)
      );
    }, CALL_ENGINE_READY_TIMEOUT_MS);
    engineExport.once("ready", () => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeoutId);
      diagLog("bootstrap_engine_ready_event", {
        source: callEngineExport.source
      });
      resolve();
    });
  });
}
function resolveIncomingCallerId(eventPayload = {}) {
  return safeString(eventPayload.callerId ?? eventPayload.inviter ?? eventPayload.sponsor);
}
function buildIncomingCallerFallback(eventPayload = {}) {
  const userData = parseUserData(eventPayload.userData);
  const callerId = resolveIncomingCallerId(eventPayload);
  return {
    id: callerId,
    name: safeString(userData.callerName) || safeString(userData.callerNickname) || callerId,
    avatar: safeString(userData.callerAvatar),
    userData
  };
}
function normalizeTimUserProfileList(response) {
  const candidates = [
    response?.data,
    response?.data?.profileUserInfoList,
    response?.data?.userProfileList,
    response?.profileUserInfoList,
    response?.userProfileList
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate;
    }
  }
  if (response?.data && typeof response.data === "object") {
    return [response.data];
  }
  return [];
}
function extractTimUserProfile(response, callerId) {
  const profileList = normalizeTimUserProfileList(response);
  const matchedProfile = profileList.find(
    (profile) => safeString(profile?.userID ?? profile?.userId) === callerId
  ) || profileList[0];
  if (!matchedProfile || typeof matchedProfile !== "object") {
    return {
      id: callerId,
      name: "",
      avatar: ""
    };
  }
  return {
    id: safeString(matchedProfile.userID ?? matchedProfile.userId ?? callerId),
    name: safeString(matchedProfile.nick ?? matchedProfile.nickName ?? matchedProfile.name),
    avatar: safeString(matchedProfile.avatar ?? matchedProfile.faceUrl ?? matchedProfile.headimg)
  };
}
async function fetchIncomingCallerProfileFromTim(callerId) {
  if (!callerId) {
    return null;
  }
  const cachedProfile = callerProfileCache.get(callerId);
  if (cachedProfile) {
    return cachedProfile;
  }
  if (!state.engine || typeof state.engine.getTim !== "function") {
    return null;
  }
  let tim = null;
  try {
    tim = state.engine.getTim();
  } catch (error) {
    diagLog("incoming_caller_profile_tim_unavailable", {
      callerId,
      error: trimDiagText(error?.message || error)
    });
    return null;
  }
  if (!tim || typeof tim.getUserProfile !== "function") {
    return null;
  }
  try {
    const response = await withTimeout(
      tim.getUserProfile({
        userIDList: [callerId]
      }),
      CALLER_PROFILE_LOOKUP_TIMEOUT_MS,
      `getUserProfile timeout after ${CALLER_PROFILE_LOOKUP_TIMEOUT_MS}ms`
    );
    const profile = extractTimUserProfile(response, callerId);
    if (!profile.name && !profile.avatar) {
      return null;
    }
    callerProfileCache.set(callerId, profile);
    diagLog("incoming_caller_profile_resolved", {
      callerId,
      hasName: Boolean(profile.name),
      hasAvatar: Boolean(profile.avatar),
      source: "tim"
    });
    return profile;
  } catch (error) {
    diagLog("incoming_caller_profile_lookup_failed", {
      callerId,
      error: trimDiagText(error?.message || error)
    });
    return null;
  }
}
async function resolveIncomingCallerProfile(eventPayload = {}) {
  const fallbackProfile = buildIncomingCallerFallback(eventPayload);
  const timProfile = await fetchIncomingCallerProfileFromTim(fallbackProfile.id);
  if (!timProfile) {
    diagLog("incoming_caller_profile_fallback", {
      callerId: fallbackProfile.id,
      hasUserDataName: Boolean(fallbackProfile.name),
      hasUserDataAvatar: Boolean(fallbackProfile.avatar)
    });
    return fallbackProfile;
  }
  return {
    id: fallbackProfile.id,
    name: timProfile.name || fallbackProfile.name || fallbackProfile.id,
    avatar: timProfile.avatar || fallbackProfile.avatar,
    userData: fallbackProfile.userData
  };
}
function bindTRTCCloudEvent(eventName, handler) {
  const trtcCloud = getTRTCCloudInstance();
  if (!trtcCloud || typeof trtcCloud.on !== "function") {
    diagLog("bind_trtc_cloud_event_skipped", {
      eventName,
      hasCloudInstance: Boolean(trtcCloud)
    });
    return;
  }
  const wrapped = async (...args) => {
    diagLog("trtc_cloud_event_received", {
      eventName,
      argCount: args.length,
      phase: state.phase,
      connectionRole: state.connectionRole
    });
    try {
      await handler(...args);
    } catch (error) {
      console.error("[DesktopCall] trtc cloud event failed", eventName, error);
    }
  };
  trtcCloud.on(eventName, wrapped);
  state.trtcCloudListeners.push({
    eventName,
    handler: wrapped
  });
}
function unbindTRTCCloudEvents(engine = state.engine, listeners = state.trtcCloudListeners) {
  const trtcCloud = getTRTCCloudInstance(engine);
  if (listeners === state.trtcCloudListeners) {
    state.trtcCloudListeners = [];
  }
  if (!trtcCloud || typeof trtcCloud.off !== "function") {
    return;
  }
  listeners.forEach((item) => {
    try {
      trtcCloud.off(item.eventName, item.handler, void 0);
    } catch (_) {
    }
  });
}
function bindEngineEvent(eventName, handler) {
  if (!state.engine) {
    return;
  }
  diagLog("bind_engine_event", {
    eventName
  });
  const wrapped = async (payload = {}) => {
    diagLog("engine_event_received", {
      eventName,
      payload: summarizeDiagPayload(payload)
    });
    try {
      await handler(payload);
      diagLog("engine_event_handled", {
        eventName,
        phase: state.phase,
        connectionRole: state.connectionRole,
        activeRoomId: state.activeRoomId,
        activeCallId: state.activeCallId
      });
    } catch (error) {
      if (isPermissionError(error)) {
        emitPermissionDenied(error);
        return;
      }
      console.error("[DesktopCall] engine event failed", eventName, error);
    }
  };
  state.engine.on(eventName, wrapped);
  state.engineListeners.push({
    eventName,
    handler: wrapped
  });
}
function unbindEngineEvents(engine = state.engine, listeners = state.engineListeners) {
  if (listeners === state.engineListeners) {
    state.engineListeners = [];
  }
  if (!engine || typeof engine.off !== "function") {
    return;
  }
  listeners.forEach((item) => {
    try {
      engine.off(item.eventName, item.handler, void 0);
    } catch (_) {
    }
  });
}
function resetRuntimeState({ preserveBootstrap = false } = {}) {
  diagLog("reset_runtime_state", {
    preserveBootstrap,
    initialized: state.initialized,
    previousPhase: state.phase,
    previousConnectionRole: state.connectionRole,
    previousRoomId: state.activeRoomId,
    previousCallId: state.activeCallId
  });
  stopTickTimer();
  voiceVolumeDiagThrottler.reset();
  state.phase = CALL_PHASE.idle;
  state.connectionRole = "";
  state.activeRoomId = "";
  state.activeCallId = "";
  state.activeMediaType = CALL_MEDIA.audio;
  state.activeReason = "";
  state.activeMessage = "";
  state.lastUserData = {};
  state.caller = {
    id: "",
    name: "",
    avatar: ""
  };
  state.peer = {
    id: "",
    name: "",
    avatar: ""
  };
  state.remoteUserId = "";
  state.remoteVideoAttachedUserId = "";
  state.remoteVideoAvailable = false;
  state.remoteAudioAvailable = false;
  state.remoteVideoObserved = false;
  state.remoteAudioObserved = false;
  state.audioEnabled = false;
  state.videoEnabled = false;
  state.speakerEnabled = true;
  state.preferredAudioEnabled = true;
  state.preferredVideoEnabled = true;
  state.cameraPermissionDenied = false;
  state.microphonePermissionDenied = false;
  state.cameraIntentGeneration += 1;
  state.sessionGeneration += 1;
  clearSessionNotice();
  state.autoplayResumeHint = "";
  state.activeDevicePopover = "";
  state.callStartedAt = 0;
  state.callConnectedAt = 0;
  state.elapsedLabel = "00:00";
  state.terminalBridgeKey = "";
  state.beginBridgeKey = "";
  state.lastFlutterStateSignature = "";
  state.networkHint = "";
  state.pendingLocalTerminalAction = "";
  setStatusText(
    preserveBootstrap && state.initialized ? "\u5DF2\u521D\u59CB\u5316\uFF0C\u7B49\u5F85\u6765\u7535\u6216\u53D1\u8D77\u547C\u53EB" : "\u6B63\u5728\u521D\u59CB\u5316\u684C\u9762\u901A\u8BDD..."
  );
}
var engineDestroyFlights = new WeakMap();
var activeDestroyPromise = null;
async function destroyEngine({ preserveBootstrap = false } = {}) {
  const targetEngine = state.engine;
  const targetIM = sharedIM;
  if (targetEngine && engineDestroyFlights.has(targetEngine)) {
    return engineDestroyFlights.get(targetEngine);
  }
  if (!targetEngine && !targetIM && activeDestroyPromise) {
    return activeDestroyPromise;
  }
  // Snapshot listener lists and detach from the captured SDK instances synchronously
  // BEFORE clearing state.engine so module-level SDK listeners are never leaked.
  const targetTrtcListeners = state.trtcCloudListeners;
  const targetEngineListeners = state.engineListeners;
  state.trtcCloudListeners = [];
  state.engineListeners = [];
  state.engine = null;
  sharedIM = undefined;
  if (targetEngine) {
    unbindTRTCCloudEvents(targetEngine, targetTrtcListeners);
    unbindEngineEvents(targetEngine, targetEngineListeners);
  }
  const run = (async () => {
    diagLog("destroy_engine_start", {
      preserveBootstrap,
      hasEngine: Boolean(targetEngine),
      initialized: state.initialized
    });
    clearTickTimer();
    pendingHostPermissionRequests.forEach((pending, requestId) => {
      window.clearTimeout(pending.timeoutId);
      pending.reject(new Error(`host permission request aborted: ${requestId}`));
    });
    pendingHostPermissionRequests.clear();
    if (targetEngine) {
      try {
        await withTimeout(
          targetEngine.destroyInstance(),
          ENGINE_DESTROY_TIMEOUT_MS,
          `destroyInstance timeout after ${ENGINE_DESTROY_TIMEOUT_MS}ms`
        );
      } catch (error) {
        console.warn("[DesktopCall] destroyInstance failed", error);
        try {
          await withTimeout(
            targetEngine.logout(),
            ENGINE_DESTROY_TIMEOUT_MS,
            `logout timeout after ${ENGINE_DESTROY_TIMEOUT_MS}ms`
          );
        } catch (_) {
        }
      }
    }
    diagLog("destroy_engine_done", {
      preserveBootstrap
    });
    if (targetIM) {
      await targetIM.dispose();
    }
    // Only reset shared state if no newer bootstrap installed a replacement engine.
    if (state.engine === null) {
      state.cameraPipelineTainted = false;
      state.cameraTaintReason = "";
      state.cameraUnsupportedClient = false;
      state.cameraUnsupportedReason = "";
      state.cameraPermissionGrantedOnce = false;
      state.cameraOpenInFlight = false;
      state.cameraCloseInFlight = false;
      state.cameraOwnerOpId = 0;
      state.cameraIntentGeneration += 1;
      state.mediaCleanupInFlight = false;
      state.initialized = preserveBootstrap && state.initialized;
      if (!preserveBootstrap) {
        state.bootstrapPayload = null;
        state.bootstrapSignature = "";
        state.imKickedEmitted = false;
      }
      resetRuntimeState({ preserveBootstrap });
      render();
    }
  })().finally(() => {
    if (activeDestroyPromise === run) {
      activeDestroyPromise = null;
    }
  });
  if (targetEngine) {
    engineDestroyFlights.set(targetEngine, run);
  }
  activeDestroyPromise = run;
  return run;
}
async function updateCallerFromIncoming(eventPayload) {
  const profile = await resolveIncomingCallerProfile(eventPayload);
  state.lastUserData = profile.userData;
  state.caller = {
    id: profile.id,
    name: profile.name,
    avatar: profile.avatar
  };
  state.peer = {
    id: state.caller.id,
    name: state.caller.name,
    avatar: state.caller.avatar
  };
}
function updatePeerFromOutgoingPayload(payload) {
  const calleeAccounts = Array.isArray(payload.calleeAccounts) ? payload.calleeAccounts : [];
  const firstPeerId = safeString(calleeAccounts[0]);
  state.peer = {
    id: firstPeerId,
    name: safeString(payload.calleeName),
    avatar: safeString(payload.calleeAvatar)
  };
  state.lastUserData = parseUserData(payload.userData);
}
function updateCallIdentity(payload = {}) {
  const roomId = resolveRoomId(payload);
  if (roomId) {
    state.activeRoomId = roomId;
  }
  const callId = safeString(payload.callId);
  if (callId) {
    state.activeCallId = callId;
  }
  const mediaType = resolveMediaType(payload.callMediaType ?? payload.mediaType);
  if (mediaType) {
    state.activeMediaType = mediaType;
  }
}
function mapNotConnectedType(payload) {
  const reason = safeNumber(payload.reason);
  if (reason === 2 || reason === 8) {
    return "user_reject";
  }
  if (reason === 3) {
    return "user_no_response";
  }
  if (reason === 5) {
    return "user_line_busy";
  }
  return "not_connected";
}
function markConnected(payload = {}, source = "") {
  updateCallIdentity(payload);
  const callKey = resolveCallSessionKey(payload);
  state.phase = CALL_PHASE.connected;
  state.connectionRole = state.connectionRole || "connected";
  if (!state.callStartedAt) {
    state.callStartedAt = Date.now();
  }
  if (!state.callConnectedAt) {
    state.callConnectedAt = Date.now();
    ensureTickTimer();
  }
  setStatusText(source === "user_accept" ? "\u5BF9\u65B9\u5DF2\u63A5\u542C" : "\u5DF2\u63A5\u901A");
  render();
  if (state.beginBridgeKey !== callKey) {
    state.beginBridgeKey = callKey;
    postToFlutter("begin", {
      roomId: state.activeRoomId,
      callId: state.activeCallId,
      mediaType: state.activeMediaType,
      userData: state.lastUserData,
      callerName: state.caller.name,
      callerAvatar: state.caller.avatar
    });
  }
}
function isTerminalAlreadyEmitted(payload = {}) {
  const callKey = resolveCallSessionKey(payload);
  return callKey && state.terminalBridgeKey === callKey;
}
function markTerminalEmitted(payload = {}) {
  state.terminalBridgeKey = resolveCallSessionKey(payload);
}
async function finalizeTerminalState(type, payload = {}, statusText) {
  diagLog("finalize_terminal_state_start", {
    type,
    payload: summarizeDiagPayload(payload),
    statusText,
    pendingLocalTerminalAction: state.pendingLocalTerminalAction,
    terminalBridgeKey: state.terminalBridgeKey,
    sessionKey: resolveCallSessionKey(payload)
  });
  updateCallIdentity(payload);
  if (isTerminalAlreadyEmitted(payload)) {
    diagLog("finalize_terminal_state_duplicate_skip", {
      type,
      payload: summarizeDiagPayload(payload),
      terminalBridgeKey: state.terminalBridgeKey,
      sessionKey: resolveCallSessionKey(payload)
    });
    return;
  }
  markTerminalEmitted(payload);
  const originEngine = state.engine;
  state.sessionGeneration += 1;
  state.cameraIntentGeneration += 1;
  const terminalGeneration = state.sessionGeneration;
  const localTerminalAction = state.pendingLocalTerminalAction;
  state.pendingLocalTerminalAction = "";
  let resolvedStatusText = statusText;
  if (type === "user_reject") {
    resolvedStatusText = localTerminalAction === "reject" ? "\u5DF2\u62D2\u7EDD" : "\u5BF9\u65B9\u5DF2\u62D2\u7EDD";
  } else if (type === "end") {
    resolvedStatusText = localTerminalAction === "hangup" ? "\u901A\u8BDD\u5DF2\u7ED3\u675F" : "\u5BF9\u65B9\u5DF2\u6302\u65AD";
  }
  const terminalSnapshot = {
    roomId: state.activeRoomId,
    callId: state.activeCallId,
    mediaType: state.activeMediaType,
    userData: state.lastUserData,
    callerName: state.caller.name,
    callerAvatar: state.caller.avatar
  };
  // Run bounded media cleanup BEFORE rendering phase=ending (which emits state hasActiveCall=false
  // and starts the host's 650ms reuse timer) so media_tainted always arrives before host terminal handling.
  await cleanupActiveMedia({
    expectedEngine: originEngine,
    expectedSessionGeneration: terminalGeneration,
    cameraTimeoutMs: TERMINAL_CAMERA_CLOSE_TIMEOUT_MS
  });
  if (state.engine !== originEngine || state.sessionGeneration !== terminalGeneration) {
    diagLog("finalize_terminal_state_aborted_superseded", {
      type,
      terminalGeneration,
      currentSessionGeneration: state.sessionGeneration
    });
    return;
  }
  state.phase = CALL_PHASE.ending;
  setStatusText(resolvedStatusText);
  render();
  postToFlutter(type, {
    ...terminalSnapshot,
    reason: safeString(payload.reason),
    message: resolvedStatusText
  });
  resetRuntimeState({ preserveBootstrap: true });
  render();
  diagLog("finalize_terminal_state_done", {
    type,
    resolvedStatusText,
    phase: state.phase,
    terminalBridgeKey: state.terminalBridgeKey
  });
}
async function invokeEngineHangupSignaling(engine, expectedHangupGen = 0) {
  if (!engine) {
    return;
  }
  // TUICallEngine.hangup() invokes this.closeCamera() synchronously up to its first await.
  // Calling engine.hangup() synchronously and restoring engine.closeCamera in finally ensures
  // engine.closeCamera is NEVER left stubbed during any subsequent microtask or async wait.
  const originalCloseCamera = engine.closeCamera;
  let patched = false;
  let hangupPromise;
  try {
    if (typeof originalCloseCamera === "function") {
      engine.closeCamera = () => Promise.resolve();
      patched = true;
    }
    hangupPromise = Promise.resolve(engine.hangup());
  } catch (syncError) {
    hangupPromise = Promise.reject(syncError);
  } finally {
    if (patched) {
      engine.closeCamera = originalCloseCamera;
    }
  }
  try {
    await withTimeout(hangupPromise, 2e3, "engine hangup timeout");
  } catch (error) {
    const canSendFallbackHangup = state.engine === engine &&
      !getFlutterHasActiveCall() &&
      (expectedHangupGen === 0 || state.sessionGeneration <= expectedHangupGen + 2);
    if (canSendFallbackHangup && typeof engine.JSCallNativeFunctionPromise === "function") {
      await withTimeout(engine.JSCallNativeFunctionPromise("hangup"), 1500, "direct hangup timeout").catch(() => {
      });
    }
    throw error;
  }
}
async function bootstrap(payload = {}) {
  diagLog("bootstrap_start", {
    payload: summarizeDiagPayload(payload),
    sdkAppId: safeNumber(payload.sdkAppId),
    userId: safeString(payload.userId)
  });
  const signature = [
    safeString(payload.sdkAppId),
    safeString(payload.userId),
    safeString(payload.userSig),
    safeString(payload.nickName),
    safeString(payload.avatar),
    payload.outgoingOnly === true ? "outgoing" : "duplex"
  ].join("|");
  if (state.initialized && state.bootstrapSignature === signature && state.engine && !state.cameraPipelineTainted) {
    await configureTRTCAutoplayHandling();
    diagLog("bootstrap_reuse_existing_engine", {
      userId: safeString(payload.userId),
      reused: true
    });
    setStatusText("\u5DF2\u521D\u59CB\u5316\uFF0C\u7B49\u5F85\u6765\u7535\u6216\u53D1\u8D77\u547C\u53EB");
    render();
    postToFlutter("ready");
    return;
  }
  await destroyEngine();
  resetRuntimeState();
  render();
  const callEngineExport = resolveCallEngineExport();
  diagLog("bootstrap_engine_export_resolved", {
    source: callEngineExport.source,
    type: typeof callEngineExport.value
  });
  await waitForCallEngineReady(callEngineExport);
  const emitKickedOnce = (reason = "kicked_out") => {
    if (state.imKickedEmitted) {
      return;
    }
    state.imKickedEmitted = true;
    postToFlutter("im_kicked", { reason: safeString(reason) || "kicked_out" });
  };
  state.imKickedEmitted = false;
  sharedIM = createIMBridge(TencentChat, safeNumber(payload.sdkAppId), safeString(payload.userId), (type, extra) => {
    if (type === "im_kicked") {
      emitKickedOnce(extra?.reason);
      return;
    }
    postToFlutter(type, extra);
  });
  const engine = callEngineExport.value.createInstance({
    SDKAppID: safeNumber(payload.sdkAppId), tim: sharedIM.chat
  });
  if (engine && typeof engine.closeCamera === "function") {
    engine.__rawCloseCamera = engine.closeCamera.bind(engine);
  }
  diagLog("bootstrap_engine_created", {
    engineExportSource: callEngineExport.source,
    userId: safeString(payload.userId),
    sdkAppId: safeNumber(payload.sdkAppId),
    hasOn: typeof engine?.on === "function",
    hasOff: typeof engine?.off === "function",
    hasLogin: typeof engine?.login === "function",
    hasCalls: typeof engine?.calls === "function",
    eventConstants: {
      ON_CALL_RECEIVED: safeString(import_call_engine_lite_js.TUICallEvent.ON_CALL_RECEIVED),
      USER_ACCEPT: safeString(import_call_engine_lite_js.TUICallEvent.USER_ACCEPT),
      USER_ENTER: safeString(import_call_engine_lite_js.TUICallEvent.USER_ENTER),
      ON_CALL_BEGIN: safeString(import_call_engine_lite_js.TUICallEvent.ON_CALL_BEGIN),
      ON_CALL_END: safeString(import_call_engine_lite_js.TUICallEvent.ON_CALL_END),
      ON_CALL_NOT_CONNECTED: safeString(import_call_engine_lite_js.TUICallEvent.ON_CALL_NOT_CONNECTED),
      ERROR: safeString(import_call_engine_lite_js.TUICallEvent.ERROR)
    }
  });
  state.engine = engine;
  state.bootstrapPayload = payload;
  state.bootstrapSignature = signature;
  if (payload.outgoingOnly !== true) {
    bindEngineEvent(import_call_engine_lite_js.TUICallEvent.ON_CALL_RECEIVED, async (eventPayload) => {
    diagLog("incoming_event_handler_enter", {
      payload: summarizeDiagPayload(eventPayload)
    });
    updateCallIdentity(eventPayload);
    if (state.phase === CALL_PHASE.outgoing || state.phase === CALL_PHASE.connected) {
      const incomingCallerProfile = await resolveIncomingCallerProfile(eventPayload);
      diagLog("incoming_event_forward_existing_session", {
        payload: summarizeDiagPayload(eventPayload),
        callerId: incomingCallerProfile.id,
        callerName: incomingCallerProfile.name
      });
      postToFlutter("incoming", {
        roomId: resolveRoomId(eventPayload),
        callId: safeString(eventPayload.callId),
        mediaType: resolveMediaType(eventPayload.callMediaType),
        userData: incomingCallerProfile.userData,
        callerName: incomingCallerProfile.name,
        callerAvatar: incomingCallerProfile.avatar
      });
      return;
    }
    state.connectionRole = "incoming";
    state.phase = CALL_PHASE.incoming;
    state.callStartedAt = Date.now();
    state.activeDevicePopover = "";
    state.remoteVideoObserved = false;
    state.remoteAudioObserved = false;
    state.remoteVideoAvailable = false;
    state.remoteAudioAvailable = false;
    state.preferredAudioEnabled = true;
    if (state.cameraCloseInFlight || state.mediaCleanupInFlight) {
      markCameraPipelineTainted("camera_cleanup_in_flight", "incoming call arrived while previous camera cleanup in flight");
    }
    state.preferredVideoEnabled = state.activeMediaType === CALL_MEDIA.video && !state.cameraPipelineTainted;
    state.cameraPermissionDenied = false;
    state.microphonePermissionDenied = false;
    state.cameraIntentGeneration += 1;
    state.sessionGeneration += 1;
    const incomingSessionGeneration = state.sessionGeneration;
    clearSessionNotice();
    await updateCallerFromIncoming(eventPayload);
    setStatusText("\u6536\u5230\u65B0\u7684\u6765\u7535\u9080\u8BF7");
    render();
    diagLog("incoming_event_emit_flutter", {
      payload: summarizeDiagPayload(eventPayload),
      callerName: state.caller.name,
      callerAvatar: trimDiagText(state.caller.avatar)
    });
    postToFlutter("incoming", {
      roomId: resolveRoomId(eventPayload),
      callId: safeString(eventPayload.callId),
      mediaType: resolveMediaType(eventPayload.callMediaType),
      userData: state.lastUserData,
      callerName: state.caller.name,
      callerAvatar: state.caller.avatar
    });
    if (state.activeMediaType === CALL_MEDIA.video) {
      const incomingSessionKey = resolveCallSessionKey(eventPayload);
      void prepareIncomingVideoPreview(incomingSessionKey, incomingSessionGeneration);
    }
    });
  }
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.USER_ACCEPT, async (eventPayload) => {
    const acceptedUserId = safeString(eventPayload.userID);
    if (acceptedUserId) {
      state.remoteUserId = acceptedUserId;
      if (!state.peer.id || state.connectionRole === "outgoing") {
        state.peer.id = acceptedUserId;
      }
    }
    if (state.connectionRole === "outgoing") {
      markConnected(eventPayload, "user_accept");
      const currentSessionGeneration = state.sessionGeneration;
      await ensureLocalMediaActive({
        withCamera: shouldAttemptLocalCamera(),
        withMicrophone: shouldAttemptLocalMicrophone(),
        reason: "caller_connected",
        allowCameraFailure: true,
        noticeOnCameraFailure: "\u6444\u50CF\u5934\u6253\u5F00\u5931\u8D25\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD",
        expectedSessionKey: resolveCallSessionKey(eventPayload),
        expectedSessionGeneration: currentSessionGeneration
      });
    }
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.USER_ENTER, async (eventPayload) => {
    const joinedUserId = safeString(eventPayload.userID);
    if (joinedUserId && joinedUserId !== safeString(payload.userId)) {
      state.remoteUserId = joinedUserId;
      if (!state.peer.id || state.connectionRole === "outgoing") {
        state.peer.id = joinedUserId;
      }
    }
    if (state.phase !== CALL_PHASE.connected) {
      markConnected(eventPayload, "user_enter");
    }
    if (state.activeMediaType === CALL_MEDIA.video && state.remoteVideoAvailable) {
      await attachRemoteView(state.remoteUserId || joinedUserId);
    }
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.USER_VIDEO_AVAILABLE, async (eventPayload) => {
    const userId = safeString(eventPayload.userID);
    const isVideoAvailable = eventPayload.isVideoAvailable === true;
    const isSelfUser = isCurrentUser(userId);
    diagLog(
      isSelfUser ? "self_video_available_event" : "remote_video_available_event",
      captureRuntimeSnapshot({
        eventUserId: userId,
        isVideoAvailable
      })
    );
    if (isSelfUser) {
      state.videoEnabled = isVideoAvailable;
      render();
      return;
    }
    if (userId) {
      state.remoteUserId = userId;
    }
    state.remoteVideoObserved = true;
    state.remoteVideoAvailable = isVideoAvailable;
    if (isVideoAvailable) {
      await attachRemoteView(userId);
    } else {
      await stopRemoteView();
    }
    render();
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.USER_AUDIO_AVAILABLE, async (eventPayload) => {
    const userId = safeString(eventPayload.userID);
    const isSelfUser = isCurrentUser(userId);
    diagLog(
      isSelfUser ? "self_audio_available_event" : "remote_audio_available_event",
      captureRuntimeSnapshot({
        eventUserId: userId,
        isAudioAvailable: eventPayload.isAudioAvailable === true
      })
    );
    if (isSelfUser) {
      state.audioEnabled = eventPayload.isAudioAvailable === true;
      render();
      return;
    }
    if (userId) {
      state.remoteUserId = userId;
    }
    state.remoteAudioObserved = true;
    state.remoteAudioAvailable = eventPayload.isAudioAvailable === true;
    syncSpeakerOutputState();
    await syncSpeakerOutputStateToEngine();
    render();
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.USER_VOICE_VOLUME, async (eventPayload) => {
    const volumes = Array.isArray(eventPayload.volumeMap) ? eventPayload.volumeMap : Array.isArray(eventPayload.userVolumes) ? eventPayload.userVolumes : Array.isArray(eventPayload.volumeArray) ? eventPayload.volumeArray : Array.isArray(eventPayload.result) ? eventPayload.result : [];
    const selfEntry = volumes.find((item) => isCurrentUser(item?.userID || item?.userId));
    const remoteEntries = volumes.filter((item) => !isCurrentUser(item?.userID || item?.userId)).map((item) => ({
      userId: safeString(item?.userID || item?.userId),
      volume: safeNumber(item?.volume)
    })).filter((item) => item.userId || item.volume > 0);
    const selfVolume = safeNumber(selfEntry?.volume);
    if (!voiceVolumeDiagThrottler.shouldEmit(selfVolume, remoteEntries)) {
      return;
    }
    diagLog(
      "user_voice_volume_event",
      captureRuntimeSnapshot({
        selfVolume,
        remoteVolumes: remoteEntries,
        rawCount: volumes.length
      })
    );
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.ON_CALL_BEGIN, async (eventPayload) => {
    markConnected(eventPayload, "on_call_begin");
    const currentSessionGeneration = state.sessionGeneration;
    await ensureLocalMediaActive({
      withCamera: shouldAttemptLocalCamera(),
      withMicrophone: shouldAttemptLocalMicrophone(),
      reason: "call_begin",
      allowCameraFailure: true,
      noticeOnCameraFailure: "\u6444\u50CF\u5934\u6253\u5F00\u5931\u8D25\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD",
      expectedSessionKey: resolveCallSessionKey(eventPayload),
      expectedSessionGeneration: currentSessionGeneration
    });
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.ON_CALL_END, async (eventPayload) => {
    await finalizeTerminalState("end", eventPayload, "\u901A\u8BDD\u5DF2\u7ED3\u675F");
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.REJECT, async (eventPayload) => {
    await finalizeTerminalState("user_reject", eventPayload, "\u5BF9\u65B9\u5DF2\u62D2\u7EDD");
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.NO_RESP, async (eventPayload) => {
    await finalizeTerminalState("user_no_response", eventPayload, "\u5BF9\u65B9\u65E0\u5E94\u7B54");
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.LINE_BUSY, async (eventPayload) => {
    await finalizeTerminalState("user_line_busy", eventPayload, "\u5BF9\u65B9\u5FD9\u7EBF\u4E2D");
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.ON_CALL_NOT_CONNECTED, async (eventPayload) => {
    const bridgeType = mapNotConnectedType(eventPayload);
    const statusMap = {
      not_connected: "\u901A\u8BDD\u672A\u63A5\u901A",
      user_reject: "\u5BF9\u65B9\u5DF2\u62D2\u7EDD",
      user_no_response: "\u5BF9\u65B9\u65E0\u5E94\u7B54",
      user_line_busy: "\u5BF9\u65B9\u5FD9\u7EBF\u4E2D"
    };
    await finalizeTerminalState(bridgeType, eventPayload, statusMap[bridgeType] || "\u901A\u8BDD\u672A\u63A5\u901A");
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.DEVICED_UPDATED, async (eventPayload) => {
    applyDeviceInventory(eventPayload);
    render();
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.ON_USER_NETWORK_QUALITY_CHANGED, async (eventPayload) => {
    const network = Array.isArray(eventPayload.network) ? eventPayload.network : Array.isArray(eventPayload.networkQualityList) ? eventPayload.networkQualityList : [];
    const weak = network.find((item) => safeNumber(item.quality) >= 4);
    state.networkHint = weak ? "\u5F53\u524D\u901A\u8BDD\u7F51\u7EDC\u8F83\u5DEE" : "";
    render();
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.KICKED_OUT, async () => {
    if (state.engine !== engine) {
      return;
    }
    emitKickedOnce("kicked_out");
    diagLog("engine_kicked_out", {
      userId: safeString(payload.userId)
    });
    await cleanupActiveMedia({ expectedEngine: engine }).catch(() => {
    });
    await destroyEngine();
    emitFatalError(new Error("\u5F53\u524D\u767B\u5F55\u5DF2\u5728\u5176\u4ED6\u8BBE\u5907\u63A5\u7BA1\uFF0C\u684C\u9762\u901A\u8BDD\u5DF2\u9000\u51FA"));
  });
  bindEngineEvent(import_call_engine_lite_js.TUICallEvent.ERROR, async (eventPayload) => {
    diagLog("engine_error_event", {
      payload: summarizeDiagPayload(eventPayload)
    });
    console.error("[DesktopCall] engine error", eventPayload);
  });
  diagLog("bootstrap_login_start", {
    userId: safeString(payload.userId)
  });
  try {
    await engine.login({
      userID: safeString(payload.userId),
      userSig: safeString(payload.userSig)
    });
    diagLog("bootstrap_login_success", {
      userId: safeString(payload.userId)
    });
    await configureTRTCAutoplayHandling();
    if (safeString(payload.nickName) || safeString(payload.avatar)) {
      try {
        await engine.setSelfInfo({
          nickName: safeString(payload.nickName),
          avatar: safeString(payload.avatar)
        });
      } catch (error) {
        diagLog("bootstrap_set_self_info_failed", {
          userId: safeString(payload.userId),
          error: trimDiagText(error?.message || error)
        });
        console.warn("[DesktopCall] setSelfInfo failed", error);
      }
    }
    state.initialized = true;
    resetRuntimeState({ preserveBootstrap: true });
    diagLog("bootstrap_skip_device_inventory_preload", {
      userId: safeString(payload.userId)
    });
    diagLog("bootstrap_ready", {
      userId: safeString(payload.userId),
      devices: {
        cameraCount: state.devices.cameraList.length,
        microphoneCount: state.devices.microphoneList.length,
        speakerCount: state.devices.speakerList.length
      }
    });
    render();
    postToFlutter("ready");
  } catch (error) {
    if (state.engine === engine) {
      await destroyEngine();
    }
    throw error;
  }
}
  return {
    bindTRTCCloudEvent,
    unbindTRTCCloudEvents,
    resetRuntimeState,
    destroyEngine,
    updatePeerFromOutgoingPayload,
    updateCallIdentity,
    isTerminalAlreadyEmitted,
    finalizeTerminalState,
    invokeEngineHangupSignaling,
    bootstrap
  };
}
