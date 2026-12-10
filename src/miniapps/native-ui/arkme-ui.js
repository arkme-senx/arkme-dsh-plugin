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
  document.addEventListener('visibilitychange', function () { if (document.hidden && active) active(); });
  window.addEventListener('pagehide', function () { if (active) active(); });
  window.arkmeUI = Object.freeze(api);
}());
