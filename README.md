# DH Forge

Figma plugin with two tools:

- **Compress PDF** exports selected frames, components, and instances to a smaller PDF while preserving vector text and artwork.
- **Import** brings PDF, Illustrator (AI), Photoshop (PSD), EPS, PNG, and JPG files into Figma as editable layers, with text, vectors, images, and masks, and can bind spacing, corners, and border widths to your design system's tokens.

Everything runs on your computer. The plugin has no network access, and files are never uploaded.

## Install

Requires **Figma Desktop**. The repository includes the ready-to-run plugin in `dist/`; Node.js and a build step are not needed to install it.

1. Download and extract the repository, or clone it from GitHub.
2. In a Figma Design file, choose **Plugins → Development → Import plugin from manifest**.
3. Select the root `manifest.json`, then run **DH Forge**.

Keep `manifest.json` and the `dist` folder together. If you move the folder, reimport its manifest from the new location.

## Compress PDF

Run **DH Forge** and choose **Compress PDF**. Select frames, components, or component instances, set their order and image settings, and export.

- **Output:** one PDF file with a separate page for each selected frame, component, or instance, in the listed order.
- **Image settings:** image resolution (72–600 DPI, 144 by default) and image quality (40–100%, 82 by default). Image resolution is measured at the largest use of each shared image.
- **Local processing:** original frames stay unchanged. If compression does not reduce size, the native export is returned.
- **Vector compression:** large drawing streams are processed in bounded chunks. Path coordinates are compacted with a maximum page-space error of 0.01 PDF points; text strings, colors, and transforms stay intact.
- **Repeated shapes:** Figma writes text as outlines, so the same letter can repeat thousands of times. Each repeated filled outline is stored once and placed by reference, within the same maximum error. Text and artwork stay vector, and searchable text is unchanged.
- **Long pages:** each selected item uses native PDF export without an arbitrary pixel-height limit. Frames retain their original size, vector artwork, and listed order.
- **Large selections:** the plugin compresses native exports in batches and joins them into one PDF. The combined native exports can exceed 200 MiB. The limits are 300 frames, 200 MiB for any individual native frame, and 256 MiB for the compressed output. Figma must be able to export each frame.

## Import

Run **DH Forge** and choose **Import**. Drop a file or choose one, pick the pages or artboards, and import. Each page or artboard becomes a frame placed beside your view.

| File | How it imports |
| --- | --- |
| **PDF** | Each page becomes a frame named after its page number. |
| **Illustrator (AI)** | Read through the PDF copy Illustrator saves inside the file, one frame per artboard. A file saved without **Create PDF Compatible File** can't be read; the plugin says how to save it again. |
| **EPS** | Turned into a PDF on your computer by a bundled copy of Ghostscript, then imported like one. Illustrator's RGB colors and artboards are kept, and lines saved as outlines become lines again. |
| **Photoshop (PSD, PSB)** | Layers become Figma layers: text layers as editable text, shape layers as vectors, pixel layers as images, with groups, masks, and the layer effects Figma has. Each artboard becomes a frame. Smart objects become images, adjustment layers are left out, and hidden layers are included only if you ask. |
| **PNG, JPG** | Read as a design, see below. |
| **InDesign** | Export a PDF from InDesign first (**File › Export › Adobe PDF (Print)**). |

The details below apply to every format.

- **Editable layers:** text, shapes, gradients, and images become Figma layers. Each block of text becomes one text layer, with its line spacing, alignment, paragraph spacing, and superscripts such as m² kept. Illustrator PDFs are the main target.
- **Fonts:** text uses your fonts in Figma. For a missing font, pick a replacement; weight and italic carry over, and the summary lists every replacement.
- **Masks:** clipping that only crops artwork is applied directly, so layers stay easy to select. Real cut-outs and opacity masks become Figma masks.
- **Auto layout:** a rectangle that holds only text and small icons, in one row or one column, becomes an auto-layout frame with the PDF's padding, gap, and alignment. Each corner can be square or rounded, as on a bar rounded at one end. The frame keeps the PDF box's exact width and height. A box inside a box becomes a frame inside a frame. A line that crosses a box stays on top of the frame, unless it runs through the box's text. This happens with or without a design system.
- **Design systems:** check **This file** and any libraries added to the file, or **None**. The plugin does the rest.
  - **Padding and gaps** take spacing variables, **corner radius** takes radius variables, and **border widths** take border-width variables, whichever is closest. A component's or a state's values, such as a button's padding, are never used. These values keep their own sizes only when the system has no such variables.
  - **Colors** of fills, borders, and text stay as in the PDF. They aren't bound to variables.
  - **Text** keeps the PDF's font and size too. It isn't bound to text styles or variables.
  - **Modes:** for each variable collection with modes, such as Light and Dark, the plugin picks the mode in which most of the page's corner radii and border widths are found exactly, or the default mode on a tie. It sets that mode on the imported page, so the page shows the values it was matched against.
  - When two systems match exactly, the one higher in the list wins.
  - Reading library variables uses Figma's team library permission.
- **Images:** import as **Images** to place each page or artboard as one picture that looks exactly like the file. A Photoshop file needs **Maximize PSD and PSB File Compatibility** turned on for this.
- **Not converted:** repeating patterns and mesh gradients are filled with grey, and text drawn with custom glyph shapes (Type 3 fonts) is left out. The summary says when this happens.
- **Your file stays the same:** the file is read on your computer and never changed.

### PNG and JPG

A picture becomes an editable design, on your computer, with no AI service or cost:

- **Text** is read with a bundled copy of Tesseract (English) and becomes text layers, grouped into paragraphs with their size, color, alignment, and line spacing. Bold headings are detected where the picture makes it clear. Pick the font under **Text in the picture**; Inter is the default.
- **Flat areas** become shapes. Rectangles, rounded or square, become boxes, and a box that holds text can become an auto-layout frame.
- **Lines and dots** become strokes, dashed lines, and circles.
- **Everything else**, such as photos, icons, and detailed artwork, stays a picture cut from the original.
- **Size:** the frame's size follows the resolution saved in the file. A 144 dpi Retina screenshot imports at half its pixel size; a picture with no resolution imports one pixel to one point.
- **Check the text:** text read from pixels can have a few wrong letters, especially in small type. The summary reminds you.

## Development

Requires **Node.js 20.19+** and Google Chrome for browser tests.

```sh
npm ci
npm run verify
npm run check:distribution
```

Rebuild with `npm run build` after code changes and commit the updated `dist` files with the source. CI checks the code and tests, confirms the manifest's runtime files are tracked, and rejects bundles that differ from a fresh build.

Tests cover import (PDF text paragraphs, fonts, masks, gradients, images, design-system matching, Illustrator artboards, EPS conversion, Photoshop layers, picture resolution and text re-reading, and the import screens), components and instances, page order and dimensions, large vector streams, transform-aware coordinate precision, repeated shapes, the Figma message flow, cancellation and retry, worker fallback, PDF drawing commands, transparency masks, image placement, and the output size guard.

[Third-party notices](THIRD_PARTY_NOTICES.md).
