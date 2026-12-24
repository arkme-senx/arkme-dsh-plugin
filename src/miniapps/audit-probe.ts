// PARITY_SPEC: docs/feature-parity/miniapp-auto-audit.md (跨端对齐必读：统一小程序全维度自动体检契约、分级门禁与真机/桌面探针口径)
import type { MiniAppDisplayDeclaration, MiniAppThemeTokensV1 } from './types.js'

export function buildDesktopAppShellBaselineCSS(display?: MiniAppDisplayDeclaration): string {
  const layeredRules: string[] = [
    ':where(html, body){-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent;}',
  ]
  if (!display?.horizontal_scroll) {
    layeredRules.push(':where(html, body){max-width:100%;overflow-x:hidden;overflow-x:clip;overscroll-behavior-x:none;}')
  }
  if (!display?.disable_selection && !display?.allow_selection) {
    layeredRules.push(':where(html, body){-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;}:where(input, textarea, [contenteditable]:not([contenteditable="false"]), [data-selectable], .arkme-selectable){-webkit-user-select:text;user-select:text;-webkit-touch-callout:default;}')
  }
  if (!display?.allow_zoom) {
    layeredRules.push(':where(input, textarea, select){font-size:16px;}')
  }
  let css = `@layer arkme-baseline{${layeredRules.join('')}}`
  if (display?.disable_selection) {
    css += 'html, body, *{-webkit-user-select:none !important;user-select:none !important;-webkit-touch-callout:none !important;}input, textarea, [contenteditable]:not([contenteditable="false"]){-webkit-user-select:text !important;user-select:text !important;}'
  }
  return css
}

export const MINIAPP_AUDIT_LIGHT_THEME: MiniAppThemeTokensV1 = {
  schema: 'arkme.theme.v1',
  mode: 'light',
  page: '#F7F8FA',
  surface: '#FFFFFF',
  primary_text: '#111827',
  secondary_text: '#4B5563',
  tertiary_text: '#9CA3AF',
  chip: '#EEF2F6',
  border: '#E5E7EB',
  accent: '#1877F2',
  corner_radius: 14,
}

export const MINIAPP_AUDIT_DARK_THEME: MiniAppThemeTokensV1 = {
  schema: 'arkme.theme.v1',
  mode: 'dark',
  page: '#111317',
  surface: '#1C1F26',
  primary_text: '#F3F4F6',
  secondary_text: '#9CA3AF',
  tertiary_text: '#6B7280',
  chip: '#262A33',
  border: '#2E333E',
  accent: '#2563EB',
  corner_radius: 14,
}

export interface LiveDomOverflowNode {
  selector: string
  tag: string
  overflowPx: number
  width: number
}

export interface LiveDomSmallTarget {
  selector: string
  width: number
  height: number
  text?: string
}

export interface LiveDomSmallInput {
  selector: string
  fontSizePx: number
}

export interface LiveDomContrastIssue {
  selector: string
  ratio: number
  fg: string
  bg: string
  textSample: string
}

export interface LiveDomDuplicateBackBar {
  detected: boolean
  source?: 'visible' | 'hidden_view'
  selector?: string
  text?: string
}

export interface LiveDomAuditSnapshot {
  viewportWidth: number
  viewportHeight: number
  themeMode: 'light' | 'dark'
  whiteScreen: boolean
  rootTextChars: number
  mediaCount: number
  documentScrollWidth: number
  documentClientWidth: number
  horizontalOverflowPx: number
  overflowNodes: LiveDomOverflowNode[]
  smallTouchTargets: LiveDomSmallTarget[]
  smallInputFonts: LiveDomSmallInput[]
  lowContrastNodes: LiveDomContrastIssue[]
  duplicateNavbar: { detected: boolean; text?: string }
  duplicateBackBar?: LiveDomDuplicateBackBar
  capturedAt: number
}

export function computeMiniAppAuditScore(errors: number, warnings: number, infos: number): number {
  const raw = 100 - Math.max(0, errors) * 25 - Math.max(0, warnings) * 7 - Math.max(0, infos) * 1
  return Math.max(0, Math.min(errors > 0 ? 55 : 100, raw))
}

export function sanitizeUntrustedAuditText(raw: unknown, maxLen = 120): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, ' ')
    .replace(/<<<+/g, '< < <')
    .replace(/>>>+/g, '> > >')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

function finiteInt(v: unknown, fallback = 0, min = 0, max = 100_000): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.max(min, Math.min(max, Math.round(v)))
}

function finiteNum(v: unknown, fallback = 0, min = 0, max = 10_000): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.max(min, Math.min(max, Math.round(v * 100) / 100))
}

/**
 * Strictly validates and sanitizes an untrusted `LiveDomAuditSnapshot` received from a sandboxed MiniApp iframe.
 * Returns `null` if the payload is malformed so forged postMessages can never crash the Player or inject prompts.
 */
export function sanitizeLiveDomAuditSnapshot(raw: unknown): LiveDomAuditSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.whiteScreen !== 'boolean') return null
  if (typeof obj.viewportWidth !== 'number' || !Number.isFinite(obj.viewportWidth)) return null
  if (typeof obj.documentScrollWidth !== 'number' || !Number.isFinite(obj.documentScrollWidth)) return null

  const overflowNodes: LiveDomOverflowNode[] = Array.isArray(obj.overflowNodes)
    ? obj.overflowNodes.slice(0, 8).flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const o = item as Record<string, unknown>
        const selector = sanitizeUntrustedAuditText(o.selector, 64)
        const tag = sanitizeUntrustedAuditText(o.tag, 24)
        if (!selector) return []
        return [{ selector, tag: tag || 'el', overflowPx: finiteInt(o.overflowPx), width: finiteInt(o.width) }]
      })
    : []

  const smallTouchTargets: LiveDomSmallTarget[] = Array.isArray(obj.smallTouchTargets)
    ? obj.smallTouchTargets.slice(0, 6).flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const o = item as Record<string, unknown>
        const selector = sanitizeUntrustedAuditText(o.selector, 64)
        if (!selector) return []
        const text = sanitizeUntrustedAuditText(o.text, 24)
        return [{
          selector,
          width: finiteInt(o.width),
          height: finiteInt(o.height),
          ...(text ? { text } : {}),
        }]
      })
    : []

  const smallInputFonts: LiveDomSmallInput[] = Array.isArray(obj.smallInputFonts)
    ? obj.smallInputFonts.slice(0, 5).flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const o = item as Record<string, unknown>
        const selector = sanitizeUntrustedAuditText(o.selector, 64)
        if (!selector) return []
        return [{ selector, fontSizePx: finiteNum(o.fontSizePx, 16, 0, 200) }]
      })
    : []

  const lowContrastNodes: LiveDomContrastIssue[] = Array.isArray(obj.lowContrastNodes)
    ? obj.lowContrastNodes.slice(0, 5).flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const o = item as Record<string, unknown>
        const selector = sanitizeUntrustedAuditText(o.selector, 64)
        if (!selector) return []
        return [{
          selector,
          ratio: finiteNum(o.ratio, 1, 0, 21),
          fg: sanitizeUntrustedAuditText(o.fg, 32),
          bg: sanitizeUntrustedAuditText(o.bg, 32),
          textSample: sanitizeUntrustedAuditText(o.textSample, 28),
        }]
      })
    : []

  const rawDup = obj.duplicateNavbar && typeof obj.duplicateNavbar === 'object' && !Array.isArray(obj.duplicateNavbar)
    ? (obj.duplicateNavbar as Record<string, unknown>)
    : undefined
  const dupText = rawDup ? sanitizeUntrustedAuditText(rawDup.text, 40) : ''

  const rawDupBack = obj.duplicateBackBar && typeof obj.duplicateBackBar === 'object' && !Array.isArray(obj.duplicateBackBar)
    ? (obj.duplicateBackBar as Record<string, unknown>)
    : undefined
  const dupBackText = rawDupBack ? sanitizeUntrustedAuditText(rawDupBack.text, 40) : ''
  const dupBackSelector = rawDupBack ? sanitizeUntrustedAuditText(rawDupBack.selector, 64) : ''
  const dupBackSource = rawDupBack?.source === 'hidden_view'
    ? 'hidden_view'
    : rawDupBack?.source === 'visible'
      ? 'visible'
      : undefined

  return {
    viewportWidth: finiteInt(obj.viewportWidth),
    viewportHeight: finiteInt(obj.viewportHeight),
    themeMode: obj.themeMode === 'dark' ? 'dark' : 'light',
    whiteScreen: obj.whiteScreen,
    rootTextChars: finiteInt(obj.rootTextChars, 0, 0, 10_000_000),
    mediaCount: finiteInt(obj.mediaCount, 0, 0, 10_000),
    documentScrollWidth: finiteInt(obj.documentScrollWidth),
    documentClientWidth: finiteInt(obj.documentClientWidth, finiteInt(obj.viewportWidth)),
    horizontalOverflowPx: finiteInt(obj.horizontalOverflowPx),
    overflowNodes,
    smallTouchTargets,
    smallInputFonts,
    lowContrastNodes,
    duplicateNavbar: {
      detected: rawDup?.detected === true,
      ...(dupText ? { text: dupText } : {}),
    },
    ...(rawDupBack ? {
      duplicateBackBar: {
        detected: rawDupBack.detected === true,
        ...(dupBackSource ? { source: dupBackSource } : {}),
        ...(dupBackSelector ? { selector: dupBackSelector } : {}),
        ...(dupBackText ? { text: dupBackText } : {}),
      },
    } : {}),
    capturedAt: typeof obj.capturedAt === 'number' && Number.isFinite(obj.capturedAt) ? obj.capturedAt : Date.now(),
  }
}

export function buildThemeVariablesCss(theme: MiniAppThemeTokensV1): string {
  return `:root{color-scheme:${theme.mode};--arkme-page:${theme.page};--arkme-surface:${theme.surface};--arkme-primary-text:${theme.primary_text};--arkme-secondary-text:${theme.secondary_text};--arkme-tertiary-text:${theme.tertiary_text};--arkme-chip:${theme.chip};--arkme-border:${theme.border};--arkme-accent:${theme.accent};--arkme-corner-radius:${theme.corner_radius}px;--arkme-safe-top:0px;--arkme-safe-bottom:0px;--arkme-safe-left:0px;--arkme-safe-right:0px;--arkme-keyboard-height:0px;}`
}

/**
 * Pure ES5 in-page DOM probe shared by Headless CDP Audit and DSH Desktop Player live Health Audit.
 * Read-only except when `highlightOverflow` is explicitly toggled by the Desktop Player inspector.
 */
export function buildLiveDomAuditEvaluatorSource(): string {
  return `(function (opts) {
  opts = opts || {};
  var appName = typeof opts.appName === 'string' ? opts.appName.trim() : '';
  var themeMode = opts.themeMode === 'dark' ? 'dark' : 'light';
  var highlightOverflow = opts.highlightOverflow;
  var backButtonVisible = opts.backButtonVisible === true;
  var vw = document.documentElement ? document.documentElement.clientWidth : window.innerWidth;
  var vh = document.documentElement ? document.documentElement.clientHeight : window.innerHeight;
  var docScrollW = Math.max(
    document.documentElement ? document.documentElement.scrollWidth : 0,
    document.body ? document.body.scrollWidth : 0
  );
  var horizontalOverflowPx = Math.max(0, Math.round(docScrollW - vw));

  function cssSelectorFor(el) {
    if (!el || !el.tagName) return 'unknown';
    var tag = el.tagName.toLowerCase();
    if (el.id) return tag + '#' + el.id.slice(0, 32);
    var cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
    return cls.length > 0 ? tag + '.' + cls.join('.') : tag;
  }

  function isVisible(el, style, rect) {
    if (!style || style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') <= 0.02) return false;
    if (!rect || (rect.width <= 0.5 && rect.height <= 0.5)) return false;
    return true;
  }

  function parseRgba(str) {
    if (!str || str === 'transparent') return [0, 0, 0, 0];
    var m = /^rgba?\\(\\s*(\\d+(?:\\.\\d+)?)\\s*[,\\s]\\s*(\\d+(?:\\.\\d+)?)\\s*[,\\s]\\s*(\\d+(?:\\.\\d+)?)(?:\\s*[,\\/]\\s*(\\d+(?:\\.\\d+)?))?\\s*\\)$/i.exec(str);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  }

  function blendOver(fg, bg) {
    var a = fg[3];
    if (a >= 0.999) return [fg[0], fg[1], fg[2], 1];
    return [
      fg[0] * a + bg[0] * (1 - a),
      fg[1] * a + bg[1] * (1 - a),
      fg[2] * a + bg[2] * (1 - a),
      1
    ];
  }

  function effectiveBg(el) {
    var layers = [];
    var cur = el;
    var steps = 0;
    while (cur && cur.nodeType === 1 && steps < 18) {
      var bg = parseRgba(window.getComputedStyle(cur).backgroundColor);
      if (bg && bg[3] > 0.01) {
        layers.push(bg);
        if (bg[3] >= 0.999) break;
      }
      cur = cur.parentElement;
      steps++;
    }
    var base = themeMode === 'dark' ? [17, 19, 23, 1] : [255, 255, 255, 1];
    for (var i = layers.length - 1; i >= 0; i--) {
      base = blendOver(layers[i], base);
    }
    return base;
  }

  function relLum(rgb) {
    var vals = [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
    for (var i = 0; i < 3; i++) {
      vals[i] = vals[i] <= 0.03928 ? vals[i] / 12.92 : Math.pow((vals[i] + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2];
  }

  function contrastRatio(c1, c2) {
    var l1 = relLum(c1);
    var l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function hasHorizontallyScrollableAncestor(el) {
    var cur = el.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      var st = window.getComputedStyle(cur);
      if ((st.overflowX === 'auto' || st.overflowX === 'scroll' || st.overflowX === 'hidden' || st.overflowX === 'clip') && cur.clientWidth > 0 && cur.clientWidth <= vw + 1) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  var existingOverlay = document.getElementById('__arkme_audit_overflow_overlay__');
  if (existingOverlay && existingOverlay.parentNode) existingOverlay.parentNode.removeChild(existingOverlay);

  var bodyText = document.body ? String(document.body.innerText || document.body.textContent || '').replace(/\\s+/g, '') : '';
  var rootTextChars = bodyText.length;
  var mediaEls = document.body ? document.body.querySelectorAll('canvas, svg, img, video, iframe') : [];
  var mediaCount = 0;
  for (var mIdx = 0; mIdx < mediaEls.length; mIdx++) {
    var mRect = mediaEls[mIdx].getBoundingClientRect();
    if (mRect.width >= 8 && mRect.height >= 8) mediaCount++;
  }
  if (document.body) {
    var bodySt = window.getComputedStyle(document.body);
    if (bodySt && bodySt.backgroundImage && bodySt.backgroundImage !== 'none') mediaCount++;
  }
  // Check open Shadow DOM, CSS background-image, pseudo-element icons, and visible controls before declaring whiteScreen.
  if (rootTextChars < 2 && mediaCount === 0 && document.body) {
    var probeStack = [document.body];
    var probeVisited = 0;
    while (probeStack.length > 0 && probeVisited < 200 && rootTextChars < 2 && mediaCount === 0) {
      var pe = probeStack.pop();
      if (!pe || pe.nodeType !== 1) continue;
      probeVisited++;
      if (pe.shadowRoot) {
        var srText = String(pe.shadowRoot.textContent || '').replace(/\\s+/g, '');
        rootTextChars += srText.length;
        if (pe.shadowRoot.children) {
          for (var si = 0; si < pe.shadowRoot.children.length; si++) probeStack.push(pe.shadowRoot.children[si]);
        }
      }
      if (pe.children) {
        for (var ci = 0; ci < pe.children.length; ci++) probeStack.push(pe.children[ci]);
      }
      if (pe === document.body) continue;
      var pst = window.getComputedStyle(pe);
      if (!pst || pst.display === 'none' || pst.visibility === 'hidden' || parseFloat(pst.opacity || '1') <= 0.02) continue;
      var pr = pe.getBoundingClientRect();
      if (pr.width >= 16 && pr.height >= 16 && pst.backgroundImage && pst.backgroundImage !== 'none') {
        mediaCount++;
      } else if (pr.width >= 8 && pr.height >= 8) {
        var pTag = pe.tagName ? pe.tagName.toLowerCase() : '';
        if (pTag === 'canvas' || pTag === 'svg' || pTag === 'img' || pTag === 'video' || pTag === 'iframe' || pTag === 'input' || pTag === 'textarea' || pTag === 'select' || pTag === 'button') {
          mediaCount++;
        } else {
          var bef = window.getComputedStyle(pe, '::before');
          var aft = window.getComputedStyle(pe, '::after');
          var hasPseudo = (bef && bef.content && bef.content !== 'none' && bef.content !== 'normal' && bef.content.replace(/^['"]|['"]$/g, '').trim().length > 0) ||
            (aft && aft.content && aft.content !== 'none' && aft.content !== 'normal' && aft.content.replace(/^['"]|['"]$/g, '').trim().length > 0);
          if (hasPseudo) mediaCount++;
        }
      }
    }
  }
  var whiteScreen = rootTextChars < 2 && mediaCount === 0;

  var overflowNodes = [];
  var overflowRects = [];
  var smallTouchTargets = [];
  var smallInputFonts = [];
  var lowContrastNodes = [];
  var duplicateNavbar = { detected: false };
  var duplicateBackBar = { detected: false };
  var seenOverflowSel = Object.create(null);
  var seenSmallSel = Object.create(null);
  var seenInputSel = Object.create(null);
  var seenContrastSel = Object.create(null);

  function hasExemptBackAncestor(node) {
    var cur = node;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      if (cur.hasAttribute && cur.hasAttribute('data-arkme-allow-inline-back')) return true;
      var curTag = cur.tagName ? cur.tagName.toLowerCase() : '';
      if (curTag === 'dialog') return true;
      var role = cur.getAttribute ? String(cur.getAttribute('role') || '').toLowerCase() : '';
      if (role === 'dialog' || role === 'alertdialog' || (cur.getAttribute && cur.getAttribute('aria-modal') === 'true')) return true;
      var cls = typeof cur.className === 'string' ? cur.className : '';
      var idVal = typeof cur.id === 'string' ? cur.id : '';
      if (/(?:^|[-_\\s])(modal|dialog|sheet|drawer|overlay|backdrop|popup)(?:$|[-_\\s])/i.test(cls + ' ' + idVal)) return true;
      if (vw >= 768 && (/breadcrumb/i.test(cls + ' ' + idVal) || /breadcrumb/i.test(String(cur.getAttribute ? (cur.getAttribute('aria-label') || '') : '')))) return true;
      cur = cur.parentElement;
      depth++;
    }
    return false;
  }

  function isExcludedNonBackText(rawTxt) {
    var txt = String(rawTxt || '').replace(/\\s+/g, ' ').trim();
    return /返回顶部|回到顶部|back\\s+to\\s+top/i.test(txt);
  }

  function isBackControlText(rawTxt) {
    var txt = String(rawTxt || '').replace(/\\s+/g, ' ').trim();
    if (!txt || txt.length > 24 || isExcludedNonBackText(txt)) return false;
    if (/^(?:[‹←◀]|<)\\s*(?:返回(?:[\\u4e00-\\u9fa5A-Za-z0-9]{0,6})?|Back(?:\\s+to\\s+\\w{1,12})?|上一页|上一步|列表|首页|主页|总览|全部[\\u4e00-\\u9fa5]{0,4})?$/i.test(txt)) return true;
    if (/^(?:返回(?:列表|上一页|上一步|首页|主页|总览|上级|概览)?|Back(?:\\s+to\\s+\\w{1,12})?)$/i.test(txt)) return true;
    return false;
  }

  function isControlHiddenIndividually(ctrl, stopAncestor, requireVisibleBox) {
    var cur = ctrl;
    var depth = 0;
    while (cur && cur !== stopAncestor && cur.nodeType === 1 && depth < 12) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return true;
      var cs = window.getComputedStyle(cur);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.02)) return true;
      cur = cur.parentElement;
      depth++;
    }
    if (requireVisibleBox) {
      var cStyle = window.getComputedStyle(ctrl);
      var cRect = ctrl.getBoundingClientRect();
      if (!isVisible(ctrl, cStyle, cRect)) return true;
    }
    return false;
  }

  function findBackControlInContainer(container, requireVisibleBox, stopAncestor) {
    if (!container || !container.querySelectorAll) return null;
    var controls = container.querySelectorAll('button, a, [role="button"]');
    var limit = Math.min(controls.length, 8);
    var boundary = stopAncestor || container;
    for (var k = 0; k < limit; k++) {
      var ctrl = controls[k];
      if (!ctrl || hasExemptBackAncestor(ctrl)) continue;
      if (isControlHiddenIndividually(ctrl, boundary, requireVisibleBox)) continue;
      var textLabel = String(ctrl.textContent || '').replace(/\\s+/g, ' ').trim();
      var ariaLabel = String((ctrl.getAttribute && (ctrl.getAttribute('aria-label') || ctrl.getAttribute('title'))) || '').replace(/\\s+/g, ' ').trim();
      if (isExcludedNonBackText(textLabel) || isExcludedNonBackText(ariaLabel)) continue;
      var effectiveLabel = textLabel || ariaLabel;
      var isMatched = isBackControlText(effectiveLabel);
      if (!isMatched && !effectiveLabel && ctrl.querySelector && ctrl.querySelector('svg')) {
        var ctrlMeta = (typeof ctrl.className === 'string' ? ctrl.className : '') + ' ' + (typeof ctrl.id === 'string' ? ctrl.id : '');
        if (!/top/i.test(ctrlMeta) && /(?:^|[-_\\s])(?:back[-_]?btn|btn[-_]?back|go[-_]?back|nav[-_]?back)(?:$|[-_\\s])/i.test(ctrlMeta)) {
          isMatched = true;
        }
      }
      if (isMatched) {
        return { el: ctrl, label: effectiveLabel || 'back-icon' };
      }
    }
    return null;
  }

  var allEls = document.body ? document.body.querySelectorAll('*') : [];
  var maxScan = Math.min(allEls.length, 600);
  for (var i = 0; i < maxScan; i++) {
    var el = allEls[i];
    if (!el || el.id === '__arkme_audit_overflow_overlay__') continue;
    var tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'meta' || tag === 'link') continue;
    var style = window.getComputedStyle(el);
    var rect = el.getBoundingClientRect();
    if (!isVisible(el, style, rect)) continue;

    var sel = cssSelectorFor(el);

    if ((rect.right > vw + 2 || rect.left < -2) && !hasHorizontallyScrollableAncestor(el)) {
      var overPx = Math.round(Math.max(rect.right - vw, -rect.left));
      if (overPx >= 2 && overflowNodes.length < 8 && !seenOverflowSel[sel]) {
        seenOverflowSel[sel] = true;
        overflowNodes.push({ selector: sel, tag: tag, overflowPx: overPx, width: Math.round(rect.width) });
        overflowRects.push(rect);
      }
    }

    var isInteractive = tag === 'button' || (tag === 'a' && el.hasAttribute('href')) || el.getAttribute('role') === 'button' || (tag === 'input' && (el.type === 'button' || el.type === 'submit'));
    if (isInteractive && (rect.width < 36 || rect.height < 36) && smallTouchTargets.length < 6 && !seenSmallSel[sel]) {
      seenSmallSel[sel] = true;
      var btnTxt = String(el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 24);
      smallTouchTargets.push({
        selector: sel,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        text: btnTxt || undefined
      });
    }

    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && el.type !== 'hidden' && el.type !== 'checkbox' && el.type !== 'radio') {
      var fs = parseFloat(style.fontSize || '16');
      if (fs > 0 && fs < 15.5 && smallInputFonts.length < 5 && !seenInputSel[sel]) {
        seenInputSel[sel] = true;
        smallInputFonts.push({ selector: sel, fontSizePx: Math.round(fs * 10) / 10 });
      }
    }

    if (lowContrastNodes.length < 5 && !seenContrastSel[sel]) {
      var directText = '';
      for (var cIdx = 0; cIdx < el.childNodes.length; cIdx++) {
        if (el.childNodes[cIdx].nodeType === 3) {
          directText += String(el.childNodes[cIdx].nodeValue || '');
        }
      }
      directText = directText.trim();
      if (directText.length >= 2) {
        var fg = parseRgba(style.color);
        if (fg && fg[3] > 0.2) {
          var bg = effectiveBg(el);
          var blendedFg = blendOver(fg, bg);
          var ratio = contrastRatio(blendedFg, bg);
          if (ratio < 3.0) {
            seenContrastSel[sel] = true;
            lowContrastNodes.push({
              selector: sel,
              ratio: Math.round(ratio * 100) / 100,
              fg: style.color,
              bg: 'rgb(' + Math.round(bg[0]) + ',' + Math.round(bg[1]) + ',' + Math.round(bg[2]) + ')',
              textSample: directText.slice(0, 28)
            });
          }
        }
      }
    }

    if (!duplicateNavbar.detected && appName && rect.top >= -2 && rect.top <= 16 && rect.height >= 34 && rect.height <= 72 && rect.width >= vw * 0.7) {
      if (tag === 'header' || tag === 'nav' || style.position === 'fixed' || style.position === 'sticky') {
        var headerText = String(el.innerText || '').trim();
        if (headerText === appName || (headerText.length <= appName.length + 12 && headerText.indexOf(appName) >= 0)) {
          duplicateNavbar = { detected: true, text: headerText.slice(0, 40) };
        }
      }
    }

    if (!duplicateBackBar.detected && !hasExemptBackAncestor(el) && rect.top >= -2 && rect.top <= (backButtonVisible ? 64 : 24) && rect.height >= 28 && rect.height <= 76 && rect.width >= vw * 0.55) {
      var isTopBarCandidate = tag === 'header' || tag === 'nav' || style.position === 'fixed' || style.position === 'sticky';
      var elMeta = (typeof el.className === 'string' ? el.className : '') + ' ' + (typeof el.id === 'string' ? el.id : '');
      var isSubnavLike = backButtonVisible && /(?:subnav|back[-_]?bar|sub[-_]?header|detail[-_]?header|page[-_]?header|top[-_]?back|nav[-_]?bar)/i.test(elMeta);
      var isNormalTopRow = backButtonVisible && (tag === 'div' || tag === 'section') && rect.top <= 28 && el.children && el.children.length <= 4;
      if (isTopBarCandidate || isSubnavLike || isNormalTopRow) {
        var rowText = String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (rowText.length <= 48) {
          var hitCtrl = findBackControlInContainer(el, true, el);
          if (hitCtrl) {
            duplicateBackBar = {
              detected: true,
              source: 'visible',
              selector: sel,
              text: (rowText || hitCtrl.label).slice(0, 40)
            };
          }
        }
      }
    }
  }

  if (!duplicateBackBar.detected && document.body) {
    var hiddenCandidates = document.body.querySelectorAll('[data-view], [hidden], [style*="display:none"], [style*="display: none"]');
    var hiddenLimit = Math.min(hiddenCandidates.length, 40);
    for (var hIdx = 0; hIdx < hiddenLimit && !duplicateBackBar.detected; hIdx++) {
      var viewEl = hiddenCandidates[hIdx];
      if (!viewEl || hasExemptBackAncestor(viewEl)) continue;
      var viewStyle = window.getComputedStyle(viewEl);
      var isHiddenContainer = viewEl.hasAttribute('hidden') || viewStyle.display === 'none';
      if (!isHiddenContainer) continue;
      var directChildren = viewEl.children || [];
      var childLimit = Math.min(directChildren.length, 2);
      for (var chIdx = 0; chIdx < childLimit; chIdx++) {
        var child = directChildren[chIdx];
        if (!child || hasExemptBackAncestor(child)) continue;
        var chTag = child.tagName ? child.tagName.toLowerCase() : '';
        var chMeta = (typeof child.className === 'string' ? child.className : '') + ' ' + (typeof child.id === 'string' ? child.id : '');
        var chStyle = window.getComputedStyle(child);
        var looksLikeBackHeader = chTag === 'header' || chTag === 'nav' || chStyle.position === 'fixed' || chStyle.position === 'sticky' ||
          /(?:subnav|back[-_]?bar|sub[-_]?header|detail[-_]?header|page[-_]?header|top[-_]?back|nav[-_]?bar)/i.test(chMeta);
        if (!looksLikeBackHeader) continue;
        var chText = String(child.textContent || '').replace(/\\s+/g, ' ').trim();
        var hiddenHitCtrl = chText.length <= 48 ? findBackControlInContainer(child, false, viewEl) : null;
        if (hiddenHitCtrl) {
          duplicateBackBar = {
            detected: true,
            source: 'hidden_view',
            selector: cssSelectorFor(child),
            text: (chText || hiddenHitCtrl.label).slice(0, 40)
          };
          break;
        }
      }
    }
  }

  if (highlightOverflow === true && overflowRects.length > 0 && document.body) {
    var layer = document.createElement('div');
    layer.id = '__arkme_audit_overflow_overlay__';
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    for (var rIdx = 0; rIdx < overflowRects.length; rIdx++) {
      var r = overflowRects[rIdx];
      var box = document.createElement('div');
      var overInfo = overflowNodes[rIdx];
      var boxLeft = Math.max(0, Math.round(r.left));
      var boxWidth = Math.max(12, Math.min(vw - boxLeft - 2, Math.round(r.width)));
      box.style.cssText = 'position:fixed;box-sizing:border-box;border:2px dashed #E5484D;background:rgba(229,72,77,0.12);left:' + boxLeft + 'px;top:' + Math.max(0, Math.round(r.top)) + 'px;width:' + boxWidth + 'px;height:' + Math.max(12, Math.round(r.height)) + 'px;';
      var badge = document.createElement('span');
      badge.textContent = '+' + (overInfo ? overInfo.overflowPx : 0) + 'px';
      badge.style.cssText = 'position:absolute;right:2px;top:2px;background:#E5484D;color:#fff;font:600 10px/14px -apple-system,sans-serif;padding:1px 5px;border-radius:4px;white-space:nowrap;';
      box.appendChild(badge);
      layer.appendChild(box);
    }
    document.body.appendChild(layer);
  }

  return {
    viewportWidth: vw,
    viewportHeight: vh,
    themeMode: themeMode,
    whiteScreen: whiteScreen,
    rootTextChars: rootTextChars,
    mediaCount: mediaCount,
    documentScrollWidth: Math.round(docScrollW),
    documentClientWidth: Math.round(vw),
    horizontalOverflowPx: horizontalOverflowPx,
    overflowNodes: overflowNodes,
    smallTouchTargets: smallTouchTargets,
    smallInputFonts: smallInputFonts,
    lowContrastNodes: lowContrastNodes,
    duplicateNavbar: duplicateNavbar,
    duplicateBackBar: duplicateBackBar,
    capturedAt: Date.now()
  };
})`
}
