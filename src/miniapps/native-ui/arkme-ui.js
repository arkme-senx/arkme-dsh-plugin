/* arkme-ui v1 compatibility helpers. Never replace mp or pretend a native operation succeeded. */
(function () {
  'use strict';
  if (window.arkmeUI) return;
  var active = null, back = null, listeners = [], caps = null;
  function error(code, message) { var e = new Error(message); e.code = code; return e; }
  function text(v, max, fallback) {
    if (v === undefined) return fallback || '';
    if (typeof v !== 'string' || v.length > max) throw error('invalid_request', '文字参数无效');
    return v;
  }
  function choices(p) {
    if (!Array.isArray(p.options) || !p.options.length || p.options.length > 50) throw error('invalid_request', '选项须为 1–50 项');
    var seen = Object.create(null);
    return p.options.map(function (v) {
      var id = text(v && v.id, 80), label = text(v && v.label, 100);
      if (!id || !label || seen[id]) throw error('invalid_request', '选项 ID 须唯一且非空');
      seen[id] = true;
      if (v.destructive !== undefined && typeof v.destructive !== 'boolean') throw error('invalid_request', 'destructive 须为布尔值');
      return { id: id, label: label, destructive: v.destructive === true };
    });
  }
  function validDate(v) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v.slice(0, 4) === '0000') return false;
    var d = new Date(v + 'T12:00:00Z');
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }
  function normalize(kind, raw) {
    if (!['confirm','actionSheet','pickDate','pickTime','pickOption'].includes(kind)) throw error('method_not_found', '未知 UI 方法');
    var p = raw === undefined ? {} : raw;
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw error('invalid_request', '参数须为对象');
    var out = { title: text(p.title, 100, '请选择'), message: text(p.message, 1000), confirm_text: text(p.confirm_text, 30, '确定'), cancel_text: text(p.cancel_text, 30, '取消') };
    if (kind === 'confirm') {
      if (p.destructive !== undefined && typeof p.destructive !== 'boolean') throw error('invalid_request', 'destructive 须为布尔值');
      out.destructive = p.destructive === true;
    } else if (kind === 'actionSheet' || kind === 'pickOption') {
      out.options = choices(p);
      out.value = text(p.value, 80, out.options[0].id);
      if (!out.options.some(function (v) { return v.id === out.value; })) throw error('invalid_request', '当前值不在选项中');
    } else if (kind === 'pickTime') {
      out.value = text(p.value, 5, '09:00');
      out.minute_interval = p.minute_interval === undefined ? 1 : p.minute_interval;
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(out.value) || ![1,2,3,4,5,6,10,12,15,20,30].includes(out.minute_interval) || Number(out.value.slice(3)) % out.minute_interval) throw error('invalid_request', '时间或分钟步长无效');
    } else if (kind === 'pickDate') {
      var today = new Date(), local = today.getFullYear() + '-' + ('0' + (today.getMonth()+1)).slice(-2) + '-' + ('0' + today.getDate()).slice(-2);
      out.value = text(p.value, 10, local); out.min = text(p.min, 10); out.max = text(p.max, 10);
      if (!validDate(out.value) || (out.min && !validDate(out.min)) || (out.max && !validDate(out.max)) || (out.min && out.max && out.min > out.max) || (out.min && out.value < out.min) || (out.max && out.value > out.max)) throw error('invalid_request', '日期或范围无效');
    }
    return out;
  }
  function node(tag, value, cls) { var n = document.createElement(tag); if (value) n.textContent = value; if (cls) n.className = cls; return n; }
  function styleOnce() {
    if (document.getElementById('__arkme_ui_dialog_style__')) return;
    var s = node('style'); s.id = '__arkme_ui_dialog_style__';
    s.textContent = '.arkme-ui-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-end;justify-content:center;background:#0006;padding:12px;overscroll-behavior:contain}.arkme-ui-sheet{box-sizing:border-box;width:100%;max-width:520px;max-height:85vh;overflow:auto;padding:20px 20px calc(20px + env(safe-area-inset-bottom,0px));border-radius:24px;background:var(--arkme-surface,#fff);color:var(--arkme-primary-text,#222);font:-apple-system-body}.arkme-ui-sheet button,.arkme-ui-sheet input,.arkme-ui-sheet select{box-sizing:border-box;min-height:44px;font:inherit;font-size:16px;margin-top:12px;padding:10px;width:100%;border-radius:10px;border:1px solid var(--arkme-border,#ccc);background:var(--arkme-page,#f4f4f6);color:inherit}.arkme-ui-sheet h2{margin:0 0 12px;font-size:20px}.arkme-ui-sheet [data-danger]{color:var(--arkme-danger,#c7353b)}.arkme-ui-sheet :focus-visible{outline:3px solid var(--arkme-accent,#356ae6)}@media (min-width:640px){:root[data-arkme-layout-mode="responsive"] .arkme-ui-overlay,:root[data-arkme-size-class="expanded"] .arkme-ui-overlay{align-items:center;padding:24px}:root[data-arkme-layout-mode="responsive"] .arkme-ui-sheet,:root[data-arkme-size-class="expanded"] .arkme-ui-sheet{max-width:440px;border-radius:18px;padding:20px;box-shadow:0 24px 64px #0004}}';
    (document.head || document.documentElement).appendChild(s);
  }
  function modal(kind, p) {
    if (active) return Promise.reject(error('host_busy', '请先完成当前操作'));
    styleOnce();
    return new Promise(function (resolve) {
      var overlay = node('div', '', 'arkme-ui-overlay'), panel = node('section', '', 'arkme-ui-sheet');
      var title = node('h2', p.title), previous = document.activeElement, y = window.scrollY, body = document.body;
      var saved = { position: body.style.position, top: body.style.top, width: body.style.width, overflow: body.style.overflow };
      var done = false, timer;
      title.id = '__arkme_ui_dialog_title__'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', title.id);
      panel.appendChild(title); if (p.message) panel.appendChild(node('p', p.message)); overlay.appendChild(panel);
      function finish(value) {
        if (done) return; done = true; clearTimeout(timer); active = null;
        document.removeEventListener('keydown', keys); overlay.remove();
        Object.keys(saved).forEach(function (k) { body.style[k] = saved[k]; }); window.scrollTo(0, y);
        if (previous && previous.isConnected && previous.focus) previous.focus({ preventScroll: true });
        resolve(value);
      }
      var cancelled = kind === 'confirm' ? { confirmed: false } : { cancelled: true };
      function button(label, action, danger) { var b = node('button', label); b.type = 'button'; if (danger) b.setAttribute('data-danger', ''); b.addEventListener('click', action); panel.appendChild(b); return b; }
      if (kind === 'confirm') button(p.confirm_text, function () { finish({ confirmed: true }); }, p.destructive);
      else if (kind === 'actionSheet') p.options.forEach(function (v) { button(v.label, function () { finish({ cancelled: false, value: v.id }); }, v.destructive); });
      else {
        var input;
        if (kind === 'pickOption') {
          input = node('select'); p.options.forEach(function (v) { var o = node('option', v.label); o.value = v.id; input.appendChild(o); });
        } else {
          input = node('input'); input.type = kind === 'pickDate' ? 'date' : 'time';
          if (p.min) input.min = p.min; if (p.max) input.max = p.max;
          if (kind === 'pickTime') input.step = String(p.minute_interval * 60);
        }
        input.setAttribute('aria-label', p.title); input.value = p.value; panel.appendChild(input);
        button(p.confirm_text, function () { if (input.checkValidity() && input.value) finish({ cancelled: false, value: input.value }); else input.reportValidity(); });
      }
      button(p.cancel_text, function () { finish(cancelled); });
      function keys(e) {
        if (e.key === 'Escape') { e.preventDefault(); finish(cancelled); }
        if (e.key === 'Tab') { var all = panel.querySelectorAll('button,input,select'), first = all[0], last = all[all.length-1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
      }
      document.addEventListener('keydown', keys); overlay.addEventListener('click', function (e) { if (e.target === overlay) finish(cancelled); });
      body.style.position = 'fixed'; body.style.top = -y + 'px'; body.style.width = '100%'; body.style.overflow = 'hidden'; body.appendChild(overlay);
      active = function () { finish(cancelled); }; timer = setTimeout(active, 600000); panel.querySelector('input,select,button').focus();
    });
  }
  async function invoke(kind, raw, forceFallback) {
    var p = normalize(kind, raw), mp = window.mp;
    if (!forceFallback && mp && mp.ui && typeof mp.ui[kind] === 'function') {
      if (!caps) caps = typeof mp.capabilities === 'function' ? Promise.resolve(mp.capabilities()).catch(function () { return null; }) : Promise.resolve(null);
      var c = await caps, list = c && c.capabilities;
      if (!list || list.some(function (v) { return (typeof v === 'string' ? v : v.method) === 'mp.ui.' + kind; })) {
        try { return await mp.ui[kind](p); }
        catch (e) { if (!e || !['method_not_found','not_supported','bridge_unsupported'].includes(e.code)) throw e; }
      }
    }
    return modal(kind, p);
  }
  function emitBack() { listeners.slice().forEach(function (fn) { fn({ source: 'button' }); }); }
  var api = { version: 'arkme-v1', cancelPending: function () { if (active) active(); }, normalize: normalize, presentFallback: function (kind, p) { return invoke(kind, p, true); } };
  ['confirm','actionSheet','pickDate','pickTime','pickOption'].forEach(function (kind) { api[kind] = function (p) { return invoke(kind, p, false); }; });
  api.setBackButton = async function (p) {
    if (!p || typeof p.visible !== 'boolean') throw error('invalid_request', 'visible 须为布尔值');
    var mp = window.mp;
    if (mp && mp.ui && typeof mp.ui.setBackButton === 'function') {
      try { return await mp.ui.setBackButton(p); } catch (e) { if (!e || !['method_not_found','not_supported','bridge_unsupported'].includes(e.code)) throw e; }
    }
    if (back) { back.remove(); back = null; }
    if (p.visible) { back = node('button', '‹ 返回', 'arkme-button arkme-button-secondary'); back.type = 'button'; back.addEventListener('click', emitBack); (document.getElementById('app') || document.body).prepend(back); }
    return { visible: p.visible };
  };
  api.onBack = function (fn) { listeners.push(fn); var off = window.mp && typeof window.mp.onEvent === 'function' ? window.mp.onEvent('nav.back', fn) : null; return function () { listeners = listeners.filter(function (f) { return f !== fn; }); if (typeof off === 'function') off(); }; };
  api.stopPullRefresh = function () { return window.mp && window.mp.ui && typeof window.mp.ui.stopPullRefresh === 'function' ? window.mp.ui.stopPullRefresh() : Promise.resolve({ stopped: false }); };

  /* Unified rebuildable SWR cache helpers (prefers dedicated mp['cache'] on >=2.6.0 hosts,
     gracefully falls back to __cache__:-prefixed keys on <=2.5.0 mp.local hosts, and
     strictly no-ops for privacy_tier="strict_isolated" containers). */
  var CACHE_PREFIX = '__cache__:';
  var DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  var LEGACY_MAX_VALUE_BYTES = 48 * 1024;
  var cacheEpoch = 0;
  var hostCacheEpoch = (typeof window.__ARKME_BOOT_CACHE_EPOCH__ === 'number' && isFinite(window.__ARKME_BOOT_CACHE_EPOCH__))
    ? window.__ARKME_BOOT_CACHE_EPOCH__
    : null;
  var bootMapParsed = null;
  var bootMapSourceRef = undefined;

  function isStrictIsolatedRuntime() {
    return window.__JOTMO_COMPANION_STRICT_ISOLATED__ === true;
  }
  function getNativeCacheBridge() {
    var m = window.mp;
    if (!m || isStrictIsolatedRuntime()) return null;
    var c = m['cache'];
    return c && typeof c.get === 'function' && typeof c.set === 'function' ? c : null;
  }
  function getLegacyLocalBridge() {
    var m = window.mp;
    if (!m || isStrictIsolatedRuntime()) return null;
    var l = m.local;
    return l && typeof l.get === 'function' && typeof l.set === 'function' ? l : null;
  }
  function normalizeCacheKey(raw) {
    if (typeof raw !== 'string') return '';
    var k = raw.trim();
    if (!k || k.length > 96 || k.indexOf('\0') >= 0) return '';
    return k;
  }
  function observeHostEpoch(res) {
    if (res && typeof res.epoch === 'number' && isFinite(res.epoch)) {
      if (typeof hostCacheEpoch === 'number' && res.epoch > hostCacheEpoch) {
        bootMapParsed = Object.create(null);
        bootMapSourceRef = window.__ARKME_BOOT_CACHE__;
      }
      hostCacheEpoch = res.epoch;
    }
  }
  function getBootSnapshotMap() {
    if (isStrictIsolatedRuntime()) return null;
    var raw = window.__ARKME_BOOT_CACHE__;
    if (bootMapParsed !== null && raw === bootMapSourceRef) return bootMapParsed;
    bootMapSourceRef = raw;
    if (!raw) { bootMapParsed = Object.create(null); return bootMapParsed; }
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (e) { raw = null; }
    }
    bootMapParsed = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : Object.create(null);
    return bootMapParsed;
  }
  function unpackEnvelope(raw, opts) {
    if (raw === null || raw === undefined) return null;
    var obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!obj || typeof obj !== 'object' || !Object.prototype.hasOwnProperty.call(obj, 'payload')) return null;
    var wantVersion = opts && typeof opts.version === 'number' ? opts.version : 1;
    if ((typeof obj.v === 'number' ? obj.v : 1) !== wantVersion) return null;
    var savedAt = typeof obj.saved_at === 'number' && isFinite(obj.saved_at) ? obj.saved_at : 0;
    if (savedAt <= 0) return null;
    var ttlMs = opts && typeof opts.ttlMs === 'number' && isFinite(opts.ttlMs)
      ? opts.ttlMs
      : (typeof obj.ttl_ms === 'number' && isFinite(obj.ttl_ms) ? obj.ttl_ms : DEFAULT_CACHE_TTL_MS);
    if (ttlMs <= 0) return null;
    if ((Date.now() - savedAt) > ttlMs) return null;
    return { data: obj.payload, savedAt: savedAt, stale: true };
  }
  function utf8ByteLength(str) {
    try { return new Blob([str]).size; } catch (e) { return str.length * 2; }
  }
  function parseSavedAtFromLegacyItem(raw) {
    if (!raw) return 0;
    if (typeof raw === 'object') {
      return typeof raw.saved_at === 'number' && isFinite(raw.saved_at) ? raw.saved_at : 0;
    }
    if (typeof raw === 'string') {
      try {
        var parsed = JSON.parse(raw);
        return parsed && typeof parsed.saved_at === 'number' && isFinite(parsed.saved_at) ? parsed.saved_at : 0;
      } catch (e) {}
    }
    return 0;
  }
  async function evictOldLegacyCacheKeys(localBridge) {
    if (!localBridge || typeof localBridge.listKeys !== 'function' || typeof localBridge.remove !== 'function') return;
    try {
      var res = await localBridge.listKeys({ prefix: CACHE_PREFIX });
      var keys = res && Array.isArray(res.keys) ? res.keys.filter(function (k) { return typeof k === 'string' && k.indexOf(CACHE_PREFIX) === 0; }) : [];
      if (!keys.length) return;
      var sample = keys.slice(0, 18);
      var timestamps = Object.create(null);
      // Read in small batches (<= 3 keys) so legacy hosts with 192 KiB batch response caps
      // never fail with payload_too_large when entries approach 48 KiB.
      for (var i = 0; i < sample.length; i += 3) {
        var chunk = sample.slice(i, i + 3);
        try {
          var got = await localBridge.get({ keys: chunk });
          var items = (got && got.items) || {};
          for (var j = 0; j < chunk.length; j += 1) {
            timestamps[chunk[j]] = parseSavedAtFromLegacyItem(items[chunk[j]]);
          }
        } catch (chunkErr) {
          for (var m = 0; m < chunk.length; m += 1) {
            timestamps[chunk[m]] = 0;
          }
        }
      }
      sample.sort(function (a, b) {
        return (timestamps[a] || 0) - (timestamps[b] || 0);
      });
      var dropCount = Math.max(1, Math.ceil(sample.length / 3));
      await localBridge.remove({ keys: sample.slice(0, dropCount) });
    } catch (e) {}
  }

  var cacheApi = {
    isAvailable: function () {
      return !!(getNativeCacheBridge() || getLegacyLocalBridge());
    },
    readBoot: function (key, opts) {
      var k = normalizeCacheKey(key);
      if (!k || isStrictIsolatedRuntime()) return null;
      var map = getBootSnapshotMap();
      if (!map || !Object.prototype.hasOwnProperty.call(map, k)) return null;
      var hit = unpackEnvelope(map[k], opts);
      if (!hit) return null;
      hit.source = 'boot';
      return hit;
    },
    get: async function (key, opts) {
      var k = normalizeCacheKey(key);
      if (!k || isStrictIsolatedRuntime()) return null;
      var nativeCache = getNativeCacheBridge();
      if (nativeCache) {
        try {
          var res = await nativeCache.get({ keys: [k] });
          observeHostEpoch(res);
          var raw = res && res.items ? res.items[k] : null;
          var parsed = unpackEnvelope(raw, opts);
          if (parsed) { parsed.source = 'cache'; return parsed; }
          var bmapMiss = getBootSnapshotMap();
          if (bmapMiss && Object.prototype.hasOwnProperty.call(bmapMiss, k)) delete bmapMiss[k];
          return null;
        } catch (e) {
          if (!e || !['method_not_found', 'not_supported', 'bridge_unsupported'].includes(e.code)) return null;
        }
      }
      var localBridge = getLegacyLocalBridge();
      if (localBridge) {
        try {
          var lres = await localBridge.get({ keys: [CACHE_PREFIX + k] });
          var lraw = lres && lres.items ? lres.items[CACHE_PREFIX + k] : null;
          var lparsed = unpackEnvelope(lraw, opts);
          if (lparsed) { lparsed.source = 'local_fallback'; return lparsed; }
          var lmapMiss = getBootSnapshotMap();
          if (lmapMiss && Object.prototype.hasOwnProperty.call(lmapMiss, k)) delete lmapMiss[k];
        } catch (e) {}
        return null;
      }
      return cacheApi.readBoot(k, opts);
    },
    set: async function (key, data, opts) {
      var k = normalizeCacheKey(key);
      if (!k || isStrictIsolatedRuntime()) return false;
      var startEpoch = cacheEpoch;
      var expectedHostEpoch = (opts && typeof opts.expectedHostEpoch === 'number' && isFinite(opts.expectedHostEpoch))
        ? opts.expectedHostEpoch
        : hostCacheEpoch;
      var ttlMs = opts && typeof opts.ttlMs === 'number' && isFinite(opts.ttlMs)
        ? opts.ttlMs
        : DEFAULT_CACHE_TTL_MS;
      if (ttlMs <= 0) return false;
      var version = opts && typeof opts.version === 'number' ? opts.version : 1;
      var isBoot = !!(opts && opts.boot);
      var serialized;
      try {
        serialized = JSON.stringify({ v: version, saved_at: Date.now(), ttl_ms: ttlMs, payload: data });
      } catch (e) { return false; }
      var nativeCache = getNativeCacheBridge();
      if (nativeCache) {
        if (startEpoch !== cacheEpoch) return false;
        try {
          if (typeof expectedHostEpoch !== 'number' && typeof nativeCache.getMeta === 'function') {
            try {
              var metaRes = await nativeCache.getMeta();
              observeHostEpoch(metaRes);
              if (startEpoch !== cacheEpoch) return false;
              if (typeof hostCacheEpoch === 'number') expectedHostEpoch = hostCacheEpoch;
            } catch (metaErr) {}
          }
          if (startEpoch !== cacheEpoch) return false;
          var items = {}; items[k] = serialized;
          var req = { items: items, ttl_ms: ttlMs };
          if (isBoot) req.boot_keys = [k];
          if (typeof expectedHostEpoch === 'number') req.epoch = expectedHostEpoch;
          var setRes = await nativeCache.set(req);
          observeHostEpoch(setRes);
          if (setRes && setRes.ignored_stale_epoch === true) {
            bootMapParsed = Object.create(null);
            bootMapSourceRef = window.__ARKME_BOOT_CACHE__;
            return false;
          }
          if (startEpoch !== cacheEpoch) return false;
          var bmap = getBootSnapshotMap();
          if (bmap) {
            if (isBoot) bmap[k] = serialized;
            else delete bmap[k];
          }
          return true;
        } catch (e) {
          if (!e || !['method_not_found', 'not_supported', 'bridge_unsupported'].includes(e.code)) return false;
        }
      }
      var localBridge = getLegacyLocalBridge();
      if (!localBridge || utf8ByteLength(serialized) > LEGACY_MAX_VALUE_BYTES) return false;
      if (startEpoch !== cacheEpoch) return false;
      var legacyItems = {}; legacyItems[CACHE_PREFIX + k] = serialized;
      for (var attempt = 0; attempt < 3; attempt += 1) {
        if (startEpoch !== cacheEpoch) return false;
        try {
          await localBridge.set({ items: legacyItems });
          if (startEpoch !== cacheEpoch) {
            try { await localBridge.remove({ keys: [CACHE_PREFIX + k] }); } catch (eClean) {}
            return false;
          }
          var lmap = getBootSnapshotMap();
          if (lmap) {
            if (isBoot) lmap[k] = serialized;
            else delete lmap[k];
          }
          return true;
        } catch (e) {
          if (e && e.code === 'quota_exceeded' && attempt < 2) {
            await evictOldLegacyCacheKeys(localBridge);
            continue;
          }
          return false;
        }
      }
      return false;
    },
    remove: async function (key) {
      var k = normalizeCacheKey(key);
      if (!k) return;
      var map = getBootSnapshotMap();
      if (map) delete map[k];
      var nativeCache = getNativeCacheBridge();
      if (nativeCache && typeof nativeCache.remove === 'function') {
        try {
          var rres = await nativeCache.remove({ keys: [k] });
          observeHostEpoch(rres);
        } catch (e) {}
      }
      var localBridge = getLegacyLocalBridge();
      if (localBridge && typeof localBridge.remove === 'function') {
        try { await localBridge.remove({ keys: [CACHE_PREFIX + k] }); } catch (e) {}
      }
    },
    clear: async function () {
      cacheEpoch += 1;
      bootMapParsed = Object.create(null);
      try { window.__ARKME_BOOT_CACHE__ = {}; } catch (e) {}
      bootMapSourceRef = window.__ARKME_BOOT_CACHE__;
      var nativeCache = getNativeCacheBridge();
      if (nativeCache && typeof nativeCache.clear === 'function') {
        try {
          var cres = await nativeCache.clear();
          observeHostEpoch(cres);
        } catch (e) {}
      }
      var localBridge = getLegacyLocalBridge();
      if (localBridge && typeof localBridge.listKeys === 'function' && typeof localBridge.remove === 'function') {
        try {
          var res = await localBridge.listKeys({ prefix: CACHE_PREFIX });
          var keys = res && Array.isArray(res.keys) ? res.keys.filter(function (k) { return typeof k === 'string' && k.indexOf(CACHE_PREFIX) === 0; }) : [];
          for (var i = 0; i < keys.length; i += 20) {
            await localBridge.remove({ keys: keys.slice(i, i + 20) });
          }
        } catch (e) {}
      }
    }
  };

  api.cache = Object.freeze(cacheApi);
  api.swr = async function (key, fetcher, opts) {
    if (typeof fetcher !== 'function') throw error('invalid_request', 'fetcher 须为函数');
    var options = opts || {};
    var epochAtStart = cacheEpoch;
    var hostEpochAtStart = hostCacheEpoch;
    var hasCached = false;
    var cachedEntry = null;
    var freshSettled = false;

    var bootHit = cacheApi.readBoot(key, options);
    if (bootHit) {
      hasCached = true;
      cachedEntry = bootHit;
      if (typeof options.onCached === 'function') {
        try { options.onCached(bootHit.data, { savedAt: bootHit.savedAt, fromBoot: true, source: bootHit.source }); } catch (e) {}
      }
    }

    var asyncCachePromise = hasCached ? Promise.resolve(null) : cacheApi.get(key, options).then(function (hit) {
      if (hostEpochAtStart === null && typeof hostCacheEpoch === 'number') {
        hostEpochAtStart = hostCacheEpoch;
      }
      if (hit && !freshSettled && epochAtStart === cacheEpoch) {
        hasCached = true;
        cachedEntry = hit;
        if (typeof options.onCached === 'function') {
          try { options.onCached(hit.data, { savedAt: hit.savedAt, fromBoot: false, source: hit.source }); } catch (e) {}
        }
      }
      return hit;
    }).catch(function () { return null; });

    try {
      var freshData = await fetcher();
      freshSettled = true;
      if (epochAtStart === cacheEpoch) {
        var writeOpts = Object.assign({}, options);
        if (typeof hostEpochAtStart === 'number') {
          writeOpts.expectedHostEpoch = hostEpochAtStart;
        }
        cacheApi.set(key, freshData, writeOpts).catch(function () {});
        if (typeof options.onFresh === 'function') {
          try { options.onFresh(freshData, { savedAt: Date.now(), hadCached: hasCached }); } catch (e) {}
        }
      }
      return { data: freshData, stale: false, cached: hasCached, savedAt: Date.now() };
    } catch (err) {
      await asyncCachePromise;
      var clearedDuringFetch = (epochAtStart !== cacheEpoch)
        || (typeof hostEpochAtStart === 'number' && typeof hostCacheEpoch === 'number' && hostCacheEpoch !== hostEpochAtStart);
      if (clearedDuringFetch) {
        hasCached = false;
        cachedEntry = null;
      }
      if (typeof options.onError === 'function') {
        try { options.onError(err, { hadCached: hasCached }); } catch (e) {}
      }
      if (hasCached && options.fallbackToCache !== false) {
        return { data: cachedEntry.data, stale: true, cached: true, savedAt: cachedEntry.savedAt, error: err };
      }
      throw err;
    }
  };

  document.addEventListener('visibilitychange', function () { if (document.hidden && active) active(); });
  window.addEventListener('pagehide', function () { if (active) active(); });
  window.arkmeUI = Object.freeze(api);
}());
