import * as vscode from 'vscode';

/** Notebook minimap webview view. (stub — implemented by coding agent B) */
export class MinimapViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'cellmap.minimap';
  constructor(private readonly extensionUri: vscode.Uri) {}
  resolveWebviewView(_view: vscode.WebviewView): void {}
  dispose(): void {}
}
