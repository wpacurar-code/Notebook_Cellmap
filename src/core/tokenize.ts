/**
 * Cheap, regex-free-ish line classifier for the minimap. Pure: no vscode import.
 *
 * The goal is not correct highlighting, only a plausible colour distribution so
 * the minimap "looks like" the code. Every line becomes a list of token runs in
 * column space (tabs = 4 columns, capped at MAX_COLS). Whitespace produces no runs.
 */
import { MAX_COLS, type MLine, type MToken, type TokCls } from './protocol';

export interface TokenizeState {
  /** Inside a python/julia triple-quoted string with this delimiter. */
  triple?: string;
  /** Inside a C-style block comment. */
  block?: boolean;
  /** Markdown: inside a ``` / ~~~ fence. */
  fence?: boolean;
}

type CommentStyle = 'hash' | 'slash' | 'sql' | 'none';

const HASH_LANGS = new Set([
  'python', 'r', 'julia', 'shellscript', 'bash', 'sh', 'zsh', 'powershell', 'ruby', 'perl', 'yaml', 'toml',
  'makefile', 'dockerfile', 'coffeescript', 'elixir', 'nim', 'raku', 'ini', 'properties', 'jupyter',
]);
const SLASH_LANGS = new Set([
  'javascript', 'typescript', 'javascriptreact', 'typescriptreact', 'c', 'cpp', 'csharp', 'java', 'go', 'rust',
  'kotlin', 'scala', 'swift', 'dart', 'php', 'fsharp', 'jsonc', 'json', 'groovy', 'objective-c', 'kusto', 'sas',
]);
const SQL_LANGS = new Set(['sql', 'mysql', 'pgsql', 'postgres', 'plsql', 'tsql', 'sparksql', 'lua', 'haskell']);

const PY_KW = [
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
  'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal',
  'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield', 'match', 'case', 'self', 'print',
];
const JS_KW = [
  'var', 'let', 'const', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break',
  'continue', 'new', 'this', 'class', 'extends', 'import', 'export', 'from', 'default', 'async', 'await', 'try',
  'catch', 'finally', 'throw', 'typeof', 'instanceof', 'null', 'undefined', 'true', 'false', 'interface', 'type',
  'enum', 'public', 'private', 'protected', 'static', 'void', 'int', 'float', 'double', 'char', 'bool', 'struct',
  'fn', 'pub', 'impl', 'use', 'mut', 'package', 'func', 'yield', 'of', 'in',
];
const R_KW = ['function', 'if', 'else', 'repeat', 'while', 'for', 'in', 'next', 'break', 'TRUE', 'FALSE', 'NULL', 'NA', 'Inf', 'NaN', 'library', 'require'];
const JULIA_KW = ['function', 'end', 'module', 'using', 'begin', 'struct', 'mutable', 'macro', 'quote', 'let', 'local', 'const', 'nothing', 'true', 'false'];
const SQL_KW = [
  'select', 'from', 'where', 'and', 'or', 'not', 'join', 'left', 'right', 'inner', 'outer', 'full', 'on', 'group',
  'by', 'order', 'having', 'limit', 'offset', 'as', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create',
  'table', 'view', 'drop', 'alter', 'with', 'union', 'all', 'distinct', 'case', 'when', 'then', 'else', 'end',
  'is', 'null', 'in', 'like', 'between', 'asc', 'desc', 'count', 'sum', 'avg', 'min', 'max', 'over', 'partition',
];

const KW_PY = new Set(PY_KW);
const KW_JS = new Set(JS_KW);
const KW_R = new Set([...R_KW, ...PY_KW.filter((k) => k !== 'print')]);
const KW_JULIA = new Set([...JULIA_KW, ...PY_KW.filter((k) => k !== 'def' && k !== 'self')]);
const KW_SQL = new Set(SQL_KW);
const KW_ANY = new Set([...PY_KW, ...JS_KW]);

/** Scan budget per line: beyond this we only track multi-line state. */
const SCAN_LIMIT = MAX_COLS * 2;

function commentStyle(lang: string): CommentStyle {
  if (HASH_LANGS.has(lang)) { return 'hash'; }
  if (SLASH_LANGS.has(lang)) { return 'slash'; }
  if (SQL_LANGS.has(lang)) { return 'sql'; }
  return lang === 'plaintext' ? 'none' : 'hash';
}

function keywordsFor(lang: string): Set<string> {
  switch (lang) {
    case 'python': return KW_PY;
    case 'r': return KW_R;
    case 'julia': return KW_JULIA;
    default:
      if (SQL_LANGS.has(lang)) { return KW_SQL; }
      if (SLASH_LANGS.has(lang)) { return KW_JS; }
      return KW_ANY;
  }
}

/** Expands tabs (4 cols each) and returns the expanded text, truncated to `limit` characters. */
function expandTabs(text: string, limit: number): string {
  if (text.indexOf('\t') < 0) {
    return text.length > limit ? text.slice(0, limit) : text;
  }
  let out = '';
  for (let i = 0; i < text.length && out.length < limit; i++) {
    out += text[i] === '\t' ? '    ' : text[i];
  }
  return out.length > limit ? out.slice(0, limit) : out;
}

/**
 * True when `delim` occurs in the part of the tab-expanded line that the scan budget cut off,
 * i.e. at or beyond `s.length` (`s` is the scanned prefix: expandTabs(raw, SCAN_LIMIT)).
 * Searches the expanded line, so indexes stay in the same (column) space as `s`; an occurrence
 * straddling the cut also counts (but none starting before `from`).
 */
function closesBeyondScan(raw: string, s: string, delim: string, from = 0): boolean {
  if (raw.length <= s.length && raw.indexOf('\t') < 0) {
    return false; // nothing was cut off
  }
  const full = expandTabs(raw, Number.POSITIVE_INFINITY);
  return full.length > s.length && full.indexOf(delim, Math.max(from, s.length - delim.length + 1)) >= 0;
}

function isSpace(c: string): boolean { return c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v'; }
function isIdentStart(c: string): boolean {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$' || c > '\u007f';
}
function isIdent(c: string): boolean { return isIdentStart(c) || (c >= '0' && c <= '9'); }
function isDigit(c: string): boolean { return c >= '0' && c <= '9'; }

/** Token collector that clips to MAX_COLS, merges adjacent runs of the same class and splits on whitespace. */
class Runs {
  readonly tokens: MToken[] = [];
  constructor(private readonly s: string) {}

  /** Adds [start,end) as `cls`, skipping whitespace inside the span. */
  add(start: number, end: number, cls: TokCls): void {
    end = Math.min(end, MAX_COLS);
    let i = start;
    while (i < end) {
      while (i < end && isSpace(this.s[i])) { i++; }
      if (i >= end) { break; }
      let j = i;
      while (j < end && !isSpace(this.s[j])) { j++; }
      this.push(i, j, cls);
      i = j;
    }
  }

  private push(start: number, end: number, cls: TokCls): void {
    const last = this.tokens[this.tokens.length - 1];
    if (last && last.cls === cls && last.end === start) {
      last.end = end;
    } else {
      this.tokens.push({ start, end, cls });
    }
  }
}

function measure(s: string): { indent: number; len: number } {
  let indent = 0;
  while (indent < s.length && isSpace(s[indent])) { indent++; }
  let len = s.length;
  while (len > indent && isSpace(s[len - 1])) { len--; }
  return { indent: Math.min(indent, MAX_COLS), len: Math.min(len, MAX_COLS) };
}

function tokenizeCode(raw: string, languageId: string, state: TokenizeState): { line: MLine; state: TokenizeState } {
  const lang = (languageId || '').toLowerCase();
  const style = commentStyle(lang);
  const kws = keywordsFor(lang);
  const sqlCase = kws === KW_SQL;
  const pyLike = lang === 'python' || lang === 'julia' || style === 'hash';
  const s = expandTabs(raw, SCAN_LIMIT);
  const runs = new Runs(s);
  const n = s.length;
  const next: TokenizeState = {};
  let i = 0;

  // Continue a multi-line construct from the previous line.
  if (state.triple) {
    const close = s.indexOf(state.triple);
    if (close < 0) {
      runs.add(0, n, 'str');
      // The scan may have been truncated: check the rest of the line for the delimiter.
      next.triple = closesBeyondScan(raw, s, state.triple) ? undefined : state.triple;
      return { line: { ...measure(s), tokens: runs.tokens }, state: next };
    }
    runs.add(0, close + 3, 'str');
    i = close + 3;
  } else if (state.block) {
    const close = s.indexOf('*/');
    if (close < 0) {
      runs.add(0, n, 'com');
      next.block = true;
      return { line: { ...measure(s), tokens: runs.tokens }, state: next };
    }
    runs.add(0, close + 2, 'com');
    i = close + 2;
  }

  // Scan the whole budget (n <= SCAN_LIMIT): runs past MAX_COLS are clipped by Runs.add, but a
  // string / block comment opened beyond the visible columns must still carry over to the next line.
  while (i < n) {
    const c = s[i];
    if (isSpace(c)) { i++; continue; }
    const c2 = s[i + 1];

    // Comments
    if ((style === 'hash' && c === '#') || (style === 'slash' && c === '/' && c2 === '/') ||
        (style === 'sql' && c === '-' && c2 === '-')) {
      runs.add(i, n, 'com');
      i = n;
      break;
    }
    if ((style === 'slash' || style === 'sql') && c === '/' && c2 === '*') {
      const close = s.indexOf('*/', i + 2);
      if (close < 0) {
        runs.add(i, n, 'com');
        next.block = true;
        i = n;
        break;
      }
      runs.add(i, close + 2, 'com');
      i = close + 2;
      continue;
    }

    // Identifiers, keywords, calls, prefixed strings
    if (isIdentStart(c)) {
      let j = i + 1;
      while (j < n && isIdent(s[j])) { j++; }
      const word = s.slice(i, j);
      const q = s[j];
      if ((q === '"' || q === "'") && j - i <= 2 && /^[rRbBuUfF]{1,2}$/.test(word) && pyLike) {
        i = scanString(s, raw, i, j, runs, next, pyLike);
        continue;
      }
      let k = j;
      while (k < n && s[k] === ' ') { k++; }
      let cls: TokCls;
      if (kws.has(sqlCase ? word.toLowerCase() : word)) {
        cls = 'kw';
      } else if (s[k] === '(') {
        cls = 'fn';
      } else {
        cls = 'txt';
      }
      runs.add(i, j, cls);
      i = j;
      continue;
    }

    // Numbers
    if (isDigit(c) || (c === '.' && c2 !== undefined && isDigit(c2))) {
      let j = i + 1;
      while (j < n && (isIdent(s[j]) || s[j] === '.')) { j++; }
      runs.add(i, j, 'num');
      i = j;
      continue;
    }

    // Strings
    if (c === '"' || c === "'" || c === '`') {
      i = scanString(s, raw, i, i, runs, next, pyLike);
      continue;
    }

    // Decorators / annotations
    if (c === '@' && c2 !== undefined && isIdentStart(c2)) {
      let j = i + 1;
      while (j < n && (isIdent(s[j]) || s[j] === '.')) { j++; }
      runs.add(i, j, 'fn');
      i = j;
      continue;
    }

    // Operators / punctuation
    let j = i + 1;
    while (j < n && !isSpace(s[j]) && !isIdent(s[j]) && !'"\'`#@'.includes(s[j]) &&
           !(s[j] === '/' && (s[j + 1] === '/' || s[j + 1] === '*')) &&
           !(style === 'sql' && s[j] === '-' && s[j + 1] === '-')) {
      j++;
    }
    runs.add(i, j, 'op');
    i = j;
  }

  return { line: { ...measure(s), tokens: runs.tokens }, state: next };
}

/**
 * Scans a string literal whose prefix starts at `start` and whose quote is at `q`.
 * Returns the index after the literal (or n when it runs to the end of the line).
 */
function scanString(s: string, raw: string, start: number, q: number, runs: Runs, next: TokenizeState, pyLike: boolean): number {
  const n = s.length;
  const quote = s[q];
  if (pyLike && quote !== '`' && s[q + 1] === quote && s[q + 2] === quote) {
    const delim = quote + quote + quote;
    const close = s.indexOf(delim, q + 3);
    if (close < 0) {
      runs.add(start, n, 'str');
      if (!closesBeyondScan(raw, s, delim, q + 3)) { next.triple = delim; }
      return n;
    }
    runs.add(start, close + 3, 'str');
    return close + 3;
  }
  let j = q + 1;
  while (j < n && s[j] !== quote) {
    j += s[j] === '\\' ? 2 : 1;
  }
  const end = Math.min(j + 1, n);
  runs.add(start, end, 'str');
  return end;
}

function tokenizeMarkup(raw: string, state: TokenizeState): { line: MLine; state: TokenizeState } {
  const s = expandTabs(raw, MAX_COLS);
  const runs = new Runs(s);
  const m = measure(s);
  const body = s.slice(m.indent);
  const fenceMark = /^(```|~~~)/.test(body);

  if (state.fence) {
    runs.add(0, s.length, 'codefence');
    return { line: { ...m, tokens: runs.tokens }, state: fenceMark ? {} : { fence: true } };
  }
  if (fenceMark) {
    runs.add(0, s.length, 'codefence');
    return { line: { ...m, tokens: runs.tokens }, state: { fence: true } };
  }

  const heading = /^(#{1,6})\s/.exec(body);
  if (heading) {
    const level = heading[1].length;
    const cls: TokCls = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3';
    runs.add(m.indent + level + 1, s.length, cls);
    return { line: { ...m, tokens: runs.tokens }, state: {} };
  }
  const list = /^([-*+]|\d{1,3}[.)])\s/.exec(body);
  if (list) {
    const markEnd = m.indent + list[1].length;
    runs.add(m.indent, markEnd, 'list');
    runs.add(markEnd, s.length, 'txt');
    return { line: { ...m, tokens: runs.tokens }, state: {} };
  }
  if (body.startsWith('>')) {
    runs.add(m.indent + 1, s.length, 'quote');
    return { line: { ...m, tokens: runs.tokens }, state: {} };
  }
  runs.add(0, s.length, 'txt');
  return { line: { ...m, tokens: runs.tokens }, state: {} };
}

/**
 * Classifies one source line. Thread the returned `state` into the next call to
 * handle multi-line strings, block comments and markdown code fences.
 */
export function tokenizeLine(
  text: string,
  kind: 'code' | 'markup',
  languageId: string,
  state: TokenizeState = {},
): { line: MLine; state: TokenizeState } {
  return kind === 'markup' ? tokenizeMarkup(text, state) : tokenizeCode(text, languageId, state);
}
