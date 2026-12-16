// Messages between src/minimapView.ts and the webview (media/minimap.js).

export type TokCls =
  | 'kw' | 'str' | 'com' | 'num' | 'fn' | 'op' | 'txt'
  | 'h1' | 'h2' | 'h3' | 'list' | 'quote' | 'codefence';

export interface MToken { start: number; end: number; cls: TokCls }

export interface MLine { indent: number; len: number; tokens: MToken[] }

export interface MOutputs {
  lines: number;
  hasError: boolean;
  hasImage: boolean;
  hasStream: boolean;
}

export interface MCell {
  index: number;
  /** null = not numbered. */
  label: string | null;
  kind: 'code' | 'markup';
  languageId: string;
  /** Real line count; lines[] is capped at MAX_LINES. */
  lineCount: number;
  lines: MLine[];
  outputs: MOutputs | null;
  exec: 'success' | 'error' | 'none';
  executionOrder?: number;
  selected: boolean;
  /** First non-blank source line, for the tooltip. */
  preview?: string;
}

/**
 * Visible part of the notebook. A frac is a position within a cell's source lines
 * (line = frac * lineCount), except that 0 and 1 are the card's outer edges, outputs included.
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
  /** Scroll cell `index` to the top; for frac see Viewport. */
  | { type: 'scrollTo'; index: number; frac: number; final: boolean }
  | { type: 'wheel'; deltaCells: number };

export const MAX_LINES = 500;
export const MAX_COLS = 200;
export const MAX_OUTPUT_LINES = 40;
