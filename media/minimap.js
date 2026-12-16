// Notebook Cellmap: minimap webview renderer. Plain JS, no bundler.
// Messages follow src/core/protocol.ts. Layout constants mirror src/core/minimapModel.ts.
(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Host bridge (falls back to a stub so test/harness/preview.html works without VS Code)

  /* global acquireVsCodeApi */
  const host = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : (function () {
    const posted = (window.__minimapPosted = []);
    return { postMessage(m) { posted.push(m); } };
  })();

  // ---------------------------------------------------------------------------
  // Layout constants (unscaled CSS px). Keep in sync with LAYOUT in minimapModel.ts.

  const LAYOUT = { top: 6, gap: 5, headerH: 16, padTop: 1, padBottom: 5, outGap: 3, outPad: 3 };
  const LINE_H = 3;          // line pitch
  const BAR_H = 2;           // code bar thickness
  const CARD_MX = 6;         // card horizontal margin
  const CARD_R = 4;          // card corner radius
  const INNER_X = 9;         // code x offset inside the card
  const IMAGE_LINES = 8;     // output lines attributed to an image
  const ANIM_MS = 120;
  const WHEEL_PX_PER_CELL = 80;

  // ---------------------------------------------------------------------------
  // DOM

  const root = document.getElementById('root') || document.body;
  const canvas = document.getElementById('map');
  const ctx = canvas.getContext('2d');
  const tip = document.getElementById('tip');
  const empty = document.getElementById('empty');
  const emptyText = empty && empty.querySelector('.mm-empty-text');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---------------------------------------------------------------------------
  // State

  let cfg = { scale: 'proportional', showOutputs: true, showCellNumbers: true, maxOutputLines: 40 };
  let cells = [];
  let modelVersion = -1;
  let hasModel = false;
  let viewport = null;
  let pendingViewport = null;    // viewport received while dragging

  let heights = [];
  let tops = [];
  let total = 0;
  let scale = 1;

  let W = 0, H = 0, dpr = 1;
  let scrollTop = 0;
  let charW = 1.6;

  const slider = { top: 0, bot: 0, valid: false };
  let anim = null;               // { fromTop, fromBot, toTop, toBot, t0 }

  let hover = { index: -1, onSlider: false };
  let press = null;              // pointer interaction in progress
  let wheelAcc = 0, wheelTimer = 0;

  let colors = {};
  let uiFont = 'system-ui, sans-serif';
  let rafPending = false;
  let modelUri = '';

  // ---------------------------------------------------------------------------
  // Colours

  const probe = document.createElement('canvas').getContext('2d');

  function parseColor(str) {
    if (!str) { return null; }
    probe.fillStyle = '#010203';
    probe.fillStyle = str;
    const v = probe.fillStyle;
    if (v === '#010203' && str.trim().toLowerCase() !== '#010203') { return null; }
    if (v[0] === '#') {
      return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16), 1];
    }
    const m = /rgba?\(([^)]+)\)/.exec(v);
    if (!m) { return null; }
    const p = m[1].split(',').map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }

  function css(c, alpha) {
    const a = (c[3] === undefined ? 1 : c[3]) * (alpha === undefined ? 1 : alpha);
    return 'rgba(' + Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]) + ',' + a.toFixed(3) + ')';
  }

  function mix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 1];
  }

  /** Composites a translucent colour over an opaque background. */
  function flatten(c, bg) {
    const a = c[3] === undefined ? 1 : c[3];
    return mix(bg, c, a);
  }

  function readColors() {
    const cs = getComputedStyle(document.body);
    const cls = document.body.classList;
    const hc = cls.contains('vscode-high-contrast') || cls.contains('vscode-high-contrast-light');
    const dark = !cls.contains('vscode-light') && !cls.contains('vscode-high-contrast-light');
    const v = (names, fb) => {
      for (const n of names) {
        const c = parseColor(cs.getPropertyValue(n).trim());
        if (c) { return c; }
      }
      return parseColor(fb);
    };

    const bg = flatten(v(['--vscode-sideBar-background', '--vscode-editor-background'], dark ? '#181818' : '#f8f8f8'),
      dark ? [24, 24, 24, 1] : [248, 248, 248, 1]);
    const editorBg = flatten(v(['--vscode-editor-background'], dark ? '#1f1f1f' : '#ffffff'), bg);
    const widgetBg = flatten(v(['--vscode-editorWidget-background'], dark ? '#202020' : '#f8f8f8'), bg);
    const fg = v(['--vscode-editor-foreground', '--vscode-foreground'], dark ? '#cccccc' : '#3b3b3b');
    const desc = v(['--vscode-descriptionForeground'], dark ? '#9d9d9d' : '#717171');
    const border = v(hc ? ['--vscode-contrastBorder'] : ['--vscode-widget-border', '--vscode-panel-border'], dark ? '#313131' : '#e5e5e5');
    const focus = v(['--vscode-focusBorder'], '#0078d4');
    const link = v(['--vscode-textLink-foreground'], dark ? '#4daafc' : '#005fb8');
    const err = v(['--vscode-errorForeground', '--vscode-testing-iconFailed'], dark ? '#f85149' : '#e51400');
    const ok = v(['--vscode-testing-iconPassed'], dark ? '#73c991' : '#388a34');
    const failed = v(['--vscode-testing-iconFailed'], dark ? '#f14c4c' : '#e51400');

    let card;
    if (hc) {
      card = bg;
    } else if (dark) {
      card = mix(mix(bg, widgetBg, 0.5), fg, 0.03);
    } else {
      card = mix(editorBg, bg, 0.15);
    }
    const outBase = v(['--vscode-notebook-outputContainerBackgroundColor'], css(mix(card, fg, 0.06)));
    let outBg = flatten(outBase, card);
    if (Math.abs(outBg[0] - card[0]) + Math.abs(outBg[1] - card[1]) + Math.abs(outBg[2] - card[2]) < 12) {
      outBg = mix(card, fg, dark ? 0.06 : 0.045);
    }

    colors = {
      dark, hc,
      card: css(card),
      cardSel: css(mix(card, focus, dark ? 0.09 : 0.06)),
      cardHover: css(mix(card, fg, 0.025)),
      border: css(border, hc ? 1 : (dark ? 1 : 1)),
      borderHover: css(hc ? border : mix(border, fg, 0.22)),
      borderSel: css(hc ? focus : mix(border, focus, 0.55)),
      focus: css(focus),
      badgeBg: css(v(['--vscode-badge-background'], dark ? '#616161' : '#cccccc')),
      badgeFg: css(v(['--vscode-badge-foreground'], dark ? '#f8f8f8' : '#3b3b3b')),
      badgeSelBg: css(focus),
      badgeSelFg: css(v(['--vscode-button-foreground'], '#ffffff')),
      desc: css(desc),
      descFaint: css(desc, 0.75),
      ok: css(ok),
      failed: css(failed),
      ring: css(fg, 0.3),
      tok: {
        kw: css(v(['--vscode-debugTokenExpression-name', '--vscode-charts-purple'], dark ? '#c586c0' : '#9b46b0'), 0.95),
        str: css(v(['--vscode-debugTokenExpression-string', '--vscode-charts-orange'], dark ? '#ce9178' : '#a31515'), 0.9),
        com: css(desc, 0.6),
        num: css(v(['--vscode-debugTokenExpression-number', '--vscode-charts-green'], dark ? '#b5cea8' : '#098658'), 0.9),
        fn: css(mix(v(['--vscode-charts-yellow'], dark ? '#cca700' : '#bf8803'), fg, dark ? 0.3 : 0.2), 0.95),
        op: css(fg, dark ? 0.45 : 0.5),
        txt: css(fg, dark ? 0.6 : 0.62),
        h1: css(link),
        h2: css(link, 0.9),
        h3: css(link, 0.75),
        list: css(link, 0.85),
        quote: css(fg, 0.4),
        codefence: css(fg, 0.5),
        mdtxt: css(fg, 0.42),
      },
      quoteRule: css(v(['--vscode-textBlockQuote-border'], css(link)), 0.8),
      fenceBg: css(flatten(v(['--vscode-textCodeBlock-background'], css(fg, 0.07)), card)),
      outBg: css(outBg),
      outText: css(fg, dark ? 0.3 : 0.32),
      errBg: css(mix(outBg, err, dark ? 0.16 : 0.1)),
      errBar: css(err),
      errText: css(err, 0.6),
      imgBg: css(mix(outBg, v(['--vscode-charts-blue'], '#3794ff'), dark ? 0.16 : 0.12)),
      imgFg: css(v(['--vscode-charts-blue'], '#3794ff'), 0.7),
      imgSun: css(v(['--vscode-charts-yellow'], '#cca700'), 0.85),
      slider: css(v(['--vscode-minimapSlider-background', '--vscode-scrollbarSlider-background'], dark ? 'rgba(121,121,121,0.2)' : 'rgba(100,100,100,0.2)')),
      sliderHover: css(v(['--vscode-minimapSlider-hoverBackground', '--vscode-scrollbarSlider-hoverBackground'], dark ? 'rgba(100,100,100,0.35)' : 'rgba(100,100,100,0.35)')),
      sliderActive: css(v(['--vscode-minimapSlider-activeBackground', '--vscode-scrollbarSlider-activeBackground'], dark ? 'rgba(191,191,191,0.2)' : 'rgba(0,0,0,0.3)')),
      sliderEdge: css(fg, dark ? 0.18 : 0.2),
    };
    const ff = cs.getPropertyValue('--vscode-font-family').trim();
    uiFont = ff || 'system-ui, -apple-system, "Segoe UI", sans-serif';
  }

  // ---------------------------------------------------------------------------
  // Layout

  function cellHeight(c) {
    const n = Math.max(1, c.lines.length);
    let h = LAYOUT.headerH + LAYOUT.padTop + n * LINE_H + LAYOUT.padBottom;
    const ol = outputLines(c);
    if (ol > 0) { h += LAYOUT.outGap + ol * LINE_H + 2 * LAYOUT.outPad; }
    return h;
  }

  function outputLines(c) {
    if (!cfg.showOutputs || !c.outputs || c.outputs.lines <= 0) { return 0; }
    return Math.max(1, Math.min(c.outputs.lines, cfg.maxOutputLines));
  }

  function relayout() {
    heights = cells.map(cellHeight);
    tops = new Array(heights.length);
    let y = LAYOUT.top;
    for (let i = 0; i < heights.length; i++) {
      tops[i] = y;
      y += heights[i] + LAYOUT.gap;
    }
    total = heights.length ? y - LAYOUT.gap + LAYOUT.top : 2 * LAYOUT.top;
    scale = cfg.scale === 'fit' && total > 0 && H > 0 ? Math.min(1, H / total) : 1;
    const cardW = W - 2 * CARD_MX;
    charW = clamp((cardW - INNER_X - 8) / 96, 0.8, 2);
  }

  /** Index of the last card whose top is <= y (content coordinates). */
  function cellAtY(y) {
    let lo = 0, hi = tops.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid] <= y) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return ans;
  }

  // A frac is a position inside a cell's source lines (see Viewport in protocol.ts), mapped
  // onto the card's source-lines region. frac 0 / 1 are the card's top / bottom edges.
  // Mirrors positionToY / yToPosition in minimapModel.ts.

  /** Top of card i's source lines and their height (content px). */
  function srcRegion(i) {
    return { top: tops[i] + LAYOUT.headerH + LAYOUT.padTop, h: Math.max(1, cells[i].lines.length) * LINE_H };
  }

  function positionToY(index, frac) {
    if (!tops.length) { return LAYOUT.top; }
    const i = clamp(Math.floor(index), 0, tops.length - 1);
    const f = clamp(frac || 0, 0, 1);
    if (f <= 0) { return tops[i]; }
    if (f >= 1) { return tops[i] + heights[i]; }
    const r = srcRegion(i);
    return Math.min(tops[i] + heights[i], r.top + f * r.h);
  }

  function yToPosition(y) {
    if (!tops.length) { return { index: 0, frac: 0 }; }
    const i = cellAtY(y);
    if (y < tops[i]) { return { index: i, frac: 0 }; }
    if (y >= tops[i] + heights[i] && i < tops.length - 1) { return { index: i + 1, frac: 0 }; }
    const r = srcRegion(i);
    return { index: i, frac: clamp((y - r.top) / r.h, 0, 1) };
  }

  /**
   * Content y to scroll to the top of the notebook while the slider is dragged to `top`
   * (unclamped). Mirrors dragTarget in minimapModel.ts, see there for the reasoning.
   */
  function dragTarget(top, from, maxTop, height) {
    if (top <= from) { return clamp(top, 0, maxTop); }
    if (top >= maxTop) { return maxTop + height; }
    const start = Math.max(from, maxTop - height, 0);
    if (top <= start) { return Math.max(0, top); }
    return top + height * (top - start) / (maxTop - start);
  }

  function viewportTarget() {
    if (!viewport || !cells.length) { return null; }
    const top = positionToY(viewport.startCell, viewport.startFrac);
    let bot = positionToY(viewport.endCell, viewport.endFrac);
    if (bot < top + 4) { bot = top + 4; }
    return { top, bot };
  }

  /** Own scroll offset (canvas px): keeps the slider in view, like VS Code's minimap. */
  function computeScrollTop() {
    const C = total * scale;
    if (C <= H || !slider.valid) { return C <= H ? 0 : clamp(scrollTop, 0, C - H); }
    const S = (slider.bot - slider.top) * scale;
    if (S >= C) { return 0; }
    const ratio = clamp((slider.top * scale) / (C - S), 0, 1);
    return ratio * (C - H);
  }

  /** Screen px moved by the slider per content px moved (used while dragging). */
  function dragFactor() {
    const C = total * scale;
    if (C <= H) { return scale; }
    const S = (slider.bot - slider.top) * scale;
    const f = scale * (H - S) / (C - S);
    return f > scale * 0.05 ? f : scale;
  }

  // ---------------------------------------------------------------------------
  // Slider animation

  function setSlider(target, animate) {
    if (!target) { slider.valid = false; anim = null; return; }
    if (animate && slider.valid && !reducedMotion.matches &&
        (Math.abs(target.top - slider.top) > 0.5 || Math.abs(target.bot - slider.bot) > 0.5)) {
      anim = { fromTop: slider.top, fromBot: slider.bot, toTop: target.top, toBot: target.bot, t0: performance.now() };
    } else {
      anim = null;
      slider.top = target.top;
      slider.bot = target.bot;
    }
    slider.valid = true;
    scrollTop = computeScrollTop();
  }

  function stepAnim(now) {
    if (!anim) { return false; }
    const t = Math.min(1, (now - anim.t0) / ANIM_MS);
    const e = 1 - Math.pow(1 - t, 3);
    slider.top = anim.fromTop + (anim.toTop - anim.fromTop) * e;
    slider.bot = anim.fromBot + (anim.toBot - anim.fromBot) * e;
    if (t >= 1) { anim = null; return false; }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Drawing

  function requestDraw() {
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(draw);
    }
  }

  function roundRect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  const snap = (v) => Math.round(v * dpr) / dpr;

  function draw() {
    rafPending = false;
    const t0 = performance.now();
    const animating = stepAnim(performance.now());
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!cells.length || W <= 0 || H <= 0) { return; }

    scrollTop = computeScrollTop();
    const y0 = scrollTop / scale;
    const y1 = (scrollTop + H) / scale;
    const buckets = newBuckets();
    for (let i = cellAtY(y0); i < cells.length && tops[i] <= y1; i++) {
      drawCard(i, buckets);
    }
    drawSlider();
    window.__minimapDrawMs = performance.now() - t0;
    if (animating) { requestDraw(); }
  }

  function newBuckets() { return { fence: [], quoteRule: [], list: [], tok: {} }; }

  function drawCard(i, buckets) {
    const c = cells[i];
    const sy = tops[i] * scale - scrollTop;
    const sh = heights[i] * scale;
    const x = CARD_MX;
    const w = W - 2 * CARD_MX;
    const hovered = hover.index === i && !press;

    // Overview mode ('fit' on a huge notebook): no borders or headers, just tinted bands.
    const compact = sh < 14;
    if (compact) {
      ctx.fillStyle = c.selected ? colors.cardSel : hovered ? colors.cardHover : colors.card;
      ctx.fillRect(x, sy, w, Math.max(sh, 1 / dpr));
      if (c.kind === 'markup' || c.selected || c.exec === 'error') {
        ctx.fillStyle = c.selected ? colors.focus : c.exec === 'error' ? colors.failed : colors.tok.h2;
        ctx.fillRect(x, sy, 2, Math.max(sh, 1));
      }
    } else {
      roundRect(snap(x) + 0.5, snap(sy) + 0.5, Math.round(w) - 1, Math.max(1, snap(sh) - 1), CARD_R);
      ctx.fillStyle = c.selected ? colors.cardSel : hovered ? colors.cardHover : colors.card;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.selected ? colors.borderSel : hovered ? colors.borderHover : colors.border;
      ctx.stroke();
      if (c.selected) {
        ctx.save();
        ctx.clip();
        ctx.fillStyle = colors.focus;
        ctx.fillRect(x, sy, 2.5, sh);
        ctx.restore();
      }
    }

    // header
    const hh = LAYOUT.headerH * scale;
    if (hh >= 9) {
      drawHeader(c, x, sy, w, hh);
    } else if (!compact && hh >= 2 && cfg.showCellNumbers && c.label) {
      ctx.fillStyle = c.selected ? colors.badgeSelBg : colors.badgeBg;
      ctx.fillRect(x + 5, sy + hh * 0.25, 10, Math.max(1, hh * 0.5));
    }

    // source lines
    const pitch = LINE_H * scale;
    const linesTop = sy + (LAYOUT.headerH + LAYOUT.padTop) * scale;
    const x0 = x + INNER_X;
    const maxX = x + w - 7;
    const n = c.lines.length;
    const step = pitch >= 1.4 ? 1 : Math.ceil(1.4 / Math.max(pitch, 0.001));
    let first = Math.max(0, Math.floor((0 - linesTop) / pitch));
    first -= first % step;
    const last = Math.min(n - 1, Math.ceil((H - linesTop) / pitch));
    const barH = step === 1 ? Math.max(BAR_H * scale, 1 / dpr) : Math.max(pitch * step * 0.6, 1 / dpr);
    const md = c.kind === 'markup';
    ctx.globalAlpha = step > 1 ? 0.65 : 1;
    for (let li = first; li <= last; li += step) {
      const ln = c.lines[li];
      if (!ln || !ln.tokens.length) { continue; }
      const ly = snap(linesTop + li * pitch);
      const toks = ln.tokens;
      if (md && toks[0].cls === 'codefence') {
        push(buckets.fence, x0 - 4, ly - pitch * 0.25, maxX - x0 + 6, pitch * step);
      }
      if (md && toks[0].cls === 'quote') {
        push(buckets.quoteRule, x0 + ln.indent * charW, ly - pitch * 0.2, Math.max(1.5, charW), pitch * step);
      }
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        const tx = x0 + t.start * charW;
        if (tx >= maxX) { break; }
        const tw = Math.min(maxX, x0 + t.end * charW) - tx;
        let cls = t.cls;
        let bh = barH;
        let by = ly;
        if (md) {
          if (cls === 'h1' || cls === 'h2') {
            bh = Math.max(barH, (cls === 'h1' ? 4 : 3) * scale);
            by = ly - (bh - barH) / 2;
          } else if (cls === 'list') {
            const d = Math.max(barH, 2);
            push(buckets.list, tx + Math.max(0, tw - d) / 2, ly + (barH - d) / 2, d, d);
            continue;
          } else if (cls === 'txt') {
            cls = 'mdtxt';
          }
        }
        push(bucket(buckets, cls), tx, by, Math.max(tw, 0.8), bh);
      }
    }
    flushBuckets(buckets);
    ctx.globalAlpha = 1;

    // outputs
    const ol = outputLines(c);
    if (ol > 0) {
      drawOutputs(c, i, x, w, linesTop + Math.max(1, n) * pitch + LAYOUT.outGap * scale, ol);
    }
  }

  function bucket(b, cls) { return b.tok[cls] || (b.tok[cls] = []); }
  function push(arr, x, y, w, h) { arr.push(x, y, w, h); }

  function fillRects(arr, style) {
    if (!arr.length) { return; }
    ctx.fillStyle = style;
    ctx.beginPath();
    for (let j = 0; j < arr.length; j += 4) { ctx.rect(arr[j], arr[j + 1], arr[j + 2], arr[j + 3]); }
    ctx.fill();
    arr.length = 0;
  }

  function flushBuckets(b) {
    fillRects(b.fence, colors.fenceBg);
    fillRects(b.quoteRule, colors.quoteRule);
    for (const cls in b.tok) { fillRects(b.tok[cls], colors.tok[cls] || colors.tok.txt); }
    fillRects(b.list, colors.tok.list);
  }

  function fitText(text, maxW) {
    if (maxW <= 6) { return ''; }
    if (ctx.measureText(text).width <= maxW) { return text; }
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) { lo = mid; } else { hi = mid - 1; }
    }
    return lo > 0 ? text.slice(0, lo).trimEnd() + '…' : '';
  }

  function drawHeader(c, x, sy, w, hh) {
    const k = hh / LAYOUT.headerH;            // < 1 only in fit mode
    const midY = sy + hh / 2 + 0.5 * k;
    let cx = x + 5;
    ctx.textBaseline = 'middle';

    if (cfg.showCellNumbers && c.label) {
      ctx.font = '600 ' + (9.5 * k).toFixed(2) + 'px ' + uiFont;
      const tw = ctx.measureText(c.label).width;
      const pw = Math.max(16 * k, tw + 9 * k);
      const ph = 12 * k;
      roundRect(snap(cx), snap(midY - ph / 2), pw, ph, ph / 2);
      ctx.fillStyle = c.selected ? colors.badgeSelBg : colors.badgeBg;
      ctx.fill();
      if (colors.hc) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = colors.border;
        ctx.stroke();
      }
      ctx.fillStyle = c.selected ? colors.badgeSelFg : colors.badgeFg;
      ctx.textAlign = 'center';
      ctx.fillText(c.label, cx + pw / 2, midY + 0.5 * k);
      ctx.textAlign = 'left';
      cx += pw + 5 * k;
    }

    // kind glyph
    ctx.font = (c.kind === 'markup' ? '600 ' : '') + (10 * k).toFixed(2) + 'px ' + uiFont;
    ctx.fillStyle = colors.desc;
    const glyph = c.kind === 'markup' ? '¶' : '‹/›';
    ctx.fillText(glyph, cx, midY);
    cx += ctx.measureText(glyph).width + 5 * k;

    // status dot (right)
    const dotX = x + w - 9 * k;
    let rightLimit = dotX - 7 * k;
    if (c.kind === 'code') {
      ctx.beginPath();
      ctx.arc(dotX, midY, 3 * k, 0, Math.PI * 2);
      if (c.exec === 'success' || c.exec === 'error') {
        ctx.fillStyle = c.exec === 'success' ? colors.ok : colors.failed;
        ctx.fill();
      } else {
        ctx.lineWidth = 1;
        ctx.strokeStyle = colors.ring;
        ctx.beginPath();
        ctx.arc(dotX, midY, 2.5 * k, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      rightLimit = x + w - 6 * k;
    }

    // secondary text: execution order for code, heading text for markdown
    ctx.font = (9.5 * k).toFixed(2) + 'px ' + uiFont;
    if (c.kind === 'code') {
      if (c.executionOrder !== undefined && c.executionOrder !== null) {
        const t = '[' + c.executionOrder + ']';
        const tw = ctx.measureText(t).width;
        ctx.fillStyle = colors.descFaint;
        if (rightLimit - tw > cx) { ctx.fillText(t, rightLimit - tw, midY); }
      }
    } else if (c.preview) {
      const title = c.preview.replace(/^#+\s*/, '').replace(/[*_`]/g, '');
      ctx.fillStyle = colors.desc;
      ctx.fillText(fitText(title, rightLimit - cx), cx, midY);
    }
  }

  function hash(a, b) {
    let h = (a * 374761393 + b * 668265263) | 0;
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }

  function drawOutputs(c, i, x, w, oy, ol) {
    const o = c.outputs;
    const ox = x + 5;
    const ow = w - 10;
    const oh = (ol * LINE_H + 2 * LAYOUT.outPad) * scale;
    if (oy > H || oy + oh < 0) { return; }
    roundRect(snap(ox), snap(oy), ow, oh, 2.5);
    ctx.fillStyle = o.hasError ? colors.errBg : colors.outBg;
    ctx.fill();
    if (o.hasError) {
      ctx.save();
      ctx.clip();
      ctx.fillStyle = colors.errBar;
      ctx.fillRect(ox, oy, 2, oh);
      ctx.restore();
    }

    const pitch = LINE_H * scale;
    let ly = oy + LAYOUT.outPad * scale;
    let remaining = ol;
    const tx = ox + 6;
    const maxW = ow - 12;

    if (o.hasImage && ol >= 3) {
      const il = Math.min(ol, IMAGE_LINES);
      const ih = il * pitch;
      const iw = Math.min(maxW * 0.6, Math.max(ih * 2.4, 30));
      drawImageGlyph(tx, ly, iw, ih);
      ly += ih;
      remaining -= il;
    }
    if (remaining <= 0) { return; }
    const step = pitch >= 1.4 ? 1 : Math.ceil(1.4 / Math.max(pitch, 0.001));
    const bh = Math.max(1.5 * scale * (step === 1 ? 1 : step * 0.6), 1 / dpr);
    ctx.fillStyle = o.hasError ? colors.errText : colors.outText;
    ctx.beginPath();
    for (let k = 0; k < remaining; k += step) {
      const yy = snap(ly + k * pitch);
      if (yy > H) { break; }
      if (yy < -pitch) { continue; }
      const r = hash(i + 1, k + 7);
      const frac = o.hasError && k === 0 ? 0.55 : 0.18 + r * 0.6;
      const indent = o.hasError && k > 0 && r > 0.5 ? 8 : 0;
      ctx.rect(tx + indent, yy, Math.max(4, (maxW - indent) * frac), bh);
    }
    ctx.fill();
  }

  function drawImageGlyph(x, y, w, h) {
    const pad = Math.min(2, h * 0.08);
    roundRect(x, y + pad, w, h - 2 * pad, 2);
    ctx.fillStyle = colors.imgBg;
    ctx.fill();
    if (h < 8) { return; }
    const iy = y + pad, ih = h - 2 * pad;
    // mountains
    ctx.save();
    roundRect(x, iy, w, ih, 2);
    ctx.clip();
    ctx.fillStyle = colors.imgFg;
    ctx.beginPath();
    ctx.moveTo(x, iy + ih);
    ctx.lineTo(x + w * 0.32, iy + ih * 0.42);
    ctx.lineTo(x + w * 0.52, iy + ih * 0.7);
    ctx.lineTo(x + w * 0.7, iy + ih * 0.5);
    ctx.lineTo(x + w, iy + ih * 0.85);
    ctx.lineTo(x + w, iy + ih);
    ctx.closePath();
    ctx.fill();
    // sun
    ctx.fillStyle = colors.imgSun;
    ctx.beginPath();
    ctx.arc(x + w * 0.78, iy + ih * 0.28, Math.max(1.5, ih * 0.12), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawSlider() {
    if (!slider.valid) { return; }
    const top = snap(slider.top * scale - scrollTop);
    const bot = snap(slider.bot * scale - scrollTop);
    let h = bot - top;
    let top2 = top;
    if (h < 8) { top2 = snap(top - (8 - h) / 2); h = 8; }
    ctx.fillStyle = press && press.dragging ? colors.sliderActive : hover.onSlider ? colors.sliderHover : colors.slider;
    ctx.fillRect(0, top2, W, h);
    ctx.fillStyle = colors.sliderEdge;
    ctx.fillRect(0, top2, W, 1 / dpr);
    ctx.fillRect(0, top2 + h - 1 / dpr, W, 1 / dpr);
  }

  // ---------------------------------------------------------------------------
  // Hit testing & interaction

  function hitTest(sx, sy) {
    if (!cells.length) { return null; }
    const cy = (sy + scrollTop) / scale;
    const i = cellAtY(cy);
    const local = cy - tops[i];
    if (local < 0 || local > heights[i] || sx < CARD_MX || sx > W - CARD_MX) {
      return { index: i, region: 'gap', line: 0 };
    }
    if (local < LAYOUT.headerH) { return { index: i, region: 'header', line: 0 }; }
    const li = Math.floor((local - LAYOUT.headerH - LAYOUT.padTop) / LINE_H);
    if (li < Math.max(1, cells[i].lines.length)) {
      return { index: i, region: 'line', line: clamp(li, 0, Math.max(0, cells[i].lines.length - 1)) };
    }
    return { index: i, region: 'output', line: 0 };
  }

  function onSlider(sy) {
    if (!slider.valid) { return false; }
    const top = slider.top * scale - scrollTop;
    const bot = slider.bot * scale - scrollTop;
    const pad = Math.max(0, (8 - (bot - top)) / 2);
    return sy >= top - pad && sy <= bot + pad;
  }

  function localPoint(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function sendScroll(y, final) {
    const p = yToPosition(y);
    host.postMessage({ type: 'scrollTo', index: p.index, frac: p.frac, final: final });
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !cells.length) { return; }
    const p = localPoint(e);
    canvas.focus({ preventScroll: true });
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
    hideTip();
    press = {
      id: e.pointerId, x0: p.x, y0: p.y, onSlider: onSlider(p.y), dragging: false,
      hit: hitTest(p.x, p.y), top0: slider.top, height: slider.valid ? slider.bot - slider.top : 0,
      from: slider.top, target: slider.top,
    };
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = localPoint(e);
    if (press && press.id === e.pointerId && e.buttons === 0) {
      // The button was released where we never heard about it (outside the webview, lost capture...).
      endPress(e, true);
    }
    if (press && press.id === e.pointerId) {
      if (!press.dragging && Math.abs(p.y - press.y0) > 3 && slider.valid) {
        press.dragging = true;
        canvas.classList.add('is-dragging');
        if (!press.onSlider) {
          // grab the slider by its middle at the pointer position
          press.top0 = (press.y0 + scrollTop) / scale - press.height / 2;
          press.from = 0; // the notebook is not at top0 yet
        }
      }
      if (press.dragging) {
        const f = dragFactor();
        const maxTop = Math.max(0, total - LAYOUT.top - press.height);
        const raw = press.top0 + (p.y - press.y0) / f;
        const top = clamp(raw, 0, maxTop);
        anim = null;
        slider.top = top;
        slider.bot = top + press.height;
        press.target = dragTarget(raw, press.from, maxTop, press.height);
        sendScroll(press.target, false);
        requestDraw();
      }
      return;
    }
    updateHover(p, e);
  });

  function endPress(e, cancelled) {
    if (!press || press.id !== e.pointerId) { return; }
    const pr = press;
    press = null;
    canvas.classList.remove('is-dragging');
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    if (pr.dragging) {
      sendScroll(pr.target, true);
      if (pendingViewport) {
        viewport = pendingViewport;
        pendingViewport = null;
        setSlider(viewportTarget(), true);
      }
    } else if (!cancelled && pr.hit) {
      const h = pr.hit;
      const c = cells[h.index];
      if (h.region === 'line' && c && c.kind === 'code') {
        host.postMessage({ type: 'revealLine', index: h.index, line: h.line });
      } else {
        host.postMessage({ type: 'revealCell', index: h.index, select: true });
      }
      setLocalSelection(h.index);
    }
    requestDraw();
  }
  canvas.addEventListener('pointerup', (e) => endPress(e, false));
  canvas.addEventListener('pointercancel', (e) => endPress(e, true));
  // Capture can be lost without a pointerup (window blur, the element hidden...): finish the drag.
  canvas.addEventListener('lostpointercapture', (e) => endPress(e, true));
  canvas.addEventListener('pointerleave', () => {
    if (press) { return; }
    hover = { index: -1, onSlider: false };
    canvas.classList.remove('is-pointer');
    hideTip();
    requestDraw();
  });

  function updateHover(p, e) {
    const h = hitTest(p.x, p.y);
    const idx = h && h.region !== 'gap' ? h.index : -1;
    const os = onSlider(p.y);
    if (idx !== hover.index || os !== hover.onSlider) {
      hover = { index: idx, onSlider: os };
      requestDraw();
    }
    canvas.classList.toggle('is-pointer', idx >= 0);
    if (idx >= 0) { showTip(cells[idx], e); } else { hideTip(); }
  }

  canvas.addEventListener('wheel', (e) => {
    if (!cells.length) { return; }
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1;
    const dy = e.deltaY * unit;
    if (dy * wheelAcc < 0) { wheelAcc = 0; }
    wheelAcc += dy;
    if (!wheelTimer) {
      flushWheel();
      wheelTimer = setTimeout(function tick() {
        wheelTimer = 0;
        if (Math.abs(wheelAcc) >= WHEEL_PX_PER_CELL) { flushWheel(); wheelTimer = setTimeout(tick, 60); }
      }, 60);
    }
  }, { passive: false });

  function flushWheel() {
    const n = Math.trunc(wheelAcc / WHEEL_PX_PER_CELL);
    if (n !== 0) {
      wheelAcc -= n * WHEEL_PX_PER_CELL;
      host.postMessage({ type: 'wheel', deltaCells: n });
    }
  }

  canvas.addEventListener('keydown', (e) => {
    if (!cells.length) { return; }
    const sel = cells.findIndex((c) => c.selected);
    const cur = sel >= 0 ? sel : viewport ? clamp(viewport.startCell, 0, cells.length - 1) : 0;
    let next = -1;
    switch (e.key) {
      case 'ArrowDown': next = Math.min(cells.length - 1, sel >= 0 ? cur + 1 : cur); break;
      case 'ArrowUp': next = Math.max(0, sel >= 0 ? cur - 1 : cur); break;
      case 'PageDown': next = Math.min(cells.length - 1, cur + 5); break;
      case 'PageUp': next = Math.max(0, cur - 5); break;
      case 'Home': next = 0; break;
      case 'End': next = cells.length - 1; break;
      case 'Enter': case ' ': next = cur; break;
      default: return;
    }
    e.preventDefault();
    host.postMessage({ type: 'revealCell', index: next, select: true });
    setLocalSelection(next);
  });

  function setLocalSelection(index) {
    for (const c of cells) { c.selected = c.index === index; }
    requestDraw();
  }

  // ---------------------------------------------------------------------------
  // Tooltip

  function showTip(c, e) {
    if (!tip) { return; }
    if (tip.dataset.cell !== String(c.index) + ':' + modelVersion) {
      tip.dataset.cell = String(c.index) + ':' + modelVersion;
      tip.textContent = '';
      const title = el('div', 'mm-tip-title');
      title.appendChild(el('span', 'mm-tip-name', c.label ? 'Cell ' + c.label : 'Cell ' + (c.index + 1)));
      const parts = [c.kind === 'markup' ? 'markdown' : c.languageId, c.lineCount + (c.lineCount === 1 ? ' line' : ' lines')];
      title.appendChild(el('span', 'mm-tip-meta', ' · ' + parts.join(' · ')));
      if (c.kind === 'code') {
        const order = c.executionOrder !== undefined && c.executionOrder !== null ? ' [' + c.executionOrder + ']' : '';
        title.appendChild(el('span', 'mm-tip-meta', ' · '));
        if (c.exec === 'success') {
          title.appendChild(el('span', 'mm-tip-ok', '✓ ran' + order));
        } else if (c.exec === 'error') {
          title.appendChild(el('span', 'mm-tip-err', '✗ failed' + order));
        } else {
          title.appendChild(el('span', 'mm-tip-meta', 'not run'));
        }
      }
      tip.appendChild(title);
      if (c.preview) { tip.appendChild(el('div', 'mm-tip-code', c.preview)); }
    }
    tip.hidden = false;
    const p = localPoint(e);
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const left = clamp(p.x - tw / 2, 4, Math.max(4, W - tw - 4));
    let top = p.y + 16;
    if (top + th > H - 4) { top = p.y - th - 10; }
    tip.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(Math.max(4, top)) + 'px)';
  }

  function hideTip() {
    if (tip && !tip.hidden) { tip.hidden = true; tip.dataset.cell = ''; }
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    n.className = cls;
    if (text !== undefined) { n.textContent = text; }
    return n;
  }

  // ---------------------------------------------------------------------------
  // Messages

  function setEmpty(show, text) {
    if (empty) {
      empty.hidden = !show;
      if (emptyText && text) { emptyText.textContent = text; }
    }
    canvas.classList.toggle('is-hidden', show);
  }

  function updateAria() {
    canvas.setAttribute('aria-label', 'Notebook map, ' + cells.length + (cells.length === 1 ? ' cell' : ' cells') +
      '. Arrow keys move between cells, Enter reveals the selected cell.');
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg.type !== 'string') { return; }
    switch (msg.type) {
      case 'config':
        cfg = Object.assign({}, cfg, msg.config);
        relayout();
        setSlider(viewportTarget(), false);
        break;
      case 'model': {
        if (typeof msg.version === 'number' && msg.version < modelVersion && hasModel) { return; }
        const sameDoc = hasModel && msg.uri === modelUri;
        modelUri = msg.uri;
        modelVersion = typeof msg.version === 'number' ? msg.version : modelVersion + 1;
        cells = Array.isArray(msg.cells) ? msg.cells : [];
        hasModel = true;
        if (!sameDoc) { viewport = null; slider.valid = false; }
        relayout();
        setSlider(viewportTarget(), false);
        setEmpty(cells.length === 0, 'This notebook has no cells');
        updateAria();
        hideTip();
        break;
      }
      case 'selection': {
        const set = new Set(msg.selected || []);
        for (const c of cells) { c.selected = set.has(c.index); }
        break;
      }
      case 'viewport':
        if (press && press.dragging) { pendingViewport = msg.viewport; return; }
        viewport = msg.viewport;
        setSlider(viewportTarget(), true);
        break;
      case 'empty':
        cells = [];
        hasModel = false;
        viewport = null;
        slider.valid = false;
        relayout();
        setEmpty(true, msg.reason === 'disabled' ? 'The notebook map is turned off' : 'Open a notebook to see its map');
        hideTip();
        break;
      default:
        return;
    }
    requestDraw();
  });

  // ---------------------------------------------------------------------------
  // Sizing, theme, DPR

  function resize() {
    const r = root.getBoundingClientRect();
    W = Math.max(0, Math.floor(r.width));
    H = Math.max(0, Math.floor(r.height));
    dpr = window.devicePixelRatio || 1;
    const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    relayout();
    if (slider.valid && !anim) { setSlider(viewportTarget(), false); }
    requestDraw();
  }

  function watchDpr() {
    const mq = window.matchMedia('(resolution: ' + (window.devicePixelRatio || 1) + 'dppx)');
    const onChange = () => { mq.removeEventListener('change', onChange); resize(); watchDpr(); };
    mq.addEventListener('change', onChange);
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  if (typeof acquireVsCodeApi !== 'function') {
    // debug hooks for test/harness/preview.html
    window.__minimap = {
      info: () => ({ W, H, dpr, scale, total, scrollTop, cells: cells.length, slider: Object.assign({}, slider) }),
      drawNow: () => { rafPending = true; draw(); return window.__minimapDrawMs; },
    };
  }

  readColors();
  new ResizeObserver(resize).observe(root);
  new MutationObserver(() => { readColors(); requestDraw(); })
    .observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-vscode-theme-id'] });
  new MutationObserver(() => { readColors(); requestDraw(); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  watchDpr();
  resize();
  updateAria();

  host.postMessage({ type: 'ready' });
})();
