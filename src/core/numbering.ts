// Cell numbering. No vscode import, so it can be unit tested.

export type CellKindLite = 'code' | 'markup';

export interface NumberingOptions {
  startAt: 0 | 1;
  countMarkdown: boolean;
  /** Template: {n} = number, {total} = count of numbered cells. */
  format: string;
}

export const DEFAULT_NUMBERING: NumberingOptions = { startAt: 1, countMarkdown: true, format: '{n}' };

/** null = not numbered. */
export function computeNumbers(kinds: readonly CellKindLite[], opts: NumberingOptions): (number | null)[] {
  let next = opts.startAt;
  return kinds.map((k) => {
    if (k === 'markup' && !opts.countMarkdown) {
      return null;
    }
    return next++;
  });
}

export function countNumbered(kinds: readonly CellKindLite[], opts: NumberingOptions): number {
  return opts.countMarkdown ? kinds.length : kinds.filter((k) => k === 'code').length;
}

export function formatLabel(n: number, total: number, format: string): string {
  const f = format && format.includes('{n}') ? format : '{n}';
  return f.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total));
}

export function computeLabels(kinds: readonly CellKindLite[], opts: NumberingOptions): (string | null)[] {
  const total = countNumbered(kinds, opts);
  return computeNumbers(kinds, opts).map((n) => (n === null ? null : formatLabel(n, total, opts.format)));
}
