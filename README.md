# Notebook Cellmap

A VS Code extension that adds cell numbers and a minimap to notebooks. Works with Jupyter and any other notebook type.

## Features

**Cell numbers**
- Shown in each cell's status bar, with an optional inline badge.
- **Go to Cell…** lists every cell with a live preview. Click a cell number or press `Ctrl+Alt+G` (`Cmd+Alt+G` on macOS) while no cell is being edited.

**Minimap**
- Opens in the secondary sidebar from the map button in the notebook toolbar, or with **Cellmap: Show Notebook Minimap**.
- Shows code, headings, outputs and each cell's last run result, in your theme's colors.
- Click a cell or line to jump to it. Drag the slider, scroll, or use ↑/↓ to move around.

## Install

Requires VS Code 1.150+ and Node.js. Not on the Marketplace, so build it from source:

```bash
git clone https://github.com/wpacurar-code/Notebook_Cellmap.git
cd Notebook_Cellmap
npm ci --ignore-scripts
npm run package
code --install-extension notebook-cellmap-0.1.0.vsix
```

## Privacy and security

Runs entirely locally.

## Settings

| Setting | Default | Description |
|---|---|---|
| `cellmap.cellNumbers.enabled` | `true` | Show cell numbers |
| `cellmap.cellNumbers.startAt` | `1` | First cell number (0 or 1) |
| `cellmap.cellNumbers.countMarkdown` | `true` | Number markdown cells too |
| `cellmap.cellNumbers.format` | `{n}` | Label format, e.g. `Cell {n}` or `{n}/{total}` |
| `cellmap.cellNumbers.inlineBadge` | `false` | Show a badge before each cell's first line |
| `cellmap.minimap.scale` | `proportional` | `proportional` scrolls with the notebook; `fit` shows all of it at once |
| `cellmap.minimap.showOutputs` | `true` | Draw outputs |
| `cellmap.minimap.showCellNumbers` | `true` | Draw cell numbers |

## Development

Press **F5** to launch a window with the extension loaded and the sample notebooks in `test/fixtures`.

```bash
npm run watch       # recompile on save
npm run test:unit   # run npm run compile first
npm test            # unit + integration tests (downloads VS Code)
```

```
src/extension.ts     entry point
src/cellNumbers.ts   status bar numbers and badges
src/commands.ts      Go to Cell, toggles
src/minimapView.ts   minimap webview provider
src/core/            numbering, tokenizer, layout, messages (no vscode import)
media/               webview renderer (canvas)
test/harness/        renders the minimap in a browser; options are listed in preview.html
```

`media/minimap.js` isn't bundled, so it duplicates the layout code in `src/core/minimapModel.ts`. Keep the two in sync.

## License

[MIT](LICENSE)
