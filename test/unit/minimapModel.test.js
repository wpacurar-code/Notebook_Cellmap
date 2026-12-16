'use strict';
// Unit tests for the pure minimap model + layout helpers. Run `npm run compile` first (reads out/).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildLines,
  buildCellModel,
  summarizeOutputs,
  cellHeight,
  cellHeights,
  cellTops,
  yToPosition,
  positionToY,
  dragTarget,
  renderedLines,
  LAYOUT,
  IMAGE_LINES,
  ERROR_MIME,
  STDOUT_MIME,
  STDERR_MIME,
} = require('../../out/src/core/minimapModel.js');
const { MAX_LINES, MAX_OUTPUT_LINES } = require('../../out/src/core/protocol.js');

function input(overrides) {
  return {
    index: 0,
    kind: 'code',
    languageId: 'python',
    text: 'x = 1',
    outputs: [],
    exec: 'none',
    label: '1',
    selected: false,
    ...overrides,
  };
}

describe('buildLines / buildCellModel', () => {
  test('caps lines at MAX_LINES while lineCount stays true', () => {
    const text = Array.from({ length: MAX_LINES + 123 }, (_, i) => `x${i} = ${i}`).join('\n');
    const cell = buildCellModel(input({ text }));
    assert.equal(cell.lines.length, MAX_LINES);
    assert.equal(cell.lineCount, MAX_LINES + 123);
  });

  test('line count handles \\r\\n, \\r and a trailing newline', () => {
    assert.equal(buildLines('a\r\nb\rc\nd', 'code', 'python').lineCount, 4);
    assert.equal(buildLines('a\n', 'code', 'python').lineCount, 2);
    assert.equal(buildLines('', 'code', 'python').lineCount, 1);
  });

  test('state is threaded between lines (triple-quoted string)', () => {
    const { lines } = buildLines('s = """\ninside\n"""\nx', 'code', 'python');
    assert.deepEqual(lines[1].tokens.map((t) => t.cls), ['str']);
    assert.deepEqual(lines[3].tokens.map((t) => t.cls), ['txt']);
  });

  test('preview is the first non-blank line, trimmed', () => {
    assert.equal(buildCellModel(input({ text: '\n   \n   import os  \nimport sys' })).preview, 'import os');
    assert.equal(buildCellModel(input({ text: '' })).preview, '');
    assert.equal(buildCellModel(input({ kind: 'markup', languageId: 'markdown', text: '\n# Title\n\nbody' })).preview, '# Title');
  });

  test('long preview is truncated with an ellipsis', () => {
    const p = buildCellModel(input({ text: 'y = ' + 'a'.repeat(500) })).preview;
    assert.ok(p.length <= 120, `preview length ${p.length}`);
    assert.ok(p.endsWith('…'));
  });

  test('copies index/label/kind/languageId/selected/executionOrder', () => {
    const c = buildCellModel(input({ index: 4, label: null, kind: 'markup', languageId: 'markdown', selected: true, executionOrder: 7 }));
    assert.equal(c.index, 4);
    assert.equal(c.label, null);
    assert.equal(c.kind, 'markup');
    assert.equal(c.languageId, 'markdown');
    assert.equal(c.selected, true);
    assert.equal(c.executionOrder, 7);
    assert.ok(!('executionOrder' in buildCellModel(input({}))));
  });

  test('exec: error output on a never-run cell is reported as error', () => {
    assert.equal(buildCellModel(input({ outputs: [{ mimes: [ERROR_MIME], textLines: 3 }] })).exec, 'error');
    assert.equal(buildCellModel(input({ exec: 'success', outputs: [{ mimes: [ERROR_MIME], textLines: 3 }] })).exec, 'success');
    assert.equal(buildCellModel(input({})).exec, 'none');
  });
});

describe('summarizeOutputs', () => {
  test('no outputs -> null', () => {
    assert.equal(summarizeOutputs([]), null);
  });

  test('error mime -> hasError', () => {
    const s = summarizeOutputs([{ mimes: [ERROR_MIME], textLines: 5 }]);
    assert.deepEqual(s, { lines: 5, hasError: true, hasImage: false, hasStream: false });
  });

  test('image/png -> hasImage with IMAGE_LINES height', () => {
    const s = summarizeOutputs([{ mimes: ['image/png', 'text/plain'], textLines: 1 }]);
    assert.deepEqual(s, { lines: IMAGE_LINES, hasError: false, hasImage: true, hasStream: false });
  });

  test('stdout / stderr -> hasStream', () => {
    assert.equal(summarizeOutputs([{ mimes: [STDOUT_MIME], textLines: 2 }]).hasStream, true);
    assert.equal(summarizeOutputs([{ mimes: [STDERR_MIME], textLines: 2 }]).hasStream, true);
    assert.equal(summarizeOutputs([{ mimes: ['text/plain'], textLines: 2 }]).hasStream, false);
  });

  test('lines add up across outputs and are capped at MAX_OUTPUT_LINES', () => {
    assert.equal(summarizeOutputs([{ mimes: ['text/plain'], textLines: 3 }, { mimes: [STDOUT_MIME], textLines: 4 }]).lines, 7);
    assert.equal(summarizeOutputs([{ mimes: ['text/plain'], textLines: 1000 }]).lines, MAX_OUTPUT_LINES);
    assert.equal(summarizeOutputs([{ mimes: ['text/plain'], textLines: 30 }, { mimes: ['text/plain'], textLines: 30 }]).lines, MAX_OUTPUT_LINES);
    assert.equal(summarizeOutputs([{ mimes: ['text/plain'], textLines: 30 }], 10).lines, 10);
  });

  test('an empty output still takes at least one line', () => {
    assert.equal(summarizeOutputs([{ mimes: ['text/plain'], textLines: 0 }]).lines, 1);
    assert.equal(summarizeOutputs([{ mimes: [], textLines: NaN }]).lines, 1);
  });

  test('mixed outputs set every flag', () => {
    const s = summarizeOutputs([
      { mimes: [STDOUT_MIME], textLines: 1 },
      { mimes: ['image/svg+xml'], textLines: 0 },
      { mimes: [ERROR_MIME], textLines: 2 },
    ]);
    assert.deepEqual(s, { lines: 1 + IMAGE_LINES + 2, hasError: true, hasImage: true, hasStream: true });
  });
});

describe('layout', () => {
  const LINE_H = 3;
  const CFG = { showOutputs: true, maxOutputLines: MAX_OUTPUT_LINES };
  const mk = (n, outLines) => ({
    lines: Array.from({ length: n }, () => ({ indent: 0, len: 1, tokens: [] })),
    outputs: outLines === undefined ? null : { lines: outLines, hasError: false, hasImage: false, hasStream: false },
  });
  const CELLS = [mk(3), mk(10, 5), mk(0), mk(1, 100), mk(40)];

  test('cellHeight formula', () => {
    const base = LAYOUT.headerH + LAYOUT.padTop + LAYOUT.padBottom;
    assert.equal(cellHeight(mk(3), CFG, LINE_H), base + 3 * LINE_H);
    assert.equal(cellHeight(mk(0), CFG, LINE_H), base + 1 * LINE_H, 'empty cell draws as one line');
    assert.equal(cellHeight(mk(10, 5), CFG, LINE_H), base + 10 * LINE_H + LAYOUT.outGap + 5 * LINE_H + 2 * LAYOUT.outPad);
    assert.equal(cellHeight(mk(1, 100), { showOutputs: true, maxOutputLines: 7 }, LINE_H),
      base + LINE_H + LAYOUT.outGap + 7 * LINE_H + 2 * LAYOUT.outPad, 'outputs capped at maxOutputLines');
  });

  test('cellHeights respects showOutputs=false', () => {
    const on = cellHeights(CELLS, CFG, LINE_H);
    const off = cellHeights(CELLS, { showOutputs: false, maxOutputLines: MAX_OUTPUT_LINES }, LINE_H);
    assert.equal(on.length, CELLS.length);
    for (let i = 0; i < CELLS.length; i++) {
      if (CELLS[i].outputs) {
        assert.ok(off[i] < on[i], `cell ${i} should shrink without outputs`);
        assert.equal(off[i], cellHeight({ ...CELLS[i], outputs: null }, CFG, LINE_H));
      } else {
        assert.equal(off[i], on[i]);
      }
    }
  });

  test('cellTops', () => {
    const h = [10, 20, 30];
    const { tops, total } = cellTops(h);
    assert.deepEqual(tops, [LAYOUT.top, LAYOUT.top + 10 + LAYOUT.gap, LAYOUT.top + 30 + 2 * LAYOUT.gap]);
    assert.equal(total, LAYOUT.top + 60 + 2 * LAYOUT.gap + LAYOUT.top);
    assert.deepEqual(cellTops([]), { tops: [], total: 2 * LAYOUT.top });
  });

  const geom = (cells) => [cellHeights(cells, CFG, LINE_H), cells.map(renderedLines)];

  test('renderedLines: lines drawn, at least one', () => {
    assert.equal(renderedLines(mk(0)), 1);
    assert.equal(renderedLines(mk(1)), 1);
    assert.equal(renderedLines(mk(40)), 40);
  });

  test('yToPosition(positionToY(i, f)) round-trips', () => {
    const [heights, src] = geom(CELLS);
    for (let i = 0; i < heights.length; i++) {
      for (const f of [0, 0.1, 0.25, 0.5, 0.75, 0.99]) {
        const y = positionToY(i, f, heights, src, LINE_H);
        const p = yToPosition(y, heights, src, LINE_H);
        assert.equal(p.index, i, `index for (${i}, ${f})`);
        assert.ok(Math.abs(p.frac - f) < 1e-9, `frac for (${i}, ${f}): ${p.frac}`);
      }
    }
    // frac 1 of the last cell is its bottom edge
    const last = heights.length - 1;
    assert.deepEqual(yToPosition(positionToY(last, 1, heights, src, LINE_H), heights, src, LINE_H), { index: last, frac: 1 });
  });

  test('frac is a fraction of the source lines, not of the card', () => {
    // cell 1: 10 source lines + 5 output lines
    const [heights, src] = geom(CELLS);
    const { tops } = cellTops(heights);
    const srcTop = tops[1] + LAYOUT.headerH + LAYOUT.padTop;
    assert.equal(positionToY(1, 0.5, heights, src, LINE_H), srcTop + 5 * LINE_H);
    assert.equal(positionToY(1, 0.3, heights, src, LINE_H), srcTop + 3 * LINE_H);
    assert.deepEqual(yToPosition(srcTop + 2 * LINE_H, heights, src, LINE_H), { index: 1, frac: 0.2 });
    // header -> 0, outputs and bottom padding -> 1
    assert.deepEqual(yToPosition(tops[1] + 2, heights, src, LINE_H), { index: 1, frac: 0 });
    assert.deepEqual(yToPosition(srcTop + 10 * LINE_H + LAYOUT.outGap + 4, heights, src, LINE_H), { index: 1, frac: 1 });
    assert.deepEqual(yToPosition(tops[1] + heights[1] - 0.5, heights, src, LINE_H), { index: 1, frac: 1 });
    // an empty cell still has one line of source region
    assert.equal(positionToY(2, 0.5, heights, src, LINE_H), tops[2] + LAYOUT.headerH + LAYOUT.padTop + 0.5 * LINE_H);
  });

  test('positionToY: frac 0 / 1 are the card edges (outputs included)', () => {
    const [heights, src] = geom(CELLS);
    const { tops } = cellTops(heights);
    heights.forEach((h, i) => {
      assert.equal(positionToY(i, 0, heights, src, LINE_H), tops[i]);
      assert.equal(positionToY(i, 1, heights, src, LINE_H), tops[i] + h);
    });
  });

  test('y beyond the ends clamps', () => {
    const [heights, src] = geom(CELLS);
    assert.deepEqual(yToPosition(-1000, heights, src, LINE_H), { index: 0, frac: 0 });
    assert.deepEqual(yToPosition(0, heights, src, LINE_H), { index: 0, frac: 0 });
    assert.deepEqual(yToPosition(1e9, heights, src, LINE_H), { index: heights.length - 1, frac: 1 });
    assert.deepEqual(yToPosition(5, [], [], LINE_H), { index: 0, frac: 0 });
  });

  test('positionToY clamps index and frac', () => {
    const [heights, src] = geom(CELLS);
    const at = (i, f) => positionToY(i, f, heights, src, LINE_H);
    assert.equal(at(-3, 0.5), at(0, 0.5));
    assert.equal(at(99, 0), at(heights.length - 1, 0));
    assert.equal(at(1, 7), at(1, 1));
    assert.equal(at(1, -7), at(1, 0));
    assert.equal(at(1, NaN), at(1, 0));
    assert.equal(at(2.9, 0), at(2, 0));
    assert.equal(positionToY(0, 0, [], [], LINE_H), LAYOUT.top);
  });

  test('a point in the gap between cards belongs to the next card at frac 0', () => {
    const heights = [30, 30];
    const gapY = LAYOUT.top + 30 + LAYOUT.gap / 2;
    assert.deepEqual(yToPosition(gapY, heights, [1, 1], LINE_H), { index: 1, frac: 0 });
  });

  test('yToPosition is monotonic', () => {
    const [heights, src] = geom(CELLS);
    const { total } = cellTops(heights);
    let prev = -1;
    for (let y = -10; y <= total + 10; y += 0.5) {
      const p = yToPosition(y, heights, src, LINE_H);
      const v = p.index + p.frac;
      assert.ok(v >= prev, `non-monotonic at y=${y}`);
      prev = v;
    }
  });
});

describe('dragTarget', () => {
  const maxTop = 400;
  const height = 100;

  test('follows the slider until the last slider height of travel', () => {
    for (const top of [0, 50, 299, 300]) {
      assert.equal(dragTarget(top, 0, maxTop, height), top);
    }
  });

  test('the end of the travel is the end of the last cell', () => {
    const heights = [60, 200, 40];
    const src = [5, 20, 3];
    const bottom = cellTops(heights).total - LAYOUT.top;
    const h = heights[heights.length - 1] + 40; // slider taller than the last card
    const end = dragTarget(bottom - h, 0, bottom - h, h);
    assert.equal(end, bottom);
    assert.deepEqual(yToPosition(end, heights, src, 3), { index: heights.length - 1, frac: 1 });
  });

  test('pulling down reaches the end even when the slider is already at the bottom', () => {
    assert.equal(dragTarget(maxTop + 1, maxTop, maxTop, height), maxTop + height);
    assert.equal(dragTarget(7, 6, 6, height), 6 + height); // slider covers the whole map
  });

  test('moving up from where the drag began follows the slider, with no dead zone', () => {
    assert.equal(dragTarget(maxTop - 1, maxTop, maxTop, height), maxTop - 1);
    assert.equal(dragTarget(350, 380, maxTop, height), 350);
    assert.equal(dragTarget(-20, 380, maxTop, height), 0);
  });

  test('is monotonic and continuous from any starting point below maxTop', () => {
    for (const from of [0, 150, 320, 390]) {
      let prev = dragTarget(-10, from, maxTop, height);
      for (let top = -10; top <= maxTop + 10; top += 0.25) {
        const y = dragTarget(top, from, maxTop, height);
        assert.ok(y >= prev && y - prev < 4, `from=${from} top=${top}: ${prev} -> ${y}`);
        prev = y;
      }
    }
  });
});
