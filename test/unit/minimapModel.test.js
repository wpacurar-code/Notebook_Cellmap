'use strict';
// Unit tests for the minimap model. Run `npm run compile` first (reads out/).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildLines,
  summarizeOutputs,
  IMAGE_LINES,
  ERROR_MIME,
  STDOUT_MIME,
  STDERR_MIME,
} = require('../../out/src/core/minimapModel.js');
const { MAX_LINES, MAX_OUTPUT_LINES } = require('../../out/src/core/protocol.js');

describe('buildLines', () => {
  test('caps lines at MAX_LINES while lineCount stays true', () => {
    const text = Array.from({ length: MAX_LINES + 123 }, (_, i) => `x${i} = ${i}`).join('\n');
    const cell = buildLines(text, 'code', 'python');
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
    assert.equal(buildLines('\n   \n   import os  \nimport sys', 'code', 'python').preview, 'import os');
    assert.equal(buildLines('', 'code', 'python').preview, '');
    assert.equal(buildLines('\n# Title\n\nbody', 'markup', 'markdown').preview, '# Title');
  });

  test('long preview is truncated with an ellipsis', () => {
    const p = buildLines('y = ' + 'a'.repeat(500), 'code', 'python').preview;
    assert.ok(p.length <= 120, `preview length ${p.length}`);
    assert.ok(p.endsWith('…'));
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
