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

  test('yToPosition(positionToY(i, f)) round-trips', () => {
    const heights = cellHeights(CELLS, CFG, LINE_H);
    for (let i = 0; i < heights.length; i++) {
      for (const f of [0, 0.1, 0.25, 0.5, 0.75, 0.99]) {
        const y = positionToY(i, f, heights);
        const p = yToPosition(y, heights);
        assert.equal(p.index, i, `index for (${i}, ${f})`);
        assert.ok(Math.abs(p.frac - f) < 1e-9, `frac for (${i}, ${f}): ${p.frac}`);
      }
    }
    // frac 1 of the last cell is its bottom edge
    const last = heights.length - 1;
    assert.deepEqual(yToPosition(positionToY(last, 1, heights), heights), { index: last, frac: 1 });
  });

  test('positionToY matches cellTops', () => {
    const heights = cellHeights(CELLS, CFG, LINE_H);
    const { tops } = cellTops(heights);
    heights.forEach((h, i) => {
      assert.equal(positionToY(i, 0, heights), tops[i]);
      assert.equal(positionToY(i, 1, heights), tops[i] + h);
    });
  });

  test('y beyond the ends clamps', () => {
    const heights = cellHeights(CELLS, CFG, LINE_H);
    assert.deepEqual(yToPosition(-1000, heights), { index: 0, frac: 0 });
    assert.deepEqual(yToPosition(0, heights), { index: 0, frac: 0 });
    assert.deepEqual(yToPosition(1e9, heights), { index: heights.length - 1, frac: 1 });
    assert.deepEqual(yToPosition(5, []), { index: 0, frac: 0 });
  });

  test('positionToY clamps index and frac', () => {
    const heights = cellHeights(CELLS, CFG, LINE_H);
    assert.equal(positionToY(-3, 0.5, heights), positionToY(0, 0.5, heights));
    assert.equal(positionToY(99, 0, heights), positionToY(heights.length - 1, 0, heights));
    assert.equal(positionToY(1, 7, heights), positionToY(1, 1, heights));
    assert.equal(positionToY(1, -7, heights), positionToY(1, 0, heights));
    assert.equal(positionToY(2.9, 0, heights), positionToY(2, 0, heights));
    assert.equal(positionToY(0, 0, []), LAYOUT.top);
  });

  test('a point in the gap between cards belongs to the next card at frac 0', () => {
    const heights = [10, 10];
    const gapY = LAYOUT.top + 10 + LAYOUT.gap / 2;
    assert.deepEqual(yToPosition(gapY, heights), { index: 1, frac: 0 });
  });

  test('yToPosition is monotonic', () => {
    const heights = cellHeights(CELLS, CFG, LINE_H);
    const { total } = cellTops(heights);
    let prev = -1;
    for (let y = -10; y <= total + 10; y += 0.5) {
      const p = yToPosition(y, heights);
      const v = p.index + p.frac;
      assert.ok(v >= prev, `non-monotonic at y=${y}`);
      prev = v;
    }
  });
});
