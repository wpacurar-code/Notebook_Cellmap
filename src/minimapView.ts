import * as vscode from 'vscode';
import { getCellNumberConfig, getMinimapConfig } from './config';
import { buildLines, ERROR_MIME, STDERR_MIME, STDOUT_MIME, summarizeOutputs, type OutputSummaryInput } from './core/minimapModel';
import { computeLabels } from './core/numbering';
import {
  MAX_OUTPUT_LINES,
  type FromWebview,
  type MCell,
  type MLine,
  type MOutputs,
  type ToWebview,
  type Viewport,
  type WebviewMinimapConfig,
} from './core/protocol';

const DEBOUNCE_MS = 100;
/** Upper bound on the debounce, so streaming output stays live. */
const DEBOUNCE_MAX_WAIT_MS = 500;
const SCROLL_THROTTLE_MS = 50;
/** Ignore visible-range events caused by our own scrolling for this long after a drag. */
const DRAG_ECHO_MS = 250;
const RING_SIZE = 20;
const OUTPUT_SCAN_BYTES = 256 * 1024;

interface CachedSource { sig: string; lines: MLine[]; lineCount: number; preview: string }
interface CachedOutputs { sig: string; outputs: MOutputs | null }

/** lastPosted entry; models are reduced to a summary. */
export type PostedMessage =
  | Exclude<ToWebview, { type: 'model' }>
  | { type: 'model'; version: number; uri: string; cellCount: number };

export class MinimapViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'cellmap.minimap';

  /** Recent messages, oldest first (for tests). */
  readonly lastPosted: PostedMessage[] = [];
  /** Not updated while the view is hidden. */
  lastModel?: { uri: string; cells: MCell[] };
  get isResolved(): boolean { return this.view !== undefined; }

  private view?: vscode.WebviewView;
  private viewDisposables: vscode.Disposable[] = [];
  private readonly disposables: vscode.Disposable[] = [];
  private editor?: vscode.NotebookEditor;
  private modelVersion = 0;
  private readonly sourceCache = new Map<string, CachedSource>();
  private readonly outputCache = new Map<string, CachedOutputs>();
  private modelTimer?: ReturnType<typeof setTimeout>;
  /** See DEBOUNCE_MAX_WAIT_MS. */
  private modelDueBy = 0;
  private scrollTimer?: ReturnType<typeof setTimeout>;
  private pendingScroll?: { index: number; frac: number };
  private lastScrollAt = 0;
  private lastScrollIndex = -1;
  private dragging = false;
  private ignoreViewportUntil = 0;
  private dragEndTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly extensionUri: vscode.Uri) {
    // Tied to the caches, not the view, so closed notebooks don't leak entries.
    this.disposables.push(vscode.workspace.onDidCloseNotebookDocument((nb) => this.dropCache(nb)));
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.disposeView();
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview);

    const d = this.viewDisposables;
    d.push(
      view.webview.onDidReceiveMessage((m: FromWebview) => this.onMessage(m)),
      view.onDidChangeVisibility(() => {
        // Becoming visible needs no post: the webview reloads (no retainContextWhenHidden)
        // and its 'ready' triggers postAll().
        if (!view.visible) {
          this.endDrag();
          this.cancelModelTimer();
        }
      }),
      view.onDidDispose(() => {
        if (this.view === view) {
          this.disposeView();
        }
      }),
      vscode.window.onDidChangeActiveNotebookEditor((e) => this.onActiveEditorChanged(e)),
      vscode.window.onDidChangeVisibleNotebookEditors(() => this.onActiveEditorChanged(vscode.window.activeNotebookEditor)),
      vscode.window.onDidChangeNotebookEditorVisibleRanges((e) => {
        if (e.notebookEditor === this.editor) {
          this.postViewport();
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
        if (this.editor && this.isVisible() && e.textEditor.document.uri.scheme === 'vscode-notebook-cell' &&
            this.editor.notebook.getCells().some((c) => c.document === e.textEditor.document)) {
          this.postViewport();
        }
      }),
      vscode.window.onDidChangeNotebookEditorSelection((e) => {
        if (e.notebookEditor === this.editor) {
          this.postSelection();
        }
      }),
      vscode.workspace.onDidChangeNotebookDocument((e) => {
        if (this.editor && e.notebook === this.editor.notebook) {
          // Structural changes update right away; text and output changes are debounced.
          this.scheduleModel(e.contentChanges.length > 0);
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('cellmap')) {
          this.post({ type: 'config', config: this.webviewConfig() });
          if (e.affectsConfiguration('cellmap.cellNumbers') || e.affectsConfiguration('cellmap.minimap')) {
            this.postModel();
            this.postViewport();
          }
        }
      }),
    );
    this.editor = this.pickEditor(vscode.window.activeNotebookEditor);
  }

  dispose(): void {
    this.disposed = true;
    this.disposeView();
    for (const d of this.disposables.splice(0)) {
      try { d.dispose(); } catch { /* ignore */ }
    }
    this.sourceCache.clear();
    this.outputCache.clear();
  }

  handleMessageForTest(msg: FromWebview): void {
    this.onMessage(msg);
  }

  private disposeView(): void {
    for (const d of this.viewDisposables) {
      try { d.dispose(); } catch { /* ignore */ }
    }
    this.viewDisposables = [];
    this.clearTimers();
    this.view = undefined;
  }

  private endDrag(): void {
    if (this.scrollTimer) { clearTimeout(this.scrollTimer); this.scrollTimer = undefined; }
    if (this.dragEndTimer) { clearTimeout(this.dragEndTimer); this.dragEndTimer = undefined; }
    this.pendingScroll = undefined;
    this.dragging = false;
    this.ignoreViewportUntil = 0;
    this.lastScrollIndex = -1;
  }

  private cancelModelTimer(): void {
    if (this.modelTimer) { clearTimeout(this.modelTimer); this.modelTimer = undefined; }
  }

  private clearTimers(): void {
    this.cancelModelTimer();
    if (this.scrollTimer) { clearTimeout(this.scrollTimer); this.scrollTimer = undefined; }
    if (this.dragEndTimer) { clearTimeout(this.dragEndTimer); this.dragEndTimer = undefined; }
    this.pendingScroll = undefined;
    this.dragging = false;
  }

  private pickEditor(active: vscode.NotebookEditor | undefined): vscode.NotebookEditor | undefined {
    if (active) {
      return active;
    }
    const visible = vscode.window.visibleNotebookEditors;
    // Focus moved to the minimap or a panel: keep the last notebook if it's still visible.
    if (this.editor && visible.includes(this.editor)) {
      return this.editor;
    }
    if (this.editor) {
      // The same document may be shown by a new editor object.
      const same = visible.find((e) => e.notebook === this.editor!.notebook);
      if (same) {
        return same;
      }
    }
    return visible[0];
  }

  private onActiveEditorChanged(active: vscode.NotebookEditor | undefined): void {
    const next = this.pickEditor(active);
    if (next === this.editor) {
      return;
    }
    this.editor = next;
    this.lastScrollIndex = -1;
    this.postAll();
  }

  private dropCache(nb: vscode.NotebookDocument): void {
    for (const cell of nb.getCells()) {
      const k = cell.document.uri.toString();
      this.sourceCache.delete(k);
      this.outputCache.delete(k);
    }
  }

  private isVisible(): boolean {
    return !!this.view && this.view.visible;
  }

  /** Dropped while hidden; 'ready' resends everything. */
  private post(msg: ToWebview): void {
    if (!this.view || !this.view.visible) {
      return;
    }
    void this.view.webview.postMessage(msg);
    this.lastPosted.push(msg.type === 'model'
      ? { type: 'model', version: msg.version, uri: msg.uri, cellCount: msg.cells.length }
      : msg);
    if (this.lastPosted.length > RING_SIZE) {
      this.lastPosted.splice(0, this.lastPosted.length - RING_SIZE);
    }
  }

  private postAll(): void {
    if (this.disposed) {
      return;
    }
    this.post({ type: 'config', config: this.webviewConfig() });
    this.postModel();
    this.postViewport();
  }

  private webviewConfig(): WebviewMinimapConfig {
    return { ...getMinimapConfig(), maxOutputLines: MAX_OUTPUT_LINES };
  }

  private scheduleModel(immediate: boolean): void {
    if (!this.isVisible()) {
      return;
    }
    const now = Date.now();
    if (this.modelTimer) {
      clearTimeout(this.modelTimer);
    } else {
      this.modelDueBy = now + DEBOUNCE_MAX_WAIT_MS;
    }
    const delay = immediate ? 0 : Math.max(0, Math.min(DEBOUNCE_MS, this.modelDueBy - now));
    this.modelTimer = setTimeout(() => {
      this.modelTimer = undefined;
      this.postModel();
      this.postViewport();
    }, delay);
  }

  private postModel(): void {
    this.cancelModelTimer();
    const editor = this.editor;
    if (!editor) {
      this.lastModel = undefined;
      this.post({ type: 'empty', reason: 'noNotebook' });
      return;
    }
    if (!this.isVisible()) {
      return;
    }
    const cells = this.buildModel(editor);
    const uri = editor.notebook.uri.toString();
    this.lastModel = { uri, cells };
    this.post({ type: 'model', version: ++this.modelVersion, uri, cells });
  }

  private postSelection(): void {
    const editor = this.editor;
    if (!editor || !this.isVisible()) {
      return;
    }
    const selected = selectedIndexes(editor);
    if (this.lastModel) {
      const set = new Set(selected);
      for (const c of this.lastModel.cells) {
        c.selected = set.has(c.index);
      }
    }
    this.post({ type: 'selection', selected });
  }

  private postViewport(): void {
    if (!this.editor || !this.isVisible() || this.dragging || Date.now() < this.ignoreViewportUntil) {
      return;
    }
    const viewport = this.computeViewport(this.editor);
    if (viewport) {
      this.post({ type: 'viewport', viewport });
    }
  }

  private buildModel(editor: vscode.NotebookEditor): MCell[] {
    const nb = editor.notebook;
    const cells = nb.getCells();
    const numCfg = getCellNumberConfig();
    const kinds = cells.map((c) => (c.kind === vscode.NotebookCellKind.Code ? 'code' : 'markup') as 'code' | 'markup');
    // Independent of cellNumbers.enabled, like Go to Cell.
    const labels = computeLabels(kinds, { startAt: numCfg.startAt, countMarkdown: numCfg.countMarkdown, format: numCfg.format });
    const selected = new Set(selectedIndexes(editor));
    const live = new Set<string>();

    const out = cells.map((cell, i): MCell => {
      const key = cell.document.uri.toString();
      live.add(key);
      const kind = kinds[i];
      const languageId = cell.document.languageId;

      const srcSig = `${cell.document.version}|${kind}|${languageId}`;
      let src = this.sourceCache.get(key);
      if (!src || src.sig !== srcSig) {
        src = { sig: srcSig, ...buildLines(cell.document.getText(), kind, languageId) };
        this.sourceCache.set(key, src);
      }

      const outSig = outputsSignature(cell);
      let outs = this.outputCache.get(key);
      if (!outs || outs.sig !== outSig) {
        outs = { sig: outSig, outputs: kind === 'code' ? summarizeOutputs(cell.outputs.map(outputInput)) : null };
        this.outputCache.set(key, outs);
      }

      const summary = cell.executionSummary;
      let exec: MCell['exec'] = summary?.success === true ? 'success' : summary?.success === false ? 'error' : 'none';
      if (exec === 'none' && outs.outputs?.hasError) {
        exec = 'error';
      }
      const mc: MCell = {
        index: i,
        label: labels[i],
        kind,
        languageId,
        lineCount: src.lineCount,
        lines: src.lines,
        outputs: outs.outputs,
        exec,
        selected: selected.has(i),
        preview: src.preview,
      };
      if (summary?.executionOrder !== undefined) {
        mc.executionOrder = summary.executionOrder;
      }
      return mc;
    });

    // Evict deleted cells.
    if (this.sourceCache.size > live.size * 2 + 64) {
      for (const k of [...this.sourceCache.keys()]) {
        if (!live.has(k)) { this.sourceCache.delete(k); this.outputCache.delete(k); }
      }
    }
    return out;
  }

  private computeViewport(editor: vscode.NotebookEditor): Viewport | undefined {
    const count = editor.notebook.cellCount;
    if (count === 0) {
      return undefined;
    }
    const ranges = editor.visibleRanges.filter((r) => !r.isEmpty);
    if (!ranges.length) {
      return undefined;
    }
    const startCell = clamp(ranges[0].start, 0, count - 1);
    const endCell = clamp(ranges[ranges.length - 1].end - 1, startCell, count - 1);
    const vp: Viewport = { startCell, startFrac: 0, endCell, endFrac: 1 };

    // Refine with the cell editors' visible ranges when only part of a cell is shown.
    const start = this.cellEditorRange(editor, editor.notebook.cellAt(startCell));
    if (start) {
      vp.startFrac = start.from;
    }
    const end = this.cellEditorRange(editor, editor.notebook.cellAt(endCell));
    if (end) {
      vp.endFrac = end.to;
    }
    if (startCell === endCell && vp.endFrac < vp.startFrac) {
      vp.endFrac = vp.startFrac;
    }
    return vp;
  }

  private cellEditorRange(editor: vscode.NotebookEditor, cell: vscode.NotebookCell): { from: number; to: number } | undefined {
    const te = cellTextEditor(editor, cell);
    if (!te || !te.visibleRanges.length) {
      return undefined;
    }
    const lc = cell.document.lineCount;
    const first = te.visibleRanges[0].start.line;
    const last = te.visibleRanges[te.visibleRanges.length - 1].end.line;
    if (lc <= 1 || (first <= 0 && last >= lc - 1)) {
      return undefined;
    }
    return { from: clamp(first / lc, 0, 1), to: clamp((last + 1) / lc, 0, 1) };
  }

  private onMessage(msg: FromWebview): void {
    if (!msg || typeof msg !== 'object') {
      return;
    }
    switch (msg.type) {
      case 'ready':
        // The previous webview may have been torn down mid-drag, without a final scrollTo.
        this.endDrag();
        this.postAll();
        break;
      case 'revealCell':
        this.revealCell(msg.index, msg.select !== false);
        break;
      case 'revealLine':
        void this.revealLine(msg.index, msg.line);
        break;
      case 'scrollTo':
        this.onScrollTo(msg.index, msg.frac, !!msg.final);
        break;
      case 'wheel':
        this.onWheel(msg.deltaCells);
        break;
    }
  }

  private cellIndex(editor: vscode.NotebookEditor, index: number): number | undefined {
    const count = editor.notebook.cellCount;
    if (!count || !Number.isFinite(index)) {
      return undefined;
    }
    return clamp(Math.floor(index), 0, count - 1);
  }

  private revealCell(index: number, select: boolean): void {
    const editor = this.editor;
    const i = editor && this.cellIndex(editor, index);
    if (!editor || i === undefined) {
      return;
    }
    const range = new vscode.NotebookRange(i, i + 1);
    if (select) {
      editor.selections = [range];
    }
    editor.revealRange(range, vscode.NotebookEditorRevealType.AtTop);
  }

  private async revealLine(index: number, line: number): Promise<void> {
    const editor = this.editor;
    const i = editor && this.cellIndex(editor, index);
    if (!editor || i === undefined) {
      return;
    }
    this.revealCell(i, true);
    const cell = editor.notebook.cellAt(i);
    if (cell.kind !== vscode.NotebookCellKind.Code) {
      return;
    }
    const ln = clamp(Math.floor(line) || 0, 0, Math.max(0, cell.document.lineCount - 1));
    try {
      await vscode.window.showTextDocument(cell.document, {
        viewColumn: editor.viewColumn,
        selection: new vscode.Range(ln, 0, ln, 0),
        preserveFocus: false,
      });
    } catch {
      // best effort
    }
  }

  private onScrollTo(index: number, frac: number, final: boolean): void {
    this.dragging = !final;
    this.pendingScroll = { index, frac };
    if (this.dragEndTimer) {
      clearTimeout(this.dragEndTimer);
      this.dragEndTimer = undefined;
    }
    if (final) {
      if (this.scrollTimer) {
        clearTimeout(this.scrollTimer);
        this.scrollTimer = undefined;
      }
      this.flushScroll(true);
      this.ignoreViewportUntil = Date.now() + DRAG_ECHO_MS;
      this.dragEndTimer = setTimeout(() => {
        this.dragEndTimer = undefined;
        this.ignoreViewportUntil = 0;
        this.postViewport();
      }, DRAG_ECHO_MS + 20);
      return;
    }
    const wait = SCROLL_THROTTLE_MS - (Date.now() - this.lastScrollAt);
    if (wait <= 0) {
      this.flushScroll(false);
    } else if (!this.scrollTimer) {
      this.scrollTimer = setTimeout(() => {
        this.scrollTimer = undefined;
        this.flushScroll(false);
      }, wait);
    }
  }

  private flushScroll(final: boolean): void {
    const p = this.pendingScroll;
    this.pendingScroll = undefined;
    const editor = this.editor;
    const i = p && editor && this.cellIndex(editor, p.index);
    if (!p || !editor || i === undefined) {
      return;
    }
    this.lastScrollAt = Date.now();
    // Always repeat the final one: outputs rendered during the drag may have moved the cell.
    if (final || i !== this.lastScrollIndex) {
      this.lastScrollIndex = i;
      editor.revealRange(new vscode.NotebookRange(i, i + 1), vscode.NotebookEditorRevealType.AtTop);
    }
    if (final) {
      this.lastScrollIndex = -1;
      const frac = clamp(p.frac || 0, 0, 1);
      if (frac > 0) {
        const cell = editor.notebook.cellAt(i);
        const te = cellTextEditor(editor, cell);
        if (te) {
          const line = clamp(Math.floor(frac * cell.document.lineCount), 0, cell.document.lineCount - 1);
          // At the end, revealing an already visible last line could scroll back up.
          const atEnd = frac >= 1 && i === editor.notebook.cellCount - 1;
          if (!atEnd || !te.visibleRanges.some((r) => r.start.line <= line && line <= r.end.line)) {
            te.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
          }
        }
      }
    }
  }

  private onWheel(deltaCells: number): void {
    const editor = this.editor;
    if (!editor || !Number.isFinite(deltaCells) || deltaCells === 0) {
      return;
    }
    const first = editor.visibleRanges[0]?.start ?? 0;
    const i = this.cellIndex(editor, first + Math.trunc(deltaCells));
    if (i !== undefined) {
      editor.revealRange(new vscode.NotebookRange(i, i + 1), vscode.NotebookEditorRevealType.AtTop);
    }
  }

  private html(webview: vscode.Webview): string {
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'minimap.css'));
    const layoutJs = webview.asWebviewUri(vscode.Uri.joinPath(media, 'layout.js'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'minimap.js'));
    const nonce = makeNonce();
    const csp = [
      `default-src 'none'`,
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
      `base-uri 'none'`,
      `form-action 'none'`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link nonce="${nonce}" rel="stylesheet" href="${css}">
<title>Notebook Map</title>
</head>
<body>
<div id="root" class="mm-root">
  <canvas id="map" class="mm-canvas" tabindex="0" role="img" aria-label="Notebook map"></canvas>
  <div id="empty" class="mm-empty" hidden>
    <div class="mm-empty-icon" aria-hidden="true"><span></span><span></span><span></span></div>
    <div class="mm-empty-text">Open a notebook to see its map</div>
  </div>
  <div id="tip" class="mm-tip" role="tooltip" hidden></div>
</div>
<script nonce="${nonce}" src="${layoutJs}"></script>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function makeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The text editor for `cell` in `editor`; split editors can show the same cell twice. */
function cellTextEditor(editor: vscode.NotebookEditor, cell: vscode.NotebookCell): vscode.TextEditor | undefined {
  const matches = vscode.window.visibleTextEditors.filter((t) => t.document === cell.document);
  const same = matches.find((t) => t.viewColumn !== undefined && t.viewColumn === editor.viewColumn);
  if (same) {
    return same;
  }
  // Without a column they can't be told apart, so only accept a single match.
  return matches.length === 1 && matches[0].viewColumn === undefined ? matches[0] : undefined;
}

function selectedIndexes(editor: vscode.NotebookEditor): number[] {
  const out = new Set<number>();
  const count = editor.notebook.cellCount;
  for (const r of editor.selections) {
    for (let i = r.start; i < Math.min(r.end, count); i++) {
      out.add(i);
    }
  }
  return [...out].sort((a, b) => a - b);
}

function outputsSignature(cell: vscode.NotebookCell): string {
  let s = `${cell.outputs.length}`;
  for (const o of cell.outputs) {
    s += "|";
    for (const it of o.items) {
      s += `:${it.mime}/${it.data.byteLength}`;
    }
  }
  return s;
}

const TEXT_PRIORITY = [ERROR_MIME, STDOUT_MIME, STDERR_MIME, 'text/plain', 'text/markdown', 'application/json', 'text/html'];

function outputInput(output: vscode.NotebookCellOutput): OutputSummaryInput {
  const mimes = output.items.map((i) => i.mime);
  if (mimes.some((m) => m.startsWith('image/'))) {
    return { mimes, textLines: 0 };
  }
  let item: vscode.NotebookCellOutputItem | undefined;
  for (const m of TEXT_PRIORITY) {
    item = output.items.find((i) => i.mime === m);
    if (item) { break; }
  }
  item = item ?? output.items[0];
  return { mimes, textLines: item ? countItemLines(item) : 1 };
}

function countItemLines(item: vscode.NotebookCellOutputItem): number {
  const data = item.data;
  const n = Math.min(data.byteLength, OUTPUT_SCAN_BYTES);
  if (item.mime === ERROR_MIME) {
    try {
      const err = JSON.parse(new TextDecoder().decode(data)) as { name?: string; message?: string; stack?: string };
      const stack = err.stack || `${err.name ?? ''}: ${err.message ?? ''}`;
      return countNewlines(stack) + 1;
    } catch {
      return 3;
    }
  }
  if (item.mime === 'text/html') {
    // DataFrames & friends: approximate by table rows.
    const text = new TextDecoder().decode(data.subarray(0, n));
    const rows = text.match(/<tr[\s>]/gi)?.length ?? 0;
    return rows > 0 ? rows : Math.max(1, Math.ceil(text.replace(/<[^<>]*>/g, '').trim().length / 80));
  }
  let lines = 1;
  for (let i = 0; i < n && lines <= MAX_OUTPUT_LINES; i++) {
    if (data[i] === 0x0a) { lines++; }
  }
  if (n > 0 && data[n - 1] === 0x0a && lines > 1) { lines--; }
  return lines;
}

function countNewlines(s: string): number {
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) { c++; }
  }
  return c;
}
