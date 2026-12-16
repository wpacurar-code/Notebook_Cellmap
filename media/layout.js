// Minimap layout, in unscaled CSS px. Loaded before minimap.js, and by the unit tests.
const CellmapLayout = (function () {
  'use strict';

  const LAYOUT = { top: 6, gap: 5, headerH: 16, padTop: 1, padBottom: 5, outGap: 3, outPad: 3 };
  const LINE_H = 3;
  const SRC_OFFSET = LAYOUT.headerH + LAYOUT.padTop;

  /** Output lines drawn for a cell; 0 = no output block. */
  function outputLines(cell, cfg) {
    if (!cfg.showOutputs || !cell.outputs || cell.outputs.lines <= 0) { return 0; }
    return Math.max(1, Math.min(cell.outputs.lines, cfg.maxOutputLines));
  }

  /** An empty cell still draws one line. */
  function sourceHeight(cell) {
    return Math.max(1, cell.lines.length) * LINE_H;
  }

  function cellHeight(cell, cfg) {
    const h = SRC_OFFSET + sourceHeight(cell) + LAYOUT.padBottom;
    const ol = outputLines(cell, cfg);
    return ol > 0 ? h + LAYOUT.outGap + ol * LINE_H + 2 * LAYOUT.outPad : h;
  }

  function createLayout(cells, cfg) {
    const heights = cells.map((c) => cellHeight(c, cfg));
    const tops = [];
    let y = LAYOUT.top;
    for (const h of heights) {
      tops.push(y);
      y += h + LAYOUT.gap;
    }
    const total = heights.length ? y - LAYOUT.gap + LAYOUT.top : 2 * LAYOUT.top;

    /** Index of the last card whose top is <= y. */
    function cellAtY(y) {
      let lo = 0, hi = tops.length - 1, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (tops[mid] <= y) { ans = mid; lo = mid + 1; } else { hi = mid - 1; }
      }
      return ans;
    }

    /** y of a cell and frac (see Viewport in src/core/protocol.ts). */
    function positionToY(index, frac) {
      if (!tops.length) { return LAYOUT.top; }
      const i = clamp(Math.floor(index), 0, tops.length - 1);
      const f = clamp(frac || 0, 0, 1);
      if (f <= 0) { return tops[i]; }
      if (f >= 1) { return tops[i] + heights[i]; }
      return tops[i] + SRC_OFFSET + f * sourceHeight(cells[i]);
    }

    /** Inverse of positionToY. Outputs are frac 1, and a gap belongs to the next cell. */
    function yToPosition(y) {
      if (!tops.length) { return { index: 0, frac: 0 }; }
      const i = cellAtY(y);
      if (y >= tops[i] + heights[i] && i < tops.length - 1) { return { index: i + 1, frac: 0 }; }
      return { index: i, frac: clamp((y - tops[i] - SRC_OFFSET) / sourceHeight(cells[i]), 0, 1) };
    }

    return { heights, tops, total, cellAtY, positionToY, yToPosition };
  }

  /**
   * y to scroll to while dragging the slider. Cards aren't proportional to real cell heights,
   * so following the slider's top edge can stop short of the notebook's end. Over the last
   * slider height of travel the target therefore moves ahead to the bottom edge.
   *
   * @param top unclamped slider top
   * @param from slider top when the drag began; moving up from it tracks the top edge
   */
  function dragTarget(top, from, maxTop, height) {
    if (top <= from) { return clamp(top, 0, maxTop); }
    if (top >= maxTop) { return maxTop + height; }
    const start = Math.max(from, maxTop - height, 0);
    if (top <= start) { return Math.max(0, top); }
    return top + height * (top - start) / (maxTop - start);
  }

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  return { LAYOUT, LINE_H, outputLines, cellHeight, createLayout, dragTarget };
})();

if (typeof module === 'object') { module.exports = CellmapLayout; }
