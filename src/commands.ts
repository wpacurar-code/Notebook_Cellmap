import * as vscode from 'vscode';
import { CellNumbers } from './cellNumbers';

const NO_NOTEBOOK_MESSAGE = 'Open a notebook to use Cellmap.';
const PREVIEW_MAX_CHARS = 80;

interface CellPickItem extends vscode.QuickPickItem {
  index: number;
}

export function registerCommands(context: vscode.ExtensionContext, cellNumbers: CellNumbers): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('cellmap.goToCell', (arg?: unknown) => goToCell(cellNumbers, arg)),
    vscode.commands.registerCommand('cellmap.toggleCellNumbers', () => toggleSetting('enabled')),
    vscode.commands.registerCommand('cellmap.toggleInlineBadges', () => toggleSetting('inlineBadge')),
    vscode.commands.registerCommand('cellmap.showMinimap', () =>
      vscode.commands.executeCommand('cellmap.minimap.focus'),
    ),
  );
}

// ---------------------------------------------------------------------------
// Go to cell

async function goToCell(cellNumbers: CellNumbers, arg: unknown): Promise<void> {
  const editor = vscode.window.activeNotebookEditor;
  if (!editor) {
    void vscode.window.showInformationMessage(NO_NOTEBOOK_MESSAGE);
    return;
  }
  const query = parseCellQuery(arg);
  if (query === undefined) {
    await showCellPicker(editor, cellNumbers);
    return;
  }
  const index = findCellIndex(editor.notebook, cellNumbers, query);
  if (index === undefined) {
    void vscode.window.showWarningMessage(`Cellmap: no cell ${query}.`);
    return;
  }
  selectCell(editor, index);
}

/** Accepts a number or a numeric string; anything else (e.g. menu context objects) is ignored. */
function parseCellQuery(arg: unknown): string | undefined {
  if (typeof arg === 'number' && Number.isFinite(arg)) {
    return String(arg);
  }
  if (typeof arg === 'string' && arg.trim() !== '' && Number.isFinite(Number(arg.trim()))) {
    return arg.trim();
  }
  return undefined;
}

function findCellIndex(
  notebook: vscode.NotebookDocument,
  cellNumbers: CellNumbers,
  query: string,
): number | undefined {
  const target = Number(query);
  const byNumber = cellNumbers.getNumbers(notebook).indexOf(target);
  if (byNumber >= 0) {
    return byNumber;
  }
  const byLabel = cellNumbers.getLabels(notebook).indexOf(query);
  return byLabel >= 0 ? byLabel : undefined;
}

function selectCell(editor: vscode.NotebookEditor, index: number): void {
  const range = new vscode.NotebookRange(index, index + 1);
  editor.selections = [range];
  editor.revealRange(range, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
}

function showCellPicker(editor: vscode.NotebookEditor, cellNumbers: CellNumbers): Promise<void> {
  const items = buildPickItems(editor.notebook, cellNumbers);
  if (items.length === 0) {
    void vscode.window.showInformationMessage('This notebook has no cells.');
    return Promise.resolve();
  }
  const initialIndex = Math.min(editor.selection?.start ?? 0, items.length - 1);
  const originalView = editor.visibleRanges[0];

  const qp = vscode.window.createQuickPick<CellPickItem>();
  qp.title = 'Go to Cell';
  qp.placeholder = 'Type a cell number or text to filter';
  qp.matchOnDescription = true;
  qp.items = items;
  qp.activeItems = [items[initialIndex]];

  let accepted = false;
  let moved = false;
  const disposables: vscode.Disposable[] = [qp];

  return new Promise<void>((resolve) => {
    disposables.push(
      qp.onDidChangeActive(([active]) => {
        // Skip the echo of our own preselection so opening the picker doesn't scroll.
        if (!active || (!moved && active.index === initialIndex)) {
          return;
        }
        moved = true;
        editor.revealRange(
          new vscode.NotebookRange(active.index, active.index + 1),
          vscode.NotebookEditorRevealType.InCenterIfOutsideViewport,
        );
      }),
      qp.onDidAccept(() => {
        const [choice] = qp.selectedItems.length > 0 ? qp.selectedItems : qp.activeItems;
        if (choice) {
          accepted = true;
          selectCell(editor, choice.index);
        }
        qp.hide();
      }),
      qp.onDidHide(() => {
        if (!accepted && moved && originalView) {
          editor.revealRange(originalView, vscode.NotebookEditorRevealType.AtTop);
        }
        disposables.forEach((d) => d.dispose());
        resolve();
      }),
    );
    qp.show();
  });
}

function buildPickItems(notebook: vscode.NotebookDocument, cellNumbers: CellNumbers): CellPickItem[] {
  const labels = cellNumbers.getLabels(notebook);
  return notebook.getCells().map((cell, index) => {
    const isMarkup = cell.kind === vscode.NotebookCellKind.Markup;
    const icon = isMarkup ? '$(markdown)' : '$(code)';
    return {
      index,
      label: `${icon} ${labels[index] ?? '·'}  ${firstLinePreview(cell.document)}`,
      description: isMarkup ? 'markdown' : cell.document.languageId,
    };
  });
}

function firstLinePreview(doc: vscode.TextDocument): string {
  for (let i = 0; i < doc.lineCount; i++) {
    const text = doc.lineAt(i).text.trim();
    if (text !== '') {
      return text.length > PREVIEW_MAX_CHARS ? `${text.slice(0, PREVIEW_MAX_CHARS - 1)}…` : text;
    }
  }
  return '(empty)';
}

// ---------------------------------------------------------------------------
// Toggles

type ToggleKey = 'enabled' | 'inlineBadge';

/**
 * Flips a boolean cellmap.cellNumbers setting. Writes to Global unless a workspace
 * value exists (which would otherwise shadow the change and make the toggle a no-op).
 */
async function toggleSetting(key: ToggleKey): Promise<void> {
  const config = vscode.workspace.getConfiguration('cellmap.cellNumbers');
  const current = config.get<boolean>(key, key === 'enabled');
  const inspected = config.inspect<boolean>(key);
  const target =
    inspected?.workspaceValue !== undefined
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
  await config.update(key, !current, target);
}
