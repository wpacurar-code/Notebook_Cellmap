// Minimap model. No vscode import, so it can be unit tested.
import { MAX_LINES, MAX_OUTPUT_LINES, type MLine, type MOutputs } from './protocol';
import { tokenizeLine, type TokenizeState } from './tokenize';

export const ERROR_MIME = 'application/vnd.code.notebook.error';
export const STDOUT_MIME = 'application/vnd.code.notebook.stdout';
export const STDERR_MIME = 'application/vnd.code.notebook.stderr';
/** Output lines an image counts as. */
export const IMAGE_LINES = 8;
const PREVIEW_CHARS = 120;

export interface OutputSummaryInput {
  mimes: string[];
  textLines: number;
}

export function buildLines(text: string, kind: 'code' | 'markup', languageId: string): { lines: MLine[]; lineCount: number; preview: string } {
  const raw = text.split(/\r\n|\r|\n/);
  const lines: MLine[] = [];
  let state: TokenizeState = {};
  const n = Math.min(raw.length, MAX_LINES);
  for (let i = 0; i < n; i++) {
    const r = tokenizeLine(raw[i], kind, languageId, state);
    lines.push(r.line);
    state = r.state;
  }
  let preview = '';
  for (const l of raw) {
    const t = l.trim();
    if (t) {
      preview = t.length > PREVIEW_CHARS ? t.slice(0, PREVIEW_CHARS - 1) + '…' : t;
      break;
    }
  }
  return { lines, lineCount: raw.length, preview };
}

export function summarizeOutputs(outputs: readonly OutputSummaryInput[], maxLines: number = MAX_OUTPUT_LINES): MOutputs | null {
  if (!outputs.length) {
    return null;
  }
  let lines = 0;
  let hasError = false;
  let hasImage = false;
  let hasStream = false;
  for (const o of outputs) {
    const image = o.mimes.some((m) => m.startsWith('image/'));
    if (o.mimes.includes(ERROR_MIME)) { hasError = true; }
    if (o.mimes.includes(STDOUT_MIME) || o.mimes.includes(STDERR_MIME)) { hasStream = true; }
    if (image) {
      hasImage = true;
      lines += IMAGE_LINES;
    } else {
      lines += Math.max(1, o.textLines | 0);
    }
  }
  return { lines: Math.max(1, Math.min(lines, Math.max(1, maxLines))), hasError, hasImage, hasStream };
}
