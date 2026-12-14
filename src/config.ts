import * as vscode from 'vscode';

export interface CellNumberConfig {
  enabled: boolean;
  startAt: 0 | 1;
  countMarkdown: boolean;
  format: string;
  inlineBadge: boolean;
}

export interface MinimapConfig {
  scale: 'fit' | 'proportional';
  showOutputs: boolean;
  showCellNumbers: boolean;
}

export function getCellNumberConfig(): CellNumberConfig {
  const c = vscode.workspace.getConfiguration('cellmap.cellNumbers');
  return {
    enabled: c.get<boolean>('enabled', true),
    startAt: c.get<number>('startAt', 1) === 0 ? 0 : 1,
    countMarkdown: c.get<boolean>('countMarkdown', true),
    format: c.get<string>('format', '{n}') || '{n}',
    inlineBadge: c.get<boolean>('inlineBadge', false),
  };
}

export function getMinimapConfig(): MinimapConfig {
  const c = vscode.workspace.getConfiguration('cellmap.minimap');
  return {
    scale: c.get<string>('scale', 'proportional') === 'fit' ? 'fit' : 'proportional',
    showOutputs: c.get<boolean>('showOutputs', true),
    showCellNumbers: c.get<boolean>('showCellNumbers', true),
  };
}
