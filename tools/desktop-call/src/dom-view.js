import { DESKTOP_CALL_STYLES } from "./styles.js";
import { LOCAL_VIDEO_ID, REMOTE_VIDEO_ID, CALL_MEDIA, CALL_PHASE, safeString, safeNumber } from "./bridge-protocol.js";

export var TUICALLKIT_ICONS = {
  accept: String.raw`<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<g clip-path="url(#clip0_22_1697)">
<path d="M4.16182 5.67699C2.58049 7.25832 1.96718 9.60805 2.87395 11.6523C4.44977 15.2049 6.69399 18.5328 9.6066 21.4454C12.5192 24.358 15.8471 26.6022 19.3997 28.1781C21.444 29.0848 23.7937 28.4715 25.375 26.8902L27.9183 24.3469C28.5319 23.7333 28.4984 22.7288 27.8454 22.1574L23.0371 17.9501C22.4428 17.4301 21.5471 17.4599 20.9887 18.0183L18.8577 20.1493C18.6084 20.3986 18.2184 20.4415 17.9262 20.2443C16.5505 19.3161 15.2434 18.2433 14.026 17.026C12.8087 15.8086 11.7359 14.5015 10.8077 13.1258C10.6105 12.8336 10.6534 12.4436 10.9027 12.1943L13.0337 10.0633C13.5921 9.50494 13.6219 8.60923 13.1019 8.01493L8.89464 3.2066C8.32325 2.55359 7.31867 2.52014 6.70511 3.1337L4.16182 5.67699Z" fill="white"/>
</g>
<defs>
<clipPath id="clip0_22_1697">
<rect width="30" height="30" fill="white"/>
</clipPath>
</defs>
</svg>`,
  hangup: String.raw`<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M30 16.0509C30 13.8146 28.7722 11.7194 26.6855 10.915C23.0591 9.51726 19.119 8.75098 15 8.75098C10.8809 8.75098 6.94086 9.51726 3.31453 10.915C1.22784 11.7194 0 13.8146 0 16.0509V19.6476C0 20.5153 0.734003 21.202 1.59978 21.1443L7.97478 20.7193C8.76272 20.6668 9.375 20.0123 9.375 19.2226V16.209C9.375 15.8564 9.62034 15.5503 9.96644 15.4831C11.5955 15.1667 13.2784 15.001 15 15.001C16.7216 15.001 18.4045 15.1667 20.0336 15.4831C20.3797 15.5503 20.625 15.8564 20.625 16.209V19.2226C20.625 20.0123 21.2373 20.6668 22.0252 20.7193L28.4002 21.1443C29.266 21.202 30 20.5153 30 19.6476V16.0509Z" fill="white"/>
</svg>`,
  micOn: String.raw`<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" clip-rule="evenodd" d="M4 15.625V13.75H6V15.625C6 20.5956 10.0294 24.625 15 24.625C19.9706 24.625 24 20.5956 24 15.625V13.75H26V15.625C26 21.363 21.6065 26.0749 16 26.5802V30H14V26.5802C8.3935 26.0749 4 21.363 4 15.625Z" fill="#22262E"/>
<rect x="8.75" y="1.25" width="12.5" height="20.625" rx="6.25" fill="#22262E"/>
</svg>`,
  micOff: String.raw`<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" clip-rule="evenodd" d="M8.75 7.5C8.75 4.04822 11.5482 1.25 15 1.25C16.9758 1.25 18.7376 2.16686 19.8829 3.59834L8.87248 16.8624C8.79215 16.4624 8.75 16.0486 8.75 15.625V7.5ZM6.80567 19.3523C6.28825 18.2166 6 16.9544 6 15.625V13.75H4V15.625C4 17.5882 4.51431 19.4313 5.41555 21.0269L6.80567 19.3523ZM9.21177 24.9807L10.5044 23.4235C11.8272 24.1877 13.3625 24.625 15 24.625C19.9706 24.625 24 20.5956 24 15.625V13.75H26V15.625C26 21.363 21.6065 26.0749 16 26.5802V30H14V26.5802C12.2543 26.4228 10.6262 25.8577 9.21177 24.9807ZM12.2983 21.2625L21.25 10.4784V15.625C21.25 19.0768 18.4518 21.875 15 21.875C14.0323 21.875 13.116 21.6551 12.2983 21.2625Z" fill="white" style="fill:white;fill:white;fill-opacity:1;"/>
<path d="M6.41895 24.084L22.0939 5.20938" stroke="white" style="stroke:white;stroke:white;stroke-opacity:1;" stroke-width="2" stroke-linecap="square" stroke-linejoin="round"/>
</svg>`,
  speakerOn: String.raw`<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" clip-rule="evenodd" d="M21.1351 2.37286L22.0007 2.87359C26.1827 5.29275 29 9.81679 29 15C29 20.1833 26.1827 24.7073 22.0007 27.1265L21.1351 27.6272L20.1336 25.896L20.9992 25.3953C24.5887 23.3189 27 19.4405 27 15C27 10.5596 24.5887 6.68117 20.9992 4.6048L20.1336 4.10408L21.1351 2.37286ZM14.6448 3.38893C15.3517 2.86327 16.3556 3.36779 16.3556 4.24869V25.7514C16.3556 26.6323 15.3517 27.1368 14.6448 26.6111L7.9957 21.6665C7.81087 21.529 7.58667 21.4548 7.35634 21.4548H2.2516C1.65987 21.4548 1.18018 20.9751 1.18018 20.3834V9.63411C1.18018 9.04371 1.65779 8.56457 2.24819 8.56269L7.35824 8.54639C7.5874 8.54566 7.81029 8.47147 7.99418 8.33472L14.6448 3.38893ZM20.5553 8.1684L19.7237 7.61304L18.613 9.27626L19.4446 9.83162C20.9368 10.8281 22 12.7411 22 15C22 17.2589 20.9368 19.1719 19.4446 20.1684L18.613 20.7238L19.7237 22.387L20.5553 21.8316C22.6499 20.4328 24 17.8688 24 15C24 12.1312 22.6499 9.56717 20.5553 8.1684Z" fill="#2E333D"/>
</svg>`,
  speakerOff: String.raw`<svg width="30" height="30" viewBox="0 0 30 30" fill="none" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" clip-rule="evenodd" d="M10.3602 22.8416L14.5946 26.4025C15.2916 26.9886 16.3556 26.4931 16.3556 25.5825V15.619L10.3602 22.8416ZM23.7162 6.75187L25.0013 5.20364C27.4741 7.72791 29 11.1855 29 15C29 20.1833 26.1827 24.7073 22.0007 27.1265L21.1351 27.6272L20.1337 25.896L20.9993 25.3953C24.5887 23.3189 27 19.4405 27 15C27 11.806 25.7524 8.90282 23.7162 6.75187ZM20.4377 10.7014L21.7262 9.14917C23.1393 10.6132 24 12.7094 24 15C24 17.8689 22.6499 20.4329 20.5554 21.8316L19.7237 22.387L18.613 20.7238L19.4446 20.1684C20.9369 19.1719 22 17.2589 22 15C22 13.2842 21.3866 11.768 20.4377 10.7014ZM16.3556 6.48288L3.92756 21.4548H2.25164C1.6599 21.4548 1.18021 20.9751 1.18021 20.3834V9.63459C1.18021 9.04401 1.6581 8.56479 2.24867 8.56316L8.32215 8.54636C8.57342 8.54567 8.81646 8.45668 9.00877 8.29496L14.5946 3.59761C15.2916 3.01151 16.3556 3.50699 16.3556 4.41763V6.48288Z" fill="white"/>
<path d="M4.56372 25.2683L22.1407 4.08365" stroke="white" stroke-width="2" stroke-linecap="square" stroke-linejoin="round"/>
</svg>`,
  cameraOn: String.raw`<svg width="26" height="20" viewBox="0 0 26 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M8.9165 8.19978H9.7665V7.34978V5.64978V4.79978H8.9165H4.83317H3.98317V5.64978V7.34978V8.19978H4.83317H8.9165ZM1.0165 1.66662C1.0165 1.58378 1.08366 1.51663 1.1665 1.51663H17.8332C17.916 1.51663 17.9832 1.58378 17.9832 1.66663V18.3333C17.9832 18.4161 17.916 18.4833 17.8332 18.4833H1.1665C1.08366 18.4833 1.0165 18.4161 1.0165 18.3333V1.66662ZM21.2143 5.02224C21.2143 4.96396 21.248 4.91096 21.3008 4.88631L24.7696 3.26756C24.869 3.22115 24.983 3.29375 24.983 3.40349L24.983 16.5964C24.983 16.7062 24.869 16.7788 24.7696 16.7324L21.3008 15.1136C21.248 15.089 21.2143 15.036 21.2143 14.9777L21.2143 5.02224Z" fill="#22262E" stroke="#22262E" stroke-width="1.7" stroke-linecap="round"/>
</svg>`,
  cameraOff: String.raw`<svg width="28" height="28" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
<mask id="path-1-inside-1_287_9" fill="white">
<path fill-rule="evenodd" clip-rule="evenodd" d="M9.95191 23.3337H18.8332C19.3855 23.3337 19.8332 22.8859 19.8332 22.3337V11.4298L9.95191 23.3337ZM21.3644 9.58512L22.9896 7.62735L25.4103 6.49767C26.0733 6.18828 26.8332 6.67224 26.8332 7.40385L26.8332 20.5968C26.8332 21.3284 26.0733 21.8124 25.4103 21.503L22.4582 20.1253L21.9416 19.8842C21.5895 19.7199 21.3644 19.3666 21.3644 18.978L21.3644 9.58512ZM17.8631 4.66699L2.36811 23.3337H2.1665C1.61422 23.3337 1.1665 22.8859 1.1665 22.3337V5.66699C1.1665 5.11471 1.61422 4.66699 2.1665 4.66699H17.8631ZM5.83317 11.3501H9.9165V9.65015H5.83317V11.3501Z"/>
</mask>
<path fill-rule="evenodd" clip-rule="evenodd" d="M9.95191 23.3337H18.8332C19.3855 23.3337 19.8332 22.8859 19.8332 22.3337V11.4298L9.95191 23.3337ZM21.3644 9.58512L22.9896 7.62735L25.4103 6.49767C26.0733 6.18828 26.8332 6.67224 26.8332 7.40385L26.8332 20.5968C26.8332 21.3284 26.0733 21.8124 25.4103 21.503L22.4582 20.1253L21.9416 19.8842C21.5895 19.7199 21.3644 19.3666 21.3644 18.978L21.3644 9.58512ZM17.8631 4.66699L2.36811 23.3337H2.1665C1.61422 23.3337 1.1665 22.8859 1.1665 22.3337V5.66699C1.1665 5.11471 1.61422 4.66699 2.1665 4.66699H17.8631ZM5.83317 11.3501H9.9165V9.65015H5.83317V11.3501Z" fill="white" style="fill:white;fill:white;fill-opacity:1;"/>
<path d="M9.95191 23.3337L8.64385 22.2479L6.33138 25.0337H9.95191V23.3337ZM19.8332 11.4298H21.5332V6.72024L18.5251 10.344L19.8332 11.4298ZM22.9896 7.62735L22.2707 6.08684L21.9251 6.24811L21.6815 6.54154L22.9896 7.62735ZM21.3644 9.58512L20.0564 8.49931L19.6644 8.97148L19.6644 9.58512L21.3644 9.58512ZM25.4103 6.49767L26.1292 8.03818L26.1292 8.03818L25.4103 6.49767ZM26.8332 7.40385L28.5332 7.40385V7.40385H26.8332ZM26.8332 20.5968L25.1332 20.5968V20.5968H26.8332ZM25.4103 21.503L24.6914 23.0435L24.6914 23.0435L25.4103 21.503ZM22.4582 20.1253L23.1771 18.5848L23.1771 18.5848L22.4582 20.1253ZM21.9416 19.8842L21.2226 21.4247L21.2227 21.4247L21.9416 19.8842ZM21.3644 18.978L19.6644 18.978V18.978H21.3644ZM2.36811 23.3337V25.0337H3.16633L3.67617 24.4195L2.36811 23.3337ZM17.8631 4.66699L19.1712 5.7528L21.4837 2.96699H17.8631V4.66699ZM9.9165 11.3501V13.0501H11.6165V11.3501H9.9165ZM5.83317 11.3501H4.13317V13.0501H5.83317V11.3501ZM9.9165 9.65015H11.6165V7.95015H9.9165V9.65015ZM5.83317 9.65015V7.95015H4.13317V9.65015H5.83317ZM18.8332 21.6337H9.95191V25.0337H18.8332V21.6337ZM18.1332 22.3337C18.1332 21.9471 18.4466 21.6337 18.8332 21.6337V25.0337C20.3243 25.0337 21.5332 23.8248 21.5332 22.3337H18.1332ZM18.1332 11.4298V22.3337H21.5332V11.4298H18.1332ZM18.5251 10.344L8.64385 22.2479L11.26 24.4195L21.1412 12.5156L18.5251 10.344ZM21.6815 6.54154L20.0564 8.49931L22.6725 10.6709L24.2976 8.71316L21.6815 6.54154ZM24.6914 4.95716L22.2707 6.08684L23.7085 9.16786L26.1292 8.03818L24.6914 4.95716ZM28.5332 7.40385C28.5332 5.42848 26.4815 4.1218 24.6914 4.95716L26.1292 8.03818C25.6651 8.25476 25.1332 7.91599 25.1332 7.40385H28.5332ZM28.5332 20.5968L28.5332 7.40385L25.1332 7.40385L25.1332 20.5968L28.5332 20.5968ZM24.6914 23.0435C26.4814 23.8788 28.5332 22.5722 28.5332 20.5968H25.1332C25.1332 20.0847 25.6651 19.7459 26.1292 19.9625L24.6914 23.0435ZM21.7393 21.6658L24.6914 23.0435L26.1292 19.9625L23.1771 18.5848L21.7393 21.6658ZM21.2227 21.4247L21.7393 21.6658L23.1771 18.5848L22.6605 18.3437L21.2227 21.4247ZM19.6644 18.978C19.6644 20.0271 20.272 20.9811 21.2226 21.4247L22.6605 18.3437C22.9069 18.4587 23.0644 18.7061 23.0644 18.978H19.6644ZM19.6644 9.58512L19.6644 18.978L23.0644 18.978L23.0644 9.58512L19.6644 9.58512ZM3.67617 24.4195L19.1712 5.7528L16.5551 3.58118L1.06005 22.2479L3.67617 24.4195ZM2.36811 21.6337H2.1665V25.0337H2.36811V21.6337ZM2.1665 21.6337C2.55311 21.6337 2.8665 21.9471 2.8665 22.3337H-0.533496C-0.533496 23.8248 0.675329 25.0337 2.1665 25.0337V21.6337ZM2.8665 22.3337V5.66699H-0.533496V22.3337H2.8665ZM2.8665 5.66699C2.8665 6.05359 2.5531 6.36699 2.1665 6.36699V2.96699C0.675339 2.96699 -0.533496 4.17582 -0.533496 5.66699H2.8665ZM2.1665 6.36699H17.8631V2.96699H2.1665V6.36699ZM9.9165 9.65015H5.83317V13.0501H9.9165V9.65015ZM8.2165 9.65015V11.3501H11.6165V9.65015H8.2165ZM5.83317 11.3501H9.9165V7.95015H5.83317V11.3501ZM7.53317 11.3501V9.65015H4.13317V11.3501H7.53317Z" fill="white" style="fill:white;fill:white;fill-opacity:1;" mask="url(#path-1-inside-1_287_9)"/>
<path d="M4.56348 25.2686L22.1405 4.08389" stroke="white" style="stroke:white;stroke:white;stroke-opacity:1;" stroke-width="2" stroke-linecap="square" stroke-linejoin="round"/>
</svg>`,
  minimize: String.raw`<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect x="0.769231" y="0.769231" width="18.4615" height="18.4615" rx="0.769231" stroke="white" stroke-width="1.53846"/>
<path d="M11.5385 12.3077C11.5385 11.8829 11.8829 11.5385 12.3077 11.5385H19.2308V18.4615C19.2308 18.8864 18.8864 19.2308 18.4616 19.2308H11.5385V12.3077Z" stroke="white" stroke-width="1.53846"/>
<path d="M0.769287 0.769226L8.9723 8.92412" stroke="white" stroke-width="1.53846"/>
<path d="M9.4967 4.71716V9.4486H4.74146" stroke="white" stroke-width="1.53846" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`
};

export function createDomView(deps) {
  const {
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
    getDevicePopoverCloseTimer,
    setDevicePopoverCloseTimer,
    getEmbeddedVideoPresentationObserver,
    setEmbeddedVideoPresentationObserver,
    guardedEmbeddedVideoElements,
    bridge,
    media,
    actions
  } = deps;
  const {
    diagLog,
    trimDiagText,
    escapeHtml,
    formatDuration,
    emitStateSnapshot,
    buildInitials,
    isPermissionError,
    emitPermissionDenied,
    emitFatalError,
    isWindowsFlutterWebViewHost,
    isMacFlutterWebViewHost
  } = bridge;
  const syncSpeakerOutputState = () => media().syncSpeakerOutputState();
  const refreshDeviceInventoryForType = (deviceType) => media().refreshDeviceInventoryForType(deviceType);
  const switchDevice = (deviceType, deviceId) => media().switchDevice(deviceType, deviceId);
  const toggleMicrophone = () => media().toggleMicrophone();
  const toggleCamera = () => media().toggleCamera();
  const toggleSpeaker = () => media().toggleSpeaker();
  const acceptIncomingCall = () => actions().acceptIncomingCall();
  const rejectIncomingCall = () => actions().rejectIncomingCall();
  const hangupCall = () => actions().hangupCall();
  const requestToggleFullscreen = () => actions().requestToggleFullscreen();
  const requestToggleCompactMode = (source) => actions().requestToggleCompactMode(source);
  const requestHideWindow = () => actions().requestHideWindow();
  let embeddedVideoPresentationObserver = getEmbeddedVideoPresentationObserver();
  let devicePopoverCloseTimer = getDevicePopoverCloseTimer();
  const syncObserverRef = (next) => {
    embeddedVideoPresentationObserver = next;
    setEmbeddedVideoPresentationObserver(next);
  };
  const syncCloseTimerRef = (next) => {
    devicePopoverCloseTimer = next;
    setDevicePopoverCloseTimer(next);
  };
function patchReadOnlyProperty(target, key, value, results, label) {
  if (!target) {
    results[label] = "missing_target";
    return;
  }
  try {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: false,
      get() {
        return value;
      },
      set(_) {
      }
    });
    results[label] = "patched";
  } catch (error) {
    results[label] = trimDiagText(error?.message || error);
  }
}
function applyEmbeddedVideoPlaybackAttributes(node, reason = "") {
  if (!(node instanceof HTMLVideoElement) || guardedEmbeddedVideoElements.has(node)) {
    return;
  }
  guardedEmbeddedVideoElements.add(node);
  try {
    node.controls = false;
  } catch (_) {
  }
  try {
    node.removeAttribute("controls");
  } catch (_) {
  }
  try {
    node.disablePictureInPicture = true;
  } catch (_) {
  }
  try {
    node.disableRemotePlayback = true;
  } catch (_) {
  }
  try {
    node.playsInline = true;
  } catch (_) {
  }
  try {
    node.setAttribute("playsinline", "");
    node.setAttribute("webkit-playsinline", "");
    node.setAttribute("x5-playsinline", "");
  } catch (_) {
  }
  try {
    node.removeAttribute("autopictureinpicture");
  } catch (_) {
  }
  try {
    node.controlsList?.add?.("nofullscreen");
    node.controlsList?.add?.("noplaybackrate");
    node.controlsList?.add?.("nodownload");
    node.controlsList?.add?.("noremoteplayback");
  } catch (_) {
  }
  try {
    node.style.pointerEvents = "none";
    node.style.userSelect = "none";
    node.style.webkitUserSelect = "none";
  } catch (_) {
  }
  diagLog("embedded_video_presentation_guard_applied", {
    reason,
    tagName: safeString(node.tagName),
    disablePictureInPicture: "disablePictureInPicture" in node ? node.disablePictureInPicture === true : null,
    disableRemotePlayback: "disableRemotePlayback" in node ? node.disableRemotePlayback === true : null,
    controls: node.controls === true
  });
}
function guardEmbeddedVideoPlaybackTree(node, reason = "") {
  if (!node) {
    return;
  }
  if (node instanceof HTMLVideoElement) {
    applyEmbeddedVideoPlaybackAttributes(node, reason);
    return;
  }
  if (typeof node.querySelectorAll !== "function") {
    return;
  }
  node.querySelectorAll("video").forEach((video) => {
    applyEmbeddedVideoPlaybackAttributes(video, reason);
  });
}
function installEmbeddedMediaPresentationGuard() {
  if (!isWindowsFlutterWebViewHost()) {
    return;
  }
  if (window.__JOTMO_DESKTOP_CALL_PRESENTATION_GUARD_INSTALLED__ === true) {
    return;
  }
  window.__JOTMO_DESKTOP_CALL_PRESENTATION_GUARD_INSTALLED__ = true;
  const patchResults = {};
  patchReadOnlyProperty(
    document,
    "pictureInPictureEnabled",
    false,
    patchResults,
    "document.pictureInPictureEnabled"
  );
  patchReadOnlyProperty(
    Document.prototype,
    "pictureInPictureEnabled",
    false,
    patchResults,
    "Document.prototype.pictureInPictureEnabled"
  );
  patchReadOnlyProperty(
    document,
    "fullscreenEnabled",
    false,
    patchResults,
    "document.fullscreenEnabled"
  );
  patchReadOnlyProperty(
    Document.prototype,
    "fullscreenEnabled",
    false,
    patchResults,
    "Document.prototype.fullscreenEnabled"
  );
  patchReadOnlyProperty(
    Element.prototype,
    "requestFullscreen",
    void 0,
    patchResults,
    "Element.prototype.requestFullscreen"
  );
  patchReadOnlyProperty(
    Element.prototype,
    "webkitRequestFullscreen",
    void 0,
    patchResults,
    "Element.prototype.webkitRequestFullscreen"
  );
  patchReadOnlyProperty(
    Element.prototype,
    "msRequestFullscreen",
    void 0,
    patchResults,
    "Element.prototype.msRequestFullscreen"
  );
  patchReadOnlyProperty(
    Element.prototype,
    "mozRequestFullScreen",
    void 0,
    patchResults,
    "Element.prototype.mozRequestFullScreen"
  );
  patchReadOnlyProperty(
    HTMLVideoElement.prototype,
    "requestPictureInPicture",
    void 0,
    patchResults,
    "HTMLVideoElement.prototype.requestPictureInPicture"
  );
  patchReadOnlyProperty(
    HTMLVideoElement.prototype,
    "webkitSetPresentationMode",
    void 0,
    patchResults,
    "HTMLVideoElement.prototype.webkitSetPresentationMode"
  );
  patchReadOnlyProperty(
    HTMLVideoElement.prototype,
    "webkitSupportsPresentationMode",
    false,
    patchResults,
    "HTMLVideoElement.prototype.webkitSupportsPresentationMode"
  );
  const exitInlinePresentationModes = async (label) => {
    const activeFullscreenElement = document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement;
    if (activeFullscreenElement) {
      diagLog("embedded_presentation_force_exit_fullscreen", {
        label,
        tagName: safeString(activeFullscreenElement.tagName)
      });
      try {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          await document.webkitExitFullscreen();
        } else if (document.mozCancelFullScreen) {
          await document.mozCancelFullScreen();
        } else if (document.msExitFullscreen) {
          await document.msExitFullscreen();
        }
      } catch (error) {
        diagLog("embedded_presentation_force_exit_fullscreen_failed", {
          label,
          error: trimDiagText(error?.message || error)
        });
      }
    }
    if (document.pictureInPictureElement && document.exitPictureInPicture) {
      diagLog("embedded_presentation_force_exit_pip", {
        label,
        tagName: safeString(document.pictureInPictureElement?.tagName)
      });
      try {
        await document.exitPictureInPicture();
      } catch (error) {
        diagLog("embedded_presentation_force_exit_pip_failed", {
          label,
          error: trimDiagText(error?.message || error)
        });
      }
    }
  };
  document.addEventListener(
    "fullscreenchange",
    () => {
      void exitInlinePresentationModes("fullscreenchange");
    },
    true
  );
  document.addEventListener(
    "enterpictureinpicture",
    () => {
      void exitInlinePresentationModes("enterpictureinpicture");
    },
    true
  );
  document.addEventListener(
    "webkitbeginfullscreen",
    () => {
      void exitInlinePresentationModes("webkitbeginfullscreen");
    },
    true
  );
  if (!embeddedVideoPresentationObserver) {
    const nextObserver = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          guardEmbeddedVideoPlaybackTree(node, "mutation");
        });
      });
    });
    syncObserverRef(nextObserver);
    embeddedVideoPresentationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }
  guardEmbeddedVideoPlaybackTree(document, "init");
  diagLog("embedded_media_presentation_guard_installed", patchResults);
}
function captureRuntimeSnapshot(extra = {}) {
  const localVideo = refs.localVideo;
  const remoteVideo = refs.remoteVideo;
  const userActivation = window.navigator?.userActivation;
  return {
    phase: state.phase,
    connectionRole: state.connectionRole,
    activeRoomId: state.activeRoomId,
    activeCallId: state.activeCallId,
    activeMediaType: state.activeMediaType,
    audioEnabled: state.audioEnabled,
    videoEnabled: state.videoEnabled,
    preferredAudioEnabled: state.preferredAudioEnabled,
    preferredVideoEnabled: state.preferredVideoEnabled,
    speakerEnabled: state.speakerEnabled,
    remoteAudioAvailable: state.remoteAudioAvailable,
    remoteVideoAvailable: state.remoteVideoAvailable,
    visibilityState: safeString(document.visibilityState),
    hidden: document.hidden === true,
    hasFocus: typeof document.hasFocus === "function" ? document.hasFocus() === true : null,
    activeElement: safeString(document.activeElement?.tagName),
    userActivationActive: userActivation?.isActive === true,
    userActivationHasBeenActive: userActivation?.hasBeenActive === true,
    localVideoReadyState: safeNumber(localVideo?.readyState),
    localVideoPaused: localVideo?.paused === true,
    localVideoHasStream: Boolean(localVideo?.srcObject),
    remoteVideoReadyState: safeNumber(remoteVideo?.readyState),
    remoteVideoPaused: remoteVideo?.paused === true,
    remoteVideoHasStream: Boolean(remoteVideo?.srcObject),
    ...extra
  };
}
function clearTickTimer() {
  if (state.tickTimer) {
    window.clearInterval(state.tickTimer);
    state.tickTimer = null;
  }
}
function updateElapsedLabel() {
  const startAt = state.callConnectedAt || state.callStartedAt;
  state.elapsedLabel = startAt ? formatDuration(Date.now() - startAt) : "00:00";
}
function ensureTickTimer() {
  clearTickTimer();
  updateElapsedLabel();
  if (!state.callStartedAt && !state.callConnectedAt) {
    return;
  }
  state.tickTimer = window.setInterval(() => {
    updateElapsedLabel();
    renderTimerOnly();
    emitStateSnapshot("tick");
  }, TICK_INTERVAL_MS);
}
function stopTickTimer() {
  clearTickTimer();
  state.elapsedLabel = "00:00";
}
function getDisplayPeer() {
  if (state.phase === CALL_PHASE.incoming) {
    return {
      name: state.caller.name || state.caller.id || "Jotmo \u7528\u6237",
      avatar: state.caller.avatar,
      id: state.caller.id
    };
  }
  return {
    name: state.peer.name || state.peer.id || "\u5BF9\u65B9",
    avatar: state.peer.avatar,
    id: state.peer.id
  };
}
function getStatusHeadline() {
  const mediaText = state.activeMediaType === CALL_MEDIA.video ? "\u89C6\u9891\u901A\u8BDD" : "\u8BED\u97F3\u901A\u8BDD";
  switch (state.phase) {
    case CALL_PHASE.idle:
      return state.initialized ? "" : "\u6B63\u5728\u8FDE\u63A5\u901A\u8BDD\u670D\u52A1";
    case CALL_PHASE.incoming:
      return `\u9080\u8BF7\u4F60\u8FDB\u884C${mediaText}`;
    case CALL_PHASE.outgoing:
      return "\u6B63\u5728\u7B49\u5F85\u5BF9\u65B9\u63A5\u542C";
    case CALL_PHASE.connected:
      return `${mediaText}\u4E2D`;
    case CALL_PHASE.ending:
      return state.lastStatusText || "\u901A\u8BDD\u5DF2\u7ED3\u675F";
    case CALL_PHASE.error:
      return state.lastStatusText || "\u684C\u9762\u901A\u8BDD\u6682\u4E0D\u53EF\u7528";
    default:
      return "\u684C\u9762\u901A\u8BDD";
  }
}
function getStatusSubline() {
  if (state.phase === CALL_PHASE.idle) {
    return state.initialized ? "" : "\u6B63\u5728\u51C6\u5907\u97F3\u89C6\u9891\u80FD\u529B...";
  }
  if (state.phase === CALL_PHASE.connected || state.phase === CALL_PHASE.outgoing || state.phase === CALL_PHASE.incoming) {
    return "";
  }
  if (state.phase === CALL_PHASE.error || state.phase === CALL_PHASE.ending) {
    return state.activeMessage || "";
  }
  return "";
}
function getSceneNotice() {
  return state.autoplayResumeHint || state.networkHint || state.sessionNotice;
}
function shouldShowIncomingVideoPreview() {
  return state.phase === CALL_PHASE.incoming && state.activeMediaType === CALL_MEDIA.video && state.videoEnabled;
}
function shouldShowVideoScene() {
  return state.activeMediaType === CALL_MEDIA.video && (state.phase === CALL_PHASE.outgoing || state.phase === CALL_PHASE.connected);
}
function shouldShowIncomingActions() {
  return state.phase === CALL_PHASE.incoming;
}
function shouldShowControlBar() {
  return state.phase === CALL_PHASE.outgoing || state.phase === CALL_PHASE.connected;
}
function getViewportWidth() {
  const shellWidth = safeNumber(refs.shell?.clientWidth);
  if (shellWidth > 0) {
    return shellWidth;
  }
  return safeNumber(window.innerWidth || document.documentElement?.clientWidth);
}
function isCompactSizeMode() {
  return getViewportWidth() <= COMPACT_LAYOUT_MAX_WIDTH_PX;
}
function shouldShowDeviceButton() {
  return state.initialized && shouldShowControlBar() && !isCompactSizeMode();
}
function shouldShowIncomingCameraButton() {
  return state.phase === CALL_PHASE.incoming && state.activeMediaType === CALL_MEDIA.video;
}
function shouldShowCameraButton() {
  return state.activeMediaType === CALL_MEDIA.video && shouldShowControlBar() && !isCompactSizeMode();
}
function shouldShowLocalPreview() {
  return state.videoEnabled && (shouldShowVideoScene() || shouldShowIncomingVideoPreview() || isCompactSizeMode() && state.activeMediaType === CALL_MEDIA.video && shouldShowControlBar());
}
function getDeviceTypeLabel(deviceType) {
  if (deviceType === DEVICE_TYPE.camera) {
    return "\u6444\u50CF\u5934";
  }
  if (deviceType === DEVICE_TYPE.speaker) {
    return "\u626C\u58F0\u5668";
  }
  return "\u9EA6\u514B\u98CE";
}
function getDeviceListByType(deviceType) {
  if (deviceType === DEVICE_TYPE.camera) {
    return state.devices.cameraList;
  }
  if (deviceType === DEVICE_TYPE.speaker) {
    return state.devices.speakerList;
  }
  return state.devices.microphoneList;
}
function getCurrentDeviceId(deviceType) {
  if (deviceType === DEVICE_TYPE.camera) {
    return state.devices.currentCamera;
  }
  if (deviceType === DEVICE_TYPE.speaker) {
    return state.devices.currentSpeaker;
  }
  return state.devices.currentMicrophone;
}
function isDeviceEnabled(deviceType) {
  if (deviceType === DEVICE_TYPE.speaker) {
    return state.speakerEnabled;
  }
  if (deviceType === DEVICE_TYPE.camera) {
    return state.videoEnabled;
  }
  if (state.phase === CALL_PHASE.incoming) {
    return state.preferredAudioEnabled;
  }
  return state.audioEnabled;
}
function getDeviceToggleLabel(deviceType) {
  const actionText = isDeviceEnabled(deviceType) ? "\u5173\u95ED" : "\u5F00\u542F";
  return `${actionText}${getDeviceTypeLabel(deviceType)}`;
}
function getRemoteStatusBadges() {
  if (state.phase !== CALL_PHASE.connected) {
    return [];
  }
  const badges = [];
  if (state.remoteAudioObserved && !state.remoteAudioAvailable) {
    badges.push("\u5BF9\u65B9\u9EA6\u514B\u98CE\u5DF2\u5173\u95ED");
  }
  if (state.activeMediaType === CALL_MEDIA.video && state.remoteVideoObserved && !state.remoteVideoAvailable) {
    badges.push("\u5BF9\u65B9\u6444\u50CF\u5934\u5DF2\u5173\u95ED");
  }
  return badges;
}
function shouldShowDevicePopover() {
  if (!state.activeDevicePopover || !state.initialized) {
    return false;
  }
  if (isCompactSizeMode()) {
    return false;
  }
  if (state.activeDevicePopover === DEVICE_TYPE.camera) {
    return state.activeMediaType === CALL_MEDIA.video;
  }
  if (state.activeDevicePopover === DEVICE_TYPE.speaker) {
    return shouldShowControlBar();
  }
  if (state.activeDevicePopover === DEVICE_TYPE.microphone) {
    return shouldShowControlBar() || state.phase === CALL_PHASE.incoming;
  }
  return false;
}
function getIconSvg(name) {
  if (name === "reject") {
    return TUICALLKIT_ICONS.hangup;
  }
  return TUICALLKIT_ICONS[name] || TUICALLKIT_ICONS.micOn;
}
function getCompactToggleIconSvg() {
  return String.raw`<svg width="22" height="22" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect x="2.75" y="2.75" width="12.5" height="12.5" rx="1.25" stroke="currentColor" stroke-width="1.5"/>
<path d="M9.75 10.25C9.75 9.97386 9.97386 9.75 10.25 9.75H15.25V14.75C15.25 15.0261 15.0261 15.25 14.75 15.25H9.75V10.25Z" stroke="currentColor" stroke-width="1.5"/>
<path d="M4.75 4.75L8.6 8.6" stroke="currentColor" stroke-width="1.5"/>
<path d="M9.25 5.25V9.25H5.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}
function getRestoreRegularIconSvg() {
  return String.raw`<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect x="0.769231" y="0.769231" width="18.4615" height="18.4615" rx="0.769231" stroke="currentColor" stroke-width="1.53846"/>
<path d="M11.5385 12.3077C11.5385 11.8829 11.8829 11.5385 12.3077 11.5385H19.2308V18.4615C19.2308 18.8864 18.8864 19.2308 18.4616 19.2308H11.5385V12.3077Z" stroke="currentColor" stroke-width="1.53846"/>
<path d="M11.5385 11.5385L6.92308 6.9231" stroke="currentColor" stroke-width="1.53846"/>
<path d="M13.9231 6.9231H6.92308V13.9231" stroke="currentColor" stroke-width="1.53846" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}
function getFullscreenToggleIconSvg() {
  return String.raw`<svg width="22" height="22" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M6 2.75H2.75V6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M12 2.75H15.25V6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M6 15.25H2.75V12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M12 15.25H15.25V12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}
function updateActionButton(button, { active, label, icon, disabled = false, expanded = false }) {
  if (!button) {
    return;
  }
  button.dataset.active = String(Boolean(active));
  button.dataset.disabled = String(Boolean(disabled));
  button.dataset.expanded = String(Boolean(expanded));
  button.disabled = disabled;
  const labelNode = button.querySelector("[data-role='label']");
  const iconNode = button.querySelector("[data-role='icon']");
  if (labelNode) {
    labelNode.textContent = safeString(label);
  }
  if (iconNode) {
    iconNode.innerHTML = getIconSvg(icon);
  }
}
function updateWindowActionButton(button, { icon, title, disabled = false }) {
  if (!button) {
    return;
  }
  button.disabled = disabled;
  button.title = safeString(title);
  button.setAttribute("aria-label", safeString(title));
  const iconNode = button.querySelector("[data-role='icon']");
  if (iconNode) {
    iconNode.innerHTML = icon;
  }
}
function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}
function getTopSafeAreaPx() {
  if (!refs.shell) {
    return 32;
  }
  const raw = window.getComputedStyle(refs.shell).getPropertyValue("--desktop-call-top-safe-area");
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : 32;
}
function getActiveDevicePopoverTriggerNode(deviceType = state.activeDevicePopover) {
  const normalizedType = safeString(deviceType);
  const candidates = [];
  if (normalizedType === DEVICE_TYPE.microphone) {
    candidates.push(refs.micButton);
  } else if (normalizedType === DEVICE_TYPE.speaker) {
    candidates.push(refs.deviceButton);
  } else if (normalizedType === DEVICE_TYPE.camera) {
    candidates.push(refs.incomingCameraButton, refs.cameraButton);
  }
  return candidates.find((node) => node && !node.hidden && node.getClientRects().length > 0) || null;
}
function clearDevicePopoverLayout() {
  [refs.devicePopover, refs.devicePopoverHoverBridge].forEach((node) => {
    if (!node) {
      return;
    }
    node.style.left = "";
    node.style.top = "";
    node.style.bottom = "";
    node.style.width = "";
    node.style.height = "";
    node.style.transform = "";
  });
}
function positionDevicePopover(deviceType = state.activeDevicePopover) {
  if (!refs.shell || !refs.devicePopover || !refs.devicePopoverHoverBridge) {
    return;
  }
  const triggerNode = getActiveDevicePopoverTriggerNode(deviceType);
  if (!triggerNode || refs.devicePopover.hidden) {
    clearDevicePopoverLayout();
    return;
  }
  const shellRect = refs.shell.getBoundingClientRect();
  const triggerRect = triggerNode.getBoundingClientRect();
  const popoverRect = refs.devicePopover.getBoundingClientRect();
  const edgeMargin = DEVICE_POPOVER_EDGE_MARGIN_PX;
  const triggerCenterX = triggerRect.left - shellRect.left + triggerRect.width / 2;
  const maxPopoverLeft = Math.max(edgeMargin, shellRect.width - popoverRect.width - edgeMargin);
  const popoverLeft = clampNumber(
    triggerCenterX - popoverRect.width / 2,
    edgeMargin,
    maxPopoverLeft
  );
  const minPopoverTop = Math.max(edgeMargin, getTopSafeAreaPx() + 12);
  const maxPopoverTop = Math.max(minPopoverTop, shellRect.height - popoverRect.height - edgeMargin);
  const popoverTop = clampNumber(
    triggerRect.top - shellRect.top - popoverRect.height - DEVICE_POPOVER_TRIGGER_GAP_PX,
    minPopoverTop,
    maxPopoverTop
  );
  refs.devicePopover.style.left = `${Math.round(popoverLeft)}px`;
  refs.devicePopover.style.top = `${Math.round(popoverTop)}px`;
  refs.devicePopover.style.bottom = "auto";
  refs.devicePopover.style.transform = "none";
  const maxBridgeWidth = Math.max(96, shellRect.width - edgeMargin * 2);
  const desiredBridgeWidth = Math.max(
    triggerRect.width + 56,
    Math.min(popoverRect.width, 180)
  );
  const bridgeWidth = Math.min(maxBridgeWidth, desiredBridgeWidth);
  const maxBridgeLeft = Math.max(edgeMargin, shellRect.width - bridgeWidth - edgeMargin);
  const bridgeLeft = clampNumber(triggerCenterX - bridgeWidth / 2, edgeMargin, maxBridgeLeft);
  const bridgeTop = Math.round(
    Math.max(edgeMargin, popoverTop + popoverRect.height - DEVICE_POPOVER_BRIDGE_OVERLAP_PX)
  );
  const bridgeBottom = Math.round(
    triggerRect.bottom - shellRect.top + DEVICE_POPOVER_BRIDGE_OVERLAP_PX
  );
  const bridgeHeight = Math.max(DEVICE_POPOVER_BRIDGE_MIN_HEIGHT_PX, bridgeBottom - bridgeTop);
  refs.devicePopoverHoverBridge.style.left = `${Math.round(bridgeLeft)}px`;
  refs.devicePopoverHoverBridge.style.top = `${bridgeTop}px`;
  refs.devicePopoverHoverBridge.style.bottom = "auto";
  refs.devicePopoverHoverBridge.style.width = `${Math.round(bridgeWidth)}px`;
  refs.devicePopoverHoverBridge.style.height = `${bridgeHeight}px`;
  refs.devicePopoverHoverBridge.style.transform = "none";
}
function showDevicePopover(deviceType) {
  const normalizedType = safeString(deviceType);
  if (normalizedType === DEVICE_TYPE.camera && (state.cameraUnsupportedClient || state.cameraPipelineTainted || (isMacFlutterWebViewHost() && !state.cameraPermissionGrantedOnce))) {
    return;
  }
  clearDevicePopoverCloseTimer();
  state.activeDevicePopover = normalizedType;
  render();
  void refreshDeviceInventoryForType(normalizedType);
}
function clearDevicePopoverCloseTimer() {
  if (devicePopoverCloseTimer) {
    window.clearTimeout(devicePopoverCloseTimer);
    syncCloseTimerRef(null);
  }
}
function scheduleDevicePopoverClose(expectedType = state.activeDevicePopover) {
  clearDevicePopoverCloseTimer();
  if (!expectedType) {
    return;
  }
  syncCloseTimerRef(window.setTimeout(() => {
    if (state.activeDevicePopover !== expectedType) {
      return;
    }
    state.activeDevicePopover = "";
    syncCloseTimerRef(null);
    render();
  }, DEVICE_POPOVER_CLOSE_DELAY_MS));
}
function openDevicePopoverOnHover(deviceType) {
  const normalizedType = safeString(deviceType);
  if (!normalizedType) {
    return;
  }
  showDevicePopover(normalizedType);
}
function syncAvatar(node, imageNode, initialsNode, avatar, name) {
  if (!node || !imageNode || !initialsNode) {
    return;
  }
  const avatarUrl = safeString(avatar);
  if (avatarUrl) {
    imageNode.src = avatarUrl;
    imageNode.hidden = false;
    initialsNode.hidden = true;
    node.dataset.hasAvatar = "true";
  } else {
    imageNode.removeAttribute("src");
    imageNode.hidden = true;
    initialsNode.hidden = false;
    initialsNode.textContent = buildInitials(name);
    node.dataset.hasAvatar = "false";
  }
}
function syncBackdrop(node, avatar) {
  if (!node) {
    return;
  }
  const avatarUrl = safeString(avatar);
  if (avatarUrl) {
    node.style.backgroundImage = `url(${JSON.stringify(avatarUrl)})`;
    node.hidden = false;
    node.dataset.hasAvatar = "true";
    return;
  }
  node.style.backgroundImage = "";
  node.hidden = true;
  node.dataset.hasAvatar = "false";
}
function renderTimerOnly() {
  if (refs.timerBadge) {
    refs.timerBadge.hidden = isCompactSizeMode() || !(state.phase === CALL_PHASE.connected || state.phase === CALL_PHASE.outgoing);
    refs.timerBadge.textContent = state.elapsedLabel;
  }
}
function renderDevicePopover() {
  if (!refs.devicePopover) {
    return;
  }
  const deviceType = state.activeDevicePopover;
  const isVisible = shouldShowDevicePopover();
  refs.devicePopover.hidden = !isVisible;
  if (!isVisible) {
    clearDevicePopoverLayout();
    return;
  }
  const deviceLabel = getDeviceTypeLabel(deviceType);
  const devices = getDeviceListByType(deviceType);
  const currentDeviceId = getCurrentDeviceId(deviceType);
  refs.devicePopover.dataset.deviceType = deviceType;
  refs.devicePopoverTitle.textContent = deviceLabel;
  refs.devicePopoverToggle.dataset.deviceType = deviceType;
  refs.devicePopoverToggle.textContent = getDeviceToggleLabel(deviceType);
  refs.devicePopoverEmpty.hidden = devices.length > 0;
  refs.devicePopoverList.hidden = devices.length === 0;
  refs.devicePopoverEmpty.textContent = `\u672A\u68C0\u6D4B\u5230${deviceLabel}\u8BBE\u5907`;
  refs.devicePopoverList.innerHTML = devices.map((item) => {
    const deviceId = safeString(item?.deviceId);
    const deviceName = escapeHtml(item?.deviceName || item?.label || deviceLabel);
    const selected = deviceId && deviceId === currentDeviceId;
    return `
        <button
          class="desktop-call-device-item"
          type="button"
          data-device-type="${escapeHtml(deviceType)}"
          data-device-id="${escapeHtml(deviceId)}"
          data-selected="${String(selected)}"
        >
          <span class="desktop-call-device-item-name">${deviceName}</span>
          <span class="desktop-call-device-item-check">${selected ? "\u5F53\u524D" : ""}</span>
        </button>
      `;
  }).join("");
  positionDevicePopover(deviceType);
}
function render() {
  if (!refs.shell) {
    return;
  }
  const peer = getDisplayPeer();
  const isCompactMode = isCompactSizeMode();
  const showIncomingPreview = shouldShowIncomingVideoPreview();
  const showIncomingActions = shouldShowIncomingActions();
  const showControlBar = shouldShowControlBar();
  const showRegularWindowActions = showControlBar && !isCompactMode;
  const showCompactControls = showControlBar && isCompactMode;
  const showDevicePopover2 = shouldShowDevicePopover();
  const showIncomingCameraButton = shouldShowIncomingCameraButton();
  const hasRemoteVideo = Boolean(state.remoteVideoAvailable && state.remoteVideoAttachedUserId);
  const hasLocalVideo = state.activeMediaType === CALL_MEDIA.video && Boolean(state.videoEnabled);
  const showCompactVideoFallback = showCompactControls && state.activeMediaType === CALL_MEDIA.video && !hasRemoteVideo && !hasLocalVideo;
  const isVideoScene = shouldShowVideoScene() && !showCompactVideoFallback;
  const noticeText = getSceneNotice();
  const statusSubline = getStatusSubline();
  const remoteStatusBadges = getRemoteStatusBadges();
  const showHeroLoading = state.phase === CALL_PHASE.idle;
  const topTimerVisible = !isCompactMode && (state.phase === CALL_PHASE.connected || state.phase === CALL_PHASE.outgoing);
  const showLocalPreview = shouldShowLocalPreview() && (!isCompactMode || !hasRemoteVideo);
  const showHeroBackdrop = !isCompactMode && !isVideoScene && !showIncomingPreview && state.phase !== CALL_PHASE.idle && Boolean(peer.avatar);
  const showRemoteBackdrop = !isCompactMode && isVideoScene && !hasRemoteVideo && Boolean(peer.avatar);
  const compactPrimaryVideo = hasRemoteVideo ? "remote" : hasLocalVideo ? "local" : "fallback";
  state.sizeMode = isCompactMode ? SIZE_MODE.compact : SIZE_MODE.regular;
  refs.shell.dataset.phase = state.phase;
  refs.shell.dataset.media = state.activeMediaType;
  refs.shell.dataset.sizeMode = state.sizeMode;
  refs.shell.dataset.videoScene = String(isVideoScene);
  refs.shell.dataset.incomingPreview = String(showIncomingPreview);
  refs.shell.dataset.compactPrimaryVideo = compactPrimaryVideo;
  refs.name.textContent = peer.name;
  refs.heroLoading.hidden = !showHeroLoading;
  refs.heroAvatar.hidden = showHeroLoading;
  refs.name.hidden = showHeroLoading;
  refs.headline.textContent = getStatusHeadline();
  refs.headline.hidden = isCompactMode || !refs.headline.textContent;
  refs.subline.textContent = statusSubline;
  refs.subline.hidden = isCompactMode || !statusSubline;
  refs.timerBadge.hidden = !topTimerVisible;
  refs.timerBadge.textContent = state.elapsedLabel;
  refs.fullscreenButton.hidden = !showRegularWindowActions;
  refs.compactButton.hidden = !showRegularWindowActions;
  refs.restoreRegularButton.hidden = !showCompactControls;
  updateWindowActionButton(refs.fullscreenButton, {
    icon: getFullscreenToggleIconSvg(),
    title: "\u5168\u5C4F\u5207\u6362"
  });
  updateWindowActionButton(refs.compactButton, {
    icon: getCompactToggleIconSvg(),
    title: "\u5207\u6362\u4E3A\u5C0F\u7A97"
  });
  updateWindowActionButton(refs.restoreRegularButton, {
    icon: getRestoreRegularIconSvg(),
    title: "\u6062\u590D\u5E38\u89C4\u7A97\u53E3"
  });
  refs.hero.hidden = isVideoScene;
  refs.videoScene.hidden = !isVideoScene;
  refs.controlsView.hidden = !(showIncomingActions || showControlBar && !isCompactMode);
  refs.incomingActions.hidden = !showIncomingActions;
  refs.controlBar.hidden = !(showControlBar && !isCompactMode);
  refs.compactControls.hidden = !showCompactControls;
  refs.devicePopover.hidden = !showDevicePopover2;
  refs.devicePopoverHoverBridge.hidden = !showDevicePopover2;
  refs.deviceButton.hidden = !shouldShowDeviceButton();
  refs.cameraButton.hidden = !shouldShowCameraButton();
  refs.incomingCameraButton.hidden = !showIncomingCameraButton;
  refs.compactCameraButton.hidden = !(showCompactControls && state.activeMediaType === CALL_MEDIA.video);
  refs.remotePlaceholder.hidden = hasRemoteVideo || isCompactMode && hasLocalVideo;
  refs.localPreview.hidden = !showLocalPreview;
  refs.localLabel.hidden = showIncomingPreview || isCompactMode;
  refs.heroNotice.hidden = isVideoScene || !noticeText || isCompactMode;
  refs.videoNotice.hidden = !isVideoScene || !noticeText || isCompactMode;
  refs.heroNotice.textContent = noticeText;
  refs.videoNotice.textContent = noticeText;
  refs.remoteWaiting.textContent = "";
  refs.remoteWaiting.hidden = true;
  refs.videoLabel.textContent = peer.name;
  refs.videoSubtitle.textContent = "";
  refs.videoSubtitle.hidden = isCompactMode || !refs.videoSubtitle.textContent;
  refs.remoteStatus.hidden = isCompactMode || remoteStatusBadges.length === 0;
  refs.remoteStatus.innerHTML = remoteStatusBadges.map((text) => `<div class="desktop-call-status-chip">${escapeHtml(text)}</div>`).join("");
  updateActionButton(refs.micButton, {
    active: state.audioEnabled,
    label: "\u9EA6\u514B\u98CE",
    icon: state.audioEnabled ? "micOn" : "micOff",
    expanded: state.activeDevicePopover === DEVICE_TYPE.microphone
  });
  updateActionButton(refs.deviceButton, {
    active: state.speakerEnabled,
    label: getDeviceTypeLabel(DEVICE_TYPE.speaker),
    icon: state.speakerEnabled ? "speakerOn" : "speakerOff",
    expanded: state.activeDevicePopover === DEVICE_TYPE.speaker
  });
  updateActionButton(refs.cameraButton, {
    active: state.videoEnabled,
    label: getDeviceTypeLabel(DEVICE_TYPE.camera),
    icon: state.videoEnabled ? "cameraOn" : "cameraOff",
    expanded: state.activeDevicePopover === DEVICE_TYPE.camera
  });
  updateActionButton(refs.incomingCameraButton, {
    active: state.videoEnabled,
    label: getDeviceTypeLabel(DEVICE_TYPE.camera),
    icon: state.videoEnabled ? "cameraOn" : "cameraOff",
    expanded: state.activeDevicePopover === DEVICE_TYPE.camera
  });
  updateActionButton(refs.compactMicButton, {
    active: state.audioEnabled,
    label: "",
    icon: state.audioEnabled ? "micOn" : "micOff"
  });
  updateActionButton(refs.compactSpeakerButton, {
    active: state.speakerEnabled,
    label: "",
    icon: state.speakerEnabled ? "speakerOn" : "speakerOff"
  });
  updateActionButton(refs.compactCameraButton, {
    active: state.videoEnabled,
    label: "",
    icon: state.videoEnabled ? "cameraOn" : "cameraOff"
  });
  updateActionButton(refs.compactHangupButton, {
    active: false,
    label: "",
    icon: "hangup"
  });
  syncAvatar(refs.heroAvatar, refs.heroAvatarImage, refs.heroAvatarInitials, peer.avatar, peer.name);
  syncAvatar(
    refs.remoteAvatar,
    refs.remoteAvatarImage,
    refs.remoteAvatarInitials,
    peer.avatar,
    peer.name
  );
  syncBackdrop(refs.heroBackdrop, showHeroBackdrop ? peer.avatar : "");
  syncBackdrop(refs.remoteBackdrop, showRemoteBackdrop ? peer.avatar : "");
  refs.hero.dataset.backdrop = String(showHeroBackdrop);
  refs.remotePlaceholder.dataset.backdrop = String(showRemoteBackdrop);
  renderDevicePopover();
  syncSpeakerOutputState();
  emitStateSnapshot();
}
function mountShell() {
  root.innerHTML = `
    <style>
    <style>${DESKTOP_CALL_STYLES}</style>
    <div class="desktop-call-shell" data-desktop-call-shell="true">
      <div class="desktop-call-timer" id="timer-badge" hidden>00:00</div>
      <div class="desktop-call-window-actions" id="window-actions">
        <div class="desktop-call-window-action-stack">
          <button
            class="desktop-call-window-action"
            id="button-toggle-fullscreen"
            type="button"
            data-action="toggle-fullscreen"
            aria-label="\u5168\u5C4F\u5207\u6362"
            title="\u5168\u5C4F\u5207\u6362"
            hidden
          >
            <span data-role="icon">${getFullscreenToggleIconSvg()}</span>
          </button>
          <button
            class="desktop-call-window-action"
            id="button-toggle-compact"
            type="button"
            data-action="toggle-compact-mode"
            aria-label="\u5207\u6362\u4E3A\u5C0F\u7A97"
            title="\u5207\u6362\u4E3A\u5C0F\u7A97"
            hidden
          >
            <span data-role="icon">${getCompactToggleIconSvg()}</span>
          </button>
        </div>
        <button
          class="desktop-call-window-action"
          id="button-restore-regular"
          type="button"
          data-action="restore-regular-window"
          aria-label="\u6062\u590D\u5E38\u89C4\u7A97\u53E3"
          title="\u6062\u590D\u5E38\u89C4\u7A97\u53E3"
          hidden
        >
          <span data-role="icon">${getRestoreRegularIconSvg()}</span>
        </button>
      </div>

      <div class="desktop-call-device-popover-hover-bridge" id="device-popover-hover-bridge" hidden></div>

      <section class="desktop-call-device-popover" id="device-popover" hidden>
        <div class="desktop-call-device-title" id="device-popover-title">\u8BBE\u5907\u5207\u6362</div>
        <button class="desktop-call-device-toggle" id="device-popover-toggle" type="button">
          \u5F00\u542F\u8BBE\u5907
        </button>
        <div class="desktop-call-device-list" id="device-popover-list" hidden></div>
        <div class="desktop-call-device-empty" id="device-popover-empty" hidden>\u672A\u68C0\u6D4B\u5230\u8BBE\u5907</div>
      </section>

      <div class="desktop-call-remote-status" id="remote-status" hidden></div>

      <div class="desktop-call-video-local" id="local-preview" hidden>
        <div class="desktop-call-video-surface" id="${LOCAL_VIDEO_ID}"></div>
        <div class="desktop-call-local-label" id="local-label">\u6211</div>
      </div>

      <section class="desktop-call-hero" id="hero-view">
        <div class="desktop-call-backdrop desktop-call-hero-backdrop" id="hero-backdrop" hidden></div>
        <div class="desktop-call-hero-content">
          <div class="desktop-call-loading" id="hero-loading" hidden>
            <div class="desktop-call-loading-ring"></div>
            <div class="desktop-call-loading-core" aria-hidden="true">
              <span class="desktop-call-loading-dot"></span>
              <span class="desktop-call-loading-dot"></span>
              <span class="desktop-call-loading-dot"></span>
            </div>
          </div>
          <div class="desktop-call-avatar" data-size="large" id="hero-avatar">
            <img id="hero-avatar-image" alt="" hidden />
            <div class="desktop-call-avatar-initials" id="hero-avatar-initials">J</div>
          </div>
          <div class="desktop-call-name" id="call-name">\u684C\u9762\u901A\u8BDD</div>
          <div class="desktop-call-headline" id="call-headline">\u6B63\u5728\u521D\u59CB\u5316\u684C\u9762\u901A\u8BDD...</div>
          <div class="desktop-call-subline" id="call-subline">\u6B63\u5728\u8FDE\u63A5\u97F3\u89C6\u9891\u670D\u52A1</div>
          <div class="desktop-call-notice desktop-call-hero-notice" id="hero-notice" hidden></div>
        </div>
      </section>

      <section class="desktop-call-video-scene" id="video-scene" hidden>
        <div class="desktop-call-video-remote">
          <div class="desktop-call-video-surface" id="${REMOTE_VIDEO_ID}"></div>
          <div class="desktop-call-video-overlay" id="remote-placeholder">
            <div class="desktop-call-backdrop desktop-call-remote-backdrop" id="remote-backdrop" hidden></div>
            <div class="desktop-call-video-overlay-card">
              <div class="desktop-call-avatar" data-size="large" id="remote-avatar">
                <img id="remote-avatar-image" alt="" hidden />
                <div class="desktop-call-avatar-initials" id="remote-avatar-initials">J</div>
              </div>
              <div class="desktop-call-video-title" id="video-label">Jotmo \u7528\u6237</div>
              <div class="desktop-call-video-subtitle" id="video-subtitle">\u89C6\u9891\u901A\u8BDD\u4E2D</div>
              <div class="desktop-call-video-subtitle" id="remote-waiting">\u7B49\u5F85\u5BF9\u65B9\u753B\u9762\u63A5\u5165</div>
            </div>
          </div>
        </div>
        <div class="desktop-call-notice" id="video-notice" hidden></div>
      </section>

      <section class="desktop-call-controls" id="controls-view" hidden>
        <div class="desktop-call-action-row" id="incoming-actions" hidden>
          <button class="desktop-call-button" data-tone="danger" data-action="reject">
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("reject")}</span>
            <span class="desktop-call-button-label">\u62D2\u7EDD</span>
          </button>
          <button
            class="desktop-call-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-camera-popover"
            data-device-popover-trigger="true"
            id="button-incoming-camera"
            hidden
          >
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("cameraOff")}</span>
            <span class="desktop-call-button-label" data-role="label">\u6444\u50CF\u5934</span>
          </button>
          <button class="desktop-call-button" data-tone="positive" data-action="accept">
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("accept")}</span>
            <span class="desktop-call-button-label">\u63A5\u542C</span>
          </button>
        </div>

        <div class="desktop-call-live-row" id="control-bar" hidden>
          <button
            class="desktop-call-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-microphone-popover"
            data-device-popover-trigger="true"
            id="button-toggle-mic"
          >
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("micOff")}</span>
            <span class="desktop-call-button-label" data-role="label">\u9EA6\u514B\u98CE</span>
          </button>
          <button
            class="desktop-call-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-speaker-popover"
            data-device-popover-trigger="true"
            id="button-devices"
          >
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("speakerOn")}</span>
            <span class="desktop-call-button-label" data-role="label">\u626C\u58F0\u5668</span>
          </button>
          <button
            class="desktop-call-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-camera-popover"
            data-device-popover-trigger="true"
            id="button-toggle-camera"
          >
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("cameraOff")}</span>
            <span class="desktop-call-button-label" data-role="label">\u6444\u50CF\u5934</span>
          </button>
          <button class="desktop-call-button" data-tone="danger" data-action="hangup">
            <span class="desktop-call-button-icon" data-role="icon">${getIconSvg("hangup")}</span>
            <span class="desktop-call-button-label">\u6302\u65AD</span>
          </button>
        </div>
      </section>

      <section class="desktop-call-compact-controls" id="compact-controls" hidden>
        <div class="desktop-call-compact-row">
          <button
            class="desktop-call-compact-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-microphone-popover"
            id="button-compact-mic"
          >
            <span class="desktop-call-compact-button-icon" data-role="icon">${getIconSvg("micOff")}</span>
          </button>
          <button
            class="desktop-call-compact-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-speaker-popover"
            id="button-compact-speaker"
          >
            <span class="desktop-call-compact-button-icon" data-role="icon">${getIconSvg("speakerOn")}</span>
          </button>
          <button
            class="desktop-call-compact-button"
            data-tone="neutral"
            data-active="false"
            data-action="open-camera-popover"
            id="button-compact-camera"
            hidden
          >
            <span class="desktop-call-compact-button-icon" data-role="icon">${getIconSvg("cameraOff")}</span>
          </button>
        </div>
        <div class="desktop-call-compact-row">
          <button
            class="desktop-call-compact-button"
            data-tone="danger"
            data-action="hangup"
            id="button-compact-hangup"
          >
            <span class="desktop-call-compact-button-icon" data-role="icon">${getIconSvg("hangup")}</span>
          </button>
        </div>
      </section>
    </div>
  `;
  refs.shell = root.querySelector(".desktop-call-shell");
  refs.hero = document.getElementById("hero-view");
  refs.videoScene = document.getElementById("video-scene");
  refs.name = document.getElementById("call-name");
  refs.headline = document.getElementById("call-headline");
  refs.subline = document.getElementById("call-subline");
  refs.timerBadge = document.getElementById("timer-badge");
  refs.devicePopoverHoverBridge = document.getElementById("device-popover-hover-bridge");
  refs.devicePopover = document.getElementById("device-popover");
  refs.devicePopoverTitle = document.getElementById("device-popover-title");
  refs.devicePopoverToggle = document.getElementById("device-popover-toggle");
  refs.devicePopoverList = document.getElementById("device-popover-list");
  refs.devicePopoverEmpty = document.getElementById("device-popover-empty");
  refs.remoteStatus = document.getElementById("remote-status");
  refs.heroNotice = document.getElementById("hero-notice");
  refs.videoNotice = document.getElementById("video-notice");
  refs.heroBackdrop = document.getElementById("hero-backdrop");
  refs.heroLoading = document.getElementById("hero-loading");
  refs.heroAvatar = document.getElementById("hero-avatar");
  refs.heroAvatarImage = document.getElementById("hero-avatar-image");
  refs.heroAvatarInitials = document.getElementById("hero-avatar-initials");
  refs.remoteBackdrop = document.getElementById("remote-backdrop");
  refs.remoteAvatar = document.getElementById("remote-avatar");
  refs.remoteAvatarImage = document.getElementById("remote-avatar-image");
  refs.remoteAvatarInitials = document.getElementById("remote-avatar-initials");
  refs.remotePlaceholder = document.getElementById("remote-placeholder");
  refs.remoteSurface = document.getElementById(REMOTE_VIDEO_ID);
  refs.remoteWaiting = document.getElementById("remote-waiting");
  refs.videoLabel = document.getElementById("video-label");
  refs.videoSubtitle = document.getElementById("video-subtitle");
  refs.localPreview = document.getElementById("local-preview");
  refs.localLabel = document.getElementById("local-label");
  refs.incomingActions = document.getElementById("incoming-actions");
  refs.controlBar = document.getElementById("control-bar");
  refs.controlsView = document.getElementById("controls-view");
  refs.fullscreenButton = document.getElementById("button-toggle-fullscreen");
  refs.compactButton = document.getElementById("button-toggle-compact");
  refs.restoreRegularButton = document.getElementById("button-restore-regular");
  refs.micButton = document.getElementById("button-toggle-mic");
  refs.cameraButton = document.getElementById("button-toggle-camera");
  refs.incomingCameraButton = document.getElementById("button-incoming-camera");
  refs.deviceButton = document.getElementById("button-devices");
  refs.compactControls = document.getElementById("compact-controls");
  refs.compactMicButton = document.getElementById("button-compact-mic");
  refs.compactSpeakerButton = document.getElementById("button-compact-speaker");
  refs.compactCameraButton = document.getElementById("button-compact-camera");
  refs.compactHangupButton = document.getElementById("button-compact-hangup");
  root.querySelectorAll("[data-action]").forEach((node) => {
    node.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const action = safeString(node.dataset.action);
      if (!action) {
        return;
      }
      try {
        switch (action) {
          case "accept":
            await acceptIncomingCall();
            return;
          case "reject":
            await rejectIncomingCall();
            return;
          case "hangup":
            await hangupCall();
            return;
          case "toggle-fullscreen":
            await requestToggleFullscreen();
            return;
          case "toggle-compact-mode":
          case "restore-regular-window":
            await requestToggleCompactMode(action);
            return;
          case "hide-window":
            await requestHideWindow();
            return;
          case "open-microphone-popover":
            await toggleMicrophone();
            return;
          case "open-speaker-popover":
            await toggleSpeaker();
            return;
          case "open-camera-popover":
            await toggleCamera();
            return;
          default:
            return;
        }
      } catch (error) {
        if (isPermissionError(error)) {
          emitPermissionDenied(error);
          return;
        }
        emitFatalError(error, "\u684C\u9762\u901A\u8BDD\u64CD\u4F5C\u5931\u8D25");
      }
    });
  });
  refs.devicePopoverToggle.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const deviceType = safeString(event.currentTarget.dataset.deviceType);
    if (!deviceType) {
      return;
    }
    try {
      if (deviceType === DEVICE_TYPE.microphone) {
        await toggleMicrophone();
      } else if (deviceType === DEVICE_TYPE.camera) {
        await toggleCamera();
      } else if (deviceType === DEVICE_TYPE.speaker) {
        await toggleSpeaker();
      }
    } catch (error) {
      if (isPermissionError(error)) {
        emitPermissionDenied(error);
        return;
      }
      emitFatalError(error, "\u8BBE\u5907\u72B6\u6001\u5207\u6362\u5931\u8D25");
    }
  });
  refs.devicePopoverList.addEventListener("click", async (event) => {
    const item = event.target.closest("[data-device-id]");
    if (!item) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    await switchDevice(item.dataset.deviceType, item.dataset.deviceId);
  });
  const bindDevicePopoverHover = (node, deviceType) => {
    if (!node) {
      return;
    }
    node.addEventListener("mouseenter", () => {
      openDevicePopoverOnHover(deviceType);
    });
    node.addEventListener("mouseleave", () => {
      scheduleDevicePopoverClose(deviceType);
    });
    node.addEventListener("focusin", () => {
      openDevicePopoverOnHover(deviceType);
    });
    node.addEventListener("focusout", () => {
      scheduleDevicePopoverClose(deviceType);
    });
  };
  bindDevicePopoverHover(refs.micButton, DEVICE_TYPE.microphone);
  bindDevicePopoverHover(refs.deviceButton, DEVICE_TYPE.speaker);
  bindDevicePopoverHover(refs.cameraButton, DEVICE_TYPE.camera);
  bindDevicePopoverHover(refs.incomingCameraButton, DEVICE_TYPE.camera);
  const keepDevicePopoverOpen = () => {
    clearDevicePopoverCloseTimer();
  };
  const scheduleActiveDevicePopoverClose = () => {
    scheduleDevicePopoverClose();
  };
  refs.devicePopover.addEventListener("mouseenter", keepDevicePopoverOpen);
  refs.devicePopover.addEventListener("mouseleave", scheduleActiveDevicePopoverClose);
  refs.devicePopoverHoverBridge.addEventListener("mouseenter", keepDevicePopoverOpen);
  refs.devicePopoverHoverBridge.addEventListener("mouseleave", scheduleActiveDevicePopoverClose);
  refs.shell.addEventListener("click", (event) => {
    if (!state.activeDevicePopover) {
      return;
    }
    if (event.target.closest("#device-popover")) {
      return;
    }
    if (event.target.closest("[data-device-popover-trigger='true']")) {
      return;
    }
    clearDevicePopoverCloseTimer();
    state.activeDevicePopover = "";
    render();
  });
  refs.shell.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });
  window.addEventListener("resize", () => {
    if (isCompactSizeMode() && state.activeDevicePopover) {
      state.activeDevicePopover = "";
    }
    if (state.activeDevicePopover && !refs.devicePopover?.hidden) {
      positionDevicePopover();
    }
    render();
  });
  render();
}
  return {
    captureRuntimeSnapshot,
    installEmbeddedMediaPresentationGuard,
    guardEmbeddedVideoPlaybackTree,
    clearTickTimer,
    updateElapsedLabel,
    ensureTickTimer,
    stopTickTimer,
    getDisplayPeer,
    isCompactSizeMode,
    renderTimerOnly,
    render,
    mountShell
  };
}
