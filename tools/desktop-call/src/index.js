// PARITY_SPEC: docs/feature-parity/desktop-video-call-resilience.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import TencentChat from "@tencentcloud/lite-chat/basic";
import { createIMBridge, imBridgePayload } from "./im-bridge.js";
import * as import_call_engine_lite_js from "@trtc/call-engine-lite-js";
import {
  LOCAL_VIDEO_ID,
  REMOTE_VIDEO_ID,
  CALL_MEDIA,
  CALL_PHASE,
  IOS_OFFLINE_PUSH_TYPE_VOIP,
  state,
  initCallState,
  safeString,
  safeNumber,
  createBridgeProtocol
} from "./bridge-protocol.js";
import { createDomView } from "./dom-view.js";
import { createMediaControls } from "./media-controls.js";
import { createTrtcSession } from "./trtc-session.js";

var root = document.getElementById("app");
var DEVICE_TYPE = {
  camera: "camera",
  microphone: "microphone",
  speaker: "speaker"
};
var SIZE_MODE = {
  regular: "regular",
  compact: "compact"
};
var HOST_PERMISSION_REQUEST_TIMEOUT_MS = 2e4;
var CAMERA_OPEN_TIMEOUT_MS = 4e3;
var CAMERA_CLOSE_TIMEOUT_MS = 1500;
var TERMINAL_CAMERA_CLOSE_TIMEOUT_MS = 500;
var TERMINAL_MEDIA_STEP_TIMEOUT_MS = 400;
var HANGUP_SIGNALING_WAIT_MS = 400;
var ENGINE_DESTROY_TIMEOUT_MS = 2500;
var TICK_INTERVAL_MS = 1e3;
var CALL_ENGINE_READY_TIMEOUT_MS = 15e3;
var CALLER_PROFILE_LOOKUP_TIMEOUT_MS = 1200;
var DEVICE_POPOVER_CLOSE_DELAY_MS = 160;
var DEVICE_POPOVER_EDGE_MARGIN_PX = 12;
var DEVICE_POPOVER_TRIGGER_GAP_PX = 16;
var DEVICE_POPOVER_BRIDGE_MIN_HEIGHT_PX = 18;
var DEVICE_POPOVER_BRIDGE_OVERLAP_PX = 10;
var COMPACT_LAYOUT_MAX_WIDTH_PX = 200;
var AUTOPLAY_RESUME_HINT_TEXT = "\u97F3\u9891\u64AD\u653E\u53D7\u9650\uFF0C\u70B9\u51FB\u7A97\u53E3\u6062\u590D\u58F0\u97F3";
var nextHostPermissionRequestId = 1;
var pendingHostPermissionRequests = /* @__PURE__ */ new Map();
var callerProfileCache = /* @__PURE__ */ new Map();
var devicePopoverCloseTimer = null;
var embeddedVideoPresentationObserver = null;
var guardedEmbeddedVideoElements = /* @__PURE__ */ new WeakSet();
initCallState({
  engine: null,
  engineListeners: [],
  trtcCloudListeners: [],
  initialized: false,
  bootstrapSignature: "",
  bootstrapPayload: null,
  imKickedEmitted: false,
  phase: CALL_PHASE.idle,
  connectionRole: "",
  activeRoomId: "",
  activeCallId: "",
  activeMediaType: CALL_MEDIA.audio,
  activeReason: "",
  activeMessage: "",
  lastUserData: {},
  caller: {
    id: "",
    name: "",
    avatar: ""
  },
  peer: {
    id: "",
    name: "",
    avatar: ""
  },
  remoteUserId: "",
  remoteVideoAttachedUserId: "",
  remoteVideoAvailable: false,
  remoteAudioAvailable: false,
  remoteVideoObserved: false,
  remoteAudioObserved: false,
  audioEnabled: false,
  videoEnabled: false,
  speakerEnabled: true,
  preferredAudioEnabled: true,
  preferredVideoEnabled: true,
  cameraPermissionDenied: false,
  microphonePermissionDenied: false,
  cameraPermissionGrantedOnce: false,
  cameraUnsupportedClient: false,
  cameraUnsupportedReason: "",
  cameraPipelineTainted: false,
  cameraTaintReason: "",
  cameraOpenInFlight: false,
  cameraCloseInFlight: false,
  cameraOpenOpId: 0,
  cameraOwnerOpId: 0,
  cameraIntentGeneration: 0,
  mediaCleanupInFlight: false,
  sessionGeneration: 0,
  sessionNotice: "",
  autoplayResumeHint: "",
  devices: {
    cameraList: [],
    microphoneList: [],
    speakerList: [],
    currentCamera: "",
    currentMicrophone: "",
    currentSpeaker: ""
  },
  activeDevicePopover: "",
  callStartedAt: 0,
  callConnectedAt: 0,
  elapsedLabel: "00:00",
  tickTimer: null,
  terminalBridgeKey: "",
  beginBridgeKey: "",
  lastStatusText: "\u6B63\u5728\u521D\u59CB\u5316\u684C\u9762\u901A\u8BDD...",
  lastFlutterStateSignature: "",
  networkHint: "",
  sizeMode: SIZE_MODE.regular,
  pendingLocalTerminalAction: ""
});
var refs = {};
let domView;
let media;
let session;
const bridge = createBridgeProtocol({
  pendingHostPermissionRequests,
  HOST_PERMISSION_REQUEST_TIMEOUT_MS,
  AUTOPLAY_RESUME_HINT_TEXT,
  TUICallType: import_call_engine_lite_js.TUICallType,
  getNextHostPermissionRequestId: () => nextHostPermissionRequestId++,
  render: () => domView?.render(),
  getDisplayPeer: () => domView ? domView.getDisplayPeer() : { name: "", avatar: "", id: "" },
  captureRuntimeSnapshot: (extra) => domView ? domView.captureRuntimeSnapshot(extra) : { ...extra },
  resetRuntimeState: (opts) => session?.resetRuntimeState(opts)
});
const {
  summarizeDiagPayload,
  trimDiagText,
  withTimeout,
  parseHostEnvelope,
  resolveMediaType,
  toCallType,
  resolveCallSessionKey,
  isExpectedSessionStale,
  buildExpectedSessionSnapshot,
  resolveFlutterBridge,
  setSessionNotice,
  clearSessionNotice,
  normalizeHostPermissionResult,
  requestHostMediaPermissions,
  emitPermissionDenied,
  emitFatalError,
  isPermissionError,
  settleHostPermissionRequest
} = bridge;
const render = () => domView.render();
const captureRuntimeSnapshot = (extra) => domView.captureRuntimeSnapshot(extra);
const installEmbeddedMediaPresentationGuard = () => domView.installEmbeddedMediaPresentationGuard();
const ensureTickTimer = () => domView.ensureTickTimer();
const mountShell = () => domView.mountShell();
const cleanupActiveMedia = (opts) => media.cleanupActiveMedia(opts);
const closeTerminalCameraWithFallback = (engine, reason, timeoutMs) => media.closeTerminalCameraWithFallback(engine, reason, timeoutMs);
const applyPermissionSnapshot = (result) => media.applyPermissionSnapshot(result);
const getPermissionErrorMessage = (result, fallback) => media.getPermissionErrorMessage(result, fallback);
const shouldAttemptLocalCamera = () => media.shouldAttemptLocalCamera();
const toggleMicrophone = () => media.toggleMicrophone();
const toggleCamera = () => media.toggleCamera();
const toggleSpeaker = () => media.toggleSpeaker();
const destroyEngine = (opts) => session.destroyEngine(opts);
const updatePeerFromOutgoingPayload = (payload) => session.updatePeerFromOutgoingPayload(payload);
const updateCallIdentity = (payload) => session.updateCallIdentity(payload);
const finalizeTerminalState = (type, payload, statusText) => session.finalizeTerminalState(type, payload, statusText);
const invokeEngineHangupSignaling = (engine, expectedHangupGen) => session.invokeEngineHangupSignaling(engine, expectedHangupGen);
const bootstrap = (payload) => session.bootstrap(payload);

domView = createDomView({
  root,
  state,
  refs,
  DEVICE_TYPE,
  SIZE_MODE,
  TICK_INTERVAL_MS,
  DEVICE_POPOVER_CLOSE_DELAY_MS,
  DEVICE_POPOVER_EDGE_MARGIN_PX,
  DEVICE_POPOVER_TRIGGER_GAP_PX,
  DEVICE_POPOVER_BRIDGE_MIN_HEIGHT_PX,
  DEVICE_POPOVER_BRIDGE_OVERLAP_PX,
  COMPACT_LAYOUT_MAX_WIDTH_PX,
  getDevicePopoverCloseTimer: () => devicePopoverCloseTimer,
  setDevicePopoverCloseTimer: (next) => { devicePopoverCloseTimer = next; },
  getEmbeddedVideoPresentationObserver: () => embeddedVideoPresentationObserver,
  setEmbeddedVideoPresentationObserver: (next) => { embeddedVideoPresentationObserver = next; },
  guardedEmbeddedVideoElements,
  bridge,
  media: () => media,
  actions: () => ({
    acceptIncomingCall,
    rejectIncomingCall,
    hangupCall,
    requestToggleFullscreen,
    requestToggleCompactMode,
    requestHideWindow
  })
});
media = createMediaControls({
  state,
  refs,
  DEVICE_TYPE,
  CAMERA_OPEN_TIMEOUT_MS,
  CAMERA_CLOSE_TIMEOUT_MS,
  TERMINAL_CAMERA_CLOSE_TIMEOUT_MS,
  TERMINAL_MEDIA_STEP_TIMEOUT_MS,
  bridge,
  domView: () => domView,
  session: () => session
});
session = createTrtcSession({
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
  domView: () => domView,
  media: () => media
});

async function rejectIncomingCall() {
  if (!state.engine) {
    return;
  }
  state.pendingLocalTerminalAction = "reject";
  try {
    await state.engine.reject();
  } catch (error) {
    state.pendingLocalTerminalAction = "";
    throw error;
  }
}
async function acceptIncomingCall() {
  if (!state.engine) {
    return;
  }
  const engine = state.engine;
  const expectedSessionKey = resolveCallSessionKey();
  const expectedSessionGeneration = state.sessionGeneration;
  const withCamera = state.activeMediaType === CALL_MEDIA.video && state.preferredVideoEnabled === true && !state.cameraPipelineTainted;
  const withMicrophone = state.preferredAudioEnabled === true;
  const micResult = await media.ensureLocalMediaActive({
    withCamera: false,
    withMicrophone,
    reason: "accept_call_mic",
    expectedSessionKey,
    expectedSessionGeneration
  });
  if (micResult.aborted || isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    if (withMicrophone && state.audioEnabled && state.engine === engine && state.sessionGeneration === expectedSessionGeneration) {
      await cleanupActiveMedia({ expectedEngine: engine, expectedSessionGeneration });
    }
    return;
  }
  state.preferredAudioEnabled = withMicrophone;
  state.activeDevicePopover = "";
  try {
    await engine.accept();
  } catch (error) {
    await cleanupActiveMedia({ expectedEngine: engine, expectedSessionGeneration });
    throw error;
  }
  if (withCamera && !state.videoEnabled && !isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    void media.ensureLocalMediaActive({
      withCamera: true,
      withMicrophone: false,
      reason: "accept_call_camera",
      allowCameraFailure: true,
      noticeOnCameraFailure: "\u672A\u83B7\u5F97\u6444\u50CF\u5934\u6743\u9650\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD",
      expectedSessionKey,
      expectedSessionGeneration
    }).then((cameraResult) => {
      if (!cameraResult || cameraResult.aborted || isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
        return;
      }
      state.preferredVideoEnabled = cameraResult.cameraGranted === true && cameraResult.cameraFailed !== true;
      render();
    }).catch(() => {
    });
  }
}
async function hangupCall() {
  if (!state.engine) {
    return;
  }
  const engine = state.engine;
  const hangupSessionGen = state.sessionGeneration;
  state.cameraIntentGeneration += 1;
  state.preferredVideoEnabled = false;
  state.pendingLocalTerminalAction = "hangup";
  bridge.diagLog("hangup_call_start", captureRuntimeSnapshot({
    pendingLocalTerminalAction: state.pendingLocalTerminalAction
  }));
  // Bound local camera teardown BEFORE emitting local terminal hint and invoking engine.hangup(),
  // retrying non-timeout failures once and tainting the engine if camera stop cannot be confirmed.
  if (state.cameraOpenInFlight || state.cameraCloseInFlight) {
    media.markCameraPipelineTainted("hangup_while_camera_busy", "hangup requested while camera operation in flight");
  } else if (state.videoEnabled && !state.cameraPipelineTainted) {
    await closeTerminalCameraWithFallback(engine, "hangup_close_camera", TERMINAL_CAMERA_CLOSE_TIMEOUT_MS);
  }
  if (state.engine !== engine || state.sessionGeneration !== hangupSessionGen) {
    return;
  }
  const hangupSignalingPromise = invokeEngineHangupSignaling(engine, hangupSessionGen);
  let hangupSettled = false;
  void hangupSignalingPromise.then(
    () => {
      hangupSettled = true;
    },
    () => {
      hangupSettled = true;
      state.pendingLocalTerminalAction = "";
      if (state.engine === engine) {
        media.markCameraPipelineTainted("hangup_signaling_failed", "engine hangup signaling failed or timed out");
      }
      bridge.diagLog("hangup_call_engine_failed", captureRuntimeSnapshot());
    }
  );
  // Wait briefly (up to 400ms) for remote hangup signaling to settle; if still pending, taint the
  // engine BEFORE emitting terminal end so the host destroys & rebuilds rather than reusing an engine
  // with an in-flight hangup Promise that could hang up a subsequent call.
  await withTimeout(
    hangupSignalingPromise.catch(() => undefined),
    HANGUP_SIGNALING_WAIT_MS,
    "hangup signaling wait timeout"
  ).catch(() => {
    if (!hangupSettled && state.engine === engine) {
      media.markCameraPipelineTainted("hangup_signaling_pending", "engine hangup signaling still pending after wait budget");
    }
  });
  if (state.engine !== engine || state.sessionGeneration !== hangupSessionGen) {
    return;
  }
  bridge.postLocalTerminalToWebHost("end", "\u901A\u8BDD\u5DF2\u7ED3\u675F");
  await finalizeTerminalState("end", {}, "\u901A\u8BDD\u5DF2\u7ED3\u675F");
  bridge.diagLog("hangup_call_done", captureRuntimeSnapshot());
}
async function requestToggleFullscreen() {
  state.activeDevicePopover = "";
  render();
  const posted = bridge.postToFlutter("toggle_fullscreen_request", {
    reason: "toolbar_fullscreen_button"
  });
  if (!posted) {
    throw new Error("\u684C\u9762\u901A\u8BDD\u7A97\u53E3\u5168\u5C4F\u5207\u6362\u8BF7\u6C42\u53D1\u9001\u5931\u8D25");
  }
}
async function requestToggleCompactMode(source = "") {
  state.activeDevicePopover = "";
  render();
  const reason = source === "restore-regular-window" ? "compact_restore_button" : "toolbar_compact_button";
  const posted = bridge.postToFlutter("toggle_compact_mode_request", {
    reason
  });
  if (!posted) {
    throw new Error("\u684C\u9762\u901A\u8BDD\u7A97\u53E3\u5C3A\u5BF8\u5207\u6362\u8BF7\u6C42\u53D1\u9001\u5931\u8D25");
  }
}
async function requestHideWindow() {
  const posted = bridge.postToFlutter("hide_window_request", {
    reason: "toolbar_hide_button"
  });
  if (!posted) {
    throw new Error("\u684C\u9762\u901A\u8BDD\u7A97\u53E3\u9690\u85CF\u8BF7\u6C42\u53D1\u9001\u5931\u8D25");
  }
}
async function startOutgoingCall(payload = {}) {
  if (!state.engine) {
    throw new Error("\u684C\u9762\u901A\u8BDD\u5F15\u64CE\u5C1A\u672A\u521D\u59CB\u5316");
  }
  const mediaType = resolveMediaType(payload.mediaType);
  if (state.cameraCloseInFlight || state.mediaCleanupInFlight) {
    media.markCameraPipelineTainted("camera_cleanup_in_flight", "outgoing call started while previous camera cleanup in flight");
  }
  state.cameraIntentGeneration += 1;
  state.sessionGeneration += 1;
  const expectedSessionGeneration = state.sessionGeneration;
  state.connectionRole = "outgoing";
  state.phase = CALL_PHASE.outgoing;
  state.activeRoomId = safeString(payload.roomId);
  state.activeCallId = "";
  state.activeMediaType = mediaType;
  state.callStartedAt = 0;
  state.callConnectedAt = 0;
  state.beginBridgeKey = "";
  state.terminalBridgeKey = "";
  state.activeDevicePopover = "";
  state.remoteVideoAvailable = false;
  state.remoteAudioAvailable = false;
  state.remoteVideoObserved = false;
  state.remoteAudioObserved = false;
  state.speakerEnabled = true;
  state.preferredAudioEnabled = true;
  state.preferredVideoEnabled = mediaType === CALL_MEDIA.video && !state.cameraPipelineTainted;
  state.cameraPermissionDenied = false;
  state.microphonePermissionDenied = false;
  clearSessionNotice();
  updatePeerFromOutgoingPayload(payload);
  bridge.setStatusText("\u6B63\u5728\u68C0\u67E5\u901A\u8BDD\u6743\u9650...");
  render();
  const expectedSessionKey = safeString(payload.roomId) || resolveCallSessionKey(payload);
  const wantVideo = mediaType === CALL_MEDIA.video;
  // Request microphone ONLY before signaling so camera permission dialogs or probes can never block engine.calls().
  const micPermissionResult = await requestHostMediaPermissions({
    camera: false,
    microphone: true,
    reason: "outgoing_call_mic"
  });
  if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    bridge.diagLog(
      "start_outgoing_call_stale_after_permissions",
      buildExpectedSessionSnapshot("outgoing_permissions", expectedSessionKey, expectedSessionGeneration)
    );
    return;
  }
  applyPermissionSnapshot(micPermissionResult);
  if (micPermissionResult.microphoneGranted !== true) {
    throw new Error(getPermissionErrorMessage(micPermissionResult));
  }
  const micResult = await media.ensureLocalMediaActive({
    withCamera: false,
    withMicrophone: true,
    reason: "outgoing_preflight_mic",
    permissionResult: micPermissionResult,
    expectedSessionKey,
    expectedSessionGeneration
  });
  if (micResult.aborted || isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    bridge.diagLog(
      "start_outgoing_call_skip_stale_engine_call",
      buildExpectedSessionSnapshot("outgoing_preflight_complete", expectedSessionKey, expectedSessionGeneration)
    );
    await cleanupActiveMedia();
    return;
  }
  const offlinePushInfo = bridge.buildOfflinePushInfo(payload, mediaType);
  bridge.diagLog("start_outgoing_call_offline_push_info", {
    hasOfflinePushInfo: true,
    titleLength: offlinePushInfo.title.length,
    descriptionLength: offlinePushInfo.description.length,
    ignoreIOSBadge: offlinePushInfo.ignoreIOSBadge,
    iOSPushType: offlinePushInfo.iOSPushType,
    extensionLength: offlinePushInfo.extension.length
  });
  bridge.setStatusText("\u6B63\u5728\u547C\u53EB\u5BF9\u65B9...");
  state.callStartedAt = Date.now();
  ensureTickTimer();
  render();
  try {
    await state.engine.calls({
      userIDList: Array.isArray(payload.calleeAccounts) ? payload.calleeAccounts : [],
      type: toCallType(mediaType),
      strRoomID: safeString(payload.roomId),
      timeout: safeNumber(payload.timeoutSec) || 30,
      userData: safeString(payload.userData),
      offlinePushInfo
    });
  } catch (error) {
    await cleanupActiveMedia();
    throw error;
  }
  if (isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    bridge.diagLog(
      "start_outgoing_call_stale_after_engine_call",
      buildExpectedSessionSnapshot("outgoing_calls_complete", expectedSessionKey, expectedSessionGeneration)
    );
    return;
  }
  render();
  bridge.postToFlutter("calling", {
    roomId: state.activeRoomId,
    mediaType: state.activeMediaType,
    userData: state.lastUserData
  });
  if (wantVideo && !isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
    if (state.cameraPipelineTainted || state.cameraUnsupportedClient) {
      state.preferredVideoEnabled = false;
      state.videoEnabled = false;
      setSessionNotice(
        state.cameraPipelineTainted
          ? "\u6444\u50CF\u5934\u901A\u9053\u5F02\u5E38\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD"
          : (state.cameraUnsupportedReason || "\u5F53\u524D\u684C\u9762\u7AEF\u7248\u672C\u9700\u66F4\u65B0\u624D\u80FD\u5F00\u542F\u6444\u50CF\u5934\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD")
      );
      render();
    } else {
      void media.ensureLocalMediaActive({
        withCamera: true,
        withMicrophone: false,
        reason: "outgoing_async_camera",
        allowCameraFailure: true,
        noticeOnCameraFailure: "\u672A\u83B7\u5F97\u6444\u50CF\u5934\u6743\u9650\uFF0C\u5DF2\u5173\u95ED\u672C\u5730\u753B\u9762\u7EE7\u7EED\u901A\u8BDD",
        expectedSessionKey,
        expectedSessionGeneration
      }).then((cameraResult) => {
        if (!cameraResult || cameraResult.aborted || isExpectedSessionStale(expectedSessionKey, expectedSessionGeneration)) {
          return;
        }
        state.preferredVideoEnabled = cameraResult.cameraGranted === true && cameraResult.cameraFailed !== true;
        render();
      }).catch((cameraError) => {
        bridge.diagLog("outgoing_async_camera_unexpected_error", captureRuntimeSnapshot({
          error: trimDiagText(cameraError?.message || cameraError)
        }));
      });
    }
  }
}
async function logout() {
  await destroyEngine();
}
async function handleMessage(message) {
  const type = safeString(message?.type);
  const payload = message?.payload || {};
  bridge.diagLog("handle_message", {
    type,
    payload: summarizeDiagPayload(payload),
    initialized: state.initialized,
    phase: state.phase,
    connectionRole: state.connectionRole
  });
  try {
    switch (type) {
      case "bootstrap":
        await bootstrap(payload);
        return;
      case "media_permission_result":
        settleHostPermissionRequest(
          safeString(payload.requestId),
          normalizeHostPermissionResult(payload)
        );
        return;
      case "call":
        await startOutgoingCall(payload);
        return;
      case "accept":
        await acceptIncomingCall();
        return;
      case "reject":
        await rejectIncomingCall();
        return;
      case "hangup":
        await hangupCall();
        return;
      case "toggle_microphone":
        await toggleMicrophone();
        return;
      case "toggle_camera":
        await toggleCamera();
        return;
      case "toggle_speaker":
        await toggleSpeaker();
        return;
      case "terminate":
        if (state.phase === CALL_PHASE.incoming) {
          await rejectIncomingCall();
        } else {
          await hangupCall();
        }
        return;
      case "logout":
        await logout();
        return;
      case "show":
      case "hide":
      default:
        return;
    }
  } catch (error) {
    console.error("[DesktopCall] handleMessage failed", type, error);
    if (isPermissionError(error)) {
      emitPermissionDenied(error);
      return;
    }
    emitFatalError(
      error,
      type === "bootstrap" ? "\u684C\u9762\u901A\u8BDD\u521D\u59CB\u5316\u5931\u8D25" : "\u684C\u9762\u901A\u8BDD\u64CD\u4F5C\u5931\u8D25",
      {
        renderErrorUi: type === "bootstrap",
        preserveBootstrap: type !== "bootstrap"
      }
    );
  }
}
function bindWindowsHostMessages() {
  if (!window.chrome?.webview?.addEventListener) {
    return;
  }
  bridge.diagLog("bind_windows_host_messages", {});
  window.chrome.webview.addEventListener("message", (event) => {
    const parsed = parseHostEnvelope(event?.data);
    if (parsed) {
      bridge.diagLog("windows_host_message_received", {
        type: safeString(parsed?.type)
      });
      handleMessage(parsed);
    }
  });
}
function flushHostQueue() {
  const queue = window.__JOTMO_DESKTOP_CALL_HOST__?.drain?.() || [];
  bridge.diagLog("flush_host_queue", {
    count: Array.isArray(queue) ? queue.length : 0
  });
  queue.forEach((item) => {
    const parsed = parseHostEnvelope(item) ?? item;
    handleMessage(parsed);
  });
}
function init() {
  bridge.diagLog("init_start", {
    hasChromeWebView: Boolean(window.chrome?.webview?.postMessage),
    hasFlutterBridge: Boolean(resolveFlutterBridge())
  });
  installEmbeddedMediaPresentationGuard();
  document.addEventListener("visibilitychange", () => {
    bridge.diagLog("document_visibility_change", captureRuntimeSnapshot());
  });
  window.addEventListener("focus", () => {
    bridge.diagLog("window_focus", captureRuntimeSnapshot());
  });
  window.addEventListener("blur", () => {
    bridge.diagLog("window_blur", captureRuntimeSnapshot());
  });
  window.addEventListener("error", (event) => {
    bridge.diagLog("window_error", {
      message: trimDiagText(event?.message),
      filename: trimDiagText(event?.filename),
      lineno: Number(event?.lineno) || 0,
      colno: Number(event?.colno) || 0
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    bridge.diagLog("window_unhandled_rejection", {
      reason: trimDiagText(event?.reason?.message || event?.reason)
    });
  });
  mountShell();
  bindWindowsHostMessages();
  if (window.__JOTMO_DESKTOP_CALL_HOST__?.subscribe) {
    window.__JOTMO_DESKTOP_CALL_HOST__.subscribe(flushHostQueue);
  }
  flushHostQueue();
}
init();
