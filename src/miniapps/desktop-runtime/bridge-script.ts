import {
  MINIAPP_AUDIT_DARK_THEME,
  MINIAPP_AUDIT_LIGHT_THEME,
  buildDesktopAppShellBaselineCSS,
  buildLiveDomAuditEvaluatorSource,
  buildThemeVariablesCss,
} from '../audit-probe.js'
import { ARKME_UI_CSS } from '../native-ui.generated.js'
import {
  MINIAPP_VIEWPORT_BREAKPOINTS,
  type MiniAppDisplayDeclaration,
  type MiniAppPrivacyTier,
} from '../types.js'
import {
  COMPANION_DOM_PROBE_PROTOCOL_VERSION,
  buildDesktopCompanionDOMProbeEvaluatorSource,
} from '../../miniapp-companion-perception.js'
import { DEFAULT_THEME_TOKENS } from './types.js'

export function buildDesktopBridgeScript(
  sessionId: string,
  launchParams?: Record<string, string>,
  display?: MiniAppDisplayDeclaration,
  options?: { isSystemApp?: boolean; bootstrap?: Record<string, unknown>; privacyTier?: MiniAppPrivacyTier; bootCache?: Record<string, string>; bootCacheEpoch?: number },
): string {
  const layoutMode = display?.layout === 'responsive' ? 'responsive' : 'compact'
  const isImmersive = display?.immersive === true
  const initialThemeMode = display?.theme === 'dark' ? 'dark' : 'light'
  const isSystemApp = options?.isSystemApp === true
  const isStrictIsolated = options?.privacyTier === 'strict_isolated'
  const bootstrapSnippet = options?.bootstrap
    ? `  try { window.__ARKME_BOOTSTRAP__ = ${JSON.stringify(options.bootstrap)}; } catch (_) {}\n`
    : ''
  const strictFlagSnippet = isStrictIsolated
    ? '  try { window.__JOTMO_COMPANION_STRICT_ISOLATED__ = true; } catch (_) {}\n'
    : ''
  const bootEpochSnippet = !isStrictIsolated && typeof options?.bootCacheEpoch === 'number' && Number.isFinite(options.bootCacheEpoch)
    ? `  try { window.__ARKME_BOOT_CACHE_EPOCH__ = ${Math.trunc(options.bootCacheEpoch)}; } catch (_) {}\n`
    : ''
  const bootCacheSnippet = !isStrictIsolated && options?.bootCache && Object.keys(options.bootCache).length > 0
    ? `  try { window.__ARKME_BOOT_CACHE__ = ${JSON.stringify(options.bootCache)}; } catch (_) {}\n`
    : ''
  return `(function () {
  if (typeof window === 'undefined') return;
  try {
    var proto = window.location && window.location.protocol;
    if (proto === 'about:' || proto === 'data:' || proto === 'blob:') return;
  } catch (_) {
    return;
  }
  if (window.__ARKME_DESKTOP_MP_INSTALLED__) return;
  window.__ARKME_DESKTOP_MP_INSTALLED__ = true;
${strictFlagSnippet}${bootstrapSnippet}${bootEpochSnippet}${bootCacheSnippet}

  var SESSION_ID = ${JSON.stringify(sessionId)};
  var IS_STRICT_ISOLATED = ${isStrictIsolated ? 'true' : 'false'};
  var LAUNCH_PARAMS = Object.freeze(${JSON.stringify(launchParams ?? {})});
  var DISPLAY_LAYOUT = ${JSON.stringify(layoutMode)};
  var DISPLAY_IMMERSIVE = ${isImmersive ? 'true' : 'false'};
  var currentThemeMode = (function () {
    try {
      var docEl = typeof document !== 'undefined' && document ? document.documentElement : null;
      if (docEl) {
        var attr = docEl.getAttribute('data-arkme-theme') || docEl.getAttribute('data-scheme') || '';
        if (attr === 'dark' || attr === 'light') return attr;
      }
      var styleEl = typeof document !== 'undefined' && document && document.querySelector
        ? document.querySelector('style[data-arkme-theme][data-arkme-theme-mode]')
        : null;
      var styleMode = styleEl ? styleEl.getAttribute('data-arkme-theme-mode') : '';
      if (styleMode === 'dark' || styleMode === 'light') {
        if (docEl) {
          docEl.setAttribute('data-arkme-theme', styleMode);
          docEl.setAttribute('data-scheme', styleMode);
        }
        return styleMode;
      }
    } catch (_) {}
    return ${JSON.stringify(initialThemeMode)};
  })();
  var hostSizeMode = DISPLAY_LAYOUT === 'responsive' ? 'wide' : 'compact';
  var layoutGen = 0;
  var lastLayoutKey = '';
  var layoutSyncFrame = 0;
  var layoutSyncTimer = 0;
  var layoutObserver = null;
  var MAX_STORAGE_BATCH_KEYS = 20;
  var MAX_STORAGE_BATCH_BYTES = 192 * 1024;
  var DEFAULT_TIMEOUT_MS = 15000;
  var AI_TIMEOUT_MS = 70000;
  var MODAL_TIMEOUT_MS = 120000;
  var MAX_RATE_LIMIT_RETRIES = 2;

  var SIZE_CLASS_BREAKPOINTS = ${JSON.stringify(MINIAPP_VIEWPORT_BREAKPOINTS)};
  function computeSizeClass(vw) {
    if (vw >= SIZE_CLASS_BREAKPOINTS.expanded) return 'expanded';
    if (vw >= SIZE_CLASS_BREAKPOINTS.medium) return 'medium';
    return 'compact';
  }

  function readPointerFine() {
    try {
      return !!(window.matchMedia && window.matchMedia('(pointer: fine)').matches);
    } catch (_) {
      return true;
    }
  }

  function readHoverCapable() {
    try {
      return !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);
    } catch (_) {
      return true;
    }
  }

  function readLayoutSnapshot() {
    var docEl = typeof document !== 'undefined' && document ? document.documentElement : null;
    var vw = Math.max(0, Math.round((docEl && docEl.clientWidth) || window.innerWidth || 0));
    var vh = Math.max(0, Math.round((docEl && docEl.clientHeight) || window.innerHeight || 0));
    var sizeClass = computeSizeClass(vw);
    return {
      viewport_width: vw,
      viewport_height: vh,
      safe_area: { top: 0, bottom: 0, left: 0, right: 0 },
      capsule_rect: { x: 0, y: 0, width: 0, height: 0 },
      orientation: vw > vh ? 'landscape' : 'portrait',
      immersive: DISPLAY_IMMERSIVE,
      size_class: sizeClass,
      host_kind: 'desktop',
      layout_mode: DISPLAY_LAYOUT,
      size_mode: hostSizeMode
    };
  }

  function readDeviceInfo() {
    var layout = readLayoutSnapshot();
    var nav = typeof navigator !== 'undefined' && navigator ? navigator : null;
    var reduced = false;
    try { reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) {}
    var tz = 'UTC';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) {}
    return {
      platform: 'desktop-preview',
      host_kind: 'desktop',
      os_version: String((nav && nav.platform) || 'desktop'),
      screen_width: layout.viewport_width,
      screen_height: layout.viewport_height,
      dpr: Number(window.devicePixelRatio || 1),
      language: String((nav && nav.language) || 'zh-CN'),
      timezone: tz,
      online: nav && typeof nav.onLine === 'boolean' ? nav.onLine : true,
      dark_mode: currentThemeMode === 'dark',
      reduced_motion: reduced,
      pointer: readPointerFine() ? 'fine' : 'coarse',
      hover: readHoverCapable(),
      size_class: layout.size_class
    };
  }

  function applyLayoutToDocument(snap) {
    try {
      var docEl = typeof document !== 'undefined' && document ? document.documentElement : null;
      if (!docEl) return;
      docEl.setAttribute('data-arkme-host', 'desktop');
      docEl.setAttribute('data-arkme-layout-mode', snap.layout_mode);
      docEl.setAttribute('data-arkme-size-class', snap.size_class);
      docEl.setAttribute('data-arkme-size-mode', snap.size_mode);
      if (docEl.style) {
        if (snap.viewport_width > 0) docEl.style.setProperty('--arkme-viewport-width', snap.viewport_width + 'px');
        if (snap.viewport_height > 0) docEl.style.setProperty('--arkme-viewport-height', snap.viewport_height + 'px');
      }
    } catch (_) {}
  }

  function syncLayoutSnapshot(emitEvent) {
    var snap = readLayoutSnapshot();
    applyLayoutToDocument(snap);
    var key = snap.viewport_width + 'x' + snap.viewport_height + '|' + snap.size_class + '|' + snap.size_mode + '|' + snap.orientation;
    if (key === lastLayoutKey) return snap;
    var hadPrev = lastLayoutKey !== '';
    lastLayoutKey = key;
    layoutGen += 1;
    notifyParent({
      __arkme_miniapp_layout_metrics__: true,
      sessionId: SESSION_ID,
      instanceId: epoch,
      viewportWidth: snap.viewport_width,
      viewportHeight: snap.viewport_height,
      sizeClass: snap.size_class,
      sizeMode: snap.size_mode,
      layoutGen: layoutGen
    });
    if (emitEvent && hadPrev) {
      dispatch({ v: 1, type: 'event', source: 'host', target: 'web', event: 'layout.changed', payload: snap });
    }
    return snap;
  }

  function scheduleLayoutSync(emitEvent) {
    if (typeof window.requestAnimationFrame === 'function') {
      if (layoutSyncFrame) return;
      layoutSyncFrame = window.requestAnimationFrame(function () {
        layoutSyncFrame = 0;
        syncLayoutSnapshot(emitEvent !== false);
      });
      return;
    }
    if (layoutSyncTimer) return;
    layoutSyncTimer = setTimeout(function () {
      layoutSyncTimer = 0;
      syncLayoutSnapshot(emitEvent !== false);
    }, 16);
  }

  var pending = new Map();
  var listeners = new Map();
  var seq = 0;
  var epoch = Math.random().toString(36).slice(2, 8);
  var externalReceiver = typeof window.__ARKME_BRIDGE_RECEIVE__ === 'function' ? window.__ARKME_BRIDGE_RECEIVE__ : null;
  var encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function byteLength(str) {
    if (encoder) return encoder.encode(str).byteLength;
    return unescape(encodeURIComponent(str)).length;
  }

  function notifyParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, '*');
      }
    } catch (_) {}
  }

  function makeBridgeError(code, message, meta) {
    var err = new Error(message || 'Bridge call failed');
    err.name = 'MiniAppBridgeError';
    err.code = code || 'upstream_unavailable';
    err.meta = meta || {};
    return err;
  }

  var pendingDataChangedOrder = [];
  var pendingDataChangedByCategory = Object.create(null);

  function clonePayload(entry) {
    var out = Object.assign({}, entry);
    if (Array.isArray(entry.collections)) out.collections = entry.collections.slice();
    if (Array.isArray(entry.entity_uids)) out.entity_uids = entry.entity_uids.slice();
    return out;
  }

  function mergeUniqueStrings(a, b) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < a.length; i += 1) {
      if (typeof a[i] === 'string' && !seen[a[i]]) { seen[a[i]] = true; out.push(a[i]); }
    }
    for (var j = 0; j < b.length; j += 1) {
      if (typeof b[j] === 'string' && !seen[b[j]]) { seen[b[j]] = true; out.push(b[j]); }
    }
    return out;
  }

  function mergePendingDataChanged(next) {
    if (!next || typeof next !== 'object') return;
    var cat = (typeof next.category === 'string' && next.category.trim() !== '') ? next.category.trim() : 'unknown';
    var existing = pendingDataChangedByCategory[cat];
    if (cat === 'collection') {
      var nextCols = Array.isArray(next.collections) ? next.collections : (Array.isArray(next.entity_uids) ? next.entity_uids : []);
      var nextSeq = typeof next.latest_seq === 'number' && isFinite(next.latest_seq) ? next.latest_seq : 0;
      var nextFull = next.full_resync_required === true;
      if (!existing) {
        pendingDataChangedOrder.push(cat);
        var created = Object.assign({}, next, {
          category: 'collection',
          collections: mergeUniqueStrings(nextCols, []),
          entity_uids: mergeUniqueStrings(nextCols, []),
          latest_seq: nextSeq
        });
        if (nextFull) created.full_resync_required = true;
        else delete created.full_resync_required;
        pendingDataChangedByCategory[cat] = created;
        return;
      }
      var mergedCols = mergeUniqueStrings(existing.collections || [], nextCols);
      var mergedFull = existing.full_resync_required === true || nextFull;
      var mergedSeq = nextFull ? nextSeq : Math.max(existing.latest_seq || 0, nextSeq);
      var updated = Object.assign({}, existing, next, {
        category: 'collection',
        collections: mergedCols,
        entity_uids: mergedCols.slice(),
        latest_seq: mergedSeq
      });
      if (mergedFull) updated.full_resync_required = true;
      else delete updated.full_resync_required;
      pendingDataChangedByCategory[cat] = updated;
      return;
    }

    var nextUids = Array.isArray(next.entity_uids) ? next.entity_uids : [];
    if (!existing) {
      pendingDataChangedOrder.push(cat);
      var nonCol = Object.assign({}, next);
      if (typeof next.category === 'string' && next.category.trim() !== '') nonCol.category = cat;
      if (Array.isArray(next.entity_uids)) nonCol.entity_uids = mergeUniqueStrings(nextUids, []);
      pendingDataChangedByCategory[cat] = nonCol;
      return;
    }
    var mergedUids = mergeUniqueStrings(existing.entity_uids || [], nextUids);
    var updatedNonCol = Object.assign({}, existing, next);
    if (typeof next.category === 'string' && next.category.trim() !== '') updatedNonCol.category = cat;
    if (mergedUids.length > 0 || Array.isArray(existing.entity_uids) || Array.isArray(next.entity_uids)) {
      updatedNonCol.entity_uids = mergedUids;
    }
    pendingDataChangedByCategory[cat] = updatedNonCol;
  }

  function snapshotPendingDataChanged() {
    var list = [];
    for (var i = 0; i < pendingDataChangedOrder.length; i += 1) {
      var entry = pendingDataChangedByCategory[pendingDataChangedOrder[i]];
      if (entry) list.push(clonePayload(entry));
    }
    return list;
  }

  function clearPendingDataChanged() {
    pendingDataChangedOrder = [];
    pendingDataChangedByCategory = Object.create(null);
  }

  function handleIncoming(msg) {
    if (!msg || msg.v !== 1 || msg.source !== 'host') return;
    if (msg.type === 'event' || msg.type === 'capabilities') {
      var name = msg.type === 'event' ? (msg.event || msg.method || '') : (msg.method || 'capabilities.changed');
      var data = msg.type === 'event' ? (msg.payload || msg.params || {}) : (msg.params || {});
      var set = listeners.get(name);
      if (!set || set.size === 0) {
        if (msg.type === 'event' && name === 'data.changed') {
          mergePendingDataChanged(data);
        }
        return;
      }
      set.forEach(function (fn) { try { fn(data); } catch (_) {} });
      return;
    }
    if (msg.type === 'response' && msg.id) {
      var entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.result && msg.result.ok) {
        entry.resolve(msg.result.data);
      } else {
        var e = msg.result && msg.result.error;
        entry.reject(makeBridgeError(
          e && e.code ? e.code : 'upstream_unavailable',
          e && e.message ? e.message : 'Bridge call failed',
          (msg.result && msg.result.meta) || {}
        ));
      }
    }
  }

  function dispatch(raw) {
    var msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (msg && msg.type === 'event' && msg.event === 'ui.hostModalBusy') {
      externalModalBusy = !!(msg.payload && msg.payload.busy);
      if (externalModalBusy && window.arkmeUI) window.arkmeUI.cancelPending();
      return;
    }
    if (msg && msg.type === 'event' && msg.event === 'ui.pullRefresh') {
      localPullRefresh = true; clearTimeout(localPullRefreshTimer);
      localPullRefreshTimer = setTimeout(function () { localPullRefresh = false; }, 30000);
    }
    try { handleIncoming(msg); } catch (_) {}
    if (typeof externalReceiver === 'function') {
      try { externalReceiver(msg); } catch (_) {}
    }
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.sessionId !== SESSION_ID) return;
    if (data.__arkme_miniapp_bridge_res__ === true) {
      if (data.reply) dispatch(data.reply);
      return;
    }
    if (data.__arkme_miniapp_host_meta__ === true) {
      if (data.sizeMode === 'compact' || data.sizeMode === 'wide' || data.sizeMode === 'maximized') {
        hostSizeMode = data.sizeMode;
        scheduleLayoutSync(true);
      }
      return;
    }
    if (data.__arkme_miniapp_launch_params__ === true && data.launchParams && typeof data.launchParams === 'object') {
      var nextLp = Object.freeze(Object.assign({}, data.launchParams));
      try {
        if (window.mp) window.mp.launchParams = nextLp;
        window.__ARKME_MINIAPP_LAUNCH_PARAMS__ = nextLp;
      } catch (_) {}
      dispatch({ v: 1, type: 'event', source: 'host', target: 'web', event: 'launch.params', payload: nextLp });
      return;
    }
    if (data.__arkme_miniapp_audit_cmd__ === 'set_theme') {
      var mode = data.themeMode === 'dark' ? 'dark' : 'light';
      currentThemeMode = mode;
      var baseTokens = mode === 'dark' ? ${JSON.stringify(MINIAPP_AUDIT_DARK_THEME)} : ${JSON.stringify(MINIAPP_AUDIT_LIGHT_THEME)};
      var tokens = Object.assign({}, baseTokens, { mode: mode, scheme: mode });
      try {
        var docEl = document.documentElement;
        if (docEl) {
          docEl.setAttribute('data-arkme-theme', mode);
          docEl.setAttribute('data-scheme', mode);
        }
        var rootStyle = docEl && docEl.style;
        if (rootStyle) {
          rootStyle.colorScheme = mode;
          rootStyle.setProperty('--arkme-page', tokens.page);
          rootStyle.setProperty('--arkme-surface', tokens.surface);
          rootStyle.setProperty('--arkme-primary-text', tokens.primary_text);
          rootStyle.setProperty('--arkme-secondary-text', tokens.secondary_text);
          rootStyle.setProperty('--arkme-tertiary-text', tokens.tertiary_text);
          rootStyle.setProperty('--arkme-chip', tokens.chip);
          rootStyle.setProperty('--arkme-border', tokens.border);
          rootStyle.setProperty('--arkme-accent', tokens.accent);
        }
      } catch (_) {}
      dispatch({ v: 1, type: 'event', source: 'host', target: 'web', event: 'theme.changed', payload: tokens });
      return;
    }
    if (data.__arkme_miniapp_audit_cmd__ === 'run') {
      try {
        var evaluator = ${buildLiveDomAuditEvaluatorSource()};
        var snapshot = evaluator({
          appName: typeof data.appName === 'string' ? data.appName : '',
          themeMode: data.themeMode === 'dark' ? 'dark' : 'light',
          highlightOverflow: data.highlightOverflow === true,
          backButtonVisible: data.backButtonVisible === true
        });
        notifyParent({
          __arkme_miniapp_audit_result__: true,
          sessionId: SESSION_ID,
          requestId: data.requestId || 0,
          snapshot: snapshot
        });
      } catch (err) {
        notifyParent({
          __arkme_miniapp_audit_event__: true,
          sessionId: SESSION_ID,
          kind: 'page_error',
          detail: 'Live audit failed: ' + String(err && err.message ? err.message : err)
        });
      }
      return;
    }
    if (data.__arkme_miniapp_companion_probe__ === true) {
      if (data.protocolVersion !== ${COMPANION_DOM_PROBE_PROTOCOL_VERSION}) return;
      var probeReqId = typeof data.requestId === 'number' && isFinite(data.requestId) ? data.requestId : 0;
      var probeDocGen = typeof data.docGen === 'number' && isFinite(data.docGen) ? data.docGen : 0;
      if (IS_STRICT_ISOLATED) {
        notifyParent({
          __arkme_miniapp_companion_probe_result__: true,
          sessionId: SESSION_ID,
          protocolVersion: ${COMPANION_DOM_PROBE_PROTOCOL_VERSION},
          requestId: probeReqId,
          docGen: probeDocGen,
          blocked: true,
          snapshot: null
        });
        return;
      }
      try {
        var companionProbe = ${buildDesktopCompanionDOMProbeEvaluatorSource()};
        var companionSnapshot = companionProbe({
          maxNodes: 500,
          maxText: 1050,
          maxActions: 18,
          maxTimeMs: 10
        });
        notifyParent({
          __arkme_miniapp_companion_probe_result__: true,
          sessionId: SESSION_ID,
          protocolVersion: ${COMPANION_DOM_PROBE_PROTOCOL_VERSION},
          requestId: probeReqId,
          docGen: probeDocGen,
          snapshot: companionSnapshot
        });
      } catch (_) {
        notifyParent({
          __arkme_miniapp_companion_probe_result__: true,
          sessionId: SESSION_ID,
          protocolVersion: ${COMPANION_DOM_PROBE_PROTOCOL_VERSION},
          requestId: probeReqId,
          docGen: probeDocGen,
          snapshot: null
        });
      }
      return;
    }
  });

  window.addEventListener('error', function (ev) {
    var msg = String((ev && ev.message) || 'Script error').slice(0, 240);
    if (/localStorage|sessionStorage/i.test(msg) && /security|denied|access/i.test(msg)) {
      notifyParent({
        __arkme_miniapp_audit_event__: true,
        sessionId: SESSION_ID,
        kind: 'local_storage_write',
        detail: msg
      });
    }
    notifyParent({
      __arkme_miniapp_audit_event__: true,
      sessionId: SESSION_ID,
      kind: 'page_error',
      detail: msg
    });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var reason = ev && ev.reason;
    var msg = reason && reason.message ? String(reason.message) : String(reason || 'Unhandled rejection');
    notifyParent({
      __arkme_miniapp_audit_event__: true,
      sessionId: SESSION_ID,
      kind: 'unhandled_rejection',
      detail: msg.slice(0, 240)
    });
  });
  window.addEventListener('securitypolicyviolation', function (ev) {
    notifyParent({
      __arkme_miniapp_audit_event__: true,
      sessionId: SESSION_ID,
      kind: 'csp_violation',
      detail: String((ev.violatedDirective || 'csp') + ' -> ' + (ev.blockedURI || 'inline')).slice(0, 240)
    });
  });
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      var store = window[name];
      if (!store || typeof store.setItem !== 'function') return;
      var origSet = store.setItem.bind(store);
      store.setItem = function (k, v) {
        notifyParent({
          __arkme_miniapp_audit_event__: true,
          sessionId: SESSION_ID,
          kind: 'local_storage_write',
          detail: name + ':' + String(k).slice(0, 64)
        });
        return origSet(k, v);
      };
    } catch (_) {
      // Under opaque sandbox iframe, accessing window.localStorage throws SecurityError;
      // the window 'error' handler above maps Storage SecurityErrors into local_storage_write.
    }
  });

  try {
    Object.defineProperty(window, '__ARKME_BRIDGE_RECEIVE__', {
      configurable: true,
      enumerable: true,
      get: function () { return dispatch; },
      set: function (fn) {
        externalReceiver = typeof fn === 'function' ? fn : null;
        if (externalReceiver && pendingDataChangedOrder.length > 0) {
          var replays = snapshotPendingDataChanged();
          for (var i = 0; i < replays.length; i += 1) {
            try {
              externalReceiver({
                v: 1,
                type: 'event',
                source: 'host',
                target: 'web',
                event: 'data.changed',
                payload: replays[i]
              });
            } catch (_) {}
          }
        }
      }
    });
  } catch (_) {
    window.__ARKME_BRIDGE_RECEIVE__ = dispatch;
  }

  var localUIModal = false, externalModalBusy = false, localPullRefresh = false, localPullRefreshTimer;
  function postEnvelope(rawOrObj) {
    var envelope = typeof rawOrObj === 'string' ? JSON.parse(rawOrObj) : rawOrObj;
    var startedAt = Date.now();
    var method = envelope && envelope.method ? String(envelope.method) : (envelope && envelope.type ? String(envelope.type) : 'unknown');

    if (!window.parent || window.parent === window) {
      if (envelope && envelope.id) {
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: false, data: null, error: { code: 'upstream_unavailable', message: 'MiniApp must run inside Arkme Desktop Player' }, meta: {} }
          });
        });
      }
      return;
    }

    if (envelope && envelope.type === 'request' && (localUIModal || externalModalBusy || ['mp.ui.confirm','mp.ui.actionSheet','mp.ui.pickDate','mp.ui.pickTime','mp.ui.pickOption','mp.ui.setBackButton','mp.ui.stopPullRefresh'].indexOf(method) >= 0)) {
      var p = envelope.params || {}, kind = method.slice(6);
      var work;
      if (localUIModal || externalModalBusy) work = Promise.reject(makeBridgeError('host_busy', '请先完成当前操作'));
      else if (kind === 'setBackButton') {
        if (typeof p.visible !== 'boolean') work = Promise.reject(makeBridgeError('invalid_request', 'visible 须为布尔值'));
        else { notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: p }); work = Promise.resolve({ visible: p.visible }); }
      } else if (kind === 'stopPullRefresh') {
        var wasRefreshing = localPullRefresh; localPullRefresh = false; clearTimeout(localPullRefreshTimer);
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: {} }); work = Promise.resolve({ stopped: wasRefreshing });
      } else if (!window.arkmeUI) work = Promise.reject(makeBridgeError('bridge_unsupported', '预览 UI 尚未就绪'));
      else { localUIModal = true; notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: 'mp.ui.modalState', params: {active:true} });
        work = window.arkmeUI.presentFallback(kind, p).finally(function () { localUIModal = false; notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: 'mp.ui.modalState', params: {active:false} }); }); }
      work.then(function (data) { dispatch({ v:1, type:'response', id:envelope.id, source:'host', target:'web', method:method, result:{ok:true,data:data,error:null,meta:{}} }); }, function (error) { dispatch({ v:1,type:'response',id:envelope.id,source:'host',target:'web',method:method,result:{ok:false,data:null,error:{code:error.code||'handler_error',message:error.message},meta:{}} }); });
      return;
    }

    if (envelope && envelope.type === 'request' && (
      method === 'mp.ui.askArko' ||
      (method === 'mp.ui.openEvidence' && !(envelope.params && typeof envelope.params.kind === 'string' && envelope.params.kind.trim() === 'chat_session'))
    )) {
      notifyParent({
        __arkme_miniapp_ui_req__: true,
        sessionId: SESSION_ID,
        envelope: envelope,
        startedAt: startedAt
      });
      return;
    }

    if (envelope && envelope.type === 'request' && (
      method === 'mp.ui.toast' ||
      method === 'mp.ui.setTitle' ||
      method === 'mp.ui.setOrientation' ||
      method === 'mp.ui.getTheme' ||
      method === 'mp.ui.close' ||
      method === 'mp.ui.shareMiniApp' ||
      method === 'mp.ui.saveImage' ||
      method === 'mp.ui.openPhotoGallery' ||
      method === 'mp.ui.saveHostMedia' ||
      method === 'mp.device.haptic' ||
      method === 'mp.device.getInfo' ||
      method === 'mp.device.getLayout' ||
      method === 'mp.audio.playSfx'
    )) {
      var params = envelope.params || {};
      if (method === 'mp.ui.getTheme') {
        var liveThemeTokens = Object.assign(
          {},
          currentThemeMode === 'dark' ? ${JSON.stringify(MINIAPP_AUDIT_DARK_THEME)} : ${JSON.stringify(MINIAPP_AUDIT_LIGHT_THEME)},
          { mode: currentThemeMode, scheme: currentThemeMode }
        );
        notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: true, data: liveThemeTokens, error: null, meta: {} }
          });
        });
        return;
      }
      if (method === 'mp.ui.setOrientation') {
        var rawOrient = typeof params.orientation === 'string' ? params.orientation.trim().toLowerCase() : '';
        if (rawOrient !== 'portrait' && rawOrient !== 'landscape' && rawOrient !== 'auto') {
          Promise.resolve().then(function () {
            dispatch({
              v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
              result: { ok: false, data: null, error: { code: 'invalid_request', message: 'orientation 仅支持 portrait、landscape 或 auto' }, meta: {} }
            });
          });
          return;
        }
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: { orientation: rawOrient } });
        notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
        Promise.resolve().then(function () {
          dispatch({
            v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
            result: { ok: true, data: { orientation: rawOrient, applied: true }, error: null, meta: {} }
          });
        });
        return;
      }
      if (method === 'mp.ui.saveImage') {
        var imgUrl = params && typeof params.data_url === 'string' ? params.data_url : '';
        var imgPrefix = /^data:image\\/(png|jpeg|webp|gif);base64,/.exec(imgUrl);
        var imgErr = '';
        if (!imgPrefix) {
          imgErr = '仅支持保存 PNG、JPEG、WebP 或 GIF 格式的 base64 图片';
        } else {
          var b64 = imgUrl.slice(imgPrefix[0].length);
          var bLen = b64.length;
          var pad = 0;
          if (bLen > 0 && b64.charCodeAt(bLen - 1) === 61) pad += 1;
          if (bLen >= 2 && b64.charCodeAt(bLen - 2) === 61) pad += 1;
          var decBytes = (bLen / 4) * 3 - pad;
          if (bLen === 0 || bLen % 4 !== 0 || pad > 2 || decBytes <= 0 || decBytes > 20 * 1024 * 1024) {
            imgErr = decBytes > 20 * 1024 * 1024 ? '图片体积过大，已拒绝保存' : '图片 base64 编码无效，已拒绝保存';
          } else {
            for (var bi = 0; bi < bLen - pad; bi += 1) {
              var cc = b64.charCodeAt(bi);
              if (!((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 43 || cc === 47)) {
                imgErr = '图片 base64 编码无效，已拒绝保存';
                break;
              }
            }
          }
        }
        if (imgErr) {
          notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: false, durationMs: Date.now() - startedAt });
          Promise.resolve().then(function () {
            dispatch({
              v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
              result: { ok: false, data: null, error: { code: 'invalid_request', message: imgErr }, meta: {} }
            });
          });
          return;
        }
      }
      if (method.indexOf('mp.ui.') === 0) {
        notifyParent({ __arkme_miniapp_ui__: true, sessionId: SESSION_ID, method: method, params: params });
      }
      var data = method === 'mp.ui.toast' ? { shown: true }
        : method === 'mp.ui.setTitle' ? { title: String(params.title || '') }
        : method === 'mp.ui.close' ? { closed: true }
        : method === 'mp.ui.saveImage' ? { saved: true }
        : method === 'mp.ui.openPhotoGallery' ? { opened: true }
        : method === 'mp.ui.saveHostMedia' ? { saved: true }
        : method === 'mp.device.haptic' ? { ok: true, supported: false }
        : method === 'mp.device.getInfo' ? readDeviceInfo()
        : method === 'mp.device.getLayout' ? syncLayoutSnapshot(false)
        : method === 'mp.audio.playSfx' ? { ok: true, supported: false }
        : { shared: true };
      notifyParent({ __arkme_miniapp_diag__: true, sessionId: SESSION_ID, method: method, ok: true, durationMs: Date.now() - startedAt });
      Promise.resolve().then(function () {
        dispatch({
          v: 1, type: 'response', id: envelope.id, source: 'host', target: 'web', method: method,
          result: { ok: true, data: data, error: null, meta: {} }
        });
      });
      return;
    }

    notifyParent({
      __arkme_miniapp_bridge_req__: true,
      sessionId: SESSION_ID,
      envelope: envelope,
      startedAt: startedAt
    });
  }

  window.webkit = window.webkit || {};
  window.webkit.messageHandlers = window.webkit.messageHandlers || {};
  window.webkit.messageHandlers.ArkmeMiniAppBridge = {
    postMessage: function (payload) { postEnvelope(payload); }
  };

  function defaultTimeoutFor(method) {
    if (['mp.ui.confirm','mp.ui.actionSheet','mp.ui.pickDate','mp.ui.pickTime','mp.ui.pickOption'].indexOf(method) >= 0) return 600000;
    if (method === 'mp.ai.complete') return AI_TIMEOUT_MS;
    if (
      method.indexOf('mp.media.') === 0 ||
      method === 'mp.notification.requestPermission' ||
      method === 'mp.data.arrangement.delete' ||
      method === 'mp.data.arrangement.update' ||
      method === 'mp.data.arrangement.transition' ||
      method === 'mp.data.record.create' ||
      method === 'mp.data.event.rule.confirm' ||
      method === 'mp.data.event.rule.delete' ||
      method === 'mp.data.event.process.recalibrate' ||
      method === 'mp.data.entity.delete' ||
      method === 'mp.data.entity.cleanup.applyReversible' ||
      method === 'mp.data.entity.cleanup.mergeDuplicates' ||
      method === 'mp.data.entity.cleanup.rollback'
    ) return MODAL_TIMEOUT_MS;
    return DEFAULT_TIMEOUT_MS;
  }

  function callOnce(method, params, timeoutMs) {
    seq += 1;
    var id = 'mp_desktop_' + epoch + '_' + seq;
    var waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : defaultTimeoutFor(method);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        pending.delete(id);
        reject(makeBridgeError('timeout', 'Bridge request timed out: ' + method, {}));
      }, waitMs);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      postEnvelope({
        v: 1, type: 'request', id: id, source: 'web', target: 'host',
        method: method, params: params === undefined ? {} : params
      });
    });
  }

  function call(method, params, timeoutMs) {
    var attempt = 0;
    function run() {
      return callOnce(method, params, timeoutMs).catch(function (err) {
        if (err && err.code === 'rate_limited' && attempt < MAX_RATE_LIMIT_RETRIES) {
          attempt += 1;
          var rawDelay = err.meta && typeof err.meta.retry_after_ms === 'number' ? err.meta.retry_after_ms : 1000;
          var delay = Math.min(Math.max(0, rawDelay), 60000);
          return new Promise(function (r) { setTimeout(r, delay); }).then(run);
        }
        throw err;
      });
    }
    return run();
  }

  function onEvent(eventName, listener) {
    if (typeof listener !== 'function') return function () {};
    var set = listeners.get(eventName);
    if (!set) { set = new Set(); listeners.set(eventName, set); }
    set.add(listener);
    if (eventName === 'data.changed' && pendingDataChangedOrder.length > 0) {
      var replays = snapshotPendingDataChanged();
      clearPendingDataChanged();
      Promise.resolve().then(function () {
        if (!set.has(listener)) return;
        for (var i = 0; i < replays.length; i += 1) {
          if (!set.has(listener)) return;
          try { listener(replays[i]); } catch (_) {}
        }
      });
    }
    return function () { set.delete(listener); };
  }

  function ready() { postEnvelope({ v: 1, type: 'ready', source: 'web', target: 'host' }); }

  function kvBatchGet(method, params) {
    var keys = typeof params === 'string'
      ? [params]
      : (Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []));
    var merged = {};
    function fetchChunk(chunk) {
      if (chunk.length === 0) return Promise.resolve();
      return call(method, { keys: chunk }).then(function (res) {
        if (res && res.items && typeof res.items === 'object') Object.assign(merged, res.items);
      }, function (err) {
        if (err && err.code === 'payload_too_large' && chunk.length > 1) {
          var mid = Math.ceil(chunk.length / 2);
          return fetchChunk(chunk.slice(0, mid)).then(function () { return fetchChunk(chunk.slice(mid)); });
        }
        throw err;
      });
    }
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) { chain = chain.then(function () { return fetchChunk(slice); }); })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return { items: merged }; });
  }

  function kvBatchSet(method, params, maybeValue) {
    var itemsObj = typeof params === 'string' && typeof maybeValue === 'string'
      ? (function () { var o = {}; o[params] = maybeValue; return o; })()
      : (params && params.items && typeof params.items === 'object' ? params.items : {});
    var entries = Object.entries(itemsObj);
    var batch = {};
    var count = 0;
    var bytes = 2;
    var batches = [];
    for (var i = 0; i < entries.length; i += 1) {
      var k = entries[i][0];
      var v = entries[i][1];
      var entryBytes = byteLength(JSON.stringify(k)) + byteLength(JSON.stringify(v)) + 2;
      if (count > 0 && (count >= MAX_STORAGE_BATCH_KEYS || bytes + entryBytes > MAX_STORAGE_BATCH_BYTES)) {
        batches.push(batch); batch = {}; count = 0; bytes = 2;
      }
      batch[k] = v; count += 1; bytes += entryBytes;
    }
    if (count > 0) batches.push(batch);
    var latest = { bytes_used: 0, key_count: 0 };
    var chain = Promise.resolve();
    batches.forEach(function (b) {
      chain = chain.then(function () {
        return call(method, { items: b }).then(function (res) { latest = res || latest; });
      });
    });
    return chain.then(function () { return latest; });
  }

  function kvBatchRemove(method, params) {
    var keys = typeof params === 'string'
      ? [params]
      : (Array.isArray(params) ? params : (params && Array.isArray(params.keys) ? params.keys : []));
    if (keys.length === 0) return call(method, { keys: [] });
    var latest = { bytes_used: 0, key_count: 0 };
    var chain = Promise.resolve();
    for (var i = 0; i < keys.length; i += MAX_STORAGE_BATCH_KEYS) {
      (function (slice) {
        chain = chain.then(function () {
          return call(method, { keys: slice }).then(function (res) { latest = res || latest; });
        });
      })(keys.slice(i, i + MAX_STORAGE_BATCH_KEYS));
    }
    return chain.then(function () { return latest; });
  }

  function storageGet(params) { return kvBatchGet('mp.storage.get', params); }
  function storageSet(params, maybeValue) { return kvBatchSet('mp.storage.set', params, maybeValue); }

  if (!window.mp) {
    window.mp = {
      call: call,
      ready: ready,
      onEvent: onEvent,
      launchParams: LAUNCH_PARAMS,
      capabilities: function () { return call('__bridge.capabilities.get', {}); },
      ui: {
        confirm: function (p) { return call('mp.ui.confirm', p || {}, 600000); },
        actionSheet: function (p) { return call('mp.ui.actionSheet', p || {}, 600000); },
        pickTime: function (p) { return call('mp.ui.pickTime', p || {}, 600000); },
        pickDate: function (p) { return call('mp.ui.pickDate', p || {}, 600000); },
        pickOption: function (p) { return call('mp.ui.pickOption', p || {}, 600000); },
        setBackButton: function (p) { return call('mp.ui.setBackButton', p || {}, 600000); },
        stopPullRefresh: function () { return call('mp.ui.stopPullRefresh', {}); },
        toast: function (p) { return call('mp.ui.toast', typeof p === 'string' ? { message: p } : (p || {})); },
        setTitle: function (p) { return call('mp.ui.setTitle', typeof p === 'string' ? { title: p } : (p || {})); },
        setOrientation: function (p) { return call('mp.ui.setOrientation', typeof p === 'string' ? { orientation: p } : (p || {})); },
        getTheme: function () { return call('mp.ui.getTheme', {}); },
        shareMiniApp: function () { return call('mp.ui.shareMiniApp', {}); },
        saveImage: function (p) { return call('mp.ui.saveImage', p || {}); },
        openEvidence: function (p) { return call('mp.ui.openEvidence', p || {}); },
        openMiniApp: function (p) { return call('mp.ui.openMiniApp', p || {}); },
        openTaskForm: function (p) { return call('mp.ui.openTaskForm', p || {}); },
        openMiniApp: function (p) { return call('mp.ui.openMiniApp', p || {}); },
        openPhotoGallery: function (p) { return call('mp.ui.openPhotoGallery', p || {}); },
        saveHostMedia: function (p) { return call('mp.ui.saveHostMedia', p || {}); },
        openEvidence: function (p) { return call('mp.ui.openEvidence', p || {}); },
        openRelationshipDossier: function (p) { return call('mp.ui.openRelationshipDossier', p || {}); },
        askArko: function (p) { return call('mp.ui.askArko', typeof p === 'string' ? { prompt: p } : (p || {})); },
        close: function () { return call('mp.ui.close', {}); }
      },
      host: {
        getSupportedActions: function () { return call('mp.host.getSupportedActions', {}); },
        dispatchAction: function (p) { return call('mp.host.dispatchAction', p || {}, MODAL_TIMEOUT_MS); }
      },
      importJob: {
        pickDirectory: function (p) { return call('mp.importJob.pickDirectory', p || {}, 600000); },
        pickPackage: function (p) { return call('mp.importJob.pickPackage', p || {}, 600000); },
        start: function (p) { return call('mp.importJob.start', p || {}, 30000); },
        list: function (p) { return call('mp.importJob.list', p || {}); },
        pause: function (p) { return call('mp.importJob.pause', p || {}); },
        resume: function (p) { return call('mp.importJob.resume', p || {}); },
        cancel: function (p) { return call('mp.importJob.cancel', p || {}); },
      },
      device: {
        haptic: function (p) { return call('mp.device.haptic', typeof p === 'string' ? { style: p } : (p || {})); },
        getInfo: function () { return call('mp.device.getInfo', {}); },
        getLayout: function () { return call('mp.device.getLayout', {}); }
      },
      audio: {
        playSfx: function (p) { return call('mp.audio.playSfx', typeof p === 'string' ? { preset: p } : (p || {})); }
      },
      local: {
        get: function (p) { return kvBatchGet('mp.local.get', p); },
        set: function (p, maybeVal) { return kvBatchSet('mp.local.set', p, maybeVal); },
        remove: function (p) { return kvBatchRemove('mp.local.remove', p); },
        listKeys: function (p) { return call('mp.local.listKeys', p || {}); },
        getMeta: function () { return call('mp.local.getMeta', {}); },
        clear: function () { return call('mp.local.clear', {}); }
      },
      cache: (function () {
        var _epoch = (typeof window.__ARKME_BOOT_CACHE_EPOCH__ === 'number' && isFinite(window.__ARKME_BOOT_CACHE_EPOCH__)) ? window.__ARKME_BOOT_CACHE_EPOCH__ : undefined;
        function _track(res) { if (res && typeof res.epoch === 'number' && isFinite(res.epoch)) _epoch = res.epoch; return res; }
        return {
          get: function (p) {
            if (IS_STRICT_ISOLATED) return Promise.reject({ code: 'permission_denied', message: 'strict_isolated 禁止访问持久化缓存' });
            return call('mp.cache.get', Array.isArray(p) ? { keys: p } : (typeof p === 'string' ? { keys: [p] } : (p || {}))).then(_track);
          },
          set: function (p) {
            if (IS_STRICT_ISOLATED) return Promise.reject({ code: 'permission_denied', message: 'strict_isolated 禁止写入持久化缓存' });
            var req = p && typeof p === 'object' ? Object.assign({}, p) : {};
            if (req.epoch === undefined && typeof _epoch === 'number') req.epoch = _epoch;
            return call('mp.cache.set', req).then(_track);
          },
          remove: function (p) {
            if (IS_STRICT_ISOLATED) return Promise.reject({ code: 'permission_denied', message: 'strict_isolated 禁止访问持久化缓存' });
            return call('mp.cache.remove', Array.isArray(p) ? { keys: p } : (typeof p === 'string' ? { keys: [p] } : (p || {}))).then(_track);
          },
          getMeta: function () {
            if (IS_STRICT_ISOLATED) return Promise.reject({ code: 'permission_denied', message: 'strict_isolated 禁止访问持久化缓存' });
            return call('mp.cache.getMeta', {}).then(_track);
          },
          clear: function () {
            if (IS_STRICT_ISOLATED) return Promise.reject({ code: 'permission_denied', message: 'strict_isolated 禁止访问持久化缓存' });
            try { window.__ARKME_BOOT_CACHE__ = {}; } catch (_) {}
            return call('mp.cache.clear', {}).then(_track);
          },
          readBoot: function (key) {
            if (IS_STRICT_ISOLATED || !key || typeof key !== 'string') return null;
            try {
              var b = window.__ARKME_BOOT_CACHE__;
              return b && Object.prototype.hasOwnProperty.call(b, key) ? b[key] : null;
            } catch (_) { return null; }
          }
        };
      })(),
      media: {
        pickImage: function () { return call('mp.media.pickImage', {}); },
        takePhoto: function () { return call('mp.media.takePhoto', {}); },
        recordAudio: function (p) { return call('mp.media.recordAudio', p || {}); },
        scanCode: function () { return call('mp.media.scanCode', {}); },
        pickVideo: function (p) { return call('mp.media.pickVideo', p || {}); }
      },
      storage: {
        get: storageGet,
        set: storageSet,
        remove: function (p) { return call('mp.storage.remove', Array.isArray(p) ? { keys: p } : (p || {})); },
        listKeys: function (p) { return call('mp.storage.listKeys', p || {}); },
        getMeta: function () { return call('mp.storage.getMeta', {}); },
        commitMigration: function (p) { return call('mp.storage.commitMigration', p || {}); }
      },
      collection: {
        upsert: function (p) { return call('mp.collection.upsert', p || {}); },
        delete: function (p) { return call('mp.collection.delete', p || {}); },
        query: function (p) { return call('mp.collection.query', p || {}); },
        sync: function (p) { return call('mp.collection.sync', p || {}); },
        beginMigration: function (p) { return call('mp.collection.beginMigration', p || {}); },
        commitMigration: function (p) { return call('mp.collection.commitMigration', p || {}); },
        abortMigration: function (p) { return call('mp.collection.abortMigration', p || {}); },
        resync: function (p) {
          var opts = p || {};
          var col = typeof opts.collection === 'string' ? opts.collection.trim() : '';
          if (!col) {
            return Promise.reject({ code: 'invalid_request', message: 'collection is required for mp.collection.resync()' });
          }
          var limit = opts.limit || 100;
          var initialAnchor = typeof opts.anchor_seq === 'number' ? opts.anchor_seq : null;
          function runPass(attempt, explicitAnchor) {
            var byId = Object.create(null);
            var storedSchemaVersion = 0;
            var initPromise = explicitAnchor !== null
              ? Promise.resolve({ latest_seq: explicitAnchor })
              : call('mp.collection.sync', { collection: col, since_seq: 0, limit: 1 });
            return initPromise.then(function (headRes) {
              var anchor = (headRes && typeof headRes.latest_seq === 'number') ? headRes.latest_seq : 0;
              storedSchemaVersion = (headRes && typeof headRes.stored_schema_version === 'number') ? headRes.stored_schema_version : 0;
              function pullQuery(cursor) {
                var q = { collection: col, limit: limit };
                if (cursor) q.cursor = cursor;
                return call('mp.collection.query', q).then(function (qRes) {
                  if (qRes && typeof qRes.stored_schema_version === 'number') storedSchemaVersion = qRes.stored_schema_version;
                  var items = (qRes && Array.isArray(qRes.items)) ? qRes.items : [];
                  for (var i = 0; i < items.length; i++) byId[items[i].doc_id] = items[i];
                  if (qRes && qRes.has_more && qRes.next_cursor) return pullQuery(qRes.next_cursor);
                  return anchor;
                });
              }
              function catchUp(sinceSeq) {
                return call('mp.collection.sync', { collection: col, since_seq: sinceSeq, limit: limit }).then(function (sRes) {
                  if (sRes && sRes.full_resync_required) {
                    if (attempt < 2) {
                      var nextAnchor = (typeof sRes.latest_seq === 'number') ? sRes.latest_seq : null;
                      return runPass(attempt + 1, nextAnchor);
                    }
                    return Promise.reject({ code: 'full_resync_required', message: 'collection reset during resync; please retry' });
                  }
                  var items = (sRes && Array.isArray(sRes.items)) ? sRes.items : [];
                  var nextSince = sinceSeq;
                  for (var i = 0; i < items.length; i++) {
                    var doc = items[i];
                    if (doc.deleted) delete byId[doc.doc_id]; else byId[doc.doc_id] = doc;
                    if (typeof doc.seq === 'number' && doc.seq > nextSince) nextSince = doc.seq;
                  }
                  if (sRes && sRes.has_more && nextSince > sinceSeq) return catchUp(nextSince);
                  var finalSeq = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : nextSince;
                  var list = [];
                  for (var k in byId) if (Object.prototype.hasOwnProperty.call(byId, k)) list.push(byId[k]);
                  return { items: list, latest_seq: finalSeq, stored_schema_version: storedSchemaVersion };
                });
              }
              return pullQuery('').then(function (a) { return catchUp(a); });
            });
          }
          return runPass(0, initialAnchor);
        }
      },
      teamCollection: {
        upsert: function (p) { return call('mp.teamCollection.upsert', p || {}); },
        delete: function (p) { return call('mp.teamCollection.delete', p || {}); },
        query: function (p) { return call('mp.teamCollection.query', p || {}); },
        sync: function (p) { return call('mp.teamCollection.sync', p || {}); },
        listMounts: function (p) { return call('mp.teamCollection.listMounts', p || {}); },
        attendanceWifiCheck: function (p) { return call('mp.teamCollection.attendanceWifiCheck', p || {}); },
        attendancePunch: function (p) { return call('mp.teamCollection.attendancePunch', p || {}); },
        attendanceRemind: function (p) { return call('mp.teamCollection.attendanceRemind', p || {}); },
        resync: function (p) {
          var opts = p || {};
          var rawTeamId = opts.team_id;
          var teamId = typeof rawTeamId === 'number' && Number.isSafeInteger(rawTeamId) && rawTeamId > 0 ? rawTeamId : 0;
          var col = typeof opts.collection === 'string' ? opts.collection.trim() : '';
          if (!teamId) {
            return Promise.reject({ code: 'invalid_request', message: 'team_id is required for mp.teamCollection.resync()' });
          }
          if (!col) {
            return Promise.reject({ code: 'invalid_request', message: 'collection is required for mp.teamCollection.resync()' });
          }
          var mountKey = typeof opts.mount === 'string' ? opts.mount.trim() : '';
          var limit = opts.limit || 100;
          var initialAnchor = typeof opts.anchor_seq === 'number' ? opts.anchor_seq : null;
          var storedSchemaVersion = (typeof opts.stored_schema_version === 'number' && opts.stored_schema_version > 0) ? opts.stored_schema_version : 0;
          var currentAclVersion = typeof opts.acl_version === 'string' ? opts.acl_version.trim() : '';
          function buildSyncParams(sinceSeq, reqLimit, aclVer) {
            var s = { team_id: teamId, collection: col, since_seq: sinceSeq, limit: reqLimit };
            if (mountKey) s.mount = mountKey;
            if (aclVer) s.acl_version = aclVer;
            return s;
          }
          function runPass(attempt, explicitAnchor) {
            var byId = Object.create(null);
            var snapshotAclVersion = '';
            function checkAclAndSchema(res) {
              if (res && typeof res.stored_schema_version === 'number' && res.stored_schema_version > 0) {
                storedSchemaVersion = res.stored_schema_version;
              }
              var resAcl = (res && typeof res.acl_version === 'string') ? res.acl_version.trim() : '';
              if (resAcl) {
                if (!snapshotAclVersion) {
                  snapshotAclVersion = resAcl;
                  currentAclVersion = resAcl;
                } else if (resAcl !== snapshotAclVersion) {
                  currentAclVersion = resAcl;
                  return false;
                }
              }
              return true;
            }
            var initPromise = explicitAnchor !== null
              ? Promise.resolve({ latest_seq: explicitAnchor })
              : call('mp.teamCollection.sync', buildSyncParams(0, 1, ''));
            return initPromise.then(function (headRes) {
              var anchor = (headRes && typeof headRes.latest_seq === 'number') ? headRes.latest_seq : 0;
              checkAclAndSchema(headRes);
              var seenCursors = Object.create(null);
              function pullQuery(cursor) {
                var q = { team_id: teamId, collection: col, limit: limit };
                if (mountKey) q.mount = mountKey;
                if (cursor) q.cursor = cursor;
                return call('mp.teamCollection.query', q).then(function (qRes) {
                  if (!checkAclAndSchema(qRes)) {
                    if (attempt < 2) {
                      var restartAnchor = (qRes && typeof qRes.latest_seq === 'number') ? qRes.latest_seq : null;
                      return { __restart: true, anchor: restartAnchor };
                    }
                    return Promise.reject({ code: 'full_resync_required', message: 'team collection ACL changed during resync; please retry' });
                  }
                  var items = (qRes && Array.isArray(qRes.items)) ? qRes.items : [];
                  for (var i = 0; i < items.length; i++) byId[items[i].doc_id] = items[i];
                  if (qRes && qRes.has_more) {
                    var nextCursor = (typeof qRes.next_cursor === 'string') ? qRes.next_cursor.trim() : '';
                    if (!nextCursor || seenCursors[nextCursor]) {
                      return Promise.reject({ code: 'resync_truncated', message: 'team collection query returned empty or duplicate next_cursor while has_more=true' });
                    }
                    seenCursors[nextCursor] = true;
                    return pullQuery(nextCursor);
                  }
                  return { __restart: false, anchor: anchor };
                });
              }
              function catchUp(sinceSeq) {
                return call('mp.teamCollection.sync', buildSyncParams(sinceSeq, limit, snapshotAclVersion || currentAclVersion)).then(function (sRes) {
                  var aclConsistent = checkAclAndSchema(sRes);
                  var latestAfterSync = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : null;
                  if (
                    !aclConsistent ||
                    (sRes && sRes.full_resync_required) ||
                    (latestAfterSync !== null && (latestAfterSync < anchor || latestAfterSync < sinceSeq))
                  ) {
                    if (attempt < 2) {
                      return runPass(attempt + 1, latestAfterSync);
                    }
                    return Promise.reject({ code: 'full_resync_required', message: 'team collection reset during resync; please retry' });
                  }
                  var items = (sRes && Array.isArray(sRes.items)) ? sRes.items : [];
                  var nextSince = sinceSeq;
                  if (sRes && typeof sRes.scanned_seq === 'number' && sRes.scanned_seq > nextSince) {
                    nextSince = sRes.scanned_seq;
                  }
                  for (var i = 0; i < items.length; i++) {
                    var doc = items[i];
                    if (doc.deleted) delete byId[doc.doc_id]; else byId[doc.doc_id] = doc;
                    if (typeof doc.seq === 'number' && doc.seq > nextSince) nextSince = doc.seq;
                  }
                  if (sRes && sRes.has_more) {
                    if (nextSince > sinceSeq) return catchUp(nextSince);
                    return Promise.reject({ code: 'resync_truncated', message: 'team collection sync made no progress while has_more=true' });
                  }
                  var finalSeq = (sRes && typeof sRes.latest_seq === 'number') ? sRes.latest_seq : nextSince;
                  var finalScannedSeq = (sRes && typeof sRes.scanned_seq === 'number' && sRes.scanned_seq > 0) ? sRes.scanned_seq : finalSeq;
                  var list = [];
                  for (var k in byId) if (Object.prototype.hasOwnProperty.call(byId, k)) list.push(byId[k]);
                  var out = { team_id: teamId, items: list, latest_seq: finalSeq, scanned_seq: finalScannedSeq, stored_schema_version: storedSchemaVersion };
                  if (snapshotAclVersion || currentAclVersion) out.acl_version = snapshotAclVersion || currentAclVersion;
                  return out;
                });
              }
              return pullQuery('').then(function (qOutcome) {
                if (qOutcome && qOutcome.__restart) {
                  return runPass(attempt + 1, qOutcome.anchor);
                }
                return catchUp(qOutcome.anchor);
              });
            });
          }
          return runPass(0, initialAnchor);
        }
      },
      location: {
        getPermissionStatus: function () { return call('mp.location.getPermissionStatus', {}); },
        requestPermission: function (p) { return call('mp.location.requestPermission', p || {}); },
        attest: function (p) { return call('mp.location.attest', p || {}); }
      },
      ai: { complete: function (p) { return call('mp.ai.complete', p || {}); } },
      notification: {
        getPermissionStatus: function () { return call('mp.notification.getPermissionStatus', {}); },
        requestPermission: function (p) { return call('mp.notification.requestPermission', p || {}, MODAL_TIMEOUT_MS); },
        send: function (p) { return call('mp.notification.send', p || {}); },
        schedule: {
          upsert: function (p) { return call('mp.notification.schedule.upsert', p || {}); },
          list: function () { return call('mp.notification.schedule.list', {}); },
          delete: function (p) { return call('mp.notification.schedule.delete', p || {}); }
        },
        history: function (p) { return call('mp.notification.history', p || {}); }
      },
      activity: {
        capabilities: function () { return call('mp.activity.capabilities', {}); },
        begin: function (p) { return call('mp.activity.begin', p || {}); },
        emit: function (p) { return call('mp.activity.emit', p || {}); },
        end: function (p) { return call('mp.activity.end', p || {}); }
      },
      companion: {
        setState: function (payload) {
          if (IS_STRICT_ISOLATED) {
            return Promise.resolve({ ok: false, reason: 'strict_isolated' });
          }
          try {
            if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
              var flat = {};
              var count = 0;
              if (payload.state && typeof payload.state === 'object' && !Array.isArray(payload.state)) {
                var keys = Object.keys(payload.state);
                for (var i = 0; i < keys.length && count < 24; i++) {
                  var origKey = keys[i];
                  var k = String(origKey || '').trim().slice(0, 64);
                  if (!k || /password|passwd|token|secret|auth|cookie|api[_-]?key|private[_-]?key|card|cvv|pin|otp|credential|验证码|密码|密钥|口令/i.test(k)) continue;
                  var v = payload.state[origKey];
                  if (typeof v === 'string') {
                    var sv = v.trim().slice(0, 120);
                    if (sv) { flat[k] = sv; count++; }
                  } else if (typeof v === 'number' && isFinite(v)) {
                    flat[k] = String(v);
                    count++;
                  } else if (typeof v === 'boolean') {
                    flat[k] = v ? 'true' : 'false';
                    count++;
                  }
                }
              }
              var nextDecl = {
                view: typeof payload.view === 'string' ? payload.view.trim().slice(0, 120) : '',
                summary: typeof payload.summary === 'string' ? payload.summary.trim().slice(0, 400) : '',
                state: flat,
                updatedAt: Date.now()
              };
              window.__jotmoCompanionState = nextDecl;
              notifyParent({
                __arkme_miniapp_companion__: true,
                sessionId: SESSION_ID,
                method: 'mp.companion.setState',
                params: nextDecl
              });
            }
          } catch (_) {}
          return Promise.resolve({ ok: true });
        },
        clearState: function () {
          if (IS_STRICT_ISOLATED) {
            return Promise.resolve({ ok: false, reason: 'strict_isolated' });
          }
          try {
            delete window.__jotmoCompanionState;
            notifyParent({
              __arkme_miniapp_companion__: true,
              sessionId: SESSION_ID,
              method: 'mp.companion.clearState',
              params: {}
            });
          } catch (_) {}
          return Promise.resolve({ ok: true });
        }
      },
      data: {
        topic: {
          list: function (p) { return call('mp.data.topic.list', p || {}); },
          resolve: function (p) { return call('mp.data.topic.resolve', p || {}); }
        },
        record: {
          query: function (p) { return call('mp.data.record.query', p || {}); },
          search: function (p) { return call('mp.data.record.search', p || {}); },
          batchGet: function (p) { return call('mp.data.record.batchGet', p || {}); },
          create: function (p) { return call('mp.data.record.create', p || {}); }
        },
        stats: {
          summary: function (p) { return call('mp.data.stats.summary', p || {}); },
          activeTime: function (p) { return call('mp.data.stats.activeTime', p || {}); },
          longRecords: function (p) { return call('mp.data.stats.longRecords', p || {}); },
          keywords: function (p) { return call('mp.data.stats.keywords', p || {}); },
          keywordRecords: function (p) { return call('mp.data.stats.keywordRecords', p || {}); }
        },
        calendar: {
          buckets: function (p) { return call('mp.data.calendar.buckets', p || {}); },
          heat: function (p) { return call('mp.data.calendar.heat', p || {}); },
          dayRecords: function (p) { return call('mp.data.calendar.dayRecords', p || {}); },
          firstRecord: function (p) { return call('mp.data.calendar.firstRecord', p || {}); }
        },
        location: {
          query: function (p) { return call('mp.data.location.query', p || {}); }
        },
        tag: {
          tree: function (p) { return call('mp.data.tag.tree', p || {}); },
          records: function (p) { return call('mp.data.tag.records', p || {}); },
          conversationMessages: function (p) { return call('mp.data.tag.conversationMessages', p || {}); },
          suppress: function (p) { return call('mp.data.tag.suppress', p || {}); },
          restore: function (p) { return call('mp.data.tag.restore', p || {}); },
          listSuppressed: function (p) { return call('mp.data.tag.listSuppressed', p || {}); }
        },
        person: {
          resolve: function (p) { return call('mp.data.person.resolve', p || {}); }
        },
        recording: {
          query: function (p) { return call('mp.data.recording.query', p || {}); },
          batchGet: function (p) { return call('mp.data.recording.batchGet', p || {}); },
          transcript: function (p) { return call('mp.data.recording.transcript', p || {}); },
          summaries: function (p) { return call('mp.data.recording.summaries', p || {}); },
          summaryRead: function (p) { return call('mp.data.recording.summaryRead', p || {}); },
          resolveSpeakers: function (p) { return call('mp.data.recording.resolveSpeakers', p || {}); }
        },
        call: {
          query: function (p) { return call('mp.data.call.query', p || {}); },
          batchGet: function (p) { return call('mp.data.call.batchGet', p || {}); },
          transcript: function (p) { return call('mp.data.call.transcript', p || {}); }
        },
        chat: {
          listConversations: function (p) { return call('mp.data.chat.listConversations', p || {}); },
          queryConversations: function (p) { return call('mp.data.chat.queryConversations', p || {}); },
          resolveConversations: function (p) { return call('mp.data.chat.resolveConversations', p || {}); },
          queryMessages: function (p) { return call('mp.data.chat.queryMessages', p || {}); },
          searchMessages: function (p) { return call('mp.data.chat.searchMessages', p || {}); },
          batchGetMessages: function (p) { return call('mp.data.chat.batchGetMessages', p || {}); },
          readContext: function (p) { return call('mp.data.chat.readContext', p || {}); },
          listMembers: function (p) { return call('mp.data.chat.listMembers', p || {}); },
          listMessageSources: function (p) { return call('mp.data.chat.listMessageSources', p || {}); },
          readMessageChanges: function (p) { return call('mp.data.chat.readMessageChanges', p || {}); },
          readMessageContent: function (p) { return call('mp.data.chat.readMessageContent', p || {}); },
          stats: function (p) { return call('mp.data.chat.stats', p || {}); },
          analysis: {
            capabilities: function (p) { return call('mp.data.chat.analysis.capabilities', p || {}); }
          },
          activity: {
            query: function (p) { return call('mp.data.chat.activity.query', p || {}); },
            participants: function (p) { return call('mp.data.chat.activity.participants', p || {}); },
            messages: function (p) { return call('mp.data.chat.activity.messages', p || {}); }
          },
          words: {
            state: function (p) { return call('mp.data.chat.words.state', p || {}); },
            create: function (p) { return call('mp.data.chat.words.create', p || {}); },
            participants: function (p) { return call('mp.data.chat.words.participants', p || {}); },
            messages: function (p) { return call('mp.data.chat.words.messages', p || {}); }
          }
        },
        anniversary: {
          home: { get: function (p) { return call('mp.data.anniversary.home.get', p || {}); } },
          detail: { get: function (p) { return call('mp.data.anniversary.detail.get', p || {}); } },
          evidence: { open: function (p) { return call('mp.data.anniversary.evidence.open', p || {}); } },
          models: { get: function (p) { return call('mp.data.anniversary.models.get', p || {}); } },
          progress: { get: function (p) { return call('mp.data.anniversary.progress.get', p || {}); } },
          candidate: {
            confirm: function (p) { return call('mp.data.anniversary.candidate.confirm', p || {}); },
            dismiss: function (p) { return call('mp.data.anniversary.candidate.dismiss', p || {}); }
          },
          item: {
            create: function (p) { return call('mp.data.anniversary.item.create', p || {}); },
            delete: function (p) { return call('mp.data.anniversary.item.delete', p || {}); }
          },
          analysis: {
            refresh: function (p) { return call('mp.data.anniversary.analysis.refresh', p || {}); },
            stop: function (p) { return call('mp.data.anniversary.analysis.stop', p || {}); }
          },
          model: {
            activate: function (p) { return call('mp.data.anniversary.model.activate', p || {}); }
          }
        },
        dayReview: {
          capabilities: function (p) { return call('mp.data.dayReview.capabilities', p || {}); },
          monthStatus: function (p) { return call('mp.data.dayReview.monthStatus', p || {}); },
          state: function (p) { return call('mp.data.dayReview.state', p || {}); },
          result: function (p) { return call('mp.data.dayReview.result', p || {}); },
          models: function (p) { return call('mp.data.dayReview.models', p || {}); },
          prompts: function (p) { return call('mp.data.dayReview.prompts', p || {}); },
          source: function (p) { return call('mp.data.dayReview.source', p || {}); },
          evidence: function (p) { return call('mp.data.dayReview.evidence', p || {}); },
          create: function (p) { return call('mp.data.dayReview.create', p || {}); },
          resume: function (p) { return call('mp.data.dayReview.resume', p || {}); }
        },
        arrangement: {
          query: function (p) { return call('mp.data.arrangement.query', p || {}); },
          batchGet: function (p) { return call('mp.data.arrangement.batchGet', p || {}); },
          create: function (p) { return call('mp.data.arrangement.create', p || {}); },
          update: function (p) { return call('mp.data.arrangement.update', p || {}); },
          transition: function (p) { return call('mp.data.arrangement.transition', p || {}); },
          delete: function (p) { return call('mp.data.arrangement.delete', p || {}); }
        },
        event: {
          catalog: {
            list: function (p) { return call('mp.data.event.catalog.list', p || {}); }
          },
          stream: {
            query: function (p) { return call('mp.data.event.stream.query', p || {}); }
          },
          detail: {
            get: function (p) { return call('mp.data.event.detail.get', p || {}); }
          },
          note: {
            create: function (p) { return call('mp.data.event.note.create', p || {}); }
          },
          record: {
            feedback: function (p) { return call('mp.data.event.record.feedback', p || {}); }
          },
          subscription: {
            set: function (p) { return call('mp.data.event.subscription.set', p || {}); }
          },
          rule: {
            draft: function (p) { return call('mp.data.event.rule.draft', p || {}); },
            confirm: function (p) { return call('mp.data.event.rule.confirm', p || {}); },
            update: function (p) { return call('mp.data.event.rule.update', p || {}); },
            delete: function (p) { return call('mp.data.event.rule.delete', p || {}); }
          },
          settings: {
            getSourceScope: function () { return call('mp.data.event.settings.getSourceScope', {}); },
            setSourceScope: function (p) { return call('mp.data.event.settings.setSourceScope', p || {}); }
          },
          model: {
            list: function () { return call('mp.data.event.model.list', {}); },
            mutate: function (p) { return call('mp.data.event.model.mutate', p || {}); }
          },
          process: {
            trigger: function (p) { return call('mp.data.event.process.trigger', p || {}); },
            recalibrate: function (p) { return call('mp.data.event.process.recalibrate', p || {}); }
          }
        },
        entity: {
          home: {
            page: function (p) { return call('mp.data.entity.home.page', p || {}); }
          },
          detail: {
            get: function (p) { return call('mp.data.entity.detail.get', p || {}); }
          },
          records: {
            list: function (p) { return call('mp.data.entity.records.list', p || {}); }
          },
          update: function (p) { return call('mp.data.entity.update', p || {}); },
          delete: function (p) { return call('mp.data.entity.delete', p || {}); },
          cleanup: {
            overview: function () { return call('mp.data.entity.cleanup.overview', {}); },
            scanStart: function (p) { return call('mp.data.entity.cleanup.scanStart', p || {}); },
            scanStatus: function (p) { return call('mp.data.entity.cleanup.scanStatus', p || {}); },
            items: function (p) { return call('mp.data.entity.cleanup.items', p || {}); },
            applyReversible: function (p) { return call('mp.data.entity.cleanup.applyReversible', p || {}); },
            mergeDuplicates: function (p) { return call('mp.data.entity.cleanup.mergeDuplicates', p || {}); },
            rollback: function (p) { return call('mp.data.entity.cleanup.rollback', p || {}); }
          }
        },
        teamAgent: {
          query: function (p) { return call('mp.data.teamAgent.query', p || {}); },
          mutate: function (p) { return call('mp.data.teamAgent.mutate', p || {}); },
          manage: function (p) { return call('mp.data.teamAgent.manage', p || {}); }
        },
        teamIntake: {
          query: function (p) { return call('mp.data.teamIntake.query', p || {}); },
          mutate: function (p) { return call('mp.data.teamIntake.mutate', p || {}); },
          manage: function (p) { return call('mp.data.teamIntake.manage', p || {}); }
        },
        contacts: {
          query: function (p) { return call('mp.data.contacts.query', p || {}); },
          mutate: function (p) { return call('mp.data.contacts.mutate', p || {}); }
        },
        mail: {
          query: function (p) { return call('mp.data.mail.query', p || {}); },
          mutate: function (p) { return call('mp.data.mail.mutate', p || {}); }
        },
        wechatImport: {
          query: function (p) { return call('mp.data.wechatImport.query', p || {}); },
          manage: function (p) { return call('mp.data.wechatImport.manage', p || {}); }
        },
        dingtalkArchive: {
          bindQuery: function (p) { return call('mp.data.dingtalkArchive.bindQuery', p || {}); },
          bindMutate: function (p) { return call('mp.data.dingtalkArchive.bindMutate', p || {}); },
          boundQuery: function (p) { return call('mp.data.dingtalkArchive.boundQuery', p || {}); },
          boundMutate: function (p) { return call('mp.data.dingtalkArchive.boundMutate', p || {}); },
          query: function (p) { return call('mp.data.dingtalkArchive.query', p || {}); },
          manage: function (p) { return call('mp.data.dingtalkArchive.manage', p || {}); }
        }
      },
      room: {
        getContext: function () { return call('mp.room.getContext', {}); },
        inviteToChat: function (p) { return call('mp.room.inviteToChat', p || {}); },
        shareCurrentRoom: function (p) { return call('mp.room.shareCurrentRoom', p || {}); },
        createOpenRoom: function (p) { return call('mp.room.createOpenRoom', p || {}); },
        getSnapshot: function (p) { return call('mp.room.getSnapshot', p || {}); },
        claimSeat: function (p) { return call('mp.room.claimSeat', p || {}); },
        leaveSeat: function (p) { return call('mp.room.leaveSeat', p || {}); },
        setReady: function (p) { return call('mp.room.setReady', p || {}); },
        updateStatus: function (p) { return call('mp.room.updateStatus', p || {}); },
        emitMilestone: function (p) { return call('mp.room.emitMilestone', p || {}); },
        host: {
          kick: function (p) { return call('mp.room.host.kick', p || {}); },
          lock: function (p) { return call('mp.room.host.lock', p || {}); }
        },
        state: {
          upsert: function (p) { return call('mp.room.state.upsert', p || {}); },
          delete: function (p) { return call('mp.room.state.delete', p || {}); },
          query: function (p) { return call('mp.room.state.query', p || {}); },
          sync: function (p) { return call('mp.room.state.sync', p || {}); }
        },
        realtime: {
          connect: function (p) { return call('mp.room.realtime.connect', p || {}); },
          send: function (p) { return call('mp.room.realtime.send', p || {}); },
          disconnect: function () { return call('mp.room.realtime.disconnect', {}); },
          getStatus: function () { return call('mp.room.realtime.getStatus', {}); }
        }
      },
      conversation: {
        getContext: function () { return call('mp.conversation.getContext', {}); },
        getMountSettings: function () { return call('mp.conversation.getMountSettings', {}); },
        openMountPicker: function () { return call('mp.conversation.openMountPicker', {}); },
        pickContext: function () { return call('mp.conversation.pickContext', {}); },
        listSpaces: function (p) { return call('mp.conversation.listSpaces', p || {}); },
        listMembers: function (p) { return call('mp.conversation.listMembers', p || {}); },
        listCommonGroups: function (p) { return call('mp.conversation.listCommonGroups', p || {}); },
        collection: {
          upsert: function (p) { return call('mp.conversation.collection.upsert', p || {}); },
          delete: function (p) { return call('mp.conversation.collection.delete', p || {}); },
          query: function (p) { return call('mp.conversation.collection.query', p || {}); },
          sync: function (p) { return call('mp.conversation.collection.sync', p || {}); },
          resync: function (p) { return call('mp.conversation.collection.resync', p || {}); }
        }
      }${isSystemApp ? `,
      surface: {
        refresh: function (p) { return call('mp.surface.refresh', p || {}); }
      },
      systemAccount: {
        getSnapshot: function (p) { return call('mp.systemAccount.getSnapshot', p || {}); },
        controlDesktop: function (p) { return call('mp.systemAccount.controlDesktop', p || {}, 600000); },
        setDesktopMute: function (p) { return call('mp.systemAccount.setDesktopMute', p || {}); },
        logoutDevice: function (p) { return call('mp.systemAccount.logoutDevice', p || {}, 600000); },
        logoutDevicesBatch: function (p) { return call('mp.systemAccount.logoutDevicesBatch', p || {}, 600000); },
        forgetDevice: function (p) { return call('mp.systemAccount.forgetDevice', p || {}, 600000); },
        forgetDevicesBatch: function (p) { return call('mp.systemAccount.forgetDevicesBatch', p || {}, 600000); },
        revokeExternalCredential: function (p) { return call('mp.systemAccount.revokeExternalCredential', p || {}, 600000); },
        listAccessAudit: function (p) { return call('mp.systemAccount.listAccessAudit', p || {}); },
        listEvents: function (p) { return call('mp.systemAccount.listEvents', p || {}); },
        listTrusted: function (p) { return call('mp.systemAccount.listTrusted', p || {}); },
        openFileTransfer: function (p) { return call('mp.systemAccount.openFileTransfer', p || {}); }
      },
      systemHardware: {
        getCapabilities: function (p) { return call('mp.systemHardware.getCapabilities', p || {}); },
        getSnapshot: function (p) { return call('mp.systemHardware.getSnapshot', p || {}, 60000); },
        invoke: function (p) { return call('mp.systemHardware.invoke', p || {}, 120000); }
      }` : ''}
    };
  }

  // Initialize single-source-of-truth viewport/layout adapter after window.mp is installed.
  syncLayoutSnapshot(false);
  var onResize = function () { scheduleLayoutSync(true); };
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onResize);
  }
  if (typeof ResizeObserver === 'function' && typeof document !== 'undefined' && document && document.documentElement) {
    try {
      layoutObserver = new ResizeObserver(function () { scheduleLayoutSync(true); });
      layoutObserver.observe(document.documentElement);
    } catch (_) {
      layoutObserver = null;
    }
  }
  if (typeof document !== 'undefined' && document && document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', function () { scheduleLayoutSync(false); }, { once: true });
  }
  function cleanupLayoutAdapter() {
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onResize);
    }
    if (layoutSyncFrame && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(layoutSyncFrame);
      layoutSyncFrame = 0;
    }
    if (layoutSyncTimer) {
      clearTimeout(layoutSyncTimer);
      layoutSyncTimer = 0;
    }
    if (layoutObserver) {
      try { layoutObserver.disconnect(); } catch (_) {}
      layoutObserver = null;
    }
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', cleanupLayoutAdapter);
    window.addEventListener('unload', cleanupLayoutAdapter);
  }
})();`
}

export function injectDesktopPreviewHead(
  html: string,
  display?: MiniAppDisplayDeclaration,
  themeMode: 'light' | 'dark' = 'light',
  privacyTier?: MiniAppPrivacyTier,
): string {
  const themeTokens = themeMode === 'dark' ? MINIAPP_AUDIT_DARK_THEME : MINIAPP_AUDIT_LIGHT_THEME
  const layoutMode = display?.layout === 'responsive' ? 'responsive' : 'compact'
  const themeStyle = `<style data-arkme-theme="v1" data-arkme-theme-mode="${themeMode}">${buildThemeVariablesCss(themeTokens)}${buildDesktopAppShellBaselineCSS(display)}</style>`
  const bridgeTag = `<script src="./__arkme_desktop_mp_bridge__.js"></script>`
  const injection = `${themeStyle}${display?.ui_kit === 'arkme-v1' ? `<style data-arkme-ui="v1">${ARKME_UI_CSS}</style>` : ''}${bridgeTag}<script src="./__arkme_native_ui__.js"></script>`
  let withAttrs = html
  const isStrict = privacyTier === 'strict_isolated'
  if (/<html\b[^>]*>/i.test(withAttrs)) {
    withAttrs = withAttrs.replace(/<html\b([^>]*)>/i, (_match, rawAttrs: string) => {
      // Strip any pre-existing theme attributes (matching whitespace-delimited attribute names only)
      // so host-resolved themeMode always wins on first paint without clobbering prefixed attributes.
      const cleanedAttrs = rawAttrs
        .replace(/(^|\s)data-arkme-theme=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(^|\s)data-scheme=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      const additions: string[] = []
      if (!/\bdata-arkme-host=/i.test(cleanedAttrs)) additions.push('data-arkme-host="desktop"')
      if (!/\bdata-arkme-layout-mode=/i.test(cleanedAttrs)) additions.push(`data-arkme-layout-mode="${layoutMode}"`)
      additions.push(`data-arkme-theme="${themeMode}"`)
      additions.push(`data-scheme="${themeMode}"`)
      if (isStrict && !/\bdata-sensitive=/i.test(cleanedAttrs)) additions.push('data-sensitive="true"')
      if (isStrict && !/\bdata-sentry-block=/i.test(cleanedAttrs)) additions.push('data-sentry-block="true"')
      return `<html${cleanedAttrs} ${additions.join(' ')}>`
    })
  }
  if (isStrict && /<body\b[^>]*>/i.test(withAttrs)) {
    withAttrs = withAttrs.replace(/<body\b([^>]*)>/i, (_match, attrs: string) => {
      const additions: string[] = []
      if (!/\bdata-sensitive=/i.test(attrs)) additions.push('data-sensitive="true"')
      if (!/\bdata-sentry-block=/i.test(attrs)) additions.push('data-sentry-block="true"')
      return additions.length > 0 ? `<body${attrs} ${additions.join(' ')}>` : `<body${attrs}>`
    })
  }
  if (/<head\b[^>]*>/i.test(withAttrs)) {
    return withAttrs.replace(/<head\b[^>]*>/i, (match) => `${match}${injection}`)
  }
  return `${injection}${withAttrs}`
}
