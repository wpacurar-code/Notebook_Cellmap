import * as vscode from 'vscode';
import { CellNumbers } from './cellNumbers';
import { MinimapViewProvider } from './minimapView';
import { registerCommands } from './commands';

/** Small API returned from activate() so integration tests can inspect state. */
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
  // everything is disposed through context.subscriptions
}
