import { LOCAL_VIDEO_ID, REMOTE_VIDEO_ID, CALL_MEDIA, CALL_PHASE, safeString } from "./bridge-protocol.js";

export function createMediaControls(deps) {
  const {
    state,
    refs,
    DEVICE_TYPE,
    CAMERA_OPEN_TIMEOUT_MS,
    CAMERA_CLOSE_TIMEOUT_MS,
    TERMINAL_CAMERA_CLOSE_TIMEOUT_MS,
    TERMINAL_MEDIA_STEP_TIMEOUT_MS,
    bridge,
    domView,
    session
  } = deps;
  const {
    diagLog,
    safeJsonStringify,
    trimDiagText,
    withTimeout,
    isMacFlutterWebViewHost,
    resolveCallSessionKey,
    isExpectedSessionStale,
    buildExpectedSessionSnapshot,
    emitStateSnapshot,
    setSessionNotice,
    clearSessionNotice,
    setAutoplayResumeHint,
    clearAutoplayResumeHint,
    postToFlutter,
    requestHostMediaPermissions,
    isPermissionError,
    normalizeErrorMessage,
    emitPermissionDenied
  } = bridge;
  const render = () => domView().render();
  const captureRuntimeSnapshot = (extra) => domView().captureRuntimeSnapshot(extra);
  const guardEmbeddedVideoPlaybackTree = (node, reason) => domView().guardEmbeddedVideoPlaybackTree(node, reason);
  const bindTRTCCloudEvent = (eventName, handler) => session().bindTRTCCloudEvent(eventName, handler);
  const unbindTRTCCloudEvents = (engine, listeners) => session().unbindTRTCCloudEvents(engine, listeners);
  const mapNotConnectedType = undefined;
  void mapNotConnectedType;
function syncSpeakerOutputState() {
  if (!refs.shell) {
    return;
  }
  refs.shell.querySelectorAll("video, audio").forEach((mediaNode) => {
    if (refs.localPreview?.contains(mediaNode)) {
      return;
    }
    mediaNode.muted = !state.speakerEnabled;
    mediaNode.volume = state.speakerEnabled ? 1 : 0;
  });
}
function getTRTCCloudInstance(engine = state.engine) {
  if (!engine) {
    return null;
  }
  if (typeof engine.getTRTCCloudInstance === "function") {
    return engine.getTRTCCloudInstance();
  }
  return engine.trtcCloud ?? null;
}
async function syncSpeakerOutputStateToEngine() {
  const trtcCloud = getTRTCCloudInstance();
  if (!trtcCloud) {
    return;
  }
  const remoteUserId = safeString(state.remoteUserId || state.peer.id);
  const targetPlayoutVolume = state.speakerEnabled ? 100 : 0;
  try {
    if (typeof trtcCloud.setAudioPlayoutVolume === "function") {
      await Promise.resolve(trtcCloud.setAudioPlayoutVolume(targetPlayoutVolume));
    }
    if (remoteUserId && typeof trtcCloud.setRemoteAudioVolume === "function") {
      trtcCloud.setRemoteAudioVolume(remoteUserId, targetPlayoutVolume);
    }
  } catch (error) {
    console.error("[DesktopCall] sync speaker output to engine failed", error);
  }
}
async function configureTRTCAutoplayHandling() {
  const trtcCloud = getTRTCCloudInstance();
  if (!trtcCloud) {
    diagLog("configure_trtc_autoplay_skipped", {
      reason: "missing_trtc_cloud"
    });
    return;
  }
  if (typeof trtcCloud.callExperimentalAPI === "function") {
    try {
      await Promise.resolve(
        trtcCloud.callExperimentalAPI(
          safeJsonStringify({
            api: "enableAutoPlayDialog",
            params: {
              enable: false
            }
          })
        )
      );
      diagLog("configure_trtc_autoplay_dialog_disabled", {
        phase: state.phase,
        connectionRole: state.connectionRole
      });
    } catch (error) {
      diagLog("configure_trtc_autoplay_dialog_disable_failed", {
        error: trimDiagText(error?.message || error)
      });
      console.warn("[DesktopCall] disable TRTC autoplay dialog failed", error);
    }
  }
  unbindTRTCCloudEvents();
  bindTRTCCloudEvent("onAutoPlayFailed", async () => {
    if (!state.speakerEnabled || state.phase === CALL_PHASE.idle) {
      return;
    }
    setAutoplayResumeHint();
  });
  bindTRTCCloudEvent("onFirstAudioFrame", async () => {
    clearAutoplayResumeHint("first_audio_frame");
  });
}
function normalizeDevice(device) {
  if (!device || typeof device !== "object") {
    return {
      deviceId: "",
      deviceName: ""
    };
  }
  return {
    deviceId: safeString(device.deviceId),
    deviceName: safeString(device.deviceName || device.label)
  };
}
function applyDeviceInventory(payload = {}) {
  if (Array.isArray(payload.cameraList)) {
    state.devices.cameraList = payload.cameraList.map(normalizeDevice);
  }
  if (Array.isArray(payload.microphoneList)) {
    state.devices.microphoneList = payload.microphoneList.map(normalizeDevice);
  }
  if (Array.isArray(payload.speakerList)) {
    state.devices.speakerList = payload.speakerList.map(normalizeDevice);
  }
  if (payload.currentCamera) {
    state.devices.currentCamera = safeString(payload.currentCamera.deviceId);
  } else if (!state.devices.currentCamera && state.devices.cameraList[0]) {
    state.devices.currentCamera = safeString(state.devices.cameraList[0].deviceId);
  }
  if (payload.currentMicrophone) {
    state.devices.currentMicrophone = safeString(payload.currentMicrophone.deviceId);
  } else if (!state.devices.currentMicrophone && state.devices.microphoneList[0]) {
    state.devices.currentMicrophone = safeString(state.devices.microphoneList[0].deviceId);
  }
  if (payload.currentSpeaker) {
    state.devices.currentSpeaker = safeString(payload.currentSpeaker.deviceId);
  } else if (!state.devices.currentSpeaker && state.devices.speakerList[0]) {
    state.devices.currentSpeaker = safeString(state.devices.speakerList[0].deviceId);
  }
}
async function refreshDeviceInventory({
  includeCamera = true,
  includeMicrophone = true,
  includeSpeaker = true
} = {}) {
  if (!state.engine) {
    return;
  }
  const allowCameraInventory = includeCamera && !state.cameraUnsupportedClient && !state.cameraPipelineTainted && (!isMacFlutterWebViewHost() || state.cameraPermissionGrantedOnce);
  const [cameraList, microphoneList, speakerList] = await Promise.all([
    allowCameraInventory ? state.engine.getDeviceList(DEVICE_TYPE.camera).catch(() => []) : Promise.resolve(null),
    includeMicrophone ? state.engine.getDeviceList(DEVICE_TYPE.microphone).catch(() => []) : Promise.resolve(null),
    includeSpeaker ? state.engine.getDeviceList(DEVICE_TYPE.speaker).catch(() => []) : Promise.resolve(null)
  ]);
  const payload = {};
  if (Array.isArray(cameraList)) {
    payload.cameraList = cameraList;
  }
  if (Array.isArray(microphoneList)) {
    payload.microphoneList = microphoneList;
  }
  if (Array.isArray(speakerList)) {
    payload.speakerList = speakerList;
  }
  if (Object.keys(payload).length == 0) {
    return;
  }
  applyDeviceInventory(payload);
  render();
}
function isCurrentUser(userId) {
  const normalizedUserId = safeString(userId);
  return normalizedUserId && normalizedUserId === safeString(state.bootstrapPayload?.userId);
}
async function refreshDeviceInventoryForType(deviceType) {
  if (!state.engine) {
    return;
  }
  const normalizedType = safeString(deviceType);
  if (!normalizedType) {
    return;
  }
  if (normalizedType === DEVICE_TYPE.camera && (state.cameraUnsupportedClient || state.cameraPipelineTainted || (isMacFlutterWebViewHost() && !state.cameraPermissionGrantedOnce))) {
    return;
  }
  if (normalizedType === DEVICE_TYPE.camera && state.devices.cameraList.length === 0) {
    await refreshDeviceInventory({
      includeCamera: true,
      includeMicrophone: false,
      includeSpeaker: false
    });
    return;
  }
  if (normalizedType === DEVICE_TYPE.microphone && state.devices.microphoneList.length === 0) {
    await refreshDeviceInventory({
      includeCamera: false,
      includeMicrophone: true,
      includeSpeaker: false
    });
    return;
  }
  if (normalizedType === DEVICE_TYPE.speaker && state.devices.speakerList.length === 0) {
    await refreshDeviceInventory({
      includeCamera: false,
      includeMicrophone: false,
      includeSpeaker: true
    });
  }
}
async function switchDevice(deviceType, deviceId) {
  const normalizedDeviceId = safeString(deviceId);
  if (!state.engine || !normalizedDeviceId) {
    return;
  }
  if (deviceType === DEVICE_TYPE.camera && (state.cameraUnsupportedClient || state.cameraPipelineTainted || (isMacFlutterWebViewHost() && !state.cameraPermissionGrantedOnce))) {
    return;
  }
  try {
    await state.engine.switchDevice({
      deviceType,
      deviceId: normalizedDeviceId
    });
    if (deviceType === DEVICE_TYPE.camera) {
      state.devices.currentCamera = normalizedDeviceId;
    } else if (deviceType === DEVICE_TYPE.microphone) {
      state.devices.currentMicrophone = normalizedDeviceId;
    } else if (deviceType === DEVICE_TYPE.speaker) {
      state.devices.currentSpeaker = normalizedDeviceId;
    }
    render();
  } catch (error) {
    console.error("[DesktopCall] switchDevice failed", deviceType, error);
  }
}
async function attachRemoteView(userId) {
  const normalizedUserId = safeString(userId);
  if (!state.engine || !normalizedUserId || state.activeMediaType !== CALL_MEDIA.video || state.phase !== CALL_PHASE.connected) {
    return;
  }
  if (state.remoteVideoAttachedUserId === normalizedUserId) {
    return;
  }
  await state.engine.startRemoteView({
    userID: normalizedUserId,
    videoViewDomID: REMOTE_VIDEO_ID,
    options: {
      fillMode: "contain"
    }
  });
  state.remoteVideoAttachedUserId = normalizedUserId;
  state.remoteVideoAvailable = true;
  state.remoteVideoObserved = true;
  render();
  window.setTimeout(syncSpeakerOutputState, 0);
  window.setTimeout(syncSpeakerOutputState, 260);
}
async function stopRemoteView({ timeoutMs = TERMINAL_MEDIA_STEP_TIMEOUT_MS } = {}) {
  if (!state.engine || !state.remoteVideoAttachedUserId) {
    return { stopped: true, timedOut: false };
  }
  const engine = state.engine;
  const userId = state.remoteVideoAttachedUserId;
  let timedOut = false;
  try {
    await withTimeout(
      engine.stopRemoteView({
        userID: userId
      }),
      timeoutMs,
      `stopRemoteView timeout after ${timeoutMs}ms`
    );
  } catch (error) {
    const errorText = trimDiagText(error?.message || error);
    timedOut = errorText.includes("stopRemoteView timeout");
    if (timedOut && engine === state.engine) {
      markCameraPipelineTainted("stop_remote_view_timeout", errorText);
    }
  }
  if (state.remoteVideoAttachedUserId === userId) {
    state.remoteVideoAttachedUserId = "";
    state.remoteVideoAvailable = false;
    render();
  }
  return { stopped: !timedOut, timedOut };
}
async function closeTerminalCameraWithFallback(engine, reason, timeoutMs = TERMINAL_CAMERA_CLOSE_TIMEOUT_MS) {
  let closeResult = await closeLocalCameraSafely({
    reason,
    expectedEngine: engine,
    timeoutMs
  });
  if (!closeResult.closed && !closeResult.skipped && !closeResult.tainted && engine === state.engine) {
    closeResult = await closeLocalCameraSafely({
      reason: `${reason}_retry`,
      expectedEngine: engine,
      timeoutMs: Math.min(250, timeoutMs)
    });
  }
  if (!closeResult.closed && !closeResult.skipped && !closeResult.tainted && engine === state.engine) {
    markCameraPipelineTainted("camera_close_failed_on_terminal", closeResult.error || "closeCamera rejected on terminal cleanup");
  }
  return closeResult;
}
async function cleanupActiveMedia({
  expectedEngine = null,
  expectedSessionGeneration = 0,
  cameraTimeoutMs = TERMINAL_CAMERA_CLOSE_TIMEOUT_MS
} = {}) {
  const isSuperseded = () => (expectedEngine && state.engine !== expectedEngine) || (expectedSessionGeneration > 0 && state.sessionGeneration !== expectedSessionGeneration);
  if (isSuperseded()) {
    return;
  }
  const engine = expectedEngine || state.engine;
  if (!engine) {
    state.remoteVideoAttachedUserId = "";
    state.remoteVideoAvailable = false;
    state.remoteVideoObserved = false;
    state.remoteAudioAvailable = false;
    state.remoteAudioObserved = false;
    state.audioEnabled = false;
    state.videoEnabled = false;
    return;
  }
  state.mediaCleanupInFlight = true;
  try {
    // Prioritize local camera and microphone teardown BEFORE remote view cleanup, with strict bounds on each step.
    if (state.cameraOpenInFlight || state.cameraCloseInFlight) {
      markCameraPipelineTainted("camera_open_in_flight_on_cleanup", "cleanupActiveMedia called while camera op still in flight");
    } else if (state.videoEnabled && !state.cameraPipelineTainted) {
      await closeTerminalCameraWithFallback(engine, "cleanup_active_media", cameraTimeoutMs);
      if (isSuperseded()) {
        return;
      }
    } else if (state.cameraPipelineTainted) {
      diagLog("cleanup_skip_close_camera_tainted", captureRuntimeSnapshot({
        cameraTaintReason: state.cameraTaintReason
      }));
    }
    state.cameraOwnerOpId = 0;
    if (state.audioEnabled) {
      try {
        await withTimeout(
          engine.closeMicrophone(),
          TERMINAL_MEDIA_STEP_TIMEOUT_MS,
          `closeMicrophone timeout after ${TERMINAL_MEDIA_STEP_TIMEOUT_MS}ms`
        );
      } catch (micErr) {
        const micErrText = trimDiagText(micErr?.message || micErr);
        if (micErrText.includes("closeMicrophone timeout") && engine === state.engine) {
          markCameraPipelineTainted("close_microphone_timeout", micErrText);
        }
      }
      if (isSuperseded()) {
        return;
      }
    }
    if (state.remoteVideoAttachedUserId) {
      await stopRemoteView({ timeoutMs: TERMINAL_MEDIA_STEP_TIMEOUT_MS });
      if (isSuperseded()) {
        return;
      }
    }
    state.audioEnabled = false;
    state.videoEnabled = false;
    state.remoteVideoAttachedUserId = "";
    state.remoteVideoAvailable = false;
    state.remoteVideoObserved = false;
    state.remoteAudioAvailable = false;
    state.remoteAudioObserved = false;
  } finally {
    if (!isSuperseded()) {
      state.mediaCleanupInFlight = false;
    }
  }
}
function applyPermissionSnapshot(permissionResult = {}) {
  if (permissionResult.cameraRequested) {
    state.cameraPermissionDenied = permissionResult.cameraGranted !== true;
    if (permissionResult.cameraGranted === true) {
      state.cameraPermissionGrantedOnce = true;
    }
    if (permissionResult.cameraStatus === "unsupported-client") {
      state.cameraUnsupportedClient = true;
      state.cameraUnsupportedReason = safeString(permissionResult.message) || "\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u9700\u66F4\u65B0\u624D\u80FD\u5F00\u542F\u6444\u50CF\u5934\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD";
    }
  }
  if (permissionResult.microphoneRequested) {
    state.microphonePermissionDenied = permissionResult.microphoneGranted !== true;
  }
}
function getPermissionErrorMessage(permissionResult = {}, fallbackMessage) {
  if (permissionResult.microphoneRequested && permissionResult.microphoneGranted !== true) {
    return permissionResult.message || fallbackMessage || "\u7F3A\u5C11\u9EA6\u514B\u98CE\u6743\u9650";
  }
  if (permissionResult.cameraRequested && permissionResult.cameraGranted !== true) {
    return permissionResult.message || fallbackMessage || "\u7F3A\u5C11\u6444\u50CF\u5934\u6743\u9650";
  }
  return permissionResult.message || fallbackMessage || "\u7F3A\u5C11\u9EA6\u514B\u98CE\u6216\u76F8\u673A\u6743\u9650";
}
function markCameraPipelineTainted(reason = "camera_open_timeout", errorMessage = "", { preserveActiveVideo = false } = {}) {
  const normalizedReason = safeString(reason) || "camera_open_timeout";
  const alreadyTainted = state.cameraPipelineTainted === true;
  state.cameraPipelineTainted = true;
  state.cameraTaintReason = normalizedReason;
  if (!preserveActiveVideo) {
    state.videoEnabled = false;
    state.preferredVideoEnabled = false;
  }
  diagLog("camera_pipeline_tainted", captureRuntimeSnapshot({
    reason: normalizedReason,
    alreadyTainted,
    preserveActiveVideo,
    error: trimDiagText(errorMessage)
  }));
  if (!alreadyTainted) {
    postToFlutter("media_tainted", {
      reason: normalizedReason,
      message: trimDiagText(errorMessage)
    });
  }
}
function invokeRealEngineCloseCamera(engine) {
  if (!engine) {
    return Promise.resolve();
  }
  if (typeof engine.__rawCloseCamera === "function") {
    return engine.__rawCloseCamera();
  }
  if (typeof engine.closeCamera === "function") {
    return engine.closeCamera();
  }
  return Promise.resolve();
}
async function closeLocalCameraSafely({
  reason = "close_camera",
  expectedEngine = null,
  expectedOpId = 0,
  allowWhenTainted = false,
  timeoutMs = CAMERA_CLOSE_TIMEOUT_MS
} = {}) {
  const engine = expectedEngine || state.engine;
  if (!engine || (typeof engine.__rawCloseCamera !== "function" && typeof engine.closeCamera !== "function")) {
    return { closed: true, tainted: false, skipped: true };
  }
  if (expectedOpId > 0 && engine === state.engine && state.cameraOwnerOpId > 0 && state.cameraOwnerOpId !== expectedOpId) {
    diagLog("close_camera_skip_superseded_owner", captureRuntimeSnapshot({
      reason,
      expectedOpId,
      cameraOwnerOpId: state.cameraOwnerOpId
    }));
    return { closed: false, tainted: false, skipped: true };
  }
  if (!allowWhenTainted && engine === state.engine && state.cameraPipelineTainted) {
    diagLog("close_camera_skip_tainted", captureRuntimeSnapshot({
      reason,
      cameraTaintReason: state.cameraTaintReason
    }));
    return { closed: false, tainted: true, skipped: true };
  }
  if (engine === state.engine) {
    state.cameraCloseInFlight = true;
  }
  const closePromise = Promise.resolve().then(() => invokeRealEngineCloseCamera(engine));
  closePromise.then(
    () => {
      if (engine === state.engine) {
        state.cameraCloseInFlight = false;
      }
    },
    () => {
      if (engine === state.engine) {
        state.cameraCloseInFlight = false;
      }
    }
  );
  try {
    await withTimeout(
      closePromise,
      timeoutMs,
      `closeCamera timeout after ${timeoutMs}ms`
    );
    if (engine === state.engine && (!expectedOpId || state.cameraOwnerOpId === expectedOpId)) {
      state.videoEnabled = false;
      state.cameraOwnerOpId = 0;
    }
    diagLog("close_camera_success", captureRuntimeSnapshot({ reason, expectedOpId }));
    return { closed: true, tainted: false, skipped: false };
  } catch (error) {
    const errorText = trimDiagText(error?.message || error);
    const isTimeout = errorText.includes("closeCamera timeout");
    diagLog("close_camera_failed", captureRuntimeSnapshot({
      reason,
      expectedOpId,
      isTimeout,
      error: errorText
    }));
    if (isTimeout && engine === state.engine) {
      markCameraPipelineTainted("camera_close_timeout", errorText);
    }
    return { closed: false, tainted: isTimeout, skipped: false, error: errorText };
  }
}
async function openCameraWithTimeout(domId, {
  opId = 0,
  timeoutMs = CAMERA_OPEN_TIMEOUT_MS
} = {}) {
  const originEngine = state.engine;
  let timeoutId = null;
  let settled = false;
  state.cameraOpenInFlight = true;
  const openPromise = Promise.resolve().then(() => originEngine.openCamera(domId));
  openPromise.then(
    () => {
      if (state.cameraOpenOpId === opId) {
        state.cameraOpenInFlight = false;
      }
      if (settled) {
        diagLog("camera_open_late_resolved", captureRuntimeSnapshot({ domId, opId }));
        // If openCamera finally succeeded after our timeout degraded local video to OFF,
        // stop capture immediately so the camera does not silently publish while UI shows OFF.
        if (originEngine && (typeof originEngine.__rawCloseCamera === "function" || typeof originEngine.closeCamera === "function")) {
          const canStop = originEngine !== state.engine || state.cameraOwnerOpId === 0 || state.cameraOwnerOpId === opId;
          if (canStop) {
            void withTimeout(
              invokeRealEngineCloseCamera(originEngine),
              CAMERA_CLOSE_TIMEOUT_MS,
              `late closeCamera timeout after ${CAMERA_CLOSE_TIMEOUT_MS}ms`
            ).then(
              () => {
                diagLog("camera_open_late_resolved_closed", { domId, opId });
              },
              (closeErr) => {
                const closeErrText = trimDiagText(closeErr?.message || closeErr);
                diagLog("camera_open_late_resolved_close_failed", { domId, opId, error: closeErrText });
                if (originEngine === state.engine) {
                  markCameraPipelineTainted("camera_late_close_failed", closeErrText);
                }
              }
            );
          }
        }
      }
    },
    (lateError) => {
      if (state.cameraOpenOpId === opId) {
        state.cameraOpenInFlight = false;
      }
      if (settled) {
        diagLog("camera_open_late_rejected", captureRuntimeSnapshot({
          domId,
          opId,
          error: trimDiagText(lateError?.message || lateError)
        }));
      }
    }
  );
  try {
    return await Promise.race([
      openPromise,
      new Promise((_, reject) => {
        timeoutId = window.setTimeout(() => {
          const timeoutError = new Error(`openCamera timeout after ${timeoutMs}ms`);
          timeoutError.code = "CAMERA_OPEN_TIMEOUT";
          timeoutError.isCameraTimeout = true;
          reject(timeoutError);
        }, timeoutMs);
      })
    ]);
  } finally {
    settled = true;
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }
}
function resolveCameraUnavailableNotice(permissionResult = null, fallbackNotice = "") {
  if (permissionResult && permissionResult.cameraStatus === "unsupported-client" && safeString(permissionResult.message)) {
    return safeString(permissionResult.message);
  }
  if (permissionResult && permissionResult.cameraRequested && permissionResult.cameraGranted !== true && safeString(permissionResult.message)) {
    return safeString(permissionResult.message);
  }
  return safeString(fallbackNotice) || "\u672A\u83B7\u5F97\u6444\u50CF\u5934\u6743\u9650\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD";
}
function shouldAttemptLocalCamera() {
  return state.activeMediaType === CALL_MEDIA.video && state.preferredVideoEnabled && !state.cameraPermissionDenied && !state.cameraUnsupportedClient && !state.cameraPipelineTainted;
}
function shouldAttemptLocalMicrophone() {
  return state.preferredAudioEnabled;
}
async function ensureLocalMediaActive({
  withCamera,
  withMicrophone,
  reason,
  allowCameraFailure = false,
  noticeOnCameraFailure = "",
  permissionResult: initialPermissionResult = null,
  expectedSessionKey = "",
  expectedSessionGeneration = 0
}) {
  const needsCamera = Boolean(withCamera && !state.videoEnabled);
  const needsMicrophone = Boolean(withMicrophone && !state.audioEnabled);
  const expectedCameraIntentGeneration = state.cameraIntentGeneration;
  const skipCameraBecauseTainted = Boolean(needsCamera && state.cameraPipelineTainted);
  const skipCameraBecauseUnsupported = Boolean(needsCamera && state.cameraUnsupportedClient);
  diagLog(
    "ensure_local_media_active_start",
    captureRuntimeSnapshot({
      reason,
      withCamera: withCamera === true,
      withMicrophone: withMicrophone === true,
      allowCameraFailure,
      expectedSessionKey,
      expectedSessionGeneration,
      needsCamera,
      needsMicrophone,
      cameraPipelineTainted: state.cameraPipelineTainted,
      cameraUnsupportedClient: state.cameraUnsupportedClient
    })
  );
  const requestCameraPermission = needsCamera && !skipCameraBecauseTainted && !skipCameraBecauseUnsupported;
  let permissionResult = initialPermissionResult;
  const isCameraRequestSuperseded = () => needsCamera && (
    state.cameraIntentGeneration !== expectedCameraIntentGeneration ||
    state.videoEnabled ||
    (reason !== "toggle_camera" && reason !== "incoming_camera_preview" && state.preferredVideoEnabled !== true)
  );
  if (!permissionResult && (requestCameraPermission || needsMicrophone)) {
    try {
      permissionResult = await requestHostMediaPermissions({
        camera: requestCameraPermission,
        microphone: needsMicrophone,
        reason
      });
    } catch (permError) {
      if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration) || (needsCamera && !needsMicrophone && isCameraRequestSuperseded())) {
        return {
          microphoneGranted: !needsMicrophone,
          cameraGranted: state.videoEnabled,
          degradedToAudio: false,
          cameraFailed: false,
          cameraTimedOut: false,
          aborted: true
        };
      }
      if (needsCamera && !needsMicrophone && allowCameraFailure) {
        const permErrText = trimDiagText(permError?.message || permError);
        diagLog("ensure_local_media_active_camera_permission_error", captureRuntimeSnapshot({
          reason,
          error: permErrText
        }));
        state.videoEnabled = false;
        state.preferredVideoEnabled = false;
        state.cameraPermissionDenied = true;
        setSessionNotice(
          permErrText.includes("timeout")
            ? "\u6444\u50CF\u5934\u6743\u9650\u786E\u8BA4\u8D85\u65F6\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD"
            : resolveCameraUnavailableNotice(null, noticeOnCameraFailure)
        );
        render();
        return {
          microphoneGranted: true,
          cameraGranted: false,
          degradedToAudio: true,
          cameraFailed: true,
          cameraTimedOut: permErrText.includes("timeout"),
          aborted: false
        };
      }
      throw permError;
    }
  }
  if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    diagLog(
      "ensure_local_media_active_aborted_stale_after_permissions",
      buildExpectedSessionSnapshot(reason, expectedSessionKey, expectedSessionGeneration)
    );
    return {
      microphoneGranted: !needsMicrophone || permissionResult?.microphoneGranted !== false,
      cameraGranted: false,
      degradedToAudio: needsCamera,
      cameraFailed: false,
      cameraTimedOut: false,
      aborted: true
    };
  }
  const cameraIntentSuperseded = isCameraRequestSuperseded();
  if (cameraIntentSuperseded && !needsMicrophone) {
    diagLog(
      "ensure_local_media_active_aborted_camera_intent_superseded",
      captureRuntimeSnapshot({
        reason,
        expectedCameraIntentGeneration,
        currentCameraIntentGeneration: state.cameraIntentGeneration,
        videoEnabled: state.videoEnabled,
        preferredVideoEnabled: state.preferredVideoEnabled
      })
    );
    return {
      microphoneGranted: true,
      cameraGranted: state.videoEnabled,
      degradedToAudio: false,
      cameraFailed: false,
      cameraTimedOut: false,
      aborted: true
    };
  }
  if (permissionResult) {
    applyPermissionSnapshot(permissionResult);
    diagLog(
      "ensure_local_media_active_permissions",
      captureRuntimeSnapshot({
        reason,
        needsCamera,
        needsMicrophone,
        cameraRequested: permissionResult.cameraRequested === true,
        microphoneRequested: permissionResult.microphoneRequested === true,
        cameraGranted: permissionResult.cameraGranted !== false,
        microphoneGranted: permissionResult.microphoneGranted !== false,
        cameraStatus: safeString(permissionResult.cameraStatus),
        microphoneStatus: safeString(permissionResult.microphoneStatus),
        granted: permissionResult.granted === true
      })
    );
  }
  const microphoneGranted = !needsMicrophone || permissionResult?.microphoneGranted !== false;
  let cameraGranted = !needsCamera || (!cameraIntentSuperseded && !skipCameraBecauseTainted && !skipCameraBecauseUnsupported && !state.cameraUnsupportedClient && permissionResult?.cameraGranted !== false);
  let cameraFailed = skipCameraBecauseTainted;
  let cameraTimedOut = skipCameraBecauseTainted;
  if (!microphoneGranted) {
    throw new Error(getPermissionErrorMessage(permissionResult, "\u7F3A\u5C11\u9EA6\u514B\u98CE\u6743\u9650"));
  }
  if (skipCameraBecauseTainted && !allowCameraFailure) {
    throw new Error("\u6444\u50CF\u5934\u901A\u9053\u5F02\u5E38\uFF0C\u8BF7\u7ED3\u675F\u901A\u8BDD\u540E\u91CD\u8BD5");
  }
  if (needsCamera && !cameraGranted && !allowCameraFailure) {
    throw new Error(getPermissionErrorMessage(permissionResult, "\u7F3A\u5C11\u6444\u50CF\u5934\u6743\u9650"));
  }
  if (!state.engine) {
    diagLog(
      "ensure_local_media_active_skip_no_engine",
      captureRuntimeSnapshot({
        reason,
        needsCamera,
        needsMicrophone
      })
    );
    render();
    return {
      microphoneGranted,
      cameraGranted,
      degradedToAudio: needsCamera && !cameraGranted,
      cameraFailed,
      cameraTimedOut,
      aborted: false
    };
  }
  if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    diagLog(
      "ensure_local_media_active_aborted_stale_session",
      buildExpectedSessionSnapshot(reason, expectedSessionKey, expectedSessionGeneration)
    );
    return {
      microphoneGranted,
      cameraGranted,
      degradedToAudio: needsCamera && !cameraGranted,
      cameraFailed,
      cameraTimedOut,
      aborted: true
    };
  }
  if (needsMicrophone) {
    diagLog(
      "ensure_local_media_active_open_microphone_start",
      captureRuntimeSnapshot({
        reason
      })
    );
    try {
      await state.engine.openMicrophone();
      if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
        try {
          await state.engine.closeMicrophone();
        } catch (_) {
        }
        state.audioEnabled = false;
        diagLog(
          "ensure_local_media_active_aborted_after_open_microphone",
          buildExpectedSessionSnapshot(reason, expectedSessionKey, expectedSessionGeneration)
        );
        return {
          microphoneGranted,
          cameraGranted,
          degradedToAudio: needsCamera && !cameraGranted,
          cameraFailed,
          cameraTimedOut,
          aborted: true
        };
      }
      state.audioEnabled = true;
      render();
      diagLog(
        "ensure_local_media_active_open_microphone_success",
        captureRuntimeSnapshot({
          reason
        })
      );
    } catch (error) {
      diagLog(
        "ensure_local_media_active_open_microphone_failed",
        captureRuntimeSnapshot({
          reason,
          error: trimDiagText(error?.message || error)
        })
      );
      throw error;
    }
  }
  if (needsCamera && !cameraIntentSuperseded && cameraGranted && !state.cameraPipelineTainted && !state.cameraUnsupportedClient) {
    const originEngine = state.engine;
    const opId = ++state.cameraOpenOpId;
    state.cameraOwnerOpId = opId;
    state.videoEnabled = true;
    render();
    diagLog(
      "ensure_local_media_active_open_camera_start",
      captureRuntimeSnapshot({
        reason,
        opId
      })
    );
    try {
      await openCameraWithTimeout(LOCAL_VIDEO_ID, { opId });
      const isStale = originEngine !== state.engine || opId !== state.cameraOpenOpId || state.cameraIntentGeneration !== expectedCameraIntentGeneration || isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration);
      if (isStale) {
        // Close ONLY if no newer op owns the camera on originEngine; never close a newer session's camera!
        if (originEngine && (originEngine !== state.engine || state.cameraOwnerOpId === 0 || state.cameraOwnerOpId === opId)) {
          await closeLocalCameraSafely({
            reason: "stale_open_camera_cleanup",
            expectedEngine: originEngine,
            expectedOpId: opId,
            allowWhenTainted: true
          });
        }
        diagLog(
          "ensure_local_media_active_aborted_after_open_camera",
          buildExpectedSessionSnapshot(reason, expectedSessionKey, expectedSessionGeneration)
        );
        return {
          microphoneGranted,
          cameraGranted,
          degradedToAudio: needsCamera && !cameraGranted,
          cameraFailed,
          cameraTimedOut,
          aborted: true
        };
      }
      clearSessionNotice();
      emitStateSnapshot("camera_open_success", { force: true });
      diagLog(
        "ensure_local_media_active_open_camera_success",
        captureRuntimeSnapshot({
          reason,
          opId
        })
      );
    } catch (error) {
      const isTimeout = error?.isCameraTimeout === true || error?.code === "CAMERA_OPEN_TIMEOUT";
      const isStale = originEngine !== state.engine || opId !== state.cameraOpenOpId || state.cameraIntentGeneration !== expectedCameraIntentGeneration || isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration);
      if (isStale) {
        if (isTimeout && originEngine === state.engine) {
          const anotherOpOwnsCamera = state.videoEnabled && state.cameraOwnerOpId > 0 && state.cameraOwnerOpId !== opId;
          markCameraPipelineTainted(
            anotherOpOwnsCamera ? "stale_camera_open_timeout" : "camera_open_timeout",
            error?.message || error,
            { preserveActiveVideo: anotherOpOwnsCamera }
          );
        }
        diagLog(
          isTimeout ? "ensure_local_media_active_stale_open_camera_timeout" : "ensure_local_media_active_stale_open_camera_failed",
          buildExpectedSessionSnapshot(reason, expectedSessionKey, expectedSessionGeneration)
        );
        return {
          microphoneGranted,
          cameraGranted: false,
          degradedToAudio: true,
          cameraFailed: true,
          cameraTimedOut: isTimeout,
          aborted: true
        };
      }
      if (isTimeout && originEngine === state.engine) {
        markCameraPipelineTainted("camera_open_timeout", error?.message || error);
      }
      state.videoEnabled = false;
      state.preferredVideoEnabled = false;
      if (state.cameraOwnerOpId === opId) {
        state.cameraOwnerOpId = 0;
      }
      cameraGranted = false;
      cameraFailed = true;
      cameraTimedOut = isTimeout;
      emitStateSnapshot(isTimeout ? "camera_open_timeout" : "camera_open_failed", { force: true });
      diagLog(
        isTimeout ? "ensure_local_media_active_open_camera_timeout" : "ensure_local_media_active_open_camera_failed",
        captureRuntimeSnapshot({
          reason,
          opId,
          isTimeout,
          allowCameraFailure,
          error: trimDiagText(error?.message || error)
        })
      );
      if (allowCameraFailure) {
        setSessionNotice(
          isTimeout
            ? "\u6444\u50CF\u5934\u542F\u52A8\u8D85\u65F6\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD"
            : "\u6444\u50CF\u5934\u6253\u5F00\u5931\u8D25\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD"
        );
        render();
        return {
          microphoneGranted,
          cameraGranted: false,
          degradedToAudio: true,
          cameraFailed: true,
          cameraTimedOut: isTimeout,
          aborted: false
        };
      }
      render();
      throw error;
    }
  }
  if (needsCamera && !cameraGranted) {
    state.videoEnabled = false;
    state.preferredVideoEnabled = false;
    if (skipCameraBecauseTainted) {
      setSessionNotice("\u6444\u50CF\u5934\u901A\u9053\u5F02\u5E38\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD");
    } else if (skipCameraBecauseUnsupported || state.cameraUnsupportedClient) {
      setSessionNotice(state.cameraUnsupportedReason || resolveCameraUnavailableNotice(permissionResult, noticeOnCameraFailure));
    } else {
      setSessionNotice(resolveCameraUnavailableNotice(permissionResult, noticeOnCameraFailure));
    }
  }
  render();
  diagLog(
    "ensure_local_media_active_done",
    captureRuntimeSnapshot({
      reason,
      degradedToAudio: needsCamera && !cameraGranted,
      cameraFailed,
      cameraTimedOut
    })
  );
  return {
    microphoneGranted,
    cameraGranted,
    degradedToAudio: needsCamera && !cameraGranted,
    cameraFailed,
    cameraTimedOut,
    aborted: false
  };
}
async function prepareIncomingVideoPreview(expectedSessionKey = "", expectedSessionGeneration = 0) {
  if (!state.engine || state.phase !== CALL_PHASE.incoming || state.activeMediaType !== CALL_MEDIA.video || state.preferredVideoEnabled !== true || state.cameraPipelineTainted) {
    return;
  }
  try {
    const mediaResult = await ensureLocalMediaActive({
      withCamera: true,
      withMicrophone: false,
      reason: "incoming_auto_camera_preview",
      allowCameraFailure: true,
      noticeOnCameraFailure: "\u672A\u83B7\u5F97\u6444\u50CF\u5934\u6743\u9650\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762",
      expectedSessionKey,
      expectedSessionGeneration
    });
    if (mediaResult.aborted) {
      return;
    }
    state.preferredVideoEnabled = mediaResult.cameraGranted === true && mediaResult.cameraFailed !== true;
    render();
  } catch (error) {
    console.warn("[DesktopCall] incoming video preview failed", error);
    if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
      return;
    }
    state.preferredVideoEnabled = false;
    setSessionNotice("\u6444\u50CF\u5934\u6253\u5F00\u5931\u8D25\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762");
    render();
  }
}
async function toggleMicrophone() {
  if (!state.engine || state.phase === CALL_PHASE.idle) {
    return;
  }
  diagLog(
    "toggle_microphone_start",
    captureRuntimeSnapshot({
      reason: "toggle_microphone"
    })
  );
  if (state.phase === CALL_PHASE.incoming) {
    state.preferredAudioEnabled = !state.preferredAudioEnabled;
    render();
    diagLog(
      "toggle_microphone_done",
      captureRuntimeSnapshot({
        reason: "toggle_microphone",
        incomingOnly: true
      })
    );
    return;
  }
  if (state.audioEnabled) {
    await state.engine.closeMicrophone();
    state.audioEnabled = false;
    state.preferredAudioEnabled = false;
  } else {
    await ensureLocalMediaActive({
      withCamera: false,
      withMicrophone: true,
      reason: "toggle_microphone"
    });
    state.preferredAudioEnabled = true;
  }
  render();
  diagLog(
    "toggle_microphone_done",
    captureRuntimeSnapshot({
      reason: "toggle_microphone"
    })
  );
}
async function toggleCamera() {
  if (!state.engine || state.activeMediaType !== CALL_MEDIA.video) {
    return;
  }
  diagLog(
    "toggle_camera_start",
    captureRuntimeSnapshot({
      reason: "toggle_camera"
    })
  );
  if (state.phase === CALL_PHASE.incoming) {
    if (state.videoEnabled) {
      state.cameraIntentGeneration += 1;
      state.preferredVideoEnabled = false;
      const closeResult = await closeLocalCameraSafely({ reason: "toggle_camera_incoming", allowWhenTainted: true });
      if (closeResult.closed) {
        state.videoEnabled = false;
        state.preferredVideoEnabled = false;
        clearSessionNotice();
      } else if (closeResult.tainted) {
        state.videoEnabled = false;
        state.preferredVideoEnabled = false;
        setSessionNotice("\u6444\u50CF\u5934\u5173\u95ED\u8D85\u65F6\uFF0C\u901A\u8BDD\u7ED3\u675F\u540E\u5C06\u81EA\u52A8\u6062\u590D");
      } else {
        state.preferredVideoEnabled = true;
        setSessionNotice("\u6444\u50CF\u5934\u5173\u95ED\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5");
      }
      render();
      diagLog(
        "toggle_camera_done",
        captureRuntimeSnapshot({
          reason: "toggle_camera",
          incomingOnly: true,
          closed: closeResult.closed,
          tainted: closeResult.tainted
        })
      );
      return;
    }
    state.cameraIntentGeneration += 1;
    state.preferredVideoEnabled = true;
    const mediaResult2 = await ensureLocalMediaActive({
      withCamera: true,
      withMicrophone: false,
      reason: "incoming_camera_preview",
      allowCameraFailure: true,
      noticeOnCameraFailure: "\u672A\u83B7\u5F97\u6444\u50CF\u5934\u6743\u9650\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762",
      expectedSessionKey: resolveCallSessionKey(),
      expectedSessionGeneration: state.sessionGeneration
    });
    if (!mediaResult2.aborted) {
      state.preferredVideoEnabled = mediaResult2.cameraGranted === true && mediaResult2.cameraFailed !== true;
    }
    diagLog(
      "toggle_camera_done",
      captureRuntimeSnapshot({
        reason: "toggle_camera",
        incomingOnly: true,
        cameraGranted: mediaResult2.cameraGranted === true
      })
    );
    return;
  }
  if (state.phase !== CALL_PHASE.outgoing && state.phase !== CALL_PHASE.connected) {
    return;
  }
  if (state.videoEnabled) {
    state.cameraIntentGeneration += 1;
    state.preferredVideoEnabled = false;
    const closeResult = await closeLocalCameraSafely({ reason: "toggle_camera", allowWhenTainted: true });
    if (closeResult.closed) {
      state.videoEnabled = false;
      state.preferredVideoEnabled = false;
      clearSessionNotice();
    } else if (closeResult.tainted) {
      state.videoEnabled = false;
      state.preferredVideoEnabled = false;
      setSessionNotice("\u6444\u50CF\u5934\u5173\u95ED\u8D85\u65F6\uFF0C\u901A\u8BDD\u7ED3\u675F\u540E\u5C06\u81EA\u52A8\u6062\u590D");
    } else {
      state.preferredVideoEnabled = true;
      setSessionNotice("\u6444\u50CF\u5934\u5173\u95ED\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5");
    }
    render();
    return;
  }
  state.cameraIntentGeneration += 1;
  state.preferredVideoEnabled = true;
  const mediaResult = await ensureLocalMediaActive({
    withCamera: true,
    withMicrophone: false,
    reason: "toggle_camera",
    allowCameraFailure: true,
    noticeOnCameraFailure: "\u672A\u83B7\u5F97\u6444\u50CF\u5934\u6743\u9650\uFF0C\u65E0\u6CD5\u5F00\u542F\u672C\u5730\u89C6\u9891",
    expectedSessionKey: resolveCallSessionKey(),
    expectedSessionGeneration: state.sessionGeneration
  });
  if (!mediaResult.aborted) {
    state.preferredVideoEnabled = mediaResult.cameraGranted === true && mediaResult.cameraFailed !== true;
  }
  diagLog(
    "toggle_camera_done",
    captureRuntimeSnapshot({
      reason: "toggle_camera",
      cameraGranted: mediaResult.cameraGranted === true
    })
  );
}
async function toggleSpeaker() {
  state.speakerEnabled = !state.speakerEnabled;
  if (!state.speakerEnabled) {
    clearAutoplayResumeHint("speaker_disabled");
  }
  syncSpeakerOutputState();
  await syncSpeakerOutputStateToEngine();
  render();
}
  return {
    syncSpeakerOutputState,
    getTRTCCloudInstance,
    syncSpeakerOutputStateToEngine,
    configureTRTCAutoplayHandling,
    applyDeviceInventory,
    refreshDeviceInventory,
    isCurrentUser,
    refreshDeviceInventoryForType,
    switchDevice,
    attachRemoteView,
    stopRemoteView,
    closeTerminalCameraWithFallback,
    cleanupActiveMedia,
    applyPermissionSnapshot,
    getPermissionErrorMessage,
    markCameraPipelineTainted,
    invokeRealEngineCloseCamera,
    closeLocalCameraSafely,
    openCameraWithTimeout,
    resolveCameraUnavailableNotice,
    shouldAttemptLocalCamera,
    shouldAttemptLocalMicrophone,
    ensureLocalMediaActive,
    prepareIncomingVideoPreview,
    toggleMicrophone,
    toggleCamera,
    toggleSpeaker
  };
}
