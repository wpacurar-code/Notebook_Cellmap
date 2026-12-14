'use strict';
// Unit tests for the minimap line tokenizer. Run `npm run compile` first (reads out/).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { tokenizeLine } = require('../../out/src/core/tokenize.js');
const { MAX_COLS } = require('../../out/src/core/protocol.js');

/** Tokenizes a single line from a fresh state. */
function tok(text, lang = 'python', kind = 'code', state = {}) {
  return tokenizeLine(text, kind, lang, state);
}

/** [text, cls] pairs for every run of a line (text sliced from the tab-expanded line). */
function runs(text, lang = 'python', kind = 'code', state = {}) {
  const expanded = text.replace(/\t/g, '    ');
  return tok(text, lang, kind, state).line.tokens.map((t) => [expanded.slice(t.start, t.end), t.cls]);
}

/** Tokenizes several lines, threading state. Returns per-line results. */
function multi(lines, lang = 'python', kind = 'code') {
  let state = {};
  return lines.map((l) => {
    const r = tokenizeLine(l, kind, lang, state);
    state = r.state;
    return r;
  });
}

function classesOf(r) {
  return [...new Set(r.line.tokens.map((t) => t.cls))];
}

/** Class sequence with consecutive duplicates collapsed (runs are split on whitespace). */
function clsSeq(r) {
  return r.line.tokens.map((t) => t.cls).filter((c, i, a) => i === 0 || a[i - 1] !== c);
}

describe('python', () => {
  test('keywords, function calls and plain identifiers', () => {
    assert.deepEqual(runs('def foo(x):'), [
      ['def', 'kw'],
      ['foo', 'fn'],
      ['(', 'op'],
      ['x', 'txt'],
      ['):', 'op'],
    ]);
  });

  test('call with a space before the paren is still a function', () => {
    assert.deepEqual(runs('print_it (1)'), [
      ['print_it', 'fn'],
      ['(', 'op'],
      ['1', 'num'],
      [')', 'op'],
    ]);
  });

  test('import line', () => {
    assert.deepEqual(runs('import numpy as np'), [
      ['import', 'kw'],
      ['numpy', 'txt'],
      ['as', 'kw'],
      ['np', 'txt'],
    ]);
  });

  test('strings, including escapes and prefixes', () => {
    assert.deepEqual(runs('s = "a # not comment"'), [
      ['s', 'txt'],
      ['=', 'op'],
      ['"a', 'str'],
      ['#', 'str'],
      ['not', 'str'],
      ['comment"', 'str'],
    ]);
    assert.deepEqual(runs(`x = f'{y}\\'z'`), [
      ['x', 'txt'],
      ['=', 'op'],
      [`f'{y}\\'z'`, 'str'],
    ]);
    assert.deepEqual(runs("rb'raw'"), [["rb'raw'", 'str']]);
  });

  test('unterminated single-line string runs to end of line, no state carried', () => {
    const r = tok('x = "abc');
    assert.deepEqual(r.line.tokens.at(-1), { start: 4, end: 8, cls: 'str' });
    assert.equal(r.state.triple, undefined);
  });

  test('comments', () => {
    assert.deepEqual(runs('x = 1  # set x'), [
      ['x', 'txt'],
      ['=', 'op'],
      ['1', 'num'],
      ['#', 'com'],
      ['set', 'com'],
      ['x', 'com'],
    ]);
    assert.deepEqual(classesOf(tok('# only a comment')), ['com']);
  });

  test('numbers: ints, floats, hex, exponents, leading dot', () => {
    for (const n of ['0', '42', '3.14', '0xFF', '1e10', '1_000', '.5']) {
      assert.deepEqual(runs(n), [[n, 'num']], n);
    }
  });

  test('decorator', () => {
    assert.deepEqual(runs('@functools.lru_cache'), [['@functools.lru_cache', 'fn']]);
  });

  test('triple-quoted string across lines via state', () => {
    const r = multi(['def f():', '    """Doc', '    still doc # not a comment', '    end"""', '    return 1']);
    assert.equal(r[0].state.triple, undefined);
    assert.equal(r[1].state.triple, '"""');
    assert.deepEqual(classesOf(r[1]).at(-1), 'str');
    assert.equal(r[2].state.triple, '"""');
    assert.deepEqual(classesOf(r[2]), ['str']);
    assert.equal(r[3].state.triple, undefined);
    assert.deepEqual(classesOf(r[3]), ['str']);
    assert.deepEqual(runs('    return 1'), [['return', 'kw'], ['1', 'num']]);
    assert.deepEqual(r[4].line.tokens.map((t) => t.cls), ['kw', 'num']);
  });

  test("triple single quotes and code after the closing delimiter", () => {
    const r = multi(["x = '''start", "end''' + y"]);
    assert.equal(r[0].state.triple, "'''");
    const t = r[1].line.tokens;
    assert.equal(r[1].state.triple, undefined);
    assert.deepEqual(t[0], { start: 0, end: 6, cls: 'str' });
    assert.deepEqual(t.slice(1).map((x) => x.cls), ['op', 'txt']);
  });

  test('triple-quoted string opened and closed on one line carries no state', () => {
    const r = tok('x = """one line"""');
    assert.equal(r.state.triple, undefined);
    assert.equal(r.line.tokens.at(-1).cls, 'str');
  });
});

describe('javascript / c-style', () => {
  test('// comments and keywords', () => {
    assert.deepEqual(runs('const a = foo(1); // hi', 'javascript'), [
      ['const', 'kw'],
      ['a', 'txt'],
      ['=', 'op'],
      ['foo', 'fn'],
      ['(', 'op'],
      ['1', 'num'],
      [');', 'op'],
      ['//', 'com'],
      ['hi', 'com'],
    ]);
  });

  test('# is not a comment in js', () => {
    assert.ok(!classesOf(tok('a # b', 'javascript')).includes('com'));
  });

  test('/* */ block comments across lines', () => {
    const r = multi(['let x = 1; /* start', ' * middle "not a string"', ' end */ let y = 2;', 'y'], 'typescript');
    assert.equal(r[0].state.block, true);
    assert.equal(r[0].line.tokens.at(-1).cls, 'com');
    assert.equal(r[1].state.block, true);
    assert.deepEqual(classesOf(r[1]), ['com']);
    assert.equal(r[2].state.block, undefined);
    assert.deepEqual(clsSeq(r[2]), ['com', 'kw', 'txt', 'op', 'num', 'op']);
    assert.deepEqual(r[3].state, {});
  });

  test('inline /* */ comment does not carry state', () => {
    const r = tok('a /* b */ c', 'javascript');
    assert.deepEqual(clsSeq(r), ['txt', 'com', 'txt']);
    assert.equal(r.state.block, undefined);
  });

  test('template strings', () => {
    assert.deepEqual(runs('x = `a b`', 'javascript'), [['x', 'txt'], ['=', 'op'], ['`a', 'str'], ['b`', 'str']]);
  });

  test('operator run stops before a // comment', () => {
    assert.deepEqual(runs('a=b;//c', 'javascript'), [['a', 'txt'], ['=', 'op'], ['b', 'txt'], [';', 'op'], ['//c', 'com']]);
  });
});

describe('sql', () => {
  test('-- comments and case-insensitive keywords', () => {
    assert.deepEqual(runs('SELECT a FROM t -- all rows', 'sql'), [
      ['SELECT', 'kw'],
      ['a', 'txt'],
      ['FROM', 'kw'],
      ['t', 'txt'],
      ['--', 'com'],
      ['all', 'com'],
      ['rows', 'com'],
    ]);
  });

  test('# is not a comment in sql', () => {
    assert.ok(!classesOf(tok('select #x', 'sql')).includes('com'));
  });

  test('-- directly after a number or operator is still a comment', () => {
    assert.deepEqual(runs('where a=1--note', 'sql').at(-1), ['--note', 'com']);
    assert.deepEqual(runs('where a=--note', 'sql'), [['where', 'kw'], ['a', 'txt'], ['=', 'op'], ['--note', 'com']]);
    // but `--` is an ordinary operator elsewhere
    assert.deepEqual(runs('i--;', 'javascript'), [['i', 'txt'], ['--;', 'op']]);
  });
});

describe('indent, length and column caps', () => {
  test('tabs count as 4 columns', () => {
    const r = tok('\tx = 1');
    assert.equal(r.line.indent, 4);
    assert.equal(r.line.tokens[0].start, 4);
    const r2 = tok('\t\treturn');
    assert.equal(r2.line.indent, 8);
    assert.equal(r2.line.len, 14);
  });

  test('indent and len for spaces, trailing whitespace ignored', () => {
    const r = tok('    foo()   ');
    assert.equal(r.line.indent, 4);
    assert.equal(r.line.len, 9);
  });

  test('columns capped at MAX_COLS', () => {
    const long = 'x = ' + 'a'.repeat(MAX_COLS * 3);
    const r = tok(long);
    assert.equal(r.line.len, MAX_COLS);
    for (const t of r.line.tokens) {
      assert.ok(t.end <= MAX_COLS, `token end ${t.end} > MAX_COLS`);
    }
    const deep = ' '.repeat(MAX_COLS + 10) + 'x';
    const r2 = tok(deep);
    assert.equal(r2.line.indent, MAX_COLS);
    assert.deepEqual(r2.line.tokens, []);
  });

  test('a triple string / block comment opened past MAX_COLS (within the scan budget) still tracks state', () => {
    const pad = ' '.repeat(MAX_COLS + 40);
    const r = multi(['x =' + pad + '"""', 'inside', '"""']);
    assert.equal(r[0].state.triple, '"""');
    assert.equal(r[1].line.tokens[0].cls, 'str');
    assert.deepEqual(r[2].state, {});
    assert.ok(r[0].line.tokens.every((t) => t.end <= MAX_COLS));
    const js = multi(['foo();' + pad + '/* open', 'comment', '*/ x'], 'javascript');
    assert.equal(js[0].state.block, true);
    assert.deepEqual(classesOf(js[1]), ['com']);
    assert.deepEqual(js[2].state, {});
  });

  test('a triple string closed beyond the scan budget is detected on tab-indented lines', () => {
    // SCAN_LIMIT is 2 * MAX_COLS columns; 120 tabs expand to 480 columns, but the raw line is short.
    const tabs = '\t'.repeat(120);
    // continuation line: the closing delimiter is past the budget
    assert.equal(tok(tabs + 'end"""', 'python', 'code', { triple: '"""' }).state.triple, undefined);
    assert.equal(tok(tabs + 'still open', 'python', 'code', { triple: '"""' }).state.triple, '"""');
    // opening line: opened inside the budget, closed past it
    assert.equal(tok('s = """' + tabs + '"""').state.triple, undefined);
    assert.equal(tok('s = """' + tabs + 'open').state.triple, '"""');
    // a long space-padded line (no tabs) still works
    const pad = ' '.repeat(2 * MAX_COLS + 50);
    assert.equal(tok('s = """' + pad + '"""').state.triple, undefined);
    assert.equal(tok(pad + 'x"""', 'python', 'code', { triple: '"""' }).state.triple, undefined);
    // a delimiter straddling the cut counts
    const cut = ' '.repeat(2 * MAX_COLS - 1);
    assert.equal(tok(cut + '"""', 'python', 'code', { triple: '"""' }).state.triple, undefined);
  });

  test('whitespace-only and empty lines produce no tokens', () => {
    for (const l of ['', '   ', '\t\t', ' \t ']) {
      for (const kind of ['code', 'markup']) {
        const r = tok(l, 'python', kind);
        assert.deepEqual(r.line.tokens, [], JSON.stringify([l, kind]));
        assert.equal(r.line.len, r.line.indent, 'len should equal indent for blank lines');
      }
    }
  });
});

describe('markdown', () => {
  test('headings h1/h2/h3 (h4+ is h3); the # marks are not drawn', () => {
    assert.deepEqual(runs('# Title', 'markdown', 'markup'), [['Title', 'h1']]);
    assert.deepEqual(runs('## Sub title', 'markdown', 'markup'), [['Sub', 'h2'], ['title', 'h2']]);
    assert.deepEqual(runs('### Third', 'markdown', 'markup'), [['Third', 'h3']]);
    assert.deepEqual(runs('#### Fourth', 'markdown', 'markup'), [['Fourth', 'h3']]);
    assert.deepEqual(runs('#nospace', 'markdown', 'markup'), [['#nospace', 'txt']]);
  });

  test('lists', () => {
    assert.deepEqual(runs('- item one', 'markdown', 'markup'), [['-', 'list'], ['item', 'txt'], ['one', 'txt']]);
    assert.deepEqual(runs('  * nested', 'markdown', 'markup'), [['*', 'list'], ['nested', 'txt']]);
    assert.deepEqual(runs('12. numbered', 'markdown', 'markup'), [['12.', 'list'], ['numbered', 'txt']]);
  });

  test('block quote', () => {
    assert.deepEqual(runs('> quoted text', 'markdown', 'markup'), [['quoted', 'quote'], ['text', 'quote']]);
  });

  test('plain text', () => {
    assert.deepEqual(runs('Just **some** text.', 'markdown', 'markup'), [['Just', 'txt'], ['**some**', 'txt'], ['text.', 'txt']]);
  });

  test('code fence state toggles; content inside is codefence', () => {
    const r = multi(['intro', '```python', '# not a heading', '- not a list', '```', '# heading again', '~~~', 'x', '~~~'], 'markdown', 'markup');
    assert.deepEqual(r.map((x) => !!x.state.fence), [false, true, true, true, false, false, true, true, false]);
    assert.deepEqual(r.map((x) => x.line.tokens[0]?.cls), ['txt', 'codefence', 'codefence', 'codefence', 'codefence', 'h1', 'codefence', 'codefence', 'codefence']);
  });

  test('blank line inside a fence keeps the fence open', () => {
    const r = multi(['```', '', 'code', '```'], 'markdown', 'markup');
    assert.deepEqual(r.map((x) => !!x.state.fence), [true, true, true, false]);
    assert.deepEqual(r[1].line.tokens, []);
  });
});

describe('properties over a varied sample', () => {
  const SAMPLE = [
    ['python', 'code', [
      'import os, sys  # comment',
      'def f(a, b=2, *args, **kw):',
      '    """Doc string',
      '    spanning lines """',
      '    return a+b*0x1F - .5e-3',
      '\tx = [i ** 2 for i in range(10) if i % 2]',
      '@decorator(arg="v")',
      "s = rb'\\x00' + f\"{a!r:>10}\" + u'\\u00e9'",
      'print("unterminated',
      'lambda: None or True and False',
      'α = "unicode ident"; café(1)',
      '    ' + 'veryLongIdentifier_'.repeat(20) + '()',
      '\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\t\tdeep()',
      "x = '''a''' + '''b",
      "c'''",
      '   ',
      '',
    ]],
    ['javascript', 'code', [
      'const re = /ab+c/; // regex-ish',
      'function g() { return `t ${x}`; } /* inline */ let z;',
      '/** jsdoc',
      ' * @param {string} a',
      ' */',
      'a=>b&&c||d??e',
      '"\\"escaped\\""',
    ]],
    ['sql', 'code', ['SELECT * FROM t WHERE a >= 1 -- c', '/* block', 'still */ ORDER BY 1']],
    ['r', 'code', ['x <- c(1, 2, NA)  # r comment', 'library(dplyr)']],
    ['plaintext', 'code', ['# not a comment here', 'just text']],
    ['markdown', 'markup', [
      '# H1', '## H2', '### H3', '- a', '1) b', '> q', '```', 'code', '```', 'Some *text* `code`', '\t- tabbed list', '',
    ]],
  ];

  test('tokens are sorted, non-empty, non-overlapping, within [0, MAX_COLS] and not on whitespace', () => {
    let checked = 0;
    for (const [lang, kind, lines] of SAMPLE) {
      let state = {};
      for (const text of lines) {
        const r = tokenizeLine(text, kind, lang, state);
        state = r.state;
        const expanded = text.replace(/\t/g, '    ');
        const where = `${lang}: ${JSON.stringify(text)}`;
        let prevEnd = 0;
        for (const t of r.line.tokens) {
          assert.ok(Number.isInteger(t.start) && Number.isInteger(t.end), where);
          assert.ok(t.start < t.end, `empty token in ${where}`);
          assert.ok(t.start >= prevEnd, `overlap/unsorted at ${t.start} in ${where}`);
          assert.ok(t.end <= MAX_COLS, `token beyond MAX_COLS in ${where}`);
          assert.ok(!/\s/.test(expanded[t.start]), `token starts on whitespace in ${where}`);
          assert.ok(!/\s/.test(expanded.slice(t.start, t.end)), `token spans whitespace in ${where}`);
          prevEnd = t.end;
        }
        assert.ok(r.line.indent >= 0 && r.line.indent <= MAX_COLS, where);
        assert.ok(r.line.len >= r.line.indent && r.line.len <= MAX_COLS, where);
        if (r.line.tokens.length) {
          assert.ok(r.line.tokens[0].start >= r.line.indent, `first token before indent in ${where}`);
          assert.ok(r.line.tokens.at(-1).end <= r.line.len, `last token past len in ${where}`);
        }
        checked++;
      }
    }
    assert.ok(checked > 40);
  });

  test('adjacent runs of the same class are merged', () => {
    for (const [lang, kind, lines] of SAMPLE) {
      let state = {};
      for (const text of lines) {
        const r = tokenizeLine(text, kind, lang, state);
        state = r.state;
        const t = r.line.tokens;
        for (let i = 1; i < t.length; i++) {
          assert.ok(!(t[i - 1].cls === t[i].cls && t[i - 1].end === t[i].start), `unmerged runs in ${JSON.stringify(text)}`);
        }
      }
    }
  });

  test('random printable lines never throw and keep the invariants', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const alphabet = 'ab_ 019.,()[]{}#/*-+="\'`\\@<>!\t';
    for (const lang of ['python', 'javascript', 'sql', 'markdown']) {
      const kind = lang === 'markdown' ? 'markup' : 'code';
      let state = {};
      for (let n = 0; n < 400; n++) {
        let s = '';
        const len = Math.floor(rnd() * 60);
        for (let i = 0; i < len; i++) { s += alphabet[Math.floor(rnd() * alphabet.length)]; }
        const r = tokenizeLine(s, kind, lang, state);
        state = r.state;
        let prev = 0;
        for (const t of r.line.tokens) {
          assert.ok(t.start >= prev && t.start < t.end && t.end <= MAX_COLS, `${lang}: ${JSON.stringify(s)}`);
          prev = t.end;
        }
      }
    }
  });
});
