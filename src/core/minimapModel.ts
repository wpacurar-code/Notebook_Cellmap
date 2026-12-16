/**
 * Pure minimap model + layout helpers (no vscode import, unit-testable).
 *
 * The layout functions are mirrored by media/minimap.js; keep LAYOUT, cellHeight(),
 * positionToY() and yToPosition() in sync with their counterparts there.
 */
import { MAX_LINES, MAX_OUTPUT_LINES, type MCell, type MLine, type MOutputs } from './protocol';
import { tokenizeLine, type TokenizeState } from './tokenize';

export const ERROR_MIME = 'application/vnd.code.notebook.error';
export const STDOUT_MIME = 'application/vnd.code.notebook.stdout';
export const STDERR_MIME = 'application/vnd.code.notebook.stderr';
/** Height (in output lines) attributed to an image output. */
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

/** Tokenizes the source of a cell (at most MAX_LINES lines). */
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

/** Collapses a cell's outputs into the few numbers the minimap draws. */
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

// ---------------------------------------------------------------------------
// Layout (unscaled CSS pixels). Mirrored in media/minimap.js.

export const LAYOUT = {
  /** Space above the first card. */
  top: 6,
  /** Space between cards. */
  gap: 5,
  /** Card header row (number pill, glyph, status). */
  headerH: 16,
  /** Space between header and first source line. */
  padTop: 1,
  /** Space below the last source line / output block. */
  padBottom: 5,
  /** Space between source and output block. */
  outGap: 3,
  /** Vertical padding inside the output block. */
  outPad: 3,
};

export interface LayoutConfig {
  showOutputs: boolean;
  maxOutputLines: number;
}

/** Source lines a card draws: lines[] (capped at MAX_LINES), and at least one for an empty cell. */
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

/** Top y of every card plus the total content height. */
export function cellTops(heights: readonly number[]): { tops: number[]; total: number } {
  const tops: number[] = [];
  let y = LAYOUT.top;
  for (const h of heights) {
    tops.push(y);
    y += h + LAYOUT.gap;
  }
  return { tops, total: heights.length ? y - LAYOUT.gap + LAYOUT.top : 2 * LAYOUT.top };
}

/** Offset of the first source line from the card top. */
const SRC_OFFSET = LAYOUT.headerH + LAYOUT.padTop;

/**
 * Maps a content y to the cell under it and a frac inside its source lines (see Viewport in
 * protocol.ts). The header maps to frac 0, everything below the source lines (outputs,
 * padding) to frac 1. Points in a gap belong to the following cell (frac 0).
 *
 * `srcLines[i]` is the number of source lines card i draws (renderedLines()).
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

/**
 * Inverse of yToPosition: the y of a frac inside cell `index`'s source lines. frac 0 is the
 * card's top edge and frac 1 its bottom edge (outputs included).
 */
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
 * Content y to scroll to the top of the notebook while the slider is dragged.
 *
 * The slider's top edge stops at `maxTop` (its bottom edge on the last card), usually several
 * cells before the end. Scrolling that cell to the top only shows the end of the notebook if the
 * cells below it fit on screen, and they often do not: cards are not proportional to real cell
 * heights (a chart is a few px here). So over the last slider height of travel the target runs
 * ahead from the slider's top edge to its bottom edge, and the end of the travel is always the
 * end of the notebook. Moving up from where the drag began follows the top edge exactly.
 *
 * @param top unclamped slider top under the pointer
 * @param from slider top the notebook was showing when the drag began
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
