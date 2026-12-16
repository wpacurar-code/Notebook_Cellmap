// Minimap model and layout. No vscode import, so it can be unit tested.
// LAYOUT, cellHeight, positionToY, yToPosition and dragTarget are duplicated in
// media/minimap.js (no bundler); keep them in sync.
import { MAX_LINES, MAX_OUTPUT_LINES, type MCell, type MLine, type MOutputs } from './protocol';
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

export interface CellModelInput {
  index: number;
  kind: 'code' | 'markup';
  languageId: string;
  text: string;
  outputs: OutputSummaryInput[];
  exec: 'success' | 'error' | 'none';
  executionOrder?: number;
  label: string | null;
  selected: boolean;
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

export function buildCellModel(input: CellModelInput): MCell {
  const { lines, lineCount, preview } = buildLines(input.text, input.kind, input.languageId);
  const outputs = summarizeOutputs(input.outputs);
  const cell: MCell = {
    index: input.index,
    label: input.label,
    kind: input.kind,
    languageId: input.languageId,
    lineCount,
    lines,
    outputs,
    exec: input.exec === 'none' && outputs?.hasError ? 'error' : input.exec,
    selected: input.selected,
    preview,
  };
  if (input.executionOrder !== undefined) {
    cell.executionOrder = input.executionOrder;
  }
  return cell;
}

/** Unscaled CSS px. */
export const LAYOUT = {
  top: 6,
  gap: 5,
  headerH: 16,
  padTop: 1,
  padBottom: 5,
  /** Between source and outputs. */
  outGap: 3,
  /** Inside the output block. */
  outPad: 3,
};

export interface LayoutConfig {
  showOutputs: boolean;
  maxOutputLines: number;
}

/** An empty cell still draws one line. */
export function renderedLines(cell: Pick<MCell, 'lines'>): number {
  return Math.max(1, cell.lines.length);
}

export function cellHeight(cell: Pick<MCell, 'lines' | 'outputs'>, cfg: LayoutConfig, lineH: number): number {
  const n = renderedLines(cell);
  let h = LAYOUT.headerH + LAYOUT.padTop + n * lineH + LAYOUT.padBottom;
  if (cfg.showOutputs && cell.outputs && cell.outputs.lines > 0) {
    const ol = Math.max(1, Math.min(cell.outputs.lines, cfg.maxOutputLines));
    h += LAYOUT.outGap + ol * lineH + 2 * LAYOUT.outPad;
  }
  return h;
}

export function cellHeights(cells: readonly Pick<MCell, 'lines' | 'outputs'>[], cfg: LayoutConfig, lineH: number): number[] {
  return cells.map((c) => cellHeight(c, cfg, lineH));
}

export function cellTops(heights: readonly number[]): { tops: number[]; total: number } {
  const tops: number[] = [];
  let y = LAYOUT.top;
  for (const h of heights) {
    tops.push(y);
    y += h + LAYOUT.gap;
  }
  return { tops, total: heights.length ? y - LAYOUT.gap + LAYOUT.top : 2 * LAYOUT.top };
}

const SRC_OFFSET = LAYOUT.headerH + LAYOUT.padTop;

/**
 * Content y to cell and frac (see Viewport). The header is frac 0, anything below the source
 * lines is frac 1, and a gap belongs to the next cell. `srcLines` comes from renderedLines().
 */
export function yToPosition(y: number, heights: readonly number[], srcLines: readonly number[], lineH: number): { index: number; frac: number } {
  if (!heights.length) {
    return { index: 0, frac: 0 };
  }
  let top = LAYOUT.top;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    if (y < top) {
      return { index: i, frac: 0 };
    }
    if (y < top + h || i === heights.length - 1) {
      const srcH = Math.max(1, srcLines[i] ?? 1) * lineH;
      return { index: i, frac: Math.max(0, Math.min(1, (y - top - SRC_OFFSET) / srcH)) };
    }
    top += h + LAYOUT.gap;
  }
  return { index: heights.length - 1, frac: 1 };
}

/** Inverse of yToPosition. */
export function positionToY(index: number, frac: number, heights: readonly number[], srcLines: readonly number[], lineH: number): number {
  if (!heights.length) {
    return LAYOUT.top;
  }
  const i = Math.max(0, Math.min(heights.length - 1, Math.floor(index)));
  let top = LAYOUT.top;
  for (let k = 0; k < i; k++) {
    top += heights[k] + LAYOUT.gap;
  }
  const f = Math.max(0, Math.min(1, frac || 0));
  if (f <= 0) {
    return top;
  }
  if (f >= 1) {
    return top + heights[i];
  }
  const srcH = Math.max(1, srcLines[i] ?? 1) * lineH;
  return Math.min(top + heights[i], top + SRC_OFFSET + f * srcH);
}

/**
 * Content y to scroll to while dragging the slider. Cards aren't proportional to real cell
 * heights, so following the slider's top edge can stop short of the notebook's end. Over the
 * last slider height of travel the target therefore moves ahead to the bottom edge.
 *
 * @param top unclamped slider top
 * @param from slider top when the drag began; moving up from it tracks the top edge
 */
export function dragTarget(top: number, from: number, maxTop: number, height: number): number {
  if (top <= from) {
    return Math.max(0, Math.min(maxTop, top));
  }
  if (top >= maxTop) {
    return maxTop + height;
  }
  const start = Math.max(from, maxTop - height, 0);
  if (top <= start) {
    return Math.max(0, top);
  }
  return top + (height * (top - start)) / (maxTop - start);
}
