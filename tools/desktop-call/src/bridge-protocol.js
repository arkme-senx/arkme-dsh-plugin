import { imBridgePayload } from "./im-bridge.js";

export function createVoiceVolumeDiagThrottler({ minIntervalMs = 1000, now = () => Date.now() } = {}) {
  let lastEmitAt = -Infinity;
  let lastWasSilent = null;
  return {
    shouldEmit(selfVolume, remoteEntries) {
      const hasRemoteActivity = Array.isArray(remoteEntries) && remoteEntries.some((item) => Number(item?.volume) > 0);
      const isSilent = Number(selfVolume) <= 0 && !hasRemoteActivity;
      if (isSilent && lastWasSilent === true) {
        return false;
      }
      const current = now();
      if (isSilent === lastWasSilent && current - lastEmitAt < minIntervalMs) {
        return false;
      }
      lastEmitAt = current;
      lastWasSilent = isSilent;
      return true;
    },
    reset() {
      lastEmitAt = -Infinity;
      lastWasSilent = null;
    }
  };
}

export const LOCAL_VIDEO_ID = "desktop-call-local-video";
export const REMOTE_VIDEO_ID = "desktop-call-remote-video";
export const CALL_MEDIA = {
  audio: "audio",
  video: "video"
};
export const CALL_PHASE = {
  idle: "idle",
  incoming: "incoming",
  outgoing: "outgoing",
  connected: "connected",
  ending: "ending",
  error: "error"
};
export const IOS_OFFLINE_PUSH_TYPE_VOIP = 1;
export const state = {};
export function initCallState(nextState) {
  for (const key of Object.keys(state)) {
    delete state[key];
  }
  Object.assign(state, nextState);
}
export function safeString(value) {
  if (value === void 0 || value === null) {
    return "";
  }
  return String(value).trim();
}
export function safeNumber(value) {
  const normalized = Number(value);
  return Number.isFinite(normalized) ? normalized : 0;
}

export function createBridgeProtocol(deps) {
  const {
    pendingHostPermissionRequests,
    HOST_PERMISSION_REQUEST_TIMEOUT_MS,
    AUTOPLAY_RESUME_HINT_TEXT,
    TUICallType,
    getNextHostPermissionRequestId,
    render,
    getDisplayPeer,
    captureRuntimeSnapshot,
    resetRuntimeState
  } = deps;
  const import_call_engine_lite_js = { TUICallType };
function trimDiagText(value, maxLength = 240) {
  const text = safeString(value);
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength)}...`;
}
function summarizeDiagPayload(payload = {}) {
  if (!payload || typeof payload !== "object") {
    return {
      value: trimDiagText(payload),
      phase: state.phase,
      connectionRole: state.connectionRole
    };
  }
  const userData = parseUserData(payload.userData);
  return {
    keys: Object.keys(payload).sort(),
    roomId: resolveRoomId(payload),
    callId: safeString(payload.callId),
    mediaType: resolveMediaType(payload.callMediaType ?? payload.mediaType),
    rawMediaType: safeString(payload.callMediaType ?? payload.mediaType),
    userId: safeString(payload.userID ?? payload.userId),
    callerId: safeString(payload.callerId ?? payload.inviter ?? payload.sponsor),
    invitedUserIds: Array.isArray(payload.userIDList) ? payload.userIDList.map((item) => safeString(item)).filter(Boolean).slice(0, 5) : [],
    userDataKeys: userData && typeof userData === "object" ? Object.keys(userData).sort() : [],
    message: trimDiagText(payload.message ?? payload.errMsg),
    code: safeString(payload.code ?? payload.errorCode),
    phase: state.phase,
    connectionRole: state.connectionRole,
    activeRoomId: state.activeRoomId,
    activeCallId: state.activeCallId
  };
}
function diagLog(label, payload = {}) {
  try {
    console.log(`[DesktopCallDiag] ${label} ${safeJsonStringify(payload)}`);
    try {
      postToWebHostBridge({
        type: "diag",
        label,
        detail: payload
      });
    } catch (_) {
    }
  } catch (error) {
    console.log(
      `[DesktopCallDiag] ${label} ${safeJsonStringify({
        diagSerializeError: trimDiagText(error?.message || error)
      })}`
    );
  }
}
function isWindowsFlutterWebViewHost() {
  return Boolean(window.chrome?.webview?.postMessage);
}
function parseUserData(raw) {
  if (!raw) {
    return {};
  }
  if (typeof raw === "object") {
    return raw;
  }
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    return {};
  }
}
function withTimeout(promise, timeoutMs, timeoutMessage) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timeoutId);
        resolve(value);
      },
      (error) => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timeoutId);
        reject(error);
      }
    );
  });
}
function parseHostEnvelope(raw) {
  if (!raw) {
    return null;
  }
  if (typeof raw === "object") {
    return raw;
  }
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    return null;
  }
}
function safeJsonStringify(value) {
  try {
    return JSON.stringify(value);
  } catch (_) {
    return "{}";
  }
}
function resolveWebHostCallRequestId() {
  try {
    const parsed = JSON.parse(String(window.name || "{}"));
    return safeString(parsed?.callRequestId);
  } catch (_) {
    return "";
  }
}
function postToWebHostBridge(message) {
  if (!window.parent || window.parent === window) {
    return false;
  }
  const callRequestId = resolveWebHostCallRequestId();
  if (!callRequestId) {
    return false;
  }
  const payload = typeof message === "string" ? message : safeJsonStringify(message);
  window.parent.postMessage({
    channel: "jotmo-desktop-call",
    callRequestId,
    message: payload
  }, window.location.origin);
  return true;
}
function escapeHtml(value) {
  return safeString(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1e3));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
function resolveMediaType(value) {
  const raw = safeString(value).toLowerCase();
  if (raw === "2" || raw === "video" || raw === "videocall" || raw === "video_call") {
    return CALL_MEDIA.video;
  }
  return CALL_MEDIA.audio;
}
function toCallType(mediaType) {
  return mediaType === CALL_MEDIA.video ? import_call_engine_lite_js.TUICallType.VIDEO_CALL : import_call_engine_lite_js.TUICallType.AUDIO_CALL;
}
function buildOfflinePushInfo(payload = {}, mediaType = CALL_MEDIA.audio) {
  const rawInfo = payload.offlinePushInfo && typeof payload.offlinePushInfo === "object" ? payload.offlinePushInfo : {};
  const callTypeText = mediaType === CALL_MEDIA.video ? "\u89C6\u9891\u901A\u8BDD" : "\u8BED\u97F3\u901A\u8BDD";
  const title = safeString(rawInfo.title) || safeString(payload.callerName) || callTypeText;
  const description = safeString(rawInfo.description ?? rawInfo.desc) || `\u9080\u8BF7\u4F60\u8FDB\u884C${callTypeText}`;
  const extension = safeString(rawInfo.extension ?? rawInfo.ext) || safeString(payload.userData);
  const rawIOSPushType = Number(rawInfo.iOSPushType);
  return {
    isDisablePush: rawInfo.isDisablePush === true,
    title,
    description,
    extension,
    ignoreIOSBadge: rawInfo.ignoreIOSBadge !== false,
    iOSPushType: Number.isFinite(rawIOSPushType) ? rawIOSPushType : IOS_OFFLINE_PUSH_TYPE_VOIP
  };
}
function resolveRoomId(payload = {}) {
  return safeString(payload.strRoomID) || safeString(payload.strRoomId) || safeString(payload.roomId) || safeString(payload.roomID);
}
function resolveCallSessionKey(payload = {}) {
  return safeString(payload.callId) || resolveRoomId(payload) || state.activeCallId || state.activeRoomId || state.connectionRole || "call-session";
}
function isExpectedSessionStale(expectedSessionKey = "", expectedSessionGeneration = 0) {
  if (expectedSessionGeneration > 0 && state.sessionGeneration !== expectedSessionGeneration) {
    return true;
  }
  if (!expectedSessionKey && expectedSessionGeneration <= 0) {
    return false;
  }
  if (!getFlutterHasActiveCall()) {
    return true;
  }
  if (!expectedSessionKey) {
    return false;
  }
  if (expectedSessionKey === state.activeCallId || expectedSessionKey === state.activeRoomId) {
    return false;
  }
  const currentSessionKey = resolveCallSessionKey();
  return Boolean(currentSessionKey && currentSessionKey !== expectedSessionKey);
}
function buildExpectedSessionSnapshot(reason, expectedSessionKey = "", expectedSessionGeneration = 0) {
  return captureRuntimeSnapshot({
    reason,
    expectedSessionKey,
    expectedSessionGeneration,
    sessionGeneration: state.sessionGeneration,
    currentSessionKey: resolveCallSessionKey(),
    flutterHasActiveCall: getFlutterHasActiveCall()
  });
}
function resolveFlutterBridge() {
  if (window.chrome?.webview?.postMessage) {
    return {
      postMessage(message) {
        window.chrome.webview.postMessage(message);
      }
    };
  }
  if (typeof JotmoDesktopCallBridge !== "undefined" && JotmoDesktopCallBridge && typeof JotmoDesktopCallBridge.postMessage === "function") {
    return JotmoDesktopCallBridge;
  }
  if (window.JotmoDesktopCallBridge?.postMessage) {
    return window.JotmoDesktopCallBridge;
  }
  if (window.webkit?.messageHandlers?.JotmoDesktopCallBridge?.postMessage) {
    return {
      postMessage(message) {
        window.webkit.messageHandlers.JotmoDesktopCallBridge.postMessage(message);
      }
    };
  }
  return null;
}
function postToFlutter(type, extra = {}) {
  const peer = getFlutterPeer();
  const statePayload = buildFlutterStatePayload(extra);
  const payload = safeJsonStringify({
    type,
    ...imBridgePayload(type, extra),
    roomId: statePayload.roomId,
    callId: statePayload.callId,
    mediaType: statePayload.mediaType,
    statusText: statePayload.statusText,
    phase: statePayload.phase,
    hasActiveCall: statePayload.hasActiveCall,
    audioEnabled: statePayload.audioEnabled,
    videoEnabled: statePayload.videoEnabled,
    speakerEnabled: statePayload.speakerEnabled,
    elapsedLabel: statePayload.elapsedLabel,
    caller: {
      name: safeString(extra.callerName ?? state.caller.name),
      avatar: safeString(extra.callerAvatar ?? state.caller.avatar)
    },
    peer: {
      name: safeString(extra.peerName ?? peer.name),
      avatar: safeString(extra.peerAvatar ?? peer.avatar)
    },
    userData: extra.userData && typeof extra.userData === "object" ? extra.userData : state.lastUserData,
    reason: safeString(extra.reason),
    message: safeString(extra.message)
  });
  const bridge = resolveFlutterBridge();
  const postedToWebHost = postToWebHostBridge(payload);
  diagLog("post_to_flutter", {
    type,
    hasBridge: Boolean(bridge),
    postedToWebHost,
    roomId: statePayload.roomId,
    callId: statePayload.callId,
    mediaType: statePayload.mediaType,
    reason: safeString(extra.reason),
    message: trimDiagText(extra.message),
    phase: state.phase,
    connectionRole: state.connectionRole
  });
  if (!bridge) {
    if (postedToWebHost) {
      return true;
    }
    console.warn("[DesktopCall] flutter bridge unavailable", payload);
    return false;
  }
  bridge.postMessage(payload);
  return true;
}
function postLocalTerminalToWebHost(type, message) {
  const peer = getFlutterPeer();
  const payload = safeJsonStringify({
    type,
    roomId: state.activeRoomId,
    callId: state.activeCallId,
    mediaType: state.activeMediaType,
    statusText: safeString(message),
    phase: CALL_PHASE.ending,
    hasActiveCall: false,
    audioEnabled: state.audioEnabled,
    videoEnabled: state.videoEnabled,
    speakerEnabled: state.speakerEnabled,
    elapsedLabel: state.elapsedLabel,
    caller: {
      name: state.caller.name,
      avatar: state.caller.avatar
    },
    peer: {
      name: peer.name,
      avatar: peer.avatar
    },
    userData: state.lastUserData,
    reason: "local_hangup_hint",
    message: safeString(message)
  });
  const posted = postToWebHostBridge(payload);
  if (!posted && window.arkmeCallTransport) window.arkmeCallTransport.emit(payload);
  diagLog("local_terminal_web_host_hint", {
    type,
    posted,
    roomId: state.activeRoomId,
    callId: state.activeCallId,
    mediaType: state.activeMediaType,
    phase: state.phase
  });
  return posted;
}
function setStatusText(text) {
  state.lastStatusText = safeString(text);
}
function setSessionNotice(text) {
  state.sessionNotice = safeString(text);
}
function clearSessionNotice() {
  state.sessionNotice = "";
}
function setAutoplayResumeHint(text = AUTOPLAY_RESUME_HINT_TEXT) {
  const nextText = safeString(text) || AUTOPLAY_RESUME_HINT_TEXT;
  if (state.autoplayResumeHint === nextText) {
    return;
  }
  state.autoplayResumeHint = nextText;
  diagLog("autoplay_resume_hint_set", {
    message: nextText,
    phase: state.phase,
    connectionRole: state.connectionRole
  });
  render();
}
function clearAutoplayResumeHint(reason = "") {
  if (!state.autoplayResumeHint) {
    return;
  }
  diagLog("autoplay_resume_hint_cleared", {
    reason: safeString(reason),
    phase: state.phase,
    connectionRole: state.connectionRole
  });
  state.autoplayResumeHint = "";
  render();
}
function getFlutterPeer() {
  if (safeString(state.peer.name) || safeString(state.peer.avatar)) {
    return state.peer;
  }
  if (safeString(state.caller.name) || safeString(state.caller.avatar)) {
    return state.caller;
  }
  return {
    name: "",
    avatar: ""
  };
}
function getFlutterAudioEnabled() {
  if (state.phase === CALL_PHASE.incoming) {
    return state.preferredAudioEnabled;
  }
  return state.audioEnabled;
}
function getFlutterVideoEnabled() {
  if (state.activeMediaType !== CALL_MEDIA.video) {
    return false;
  }
  if (state.phase === CALL_PHASE.incoming) {
    return state.preferredVideoEnabled || state.videoEnabled;
  }
  return state.videoEnabled;
}
function getFlutterHasActiveCall() {
  return state.phase === CALL_PHASE.incoming || state.phase === CALL_PHASE.outgoing || state.phase === CALL_PHASE.connected;
}
function buildFlutterStatePayload(extra = {}) {
  const peer = getFlutterPeer();
  return {
    roomId: safeString(extra.roomId ?? state.activeRoomId),
    callId: safeString(extra.callId ?? state.activeCallId),
    mediaType: resolveMediaType(extra.mediaType ?? state.activeMediaType),
    statusText: safeString(extra.statusText ?? state.lastStatusText),
    phase: safeString(extra.phase ?? state.phase),
    hasActiveCall: extra.hasActiveCall ?? getFlutterHasActiveCall(),
    audioEnabled: extra.audioEnabled ?? getFlutterAudioEnabled(),
    videoEnabled: extra.videoEnabled ?? getFlutterVideoEnabled(),
    speakerEnabled: extra.speakerEnabled ?? state.speakerEnabled,
    elapsedLabel: safeString(extra.elapsedLabel ?? state.elapsedLabel),
    peerName: safeString(extra.peerName ?? peer.name),
    peerAvatar: safeString(extra.peerAvatar ?? peer.avatar)
  };
}
function emitStateSnapshot(reason = "render", { force = false } = {}) {
  const payload = buildFlutterStatePayload();
  const signature = safeJsonStringify(payload);
  if (!force && signature === state.lastFlutterStateSignature) {
    return;
  }
  state.lastFlutterStateSignature = signature;
  postToFlutter("state", {
    ...payload,
    reason
  });
}
function buildInitials(name) {
  const trimmed = safeString(name);
  if (!trimmed) {
    return "J";
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] || ""}${words[1][0] || ""}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}
function isMacFlutterWebViewHost() {
  return !window.chrome?.webview?.postMessage && Boolean(resolveFlutterBridge());
}
function buildHostPermissionRequestId() {
  return `host-media-${Date.now()}-${getNextHostPermissionRequestId()}`;
}
function normalizeHostPermissionResult(payload = {}) {
  return {
    requestId: safeString(payload.requestId),
    cameraRequested: payload.cameraRequested === true || payload.camera === true,
    microphoneRequested: payload.microphoneRequested === true || payload.microphone === true,
    cameraGranted: payload.cameraGranted === true,
    microphoneGranted: payload.microphoneGranted === true,
    cameraStatus: safeString(payload.cameraStatus),
    microphoneStatus: safeString(payload.microphoneStatus),
    granted: payload.granted === true,
    message: safeString(payload.message)
  };
}
function settleHostPermissionRequest(requestId, payload, isError = false) {
  const pending = pendingHostPermissionRequests.get(requestId);
  if (!pending) {
    diagLog("permission_request_settle_missing", {
      requestId,
      isError,
      payload: summarizeDiagPayload(payload)
    });
    return;
  }
  pendingHostPermissionRequests.delete(requestId);
  window.clearTimeout(pending.timeoutId);
  diagLog("permission_request_settle", {
    requestId,
    isError,
    payload: summarizeDiagPayload(payload)
  });
  if (isError) {
    pending.reject(payload);
    return;
  }
  pending.resolve(payload);
}
async function requestHostMediaPermissions({
  camera = false,
  microphone = false,
  reason = ""
} = {}) {
  if (!camera && !microphone || !isMacFlutterWebViewHost()) {
    return {
      requestId: "",
      cameraRequested: Boolean(camera),
      microphoneRequested: Boolean(microphone),
      cameraGranted: true,
      microphoneGranted: true,
      cameraStatus: "",
      microphoneStatus: "",
      granted: true,
      message: ""
    };
  }
  const bridge = resolveFlutterBridge();
  if (!bridge) {
    return {
      requestId: "",
      cameraRequested: Boolean(camera),
      microphoneRequested: Boolean(microphone),
      cameraGranted: true,
      microphoneGranted: true,
      cameraStatus: "",
      microphoneStatus: "",
      granted: true,
      message: ""
    };
  }
  const requestId = buildHostPermissionRequestId();
  diagLog("permission_request_start", {
    requestId,
    camera,
    microphone,
    reason,
    hasBridge: Boolean(bridge)
  });
  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      pendingHostPermissionRequests.delete(requestId);
      diagLog("permission_request_timeout", {
        requestId,
        camera,
        microphone,
        reason
      });
      reject(new Error(`host media permission timeout after ${HOST_PERMISSION_REQUEST_TIMEOUT_MS}ms`));
    }, HOST_PERMISSION_REQUEST_TIMEOUT_MS);
    pendingHostPermissionRequests.set(requestId, {
      resolve,
      reject,
      timeoutId
    });
    try {
      bridge.postMessage(
        safeJsonStringify({
          type: "media_permission_request",
          requestId,
          camera,
          microphone,
          reason
        })
      );
      diagLog("permission_request_sent", {
        requestId,
        camera,
        microphone,
        reason
      });
    } catch (error) {
      settleHostPermissionRequest(requestId, error, true);
    }
  });
}
function isPermissionError(error) {
  const message = safeString(error?.message || error).toLowerCase();
  return message.includes("permission") || message.includes("microphone") || message.includes("camera") || message.includes("authorized") || message.includes("notallowederror") || message.includes("\u6743\u9650") || message.includes("\u6388\u6743") || message.includes("\u9EA6\u514B\u98CE") || message.includes("\u6444\u50CF\u5934") || message.includes("\u76F8\u673A");
}
function normalizeErrorMessage(error, fallback) {
  const message = safeString(error?.message || error);
  return message || fallback;
}
function emitPermissionDenied(error, fallbackMessage) {
  const message = normalizeErrorMessage(error, fallbackMessage || "\u7F3A\u5C11\u9EA6\u514B\u98CE\u6216\u76F8\u673A\u6743\u9650");
  diagLog("emit_permission_denied", {
    message,
    phase: state.phase,
    connectionRole: state.connectionRole
  });
  setStatusText(message);
  state.autoplayResumeHint = "";
  state.phase = CALL_PHASE.error;
  render();
  postToFlutter("permission_denied", {
    mediaType: state.activeMediaType,
    message
  });
}
function emitFatalError(error, fallbackMessage, options = {}) {
  const renderErrorUi = options.renderErrorUi !== false;
  const preserveBootstrap = options.preserveBootstrap === true;
  const message = normalizeErrorMessage(error, fallbackMessage || "\u684C\u9762\u901A\u8BDD\u521D\u59CB\u5316\u5931\u8D25");
  diagLog("emit_fatal_error", {
    message,
    renderErrorUi,
    preserveBootstrap,
    phase: state.phase,
    connectionRole: state.connectionRole
  });
  setStatusText(message);
  state.autoplayResumeHint = "";
  state.phase = CALL_PHASE.error;
  if (renderErrorUi) {
    render();
  }
  postToFlutter("fatal_error", {
    mediaType: state.activeMediaType,
    message
  });
  if (!renderErrorUi) {
    resetRuntimeState({ preserveBootstrap });
  }
}
  return {
    trimDiagText,
    summarizeDiagPayload,
    diagLog,
    safeString,
    safeNumber,
    isWindowsFlutterWebViewHost,
    parseUserData,
    withTimeout,
    parseHostEnvelope,
    safeJsonStringify,
    resolveWebHostCallRequestId,
    postToWebHostBridge,
    escapeHtml,
    formatDuration,
    resolveMediaType,
    toCallType,
    buildOfflinePushInfo,
    resolveRoomId,
    resolveCallSessionKey,
    isExpectedSessionStale,
    buildExpectedSessionSnapshot,
    resolveFlutterBridge,
    postToFlutter,
    postLocalTerminalToWebHost,
    setStatusText,
    setSessionNotice,
    clearSessionNotice,
    setAutoplayResumeHint,
    clearAutoplayResumeHint,
    getFlutterPeer,
    getFlutterAudioEnabled,
    getFlutterVideoEnabled,
    getFlutterHasActiveCall,
    buildFlutterStatePayload,
    emitStateSnapshot,
    buildInitials,
    isMacFlutterWebViewHost,
    buildHostPermissionRequestId,
    normalizeHostPermissionResult,
    settleHostPermissionRequest,
    requestHostMediaPermissions,
    isPermissionError,
    normalizeErrorMessage,
    emitPermissionDenied,
    emitFatalError
  };
}
