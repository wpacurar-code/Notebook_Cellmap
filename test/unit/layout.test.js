'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { LAYOUT, LINE_H, cellHeight, createLayout, dragTarget } = require('../../media/layout.js');

const CFG = { showOutputs: true, maxOutputLines: 40 };
const mk = (n, outLines) => ({
  lines: Array.from({ length: n }, () => ({ indent: 0, len: 1, tokens: [] })),
  outputs: outLines === undefined ? null : { lines: outLines, hasError: false, hasImage: false, hasStream: false },
});
const CELLS = [mk(3), mk(10, 5), mk(0), mk(1, 100), mk(40)];

describe('layout', () => {
  test('cellHeight formula', () => {
    const base = LAYOUT.headerH + LAYOUT.padTop + LAYOUT.padBottom;
    assert.equal(cellHeight(mk(3), CFG), base + 3 * LINE_H);
    assert.equal(cellHeight(mk(0), CFG), base + 1 * LINE_H, 'empty cell draws as one line');
    assert.equal(cellHeight(mk(10, 5), CFG), base + 10 * LINE_H + LAYOUT.outGap + 5 * LINE_H + 2 * LAYOUT.outPad);
    assert.equal(cellHeight(mk(1, 100), { showOutputs: true, maxOutputLines: 7 }),
      base + LINE_H + LAYOUT.outGap + 7 * LINE_H + 2 * LAYOUT.outPad, 'outputs capped at maxOutputLines');
  });

  test('showOutputs=false drops the output block', () => {
    const off = { ...CFG, showOutputs: false };
    for (const c of CELLS) {
      assert.equal(cellHeight(c, off), cellHeight({ ...c, outputs: null }, CFG));
    }
  });

  test('tops and total', () => {
    const { heights, tops, total } = createLayout(CELLS, CFG);
    assert.equal(tops[0], LAYOUT.top);
    for (let i = 1; i < tops.length; i++) {
      assert.equal(tops[i], tops[i - 1] + heights[i - 1] + LAYOUT.gap);
    }
    assert.equal(total, tops[tops.length - 1] + heights[heights.length - 1] + LAYOUT.top);
    assert.equal(createLayout([], CFG).total, 2 * LAYOUT.top);
  });

  const { heights, tops, total, positionToY, yToPosition } = createLayout(CELLS, CFG);
  const empty = createLayout([], CFG);

  test('yToPosition(positionToY(i, f)) round-trips', () => {
    for (let i = 0; i < heights.length; i++) {
      for (const f of [0, 0.1, 0.25, 0.5, 0.75, 0.99]) {
        const y = positionToY(i, f);
        const p = yToPosition(y);
        assert.equal(p.index, i, `index for (${i}, ${f})`);
        assert.ok(Math.abs(p.frac - f) < 1e-9, `frac for (${i}, ${f}): ${p.frac}`);
      }
    }
    // frac 1 of the last cell is its bottom edge
    const last = heights.length - 1;
    assert.deepEqual(yToPosition(positionToY(last, 1)), { index: last, frac: 1 });
  });

  test('frac is a fraction of the source lines, not of the card', () => {
    // cell 1: 10 source lines + 5 output lines
    const srcTop = tops[1] + LAYOUT.headerH + LAYOUT.padTop;
    assert.equal(positionToY(1, 0.5), srcTop + 5 * LINE_H);
    assert.equal(positionToY(1, 0.3), srcTop + 3 * LINE_H);
    assert.deepEqual(yToPosition(srcTop + 2 * LINE_H), { index: 1, frac: 0.2 });
    // header -> 0, outputs and bottom padding -> 1
    assert.deepEqual(yToPosition(tops[1] + 2), { index: 1, frac: 0 });
    assert.deepEqual(yToPosition(srcTop + 10 * LINE_H + LAYOUT.outGap + 4), { index: 1, frac: 1 });
    assert.deepEqual(yToPosition(tops[1] + heights[1] - 0.5), { index: 1, frac: 1 });
    // an empty cell still has one line of source region
    assert.equal(positionToY(2, 0.5), tops[2] + LAYOUT.headerH + LAYOUT.padTop + 0.5 * LINE_H);
  });

  test('positionToY: frac 0 / 1 are the card edges (outputs included)', () => {
    heights.forEach((h, i) => {
      assert.equal(positionToY(i, 0), tops[i]);
      assert.equal(positionToY(i, 1), tops[i] + h);
    });
  });

  test('y beyond the ends clamps', () => {
    assert.deepEqual(yToPosition(-1000), { index: 0, frac: 0 });
    assert.deepEqual(yToPosition(0), { index: 0, frac: 0 });
    assert.deepEqual(yToPosition(1e9), { index: heights.length - 1, frac: 1 });
    assert.deepEqual(empty.yToPosition(5), { index: 0, frac: 0 });
  });

  test('positionToY clamps index and frac', () => {
    const at = positionToY;
    assert.equal(at(-3, 0.5), at(0, 0.5));
    assert.equal(at(99, 0), at(heights.length - 1, 0));
    assert.equal(at(1, 7), at(1, 1));
    assert.equal(at(1, -7), at(1, 0));
    assert.equal(at(1, NaN), at(1, 0));
    assert.equal(at(2.9, 0), at(2, 0));
    assert.equal(empty.positionToY(0, 0), LAYOUT.top);
  });

  test('a point in the gap between cards belongs to the next card at frac 0', () => {
    const gapY = tops[1] - LAYOUT.gap / 2;
    assert.deepEqual(yToPosition(gapY), { index: 1, frac: 0 });
  });

  test('yToPosition is monotonic', () => {
    let prev = -1;
    for (let y = -10; y <= total + 10; y += 0.5) {
      const p = yToPosition(y);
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
    const { heights, total, yToPosition } = createLayout(CELLS, CFG);
    const bottom = total - LAYOUT.top;
    const h = heights[heights.length - 1] + 40; // slider taller than the last card
    const end = dragTarget(bottom - h, 0, bottom - h, h);
    assert.equal(end, bottom);
    assert.deepEqual(yToPosition(end), { index: heights.length - 1, frac: 1 });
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
