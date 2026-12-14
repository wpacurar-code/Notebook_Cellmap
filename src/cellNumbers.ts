import * as vscode from 'vscode';
import { CellNumberConfig, getCellNumberConfig } from './config';
import { CellKindLite, computeNumbers, countNumbered, formatLabel, NumberingOptions } from './core/numbering';

const NOTEBOOK_CELL_SCHEME = 'vscode-notebook-cell';
const STATUS_ITEM_PRIORITY = 1000;

/** Numbering of one notebook, cached until its structure or the config changes. */
interface NotebookNumbering {
  numbers: (number | null)[];
  labels: (string | null)[];
  total: number;
}

interface CellLocation {
  notebook: vscode.NotebookDocument;
  index: number;
}

function cellKinds(notebook: vscode.NotebookDocument): CellKindLite[] {
  return notebook.getCells().map((c) => (c.kind === vscode.NotebookCellKind.Markup ? 'markup' : 'code'));
}

function computeNumbering(notebook: vscode.NotebookDocument, opts: NumberingOptions): NotebookNumbering {
  const kinds = cellKinds(notebook);
  const total = countNumbered(kinds, opts);
  const numbers = computeNumbers(kinds, opts);
  const labels = numbers.map((n) => (n === null ? null : formatLabel(n, total, opts.format)));
  return { numbers, labels, total };
}

function cellLanguageName(cell: vscode.NotebookCell): string {
  return cell.kind === vscode.NotebookCellKind.Markup ? 'Markdown' : cell.document.languageId;
}

function buildTooltip(cell: vscode.NotebookCell, n: number, total: number): string {
  const lines = cell.document.lineCount;
  return `Cell ${n} of ${total} · ${cellLanguageName(cell)} · ${lines} ${lines === 1 ? 'line' : 'lines'}`;
}

function createBadgeDecorationType(): vscode.TextEditorDecorationType {
  return vscode.window.createTextEditorDecorationType({
    before: {
      color: new vscode.ThemeColor('badge.foreground'),
      backgroundColor: new vscode.ThemeColor('badge.background'),
      margin: '0 8px 0 0',
      fontWeight: '600',
      // CSS injection: the standard trick to get padding / radius on decoration attachments.
      textDecoration: 'none; border-radius: 3px; padding: 0 4px; font-size: 0.85em;',
    },
  });
}

/** Cell number status bar items + optional inline badges. */
export class CellNumbers implements vscode.Disposable {
  private config: CellNumberConfig = getCellNumberConfig();
  private readonly numberingCache = new Map<string, NotebookNumbering>();
  /** Lazily built map from cell document uri to its notebook position; null = stale. */
  private cellLocations: Map<string, CellLocation> | null = null;
  private readonly onDidChangeItemsEmitter = new vscode.EventEmitter<void>();
  private readonly badgeType = createBadgeDecorationType();
  /** Whether badges may currently be set on some editor (so turning them off must clear them). */
  private badgesShown = false;
  private readonly disposables: vscode.Disposable[] = [];

  readonly provider: vscode.NotebookCellStatusBarItemProvider = {
    onDidChangeCellStatusBarItems: this.onDidChangeItemsEmitter.event,
    provideCellStatusBarItems: (cell) => this.provideItems(cell),
  };

  constructor() {
    this.disposables.push(
      this.onDidChangeItemsEmitter,
      this.badgeType,
      vscode.notebooks.registerNotebookCellStatusBarItemProvider('*', this.provider),
      vscode.workspace.onDidChangeNotebookDocument((e) => {
        if (e.contentChanges.length > 0) {
          this.onStructureChanged(e.notebook);
        }
      }),
      vscode.workspace.onDidOpenNotebookDocument(() => {
        this.cellLocations = null;
      }),
      vscode.workspace.onDidCloseNotebookDocument((nb) => {
        this.numberingCache.delete(nb.uri.toString());
        this.cellLocations = null;
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refreshBadges()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('cellmap.cellNumbers')) {
          this.refresh();
        }
      }),
    );
    this.refreshBadges();
  }

  /** Re-reads config, drops all caches and redraws status bar items and badges. */
  refresh(): void {
    this.config = getCellNumberConfig();
    this.numberingCache.clear();
    this.cellLocations = null;
    this.onDidChangeItemsEmitter.fire();
    this.refreshBadges();
  }

  /** Labels for every cell (null = unnumbered). Independent of the `enabled` setting. */
  getLabels(notebook: vscode.NotebookDocument): (string | null)[] {
    return this.getNumbering(notebook).labels;
  }

  /** Raw numbers for every cell (null = unnumbered). Independent of the `enabled` setting. */
  getNumbers(notebook: vscode.NotebookDocument): (number | null)[] {
    return this.getNumbering(notebook).numbers;
  }

  /** Status bar items the provider would return for `cell` (for tests). */
  provideItemsForTest(cell: vscode.NotebookCell): vscode.NotebookCellStatusBarItem[] {
    return this.provideItems(cell);
  }

  dispose(): void {
    for (const d of this.disposables.splice(0)) {
      d.dispose();
    }
    this.numberingCache.clear();
    this.cellLocations = null;
  }

  private provideItems(cell: vscode.NotebookCell): vscode.NotebookCellStatusBarItem[] {
    if (!this.config.enabled) {
      return [];
    }
    const numbering = this.getNumbering(cell.notebook);
    const n = numbering.numbers[cell.index];
    const label = numbering.labels[cell.index];
    if (n === null || n === undefined || label === null || label === undefined) {
      return [];
    }
    const item = new vscode.NotebookCellStatusBarItem(
      `$(symbol-number) ${label}`,
      vscode.NotebookCellStatusBarAlignment.Left,
    );
    item.priority = STATUS_ITEM_PRIORITY;
    item.tooltip = buildTooltip(cell, n, numbering.total);
    item.command = { command: 'cellmap.goToCell', title: 'Go to cell', arguments: [] };
    item.accessibilityInformation = { label: `Cell ${label}` };
    return [item];
  }

  private getNumbering(notebook: vscode.NotebookDocument): NotebookNumbering {
    const key = notebook.uri.toString();
    let numbering = this.numberingCache.get(key);
    if (!numbering || numbering.numbers.length !== notebook.cellCount) {
      numbering = computeNumbering(notebook, this.config);
      this.numberingCache.set(key, numbering);
    }
    return numbering;
  }

  private onStructureChanged(notebook: vscode.NotebookDocument): void {
    this.numberingCache.delete(notebook.uri.toString());
    this.cellLocations = null;
    this.onDidChangeItemsEmitter.fire();
    this.refreshBadges();
  }

  private getCellLocations(): Map<string, CellLocation> {
    if (!this.cellLocations) {
      const map = new Map<string, CellLocation>();
      for (const notebook of vscode.workspace.notebookDocuments) {
        notebook.getCells().forEach((cell, index) => {
          map.set(cell.document.uri.toString(), { notebook, index });
        });
      }
      this.cellLocations = map;
    }
    return this.cellLocations;
  }

  private refreshBadges(): void {
    const show = this.config.enabled && this.config.inlineBadge;
    if (!show && !this.badgesShown) {
      return; // badges off and already cleared: nothing to do
    }
    this.badgesShown = show;
    const cellEditors = vscode.window.visibleTextEditors.filter(
      (ed) => ed.document.uri.scheme === NOTEBOOK_CELL_SCHEME,
    );
    if (show && cellEditors.some((ed) => !this.getCellLocations().has(ed.document.uri.toString()))) {
      // A notebook may have opened before we saw its open event; rebuild once.
      this.cellLocations = null;
    }
    for (const editor of cellEditors) {
      editor.setDecorations(this.badgeType, show ? this.badgeFor(editor) : []);
    }
  }

  private badgeFor(editor: vscode.TextEditor): vscode.DecorationOptions[] {
    const loc = this.getCellLocations().get(editor.document.uri.toString());
    if (!loc) {
      return [];
    }
    const label = this.getLabels(loc.notebook)[loc.index];
    if (label === null || label === undefined) {
      return [];
    }
    return [{ range: new vscode.Range(0, 0, 0, 0), renderOptions: { before: { contentText: label } } }];
  }
}
