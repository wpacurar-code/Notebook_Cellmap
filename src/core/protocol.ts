/**
 * Message protocol between the extension host (src/minimapView.ts) and the
 * minimap webview (media/minimap.js). Pure types: no vscode import.
 */

export type TokCls =
  | 'kw' | 'str' | 'com' | 'num' | 'fn' | 'op' | 'txt'
  | 'h1' | 'h2' | 'h3' | 'list' | 'quote' | 'codefence';

export interface MToken { start: number; end: number; cls: TokCls }

/** One source line. Columns are capped at MAX_COLS. */
export interface MLine { indent: number; len: number; tokens: MToken[] }

export interface MOutputs {
  lines: number;
  hasError: boolean;
  hasImage: boolean;
  hasStream: boolean;
}

export interface MCell {
  /** 0-based notebook index. */
  index: number;
  /** Display label, e.g. "3"; null when the cell is not numbered. */
  label: string | null;
  kind: 'code' | 'markup';
  languageId: string;
  /** True line count (lines[] may be capped at MAX_LINES). */
  lineCount: number;
  lines: MLine[];
  outputs: MOutputs | null;
  exec: 'success' | 'error' | 'none';
  executionOrder?: number;
  selected: boolean;
  /** First non-blank source line (trimmed, truncated), used for hover tooltips. */
  preview?: string;
}

/**
 * Visible part of the notebook.
 *
 * A frac in [0,1] is a position inside a cell's SOURCE LINES, as a fraction of the
 * cell's line count: frac f is source line f * lineCount (0 = top of the first line,
 * 1 = bottom of the last line). It ignores the cell's header, padding and outputs; the
 * webview maps it onto the source-lines region of the card, except that frac 0 is the
 * card's top edge and frac 1 its bottom edge (outputs included), so a fully visible
 * cell covers its whole card.
 */
export interface Viewport { startCell: number; startFrac: number; endCell: number; endFrac: number }

export interface WebviewMinimapConfig {
  scale: 'fit' | 'proportional';
  showOutputs: boolean;
  showCellNumbers: boolean;
  maxOutputLines: number;
}

export type ToWebview =
  | { type: 'model'; version: number; uri: string; cells: MCell[] }
  | { type: 'selection'; selected: number[] }
  | { type: 'viewport'; viewport: Viewport }
  | { type: 'config'; config: WebviewMinimapConfig }
  | { type: 'empty'; reason: 'noNotebook' | 'disabled' };

export type FromWebview =
  | { type: 'ready' }
  | { type: 'revealCell'; index: number; select: boolean }
  | { type: 'revealLine'; index: number; line: number }
  /** Scroll so that cell `index` is at the top; frac (see Viewport) picks a source line inside it. */
  | { type: 'scrollTo'; index: number; frac: number; final: boolean }
  | { type: 'wheel'; deltaCells: number };

export const MAX_LINES = 500;
export const MAX_COLS = 200;
export const MAX_OUTPUT_LINES = 40;
