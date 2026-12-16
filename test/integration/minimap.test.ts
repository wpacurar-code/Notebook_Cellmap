import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CellmapTestApi } from '../../src/extension';
import type { PostedMessage } from '../../src/minimapView';

const EXTENSION_ID = 'wpacurar-code.notebook-cellmap';
/** Every setting this suite may touch, as [section, key]. */
const SETTINGS: [string, string][] = [
  ['cellmap.minimap', 'scale'],
  ['cellmap.minimap', 'showOutputs'],
  ['cellmap.minimap', 'showCellNumbers'],
  ['cellmap.cellNumbers', 'enabled'],
  ['cellmap.cellNumbers', 'startAt'],
  ['cellmap.cellNumbers', 'countMarkdown'],
  ['cellmap.cellNumbers', 'format'],
];
/** Fixture layout: m c m c c c m c c */
const FIXTURE_KINDS = ['markup', 'code', 'markup', 'code', 'code', 'code', 'markup', 'code', 'code'];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Polls `predicate` until it returns true or the timeout elapses (then throws with `what`). */
async function waitFor(what: string, predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let ok = false;
    try {
      ok = predicate();
    } catch {
      ok = false;
    }
    if (ok) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${what}`);
    }
    await sleep(25);
  }
}

async function setWs(section: string, key: string, value: unknown): Promise<void> {
  await vscode.workspace.getConfiguration(section).update(key, value, vscode.ConfigurationTarget.Workspace);
}

async function clearAllSettings(): Promise<void> {
  for (const [section, key] of SETTINGS) {
    const c = vscode.workspace.getConfiguration(section);
    const inspected = c.inspect(key);
    if (inspected?.workspaceValue !== undefined) {
      await c.update(key, undefined, vscode.ConfigurationTarget.Workspace);
    }
    if (inspected?.globalValue !== undefined) {
      await c.update(key, undefined, vscode.ConfigurationTarget.Global);
    }
  }
}

suite('Minimap', () => {
  let api: CellmapTestApi;
  let fixtureUri: vscode.Uri;
  let fixtureDoc: vscode.NotebookDocument;
  let settingsFile: string | undefined;
  let settingsDirExisted = true;
  let settingsFileExisted = true;

  const mm = () => api.minimap;

  /** Messages posted since `mark` (an index into a snapshot of the ring buffer). */
  function postedSince(snapshot: PostedMessage[]): PostedMessage[] {
    const now = mm().lastPosted;
    // The ring buffer only holds the last ~20 messages; anything not in the snapshot object set is new.
    const seen = new Set(snapshot);
    return now.filter((m) => !seen.has(m));
  }

  function fixtureEditor(): vscode.NotebookEditor | undefined {
    return vscode.window.visibleNotebookEditors.find((e) => e.notebook.uri.toString() === fixtureUri.toString());
  }

  async function showFixture(): Promise<vscode.NotebookEditor> {
    if (fixtureDoc.isClosed) {
      fixtureDoc = await vscode.workspace.openNotebookDocument(fixtureUri);
    }
    return vscode.window.showNotebookDocument(fixtureDoc);
  }

  async function waitForModel(uri: vscode.Uri, cellCount: number, timeoutMs = 5000): Promise<void> {
    await waitFor(`model for ${path.basename(uri.path)} with ${cellCount} cells`, () => {
      const m = mm().lastModel;
      return !!m && m.uri === uri.toString() && m.cells.length === cellCount;
    }, timeoutMs);
  }

  suiteSetup(async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'test workspace folder (test/fixtures) should be open');
    const vscodeDir = path.join(folder.uri.fsPath, '.vscode');
    settingsFile = path.join(vscodeDir, 'settings.json');
    settingsDirExisted = fs.existsSync(vscodeDir);
    settingsFileExisted = fs.existsSync(settingsFile);

    fixtureUri = vscode.Uri.joinPath(folder.uri, 'basic.ipynb');
    fixtureDoc = await vscode.workspace.openNotebookDocument(fixtureUri);
    await vscode.window.showNotebookDocument(fixtureDoc);

    const ext = vscode.extensions.getExtension<CellmapTestApi>(EXTENSION_ID);
    assert.ok(ext, `extension ${EXTENSION_ID} should be installed`);
    api = await ext.activate();
    assert.ok(api && api.minimap, 'activate() should return the minimap provider');
    await clearAllSettings();
  });

  teardown(async () => {
    await clearAllSettings();
  });

  suiteTeardown(async () => {
    await clearAllSettings();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    if (settingsFile && !settingsFileExisted && fs.existsSync(settingsFile)) {
      fs.rmSync(settingsFile, { force: true });
    }
    const dir = settingsFile ? path.dirname(settingsFile) : undefined;
    if (dir && !settingsDirExisted && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  });

  test('showMinimap resolves the webview view and the webview script runs', async () => {
    // Spy on messages from the real webview (the private handler is looked up per message).
    const received: string[] = [];
    const provider = mm() as unknown as { onMessage(m: { type: string }): void };
    const original = provider.onMessage;
    provider.onMessage = function (this: unknown, m: { type: string }) {
      received.push(m?.type);
      return original.call(this, m);
    };
    try {
      const wasResolved = mm().isResolved;
      await showFixture();
      await vscode.commands.executeCommand('cellmap.showMinimap');
      await waitFor('minimap view resolved', () => mm().isResolved, 10000);
      if (wasResolved) {
        await vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction');
      }
      // 'ready' proves media/minimap.js loaded under the CSP / localResourceRoots and acquired the API.
      await waitFor('ready message from the webview', () => received.includes('ready'), 15000);
    } finally {
      provider.onMessage = original;
    }
  });

  test('model for the fixture notebook', async () => {
    await waitForModel(fixtureUri, 9, 10000);
    const cells = mm().lastModel!.cells;
    assert.deepStrictEqual(cells.map((c) => c.kind), FIXTURE_KINDS);
    assert.deepStrictEqual(cells.map((c) => c.label), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    assert.deepStrictEqual(cells.map((c) => c.index), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.strictEqual(cells[0].kind, 'markup');
    assert.strictEqual(cells[0].languageId, 'markdown');
    assert.strictEqual(cells[1].languageId, 'python');

    // outputs: index 3 execute_result, 4 stream, 5 error
    assert.ok(cells[3].outputs, 'cell 4 (index 3) has an execute_result');
    assert.ok(cells[4].outputs?.hasStream, 'cell 5 (index 4) has stream output');
    assert.strictEqual(cells[4].outputs?.hasError, false);
    assert.ok(cells[5].outputs?.hasError, 'cell 6 (index 5) has an error output');
    assert.strictEqual(cells[5].exec, 'error');
    for (const i of [0, 1, 2, 6, 7, 8]) {
      assert.strictEqual(cells[i].outputs, null, `cell index ${i} has no outputs`);
    }

    // source
    assert.strictEqual(cells[1].lineCount, fixtureDoc.cellAt(1).document.lineCount);
    assert.ok(cells[1].lines[0].tokens.some((t) => t.cls === 'kw'), 'import line has a keyword token');
    assert.ok(cells[0].lines[0].tokens.some((t) => t.cls === 'h1'), 'markdown title has an h1 token');
    assert.strictEqual(cells[1].preview, 'import pandas as pd');
  });

  test('config and viewport messages are posted', async () => {
    await waitFor('config message', () => mm().lastPosted.some((m) => m.type === 'config'));
    await waitFor('model message', () => mm().lastPosted.some((m) => m.type === 'model'));
    await waitFor('viewport message', () => mm().lastPosted.some((m) => m.type === 'viewport'), 8000);
    const cfg = [...mm().lastPosted].reverse().find((m) => m.type === 'config');
    assert.ok(cfg && cfg.type === 'config');
    assert.deepStrictEqual(cfg.config, { scale: 'proportional', showOutputs: true, showCellNumbers: true, maxOutputLines: 40 });
    const vp = [...mm().lastPosted].reverse().find((m) => m.type === 'viewport');
    assert.ok(vp && vp.type === 'viewport');
    const v = vp.viewport;
    assert.ok(v.startCell >= 0 && v.startCell <= v.endCell && v.endCell < 9, JSON.stringify(v));
    assert.ok(v.startFrac >= 0 && v.startFrac <= 1 && v.endFrac >= 0 && v.endFrac <= 1, JSON.stringify(v));
    const model = [...mm().lastPosted].reverse().find((m) => m.type === 'model');
    assert.ok(model && model.type === 'model');
    assert.strictEqual(model.uri, fixtureUri.toString());
    // the ring buffer keeps only a summary of model messages
    assert.strictEqual(model.cellCount, 9);
    assert.ok(!('cells' in model), 'lastPosted must not retain full models');
  });

  test('revealCell selects the cell', async () => {
    await waitForModel(fixtureUri, 9);
    mm().handleMessageForTest({ type: 'revealCell', index: 6, select: true });
    await waitFor('cell 6 selected', () => fixtureEditor()?.selections[0]?.start === 6);
    // the selection is echoed to the webview
    await waitFor('selection message', () =>
      mm().lastPosted.some((m) => m.type === 'selection' && m.selected.length === 1 && m.selected[0] === 6));
    await waitFor('model selection updated', () => mm().lastModel!.cells[6].selected && !mm().lastModel!.cells[0].selected);

    // out-of-range indexes clamp instead of throwing
    mm().handleMessageForTest({ type: 'revealCell', index: 999, select: true });
    await waitFor('clamped to last cell', () => fixtureEditor()?.selections[0]?.start === 8);
    mm().handleMessageForTest({ type: 'revealCell', index: -5, select: true });
    await waitFor('clamped to first cell', () => fixtureEditor()?.selections[0]?.start === 0);
    // select=false leaves the selection alone
    mm().handleMessageForTest({ type: 'revealCell', index: 4, select: false });
    await sleep(100);
    assert.strictEqual(fixtureEditor()?.selections[0]?.start, 0);
  });

  test('revealLine focuses the cell editor at that line (best effort)', async () => {
    await waitForModel(fixtureUri, 9);
    const cell = fixtureDoc.cellAt(4);
    assert.ok(cell.document.lineCount > 2, 'fixture cell 4 has at least 3 lines');
    mm().handleMessageForTest({ type: 'revealLine', index: 4, line: 2 });
    await waitFor('cell 4 selected', () => fixtureEditor()?.selections[0]?.start === 4);
    await waitFor('cell text editor at line 2', () => {
      const te = vscode.window.visibleTextEditors.find((t) => t.document === cell.document);
      return !!te && te.selection.active.line === 2;
    }, 8000);
    const active = vscode.window.activeTextEditor;
    const te = vscode.window.visibleTextEditors.find((t) => t.document === cell.document);
    console.log(`    (revealLine: active text editor is cell 4: ${active?.document === cell.document}; ` +
      `cell editor column ${te?.viewColumn}, notebook editor column ${fixtureEditor()?.viewColumn})`);
    assert.strictEqual(fixtureDoc.isDirty, false, 'revealLine must not modify the notebook');
  });

  test('scrollTo and wheel messages are handled', async () => {
    const editor = (await showFixture());
    await waitForModel(fixtureUri, 9);
    const before = editor.visibleRanges.map((r) => `${r.start}-${r.end}`).join(',');
    // a drag: several non-final updates, then the final one
    for (const [index, frac] of [[1, 0], [2, 0.5], [4, 0.2], [6, 0.9]] as const) {
      mm().handleMessageForTest({ type: 'scrollTo', index, frac, final: false });
      await sleep(30);
    }
    mm().handleMessageForTest({ type: 'scrollTo', index: 8, frac: 0.5, final: true });
    await sleep(400);
    const afterScroll = editor.visibleRanges.map((r) => `${r.start}-${r.end}`).join(',');
    mm().handleMessageForTest({ type: 'wheel', deltaCells: -3 });
    mm().handleMessageForTest({ type: 'wheel', deltaCells: 2 });
    mm().handleMessageForTest({ type: 'wheel', deltaCells: 0 });
    mm().handleMessageForTest({ type: 'wheel', deltaCells: Number.NaN });
    mm().handleMessageForTest({ type: 'scrollTo', index: Number.NaN, frac: 0, final: true });
    mm().handleMessageForTest({ type: 'scrollTo', index: 0, frac: 0, final: true });
    await sleep(400);
    const afterWheel = editor.visibleRanges.map((r) => `${r.start}-${r.end}`).join(',');
    console.log(`    (visible ranges: before ${before}, after scrollTo ${afterScroll}, after wheel/scroll back ${afterWheel})`);
    assert.ok(editor.visibleRanges.length > 0);
    // after the drag-end echo window a fresh viewport is posted
    const snap = [...mm().lastPosted];
    editor.revealRange(new vscode.NotebookRange(8, 9), vscode.NotebookEditorRevealType.AtTop);
    editor.revealRange(new vscode.NotebookRange(0, 1), vscode.NotebookEditorRevealType.AtTop);
    await sleep(300);
    console.log(`    (viewport messages after reveal: ${postedSince(snap).filter((m) => m.type === 'viewport').length})`);
    assert.strictEqual(fixtureDoc.isDirty, false);
  });

  test('consecutive wheel messages (webview cadence) accumulate', async () => {
    const editor = await showFixture();
    await waitForModel(fixtureUri, 9);
    editor.revealRange(new vscode.NotebookRange(0, 1), vscode.NotebookEditorRevealType.AtTop);
    await waitFor('scrolled to top', () => editor.visibleRanges[0]?.start === 0);
    for (let k = 0; k < 3; k++) {
      mm().handleMessageForTest({ type: 'wheel', deltaCells: 1 });
      await sleep(60); // the webview flushes wheel deltas at most every 60ms
    }
    await waitFor(`first visible cell is 3 (now ${editor.visibleRanges[0]?.start})`, () => editor.visibleRanges[0]?.start === 3, 3000);
    mm().handleMessageForTest({ type: 'wheel', deltaCells: -2 });
    await waitFor('first visible cell is 1', () => editor.visibleRanges[0]?.start === 1, 3000);
  });

  test('a reloaded webview (ready) is not stuck in a drag that never finished', async () => {
    const editor = await showFixture();
    await waitForModel(fixtureUri, 9);
    // the webview starts a drag but is torn down before sending the final scrollTo
    mm().handleMessageForTest({ type: 'scrollTo', index: 3, frac: 0, final: false });
    await sleep(100);
    const snap = [...mm().lastPosted];
    mm().handleMessageForTest({ type: 'ready' });
    await waitFor('viewport posted after ready', () => postedSince(snap).some((m) => m.type === 'viewport'));
    // and later scrolling of the notebook is reflected again
    const snap2 = [...mm().lastPosted];
    editor.revealRange(new vscode.NotebookRange(8, 9), vscode.NotebookEditorRevealType.AtTop);
    editor.revealRange(new vscode.NotebookRange(0, 1), vscode.NotebookEditorRevealType.AtTop);
    await waitFor('viewport follows the notebook', () => postedSince(snap2).some((m) => m.type === 'viewport'));
  });

  test('countMarkdown=false: markdown cells have no label in the model', async () => {
    await showFixture();
    await waitForModel(fixtureUri, 9);
    await setWs('cellmap.cellNumbers', 'countMarkdown', false);
    await waitFor('markdown labels null', () => mm().lastModel?.cells[0].label === null);
    const cells = mm().lastModel!.cells;
    assert.deepStrictEqual(cells.map((c) => c.label), [null, '1', null, '2', '3', '4', null, '5', '6']);
    await setWs('cellmap.cellNumbers', 'countMarkdown', undefined);
    await waitFor('labels restored', () => mm().lastModel?.cells[0].label === '1');
  });

  test('enabled=false: model labels still follow countMarkdown / startAt / format', async () => {
    await showFixture();
    await waitForModel(fixtureUri, 9);
    await setWs('cellmap.cellNumbers', 'enabled', false);
    await setWs('cellmap.cellNumbers', 'countMarkdown', false);
    await waitFor('markdown labels null with numbers disabled', () => mm().lastModel?.cells[0].label === null);
    assert.deepStrictEqual(mm().lastModel!.cells.map((c) => c.label), [null, '1', null, '2', '3', '4', null, '5', '6']);
    // the same labels Go to Cell uses
    assert.deepStrictEqual(mm().lastModel!.cells.map((c) => c.label), api.cellNumbers.getLabels(fixtureDoc));
    await setWs('cellmap.cellNumbers', 'format', 'C{n}');
    await waitFor('format applied with numbers disabled', () => mm().lastModel?.cells[1].label === 'C1');
  });

  test('cellNumbers.format and startAt flow into model labels', async () => {
    await showFixture();
    await setWs('cellmap.cellNumbers', 'startAt', 0);
    await waitFor('0-based labels', () => mm().lastModel?.cells[0].label === '0');
    await setWs('cellmap.cellNumbers', 'format', '{n}/{total}');
    await waitFor('formatted labels', () => mm().lastModel?.cells[8].label === '8/9');
  });

  test('minimap settings are posted as config', async () => {
    await showFixture();
    await setWs('cellmap.minimap', 'showOutputs', false);
    await waitFor('config showOutputs=false', () =>
      mm().lastPosted.some((m) => m.type === 'config' && m.config.showOutputs === false));
    await setWs('cellmap.minimap', 'scale', 'fit');
    await waitFor('config scale=fit', () => mm().lastPosted.some((m) => m.type === 'config' && m.config.scale === 'fit'));
    await setWs('cellmap.minimap', 'showCellNumbers', false);
    await waitFor('config showCellNumbers=false', () =>
      mm().lastPosted.some((m) => m.type === 'config' && m.config.showCellNumbers === false && m.config.scale === 'fit'));
    await clearAllSettings();
    await waitFor('config back to defaults', () => {
      const last = [...mm().lastPosted].reverse().find((m) => m.type === 'config');
      return !!last && last.type === 'config' && last.config.showOutputs && last.config.showCellNumbers && last.config.scale === 'proportional';
    });
  });

  suite('untitled notebook', () => {
    let doc: vscode.NotebookDocument;

    setup(async () => {
      const cells = FIXTURE_KINDS.map((k, i) =>
        k === 'markup'
          ? new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, `# heading ${i}`, 'markdown')
          : new vscode.NotebookCellData(vscode.NotebookCellKind.Code, `x = ${i}\ny = x * 2`, 'python'),
      );
      doc = await vscode.workspace.openNotebookDocument('jupyter-notebook', new vscode.NotebookData(cells));
      await vscode.window.showNotebookDocument(doc);
    });

    teardown(async () => {
      const ed = vscode.window.visibleNotebookEditors.find((e) => e.notebook === doc);
      if (ed) {
        await vscode.window.showNotebookDocument(doc);
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      }
    });

    async function apply(...edits: vscode.NotebookEdit[]): Promise<void> {
      const we = new vscode.WorkspaceEdit();
      we.set(doc.uri, edits);
      assert.ok(await vscode.workspace.applyEdit(we), 'applyEdit should succeed');
    }

    test('switching to another notebook rebuilds the model', async () => {
      await waitForModel(doc.uri, 9);
      const cells = mm().lastModel!.cells;
      assert.strictEqual(cells[1].lineCount, 2);
      assert.deepStrictEqual(cells.map((c) => c.outputs), Array(9).fill(null));
      assert.ok(mm().lastPosted.some((m) => m.type === 'model' && m.uri === doc.uri.toString()), 'model posted for the untitled doc');
    });

    test('inserting / deleting cells updates the model after the debounce', async () => {
      await waitForModel(doc.uri, 9);
      await apply(
        vscode.NotebookEdit.insertCells(0, [
          new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'inserted = True', 'python'),
        ]),
      );
      await waitForModel(doc.uri, 10);
      const cells = mm().lastModel!.cells;
      assert.strictEqual(cells[0].kind, 'code');
      assert.strictEqual(cells[0].preview, 'inserted = True');
      assert.strictEqual(cells[1].kind, 'markup');
      assert.deepStrictEqual(cells.map((c) => c.label), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
      assert.deepStrictEqual(cells.map((c) => c.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

      await apply(vscode.NotebookEdit.deleteCells(new vscode.NotebookRange(0, 2)));
      await waitForModel(doc.uri, 8);
      assert.strictEqual(mm().lastModel!.cells[0].preview, 'x = 1');
    });

    test('editing cell text updates its lines', async () => {
      await waitForModel(doc.uri, 9);
      const cell = doc.cellAt(1);
      const we = new vscode.WorkspaceEdit();
      we.insert(cell.document.uri, new vscode.Position(0, 0), '# added comment\n');
      assert.ok(await vscode.workspace.applyEdit(we));
      await waitFor('cell 1 has 3 lines', () => mm().lastModel?.cells[1].lineCount === 3);
      const c = mm().lastModel!.cells[1];
      assert.strictEqual(c.lines.length, 3);
      assert.deepStrictEqual([...new Set(c.lines[0].tokens.map((t) => t.cls))], ['com']);
      assert.strictEqual(c.preview, '# added comment');
    });

    test('adding outputs updates the output summary', async () => {
      await waitForModel(doc.uri, 9);
      const cell = doc.cellAt(3);
      const edit = new vscode.WorkspaceEdit();
      const outputs = [
        new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.stdout('a\nb\nc\n')]),
        new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error(new Error('boom'))]),
      ];
      // Replace the cell with a copy that has outputs (outputs can only be set via replaceCells for non-kernel edits).
      const data = new vscode.NotebookCellData(vscode.NotebookCellKind.Code, cell.document.getText(), 'python');
      data.outputs = outputs;
      edit.set(doc.uri, [vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(3, 4), [data])]);
      assert.ok(await vscode.workspace.applyEdit(edit));
      await waitFor('outputs summarized', () => !!mm().lastModel?.cells[3].outputs);
      const o = mm().lastModel!.cells[3].outputs!;
      assert.strictEqual(o.hasStream, true);
      assert.strictEqual(o.hasError, true);
      assert.ok(o.lines >= 4, `lines ${o.lines}`);
      assert.strictEqual(mm().lastModel!.cells[3].exec, 'error');
    });

    test('showOutputs=false posts a config message', async () => {
      await waitForModel(doc.uri, 9);
      const snap = [...mm().lastPosted];
      await setWs('cellmap.minimap', 'showOutputs', false);
      await waitFor('config showOutputs=false', () =>
        postedSince(snap).some((m) => m.type === 'config' && m.config.showOutputs === false));
      // the model is re-posted for the same document
      await waitFor('model re-posted', () => postedSince(snap).some((m) => m.type === 'model' && m.uri === doc.uri.toString()));
      await setWs('cellmap.minimap', 'showOutputs', undefined);
    });
  });

  test('closing all notebook editors posts an empty message', async () => {
    await showFixture();
    await waitForModel(fixtureUri, 9);
    const snap = [...mm().lastPosted];
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await waitFor('no visible notebook editors', () => vscode.window.visibleNotebookEditors.length === 0);
    await waitFor('empty message', () => postedSince(snap).some((m) => m.type === 'empty' && m.reason === 'noNotebook'));
    assert.strictEqual(mm().lastModel, undefined);

    // re-opening brings the model back
    await showFixture();
    await waitForModel(fixtureUri, 9);
    await waitFor('model posted after reopen', () =>
      postedSince(snap).some((m) => m.type === 'model' && m.uri === fixtureUri.toString()));
  });

  test('hidden view: no model is built; re-showing posts exactly one model', async () => {
    await showFixture();
    await vscode.commands.executeCommand('cellmap.showMinimap');
    await waitForModel(fixtureUri, 9);
    const before = mm().lastModel;
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    const view = (mm() as unknown as { view?: vscode.WebviewView }).view;
    await waitFor('view hidden', () => !view || !view.visible);
    // a change that would rebuild the model while visible
    await setWs('cellmap.cellNumbers', 'startAt', 0);
    await sleep(400);
    assert.strictEqual(mm().lastModel, before, 'no model built while hidden');
    const snap = [...mm().lastPosted];
    await vscode.commands.executeCommand('cellmap.showMinimap');
    await waitFor('model posted after re-show', () => postedSince(snap).some((m) => m.type === 'model'), 15000);
    await waitFor('0-based labels after re-show', () => mm().lastModel?.cells[0].label === '0');
    await sleep(500);
    const models = postedSince(snap).filter((m) => m.type === 'model');
    assert.strictEqual(models.length, 1, `model messages after re-show: ${models.length}`);
  });

  test('fixture notebook is never modified', () => {
    assert.strictEqual(fixtureDoc.isDirty, false);
  });
});
