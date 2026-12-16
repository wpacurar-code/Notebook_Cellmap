import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { CellmapTestApi } from '../../src/extension';

const EXTENSION_ID = 'wpacurar-code.notebook-cellmap';
const SECTION = 'cellmap.cellNumbers';
const SETTING_KEYS = ['enabled', 'startAt', 'countMarkdown', 'format', 'inlineBadge'] as const;
/** Fixture layout: m c m c c c m c c */
const FIXTURE_KINDS = ['m', 'c', 'm', 'c', 'c', 'c', 'm', 'c', 'c'];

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

function cfg(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration(SECTION);
}

async function setWs(key: string, value: unknown): Promise<void> {
  await cfg().update(key, value, vscode.ConfigurationTarget.Workspace);
}

async function clearAllSettings(): Promise<void> {
  for (const key of SETTING_KEYS) {
    const inspected = cfg().inspect(key);
    if (inspected?.workspaceValue !== undefined) {
      await cfg().update(key, undefined, vscode.ConfigurationTarget.Workspace);
    }
    if (inspected?.globalValue !== undefined) {
      await cfg().update(key, undefined, vscode.ConfigurationTarget.Global);
    }
  }
}

function statusTexts(api: CellmapTestApi, nb: vscode.NotebookDocument): string[][] {
  return nb.getCells().map((c) => api.cellNumbers.provideItemsForTest(c).map((i) => i.text));
}

function tooltipText(t: string | vscode.MarkdownString | undefined): string {
  if (t === undefined) {
    return '';
  }
  return typeof t === 'string' ? t : t.value;
}

suite('Cell numbers', () => {
  let api: CellmapTestApi;
  let fixtureUri: vscode.Uri;
  let fixtureDoc: vscode.NotebookDocument;
  let settingsFile: string | undefined;
  let settingsDirExisted = true;
  let settingsFileExisted = true;

  async function showFixture(): Promise<vscode.NotebookEditor> {
    return vscode.window.showNotebookDocument(fixtureDoc);
  }

  /** Waits until the extension reports default-config status items for the fixture. */
  async function waitForDefaults(): Promise<void> {
    await waitFor('default numbering', () => {
      const t = statusTexts(api, fixtureDoc);
      return t.every((items, i) => items.length === 1 && items[0] === `$(symbol-number) ${i + 1}`);
    });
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
    assert.ok(api && api.cellNumbers, 'activate() should return the test API');
    await clearAllSettings();
  });

  teardown(async () => {
    await clearAllSettings();
  });

  suiteTeardown(async () => {
    await clearAllSettings();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // Do not leave test/fixtures/.vscode/settings.json behind.
    if (settingsFile && !settingsFileExisted && fs.existsSync(settingsFile)) {
      fs.rmSync(settingsFile, { force: true });
    }
    const dir = settingsFile ? path.dirname(settingsFile) : undefined;
    if (dir && !settingsDirExisted && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  });

  test('built-in ipynb serializer loads the fixture', () => {
    assert.strictEqual(fixtureDoc.notebookType, 'jupyter-notebook');
    assert.strictEqual(fixtureDoc.cellCount, 9);
    const kinds = fixtureDoc.getCells().map((c) => (c.kind === vscode.NotebookCellKind.Markup ? 'm' : 'c'));
    assert.deepStrictEqual(kinds, FIXTURE_KINDS);
  });

  test('commands are registered', async () => {
    const all = await vscode.commands.getCommands(true);
    for (const id of ['cellmap.goToCell', 'cellmap.toggleCellNumbers', 'cellmap.toggleInlineBadges', 'cellmap.showMinimap']) {
      assert.ok(all.includes(id), `${id} should be registered`);
    }
  });

  test('status bar item per cell with defaults', async () => {
    await waitForDefaults();
    for (const cell of fixtureDoc.getCells()) {
      const items = api.cellNumbers.provideItemsForTest(cell);
      assert.strictEqual(items.length, 1, `cell ${cell.index} should have one item`);
      const item = items[0];
      assert.strictEqual(item.text, `$(symbol-number) ${cell.index + 1}`);
      assert.strictEqual(item.alignment, vscode.NotebookCellStatusBarAlignment.Left);
      const command = typeof item.command === 'string' ? item.command : item.command?.command;
      assert.strictEqual(command, 'cellmap.goToCell');
      const tip = tooltipText(item.tooltip);
      assert.ok(tip.includes('of 9'), `tooltip "${tip}" should mention "of 9"`);
      assert.ok(tip.includes(`Cell ${cell.index + 1} `), `tooltip "${tip}" should mention the cell number`);
    }
  });

  test('getLabels / getNumbers match defaults', async () => {
    await waitForDefaults();
    assert.deepStrictEqual(api.cellNumbers.getLabels(fixtureDoc), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    assert.deepStrictEqual(api.cellNumbers.getNumbers(fixtureDoc), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  test('countMarkdown=false numbers only code cells', async () => {
    await setWs('countMarkdown', false);
    await waitFor('markdown cells unnumbered', () => api.cellNumbers.getLabels(fixtureDoc)[0] === null);
    assert.deepStrictEqual(api.cellNumbers.getLabels(fixtureDoc), [null, '1', null, '2', '3', '4', null, '5', '6']);
    const texts = statusTexts(api, fixtureDoc);
    fixtureDoc.getCells().forEach((cell, i) => {
      if (cell.kind === vscode.NotebookCellKind.Markup) {
        assert.deepStrictEqual(texts[i], [], `markdown cell ${i} should have no item`);
      }
    });
    const codeTexts = texts.filter((_, i) => FIXTURE_KINDS[i] === 'c');
    assert.deepStrictEqual(
      codeTexts,
      [1, 2, 3, 4, 5, 6].map((n) => [`$(symbol-number) ${n}`]),
    );
    const tip = tooltipText(api.cellNumbers.provideItemsForTest(fixtureDoc.cellAt(1))[0].tooltip);
    assert.ok(tip.includes('of 6'), `tooltip "${tip}" should use the code-cell total`);
  });

  test('startAt=0', async () => {
    await setWs('startAt', 0);
    await waitFor('0-based numbering', () => api.cellNumbers.getLabels(fixtureDoc)[0] === '0');
    assert.deepStrictEqual(api.cellNumbers.getLabels(fixtureDoc), ['0', '1', '2', '3', '4', '5', '6', '7', '8']);
    assert.strictEqual(api.cellNumbers.provideItemsForTest(fixtureDoc.cellAt(0))[0].text, '$(symbol-number) 0');
  });

  test('format "{n}/{total}"', async () => {
    await setWs('format', '{n}/{total}');
    await waitFor('format applied', () => api.cellNumbers.getLabels(fixtureDoc)[0] === '1/9');
    assert.strictEqual(api.cellNumbers.provideItemsForTest(fixtureDoc.cellAt(8))[0].text, '$(symbol-number) 9/9');
  });

  test('format "Cell {n}" and format without {n} falls back', async () => {
    await setWs('format', 'Cell {n}');
    await waitFor('Cell {n}', () => api.cellNumbers.getLabels(fixtureDoc)[2] === 'Cell 3');
    await setWs('format', 'nope');
    await waitFor('fallback to {n}', () => api.cellNumbers.getLabels(fixtureDoc)[2] === '3');
  });

  test('enabled=false hides every item', async () => {
    await setWs('enabled', false);
    await waitFor('items hidden', () => statusTexts(api, fixtureDoc).every((t) => t.length === 0));
    // labels are independent of `enabled` (used by goToCell / minimap)
    assert.deepStrictEqual(api.cellNumbers.getLabels(fixtureDoc)[0], '1');
    await setWs('enabled', undefined);
    await waitForDefaults();
  });

  test('config change fires onDidChangeCellStatusBarItems', async () => {
    let fired = 0;
    const sub = api.cellNumbers.provider.onDidChangeCellStatusBarItems!(() => fired++);
    try {
      await setWs('startAt', 0);
      await waitFor('change event', () => fired > 0);
    } finally {
      sub.dispose();
    }
  });

  test('goToCell with a numeric argument selects that cell', async () => {
    const editor = await showFixture();
    await waitForDefaults();
    await vscode.commands.executeCommand('cellmap.goToCell', 4);
    assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), fixtureUri.toString());
    assert.strictEqual(editor.selections[0].start, 3);
    assert.strictEqual(vscode.window.activeNotebookEditor?.selections[0].start, 3);

    await vscode.commands.executeCommand('cellmap.goToCell', '9');
    assert.strictEqual(editor.selections[0].start, 8);

    // unknown number: selection unchanged
    await vscode.commands.executeCommand('cellmap.goToCell', 42);
    assert.strictEqual(editor.selections[0].start, 8);
  });

  test('goToCell respects countMarkdown=false and startAt=0', async () => {
    const editor = await showFixture();
    await setWs('countMarkdown', false);
    await waitFor('code-only numbering', () => api.cellNumbers.getLabels(fixtureDoc)[0] === null);
    await vscode.commands.executeCommand('cellmap.goToCell', 4);
    assert.strictEqual(editor.selections[0].start, 5, '4th code cell is at index 5');

    await setWs('startAt', 0);
    await waitFor('0-based code-only numbering', () => api.cellNumbers.getLabels(fixtureDoc)[1] === '0');
    await vscode.commands.executeCommand('cellmap.goToCell', 0);
    assert.strictEqual(editor.selections[0].start, 1);
  });

  test('goToCell without an argument opens a picker; accepting selects the cell', async () => {
    const editor = await showFixture();
    editor.selections = [new vscode.NotebookRange(0, 1)];
    // Not awaited: resolves when the picker hides.
    const done = vscode.commands.executeCommand('cellmap.goToCell');
    await sleep(500);
    await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
    await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
    await sleep(100);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    await done;
    assert.strictEqual(editor.selections[0].start, 2);
  });

  test('goToCell picker: escape leaves the selection alone', async () => {
    const editor = await showFixture();
    editor.selections = [new vscode.NotebookRange(1, 2)];
    const done = vscode.commands.executeCommand('cellmap.goToCell');
    await sleep(500);
    await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
    await sleep(100);
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    await done;
    assert.strictEqual(editor.selections[0].start, 1);
  });

  test('toggleCellNumbers flips the enabled setting', async () => {
    await waitForDefaults();
    await vscode.commands.executeCommand('cellmap.toggleCellNumbers');
    await waitFor('enabled=false', () => cfg().get('enabled') === false);
    await waitFor('items hidden', () => statusTexts(api, fixtureDoc).every((t) => t.length === 0));
    await vscode.commands.executeCommand('cellmap.toggleCellNumbers');
    await waitFor('enabled=true', () => cfg().get('enabled') === true);
    await waitForDefaults();
  });

  test('toggleCellNumbers writes to Workspace when a workspace value exists', async () => {
    await setWs('enabled', true);
    await vscode.commands.executeCommand('cellmap.toggleCellNumbers');
    await waitFor('enabled=false', () => cfg().get('enabled') === false);
    assert.strictEqual(cfg().inspect('enabled')?.workspaceValue, false);
  });

  test('toggleInlineBadges flips the inlineBadge setting', async () => {
    await vscode.commands.executeCommand('cellmap.toggleInlineBadges');
    await waitFor('inlineBadge=true', () => cfg().get('inlineBadge') === true);
    await vscode.commands.executeCommand('cellmap.toggleInlineBadges');
    await waitFor('inlineBadge=false', () => cfg().get('inlineBadge') === false);
  });

  test('inline badges can be enabled without errors (best effort)', async () => {
    await showFixture();
    await setWs('inlineBadge', true);
    await waitFor('inlineBadge=true', () => cfg().get('inlineBadge') === true);
    await sleep(200);
    // Cell editors are only materialised when rendered; just make sure nothing broke.
    const cellEditors = vscode.window.visibleTextEditors.filter((e) => e.document.uri.scheme === 'vscode-notebook-cell');
    console.log(`    (inline badge test: ${cellEditors.length} visible cell editors)`);
    assert.deepStrictEqual(api.cellNumbers.getLabels(fixtureDoc)[0], '1');
    await setWs('format', 'Cell {n}');
    await waitFor('format applied with badges on', () => api.cellNumbers.getLabels(fixtureDoc)[0] === 'Cell 1');
    await setWs('inlineBadge', undefined);
  });

  suite('structure edits (untitled notebook)', () => {
    let doc: vscode.NotebookDocument;

    setup(async () => {
      const cells = FIXTURE_KINDS.map((k, i) =>
        k === 'm'
          ? new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, `# heading ${i}`, 'markdown')
          : new vscode.NotebookCellData(vscode.NotebookCellKind.Code, `x = ${i}`, 'python'),
      );
      doc = await vscode.workspace.openNotebookDocument('jupyter-notebook', new vscode.NotebookData(cells));
      await vscode.window.showNotebookDocument(doc);
    });

    teardown(async () => {
      // Revert and close the untitled notebook so nothing prompts to save.
      if (vscode.window.activeNotebookEditor?.notebook === doc) {
        await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      }
    });

    async function apply(...edits: vscode.NotebookEdit[]): Promise<void> {
      const we = new vscode.WorkspaceEdit();
      we.set(doc.uri, edits);
      assert.ok(await vscode.workspace.applyEdit(we), 'applyEdit should succeed');
    }

    test('untitled copy starts numbered 1..9', () => {
      assert.strictEqual(doc.isUntitled, true);
      assert.deepStrictEqual(api.cellNumbers.getLabels(doc), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    });

    test('inserting a cell at 0 shifts numbers; deleting it restores them', async () => {
      const firstOld = doc.cellAt(0);
      let fired = 0;
      const sub = api.cellNumbers.provider.onDidChangeCellStatusBarItems!(() => fired++);
      try {
        await apply(
          vscode.NotebookEdit.insertCells(0, [
            new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'inserted = True', 'python'),
          ]),
        );
        await waitFor('cell inserted', () => doc.cellCount === 10);
        await waitFor('items-changed event after insert', () => fired > 0);

        assert.strictEqual(api.cellNumbers.provideItemsForTest(doc.cellAt(0))[0].text, '$(symbol-number) 1');
        assert.strictEqual(api.cellNumbers.provideItemsForTest(firstOld)[0].text, '$(symbol-number) 2');
        const tip = tooltipText(api.cellNumbers.provideItemsForTest(doc.cellAt(9))[0].tooltip);
        assert.ok(tip.includes('Cell 10 of 10'), `tooltip "${tip}"`);
        assert.deepStrictEqual(api.cellNumbers.getLabels(doc), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);

        fired = 0;
        await apply(vscode.NotebookEdit.deleteCells(new vscode.NotebookRange(0, 1)));
        await waitFor('cell deleted', () => doc.cellCount === 9);
        await waitFor('items-changed event after delete', () => fired > 0);
        assert.strictEqual(api.cellNumbers.provideItemsForTest(firstOld)[0].text, '$(symbol-number) 1');
        assert.deepStrictEqual(api.cellNumbers.getLabels(doc), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
      } finally {
        sub.dispose();
      }
    });

    test('replacing a markdown cell with a code cell renumbers (same cell count)', async () => {
      await setWs('countMarkdown', false);
      await waitFor('code-only numbering', () => api.cellNumbers.getLabels(doc)[0] === null);
      assert.deepStrictEqual(api.cellNumbers.getLabels(doc), [null, '1', null, '2', '3', '4', null, '5', '6']);

      await apply(
        vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(0, 1), [
          new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'now_code = 1', 'python'),
        ]),
      );
      await waitFor('cell 0 is code', () => doc.cellAt(0).kind === vscode.NotebookCellKind.Code);
      await waitFor('renumbered', () => api.cellNumbers.getLabels(doc)[0] === '1');
      assert.deepStrictEqual(api.cellNumbers.getLabels(doc), ['1', '2', null, '3', '4', '5', null, '6', '7']);
      const tip = tooltipText(api.cellNumbers.provideItemsForTest(doc.cellAt(1))[0].tooltip);
      assert.ok(tip.includes('of 7'), `tooltip "${tip}"`);
    });

    test('editing cell text does not change numbering', async () => {
      const cell = doc.cellAt(1);
      const we = new vscode.WorkspaceEdit();
      we.insert(cell.document.uri, new vscode.Position(0, 0), '# comment\n');
      assert.ok(await vscode.workspace.applyEdit(we));
      assert.deepStrictEqual(api.cellNumbers.getLabels(doc), ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
      const tip = tooltipText(api.cellNumbers.provideItemsForTest(cell)[0].tooltip);
      assert.ok(tip.includes('2 lines'), `tooltip "${tip}" should reflect the new line count`);
    });
  });
});
