'use strict';
// Unit tests for the pure numbering logic. Run `npm run compile` first (reads out/).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  computeNumbers,
  countNumbered,
  formatLabel,
  computeLabels,
  DEFAULT_NUMBERING,
} = require('../../out/src/core/numbering.js');

// Same layout as test/fixtures/sample.ipynb: m c m c c c m c c
const KINDS = ['markup', 'code', 'markup', 'code', 'code', 'code', 'markup', 'code', 'code'];

describe('computeNumbers', () => {
  test('startAt 1 numbers every cell 1..n', () => {
    assert.deepEqual(computeNumbers(KINDS, { startAt: 1, countMarkdown: true, format: '{n}' }), [
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ]);
  });

  test('startAt 0 numbers every cell 0..n-1', () => {
    assert.deepEqual(computeNumbers(KINDS, { startAt: 0, countMarkdown: true, format: '{n}' }), [
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  test('countMarkdown false: markup gets null, code numbered consecutively', () => {
    assert.deepEqual(computeNumbers(KINDS, { startAt: 1, countMarkdown: false, format: '{n}' }), [
      null, 1, null, 2, 3, 4, null, 5, 6,
    ]);
  });

  test('countMarkdown false + startAt 0', () => {
    assert.deepEqual(computeNumbers(KINDS, { startAt: 0, countMarkdown: false, format: '{n}' }), [
      null, 0, null, 1, 2, 3, null, 4, 5,
    ]);
  });

  test('all-markdown notebook with countMarkdown false gives all null', () => {
    assert.deepEqual(
      computeNumbers(['markup', 'markup'], { startAt: 1, countMarkdown: false, format: '{n}' }),
      [null, null],
    );
  });

  test('empty notebook', () => {
    assert.deepEqual(computeNumbers([], DEFAULT_NUMBERING), []);
  });

  test('DEFAULT_NUMBERING is 1-based, counts markdown, {n}', () => {
    assert.deepEqual(DEFAULT_NUMBERING, { startAt: 1, countMarkdown: true, format: '{n}' });
  });
});

describe('countNumbered', () => {
  test('counts all cells when countMarkdown is true', () => {
    assert.equal(countNumbered(KINDS, { startAt: 1, countMarkdown: true, format: '{n}' }), 9);
  });

  test('counts only code cells when countMarkdown is false', () => {
    assert.equal(countNumbered(KINDS, { startAt: 1, countMarkdown: false, format: '{n}' }), 6);
  });

  test('independent of startAt', () => {
    assert.equal(countNumbered(KINDS, { startAt: 0, countMarkdown: true, format: '{n}' }), 9);
  });

  test('empty notebook', () => {
    assert.equal(countNumbered([], DEFAULT_NUMBERING), 0);
    assert.equal(countNumbered([], { startAt: 1, countMarkdown: false, format: '{n}' }), 0);
  });
});

describe('formatLabel', () => {
  test('{n}', () => {
    assert.equal(formatLabel(3, 9, '{n}'), '3');
  });

  test('{n}/{total}', () => {
    assert.equal(formatLabel(3, 9, '{n}/{total}'), '3/9');
  });

  test('Cell {n}', () => {
    assert.equal(formatLabel(7, 9, 'Cell {n}'), 'Cell 7');
  });

  test('format without {n} falls back to {n}', () => {
    assert.equal(formatLabel(4, 9, 'Cell'), '4');
    assert.equal(formatLabel(4, 9, '{total}'), '4');
  });

  test('empty format falls back to {n}', () => {
    assert.equal(formatLabel(4, 9, ''), '4');
  });

  test('repeated placeholders are all replaced', () => {
    assert.equal(formatLabel(2, 5, '{n}-{n} ({total}/{total})'), '2-2 (5/5)');
  });

  test('zero is rendered', () => {
    assert.equal(formatLabel(0, 9, '#{n}'), '#0');
  });
});

describe('computeLabels', () => {
  test('defaults', () => {
    assert.deepEqual(computeLabels(KINDS, DEFAULT_NUMBERING), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  });

  test('countMarkdown false with {n}/{total} uses code-cell total', () => {
    assert.deepEqual(computeLabels(KINDS, { startAt: 1, countMarkdown: false, format: '{n}/{total}' }), [
      null, '1/6', null, '2/6', '3/6', '4/6', null, '5/6', '6/6',
    ]);
  });

  test('startAt 0 with Cell {n}', () => {
    assert.deepEqual(computeLabels(['code', 'markup'], { startAt: 0, countMarkdown: true, format: 'Cell {n}' }), [
      'Cell 0',
      'Cell 1',
    ]);
  });

  test('empty notebook', () => {
    assert.deepEqual(computeLabels([], DEFAULT_NUMBERING), []);
  });
});
