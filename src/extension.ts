import * as vscode from 'vscode';
import { CellNumbers } from './cellNumbers';
import { MinimapViewProvider } from './minimapView';
import { registerCommands } from './commands';

/** Returned from activate() for the integration tests. */
export interface CellmapTestApi {
  cellNumbers: CellNumbers;
  minimap: MinimapViewProvider;
}

export function activate(context: vscode.ExtensionContext): CellmapTestApi {
  const cellNumbers = new CellNumbers();
  context.subscriptions.push(cellNumbers);

  const minimap = new MinimapViewProvider(context.extensionUri);
  context.subscriptions.push(
    minimap,
    vscode.window.registerWebviewViewProvider(MinimapViewProvider.viewId, minimap, {
      webviewOptions: { retainContextWhenHidden: false },
    }),
  );

  registerCommands(context, cellNumbers);

  return { cellNumbers, minimap };
}

export function deactivate(): void {
  // disposed via context.subscriptions
}
