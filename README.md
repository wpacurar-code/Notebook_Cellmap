# Notebook Cellmap

Cell numbers on every notebook cell, plus a live **minimap** for notebooks (VS Code has a minimap for code files but not for notebooks).

Personal extension, not published to the Marketplace. Requires VS Code 1.150+.

<p>
  <img src="images/minimap-dark.png" alt="Minimap, dark theme" width="280">
  &nbsp;&nbsp;
  <img src="images/minimap-light.png" alt="Minimap, light theme" width="280">
</p>

## Features

### Cell numbers
- Each cell's status bar (the strip under the cell) shows its number, e.g. `# 3`. Hovering it shows *Cell 3 of 12 · python · 18 lines*.
- Click the number, press **Ctrl+Alt+G** (when the cursor isn't inside a cell editor), or use the `#` button in the notebook toolbar to open **Go to Cell…**. It's a quick pick that lists every cell with its first line and previews each cell as you move through the list. You can also type a number.
- Optional inline badge: a small numbered pill drawn before the first line of each cell (`cellmap.cellNumbers.inlineBadge`).
- Works for every notebook type (Jupyter `.ipynb` and others).

### Notebook minimap
- Lives in the **right-hand (secondary) sidebar**. Open it with the map button in the notebook toolbar or **Cellmap: Show Notebook Minimap**.
- Every cell is drawn as a card showing its number, the code/markdown glyph, its execution order `[n]`, and a green or red dot for the last run's result.
- Code lines are drawn as minimap bars colored by token type (keywords, strings, numbers, functions, comments) using your theme's colors, so it works in dark, light and high contrast themes.
- Markdown headings show as bold bars, with the heading text in the card header so sections are easy to spot.
- Outputs are previewed: text as striped blocks, images as thumbnails, errors in red.
- The translucent slider shows which part of the notebook is on screen.
- **Navigation:**
  - Click a cell to jump to it.
  - Click a code line to jump to that line.
  - Drag the slider or use the mouse wheel to scroll.
  - With the map focused, ↑/↓ move between cells.
  - Hover a cell for a tooltip with details.

## Settings

| Setting | Default | |
|---|---|---|
| `cellmap.cellNumbers.enabled` | `true` | Show cell numbers in the status bar |
| `cellmap.cellNumbers.startAt` | `1` | Number of the first cell (0 or 1) |
| `cellmap.cellNumbers.countMarkdown` | `true` | Number markdown cells too (off = code cells only) |
| `cellmap.cellNumbers.format` | `{n}` | Label format, e.g. `Cell {n}` or `{n}/{total}` |
| `cellmap.cellNumbers.inlineBadge` | `false` | Also draw a badge before the first line of each cell |
| `cellmap.minimap.scale` | `proportional` | `proportional` scrolls the map with the notebook; `fit` squeezes the whole notebook into view |
| `cellmap.minimap.showOutputs` | `true` | Draw cell outputs in the map |
| `cellmap.minimap.showCellNumbers` | `true` | Draw cell numbers in the map |

Commands (all under **Cellmap:** in the command palette): *Go to Cell…*, *Toggle Cell Numbers*, *Toggle Inline Cell Number Badges*, *Show Notebook Minimap*.

## Install / update

The extension is installed from a local `.vsix` file.

```bash
npm install
npm run package                                   # builds notebook-cellmap-<version>.vsix
code --install-extension notebook-cellmap-0.1.0.vsix
```

Uninstall with `code --uninstall-extension local.notebook-cellmap`.

## Develop

- Open this folder in VS Code and press **F5** ("Run Extension"). A new window opens with the extension loaded and `test/fixtures/sample.ipynb` ready to open.
- `npm run watch` recompiles on save.
- `npm run test:unit` runs the fast pure-logic tests (node:test).
- `npm test` compiles and runs the unit tests, then the integration tests inside a downloaded VS Code.
- `test/harness/preview.html` renders the minimap webview outside VS Code with sample data. Open it in a browser and add `?theme=light`, `?scale=fit`, `?big=1` (500 cells) or `?selftest=1` to the URL to try the variants.

### Layout

```
src/extension.ts        activation, wiring
src/cellNumbers.ts      status bar provider + inline badges
src/commands.ts         Go to Cell, toggles
src/minimapView.ts      webview view provider, syncs with the active notebook
src/core/               pure logic: numbering, tokenizer, minimap model/layout, message protocol
media/minimap.js|css    canvas renderer running in the webview
test/unit|integration   node:test unit tests, VS Code integration tests (mocha)
```

## Limitations

- VS Code only tells extensions which *cells* are visible, not the exact scroll position, so the minimap slider follows the notebook cell by cell, and dragging scrolls cell by cell.
- The minimap colors code with a lightweight built-in tokenizer, so they won't exactly match your editor's syntax highlighting.
