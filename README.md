# Draw Notes

Handwriting and drawing notebooks inside Obsidian, in the style of OneNote and GoodNotes. Works offline on desktop and mobile.

![Drawing canvas](docs/preview.png)

*Preview captured in a test harness, so toolbar icons appear as short text. In Obsidian they are normal icons.*

Use Draw Notes when you need a handwriting notebook, drawing pages, or PDF annotations. To mark up a Markdown note you already have without editing its text, use [Draw on Notes](https://github.com/tanishdt/draw-on-notes-obsidian#readme).

## Features

| Area | What you get |
| --- | --- |
| Pens | Ball pen, fountain pen, pencil, highlighter. Pressure sensitive with a stylus. 12 colours plus custom, adjustable size |
| Erasers | Whole stroke or partial |
| Shapes | Line, arrow, double arrow, rectangle, ellipse, triangle, diamond, star. Optional fill and dashes |
| Hold for shape | Pause at the end of a rough stroke to snap it to a clean shape |
| Lasso | Select, move, resize, rotate, recolour, duplicate, copy, paste, reorder |
| Text | Text boxes and sticky notes. Double click to edit |
| Images | Insert, paste or drag and drop |
| Ruler | Movable and rotatable. Draw along its edge for straight lines |
| Space tool | Drag to insert or remove vertical space |
| Laser pointer | A fading trail for presenting |
| Pages | A4, A4 landscape, Letter, widescreen or infinite canvas. Thumbnails, duplicate, reorder |
| Paper | Blank, ruled, grid, dotted, Cornell, music. White, cream, dark, black |
| PDF | Import a PDF and write on it. Export your notebook as PDF |
| Export | PNG and SVG per page, PDF for the whole notebook |

## Install

### Manual
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/tanishdt/draw-notes-obsidian/releases/latest).
2. In your vault, create the folder `.obsidian/plugins/draw-notes/` and put the three files in it.
3. In Obsidian, open **Settings > Community plugins**, refresh the list and enable **Draw Notes**.

### BRAT
Add `tanishdt/draw-notes-obsidian` in the BRAT plugin. While this repository is private, BRAT needs a GitHub token with access to it.

## Use

- **New drawing:** click the pen ribbon icon, or run `Draw Notes: New drawing`.
- **Draw inside a note:** run `Draw Notes: New drawing and embed it in this note`.
- **Annotate a PDF:** right click a PDF in the file list and choose `Annotate with Draw Notes`.
- **Page settings:** use the settings button in the bottom bar.

### Embed an existing drawing

````markdown
```draw-notes
Drawings/My sketch.drawnote
page: 1
width: 500
```
````

`page` and `width` are optional. Click the preview to edit. If you rename a drawing, update the path in the block.

## Shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| P | Ball pen | T | Text |
| F | Fountain pen | I | Insert space |
| N | Pencil | K | Laser |
| H | Highlighter | V or hold Space | Pan |
| E | Eraser | R | Ruler |
| L | Lasso | Ctrl/Cmd + Z | Undo |
| S | Shapes | Ctrl/Cmd + Shift + Z | Redo |

Ctrl/Cmd + C, X, V, D and A work on selections. Page Up and Page Down change pages. Ctrl + scroll zooms. Scroll over the ruler to rotate it. Hold Shift to constrain shapes.

## Stylus and touch

Once a stylus is detected, fingers only pan and zoom, so your palm does not leave marks. Two fingers pinch to zoom. Where the device reports them, the pen's eraser end erases and its side button selects. You can change finger drawing in the plugin settings.

## Files and sync

Drawings are saved as `.drawnote` files (JSON, with images stored inside). With Obsidian Sync, turn on **Sync all other types**. Large PDF imports make large files.

## Not included yet

Handwriting to text, handwriting search, audio recording synced to ink, and live collaboration.

## Develop

```bash
npm install
npm run build
```

## Licence

MIT. Stroke outlines use [perfect-freehand](https://github.com/steveruizok/perfect-freehand) (MIT).

## Author

Tanish Vijay, [tanish.digital](https://tanish.digital)

## Usage guide

[Handwrite notes and annotate PDFs](https://tools.tanish.digital/blog/obsidian/draw-notes-obsidian/handwrite-notes-and-annotate-pdfs/). Covers setting up a drawing notebook and marking up a PDF.

## Reuse and attribution

This plugin was created by [Tanish Vijay](https://tanish.digital/). Under the [MIT License](LICENSE), retain the original copyright and license notices in copies and substantial portions of the software.
