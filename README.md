# Super PDF

Figma plugin with two tools:

- **Compress PDF** exports selected frames, components, and instances to a smaller PDF while preserving vector text and artwork.
- **Import PDF** brings PDF pages into Figma as editable layers, with text, vectors, images, and masks, and can match colors and sizes to your design system's variables.

Everything runs on your computer. The plugin has no network access, and files are never uploaded.

https://github.com/user-attachments/assets/ad06c311-1dfe-4fe4-932e-f706a923de3a

## Install

Requires **Figma Desktop**. The repository includes the ready-to-run plugin in `dist/`; Node.js and a build step are not needed to install it.

1. Download and extract the repository, or clone it from GitHub.
2. In a Figma Design file, choose **Plugins → Development → Import plugin from manifest**.
3. Select the root `manifest.json`, then run **Super PDF**.

Keep `manifest.json` and the `dist` folder together. If you move the folder, reimport its manifest from the new location.

## Compress PDF

Run **Super PDF** and choose **Compress PDF**. Select frames, components, or component instances, set their order, choose compression, and export.

- **Output:** one PDF file with a separate page for each selected frame, component, or instance, in the listed order.
- **Presets:** Balanced, Smallest, High quality, or Lossless. Custom DPI and quality are available. Image resolution is measured at the largest use of each shared image.
- **Local processing:** original frames stay unchanged. If compression does not reduce size, the native export is returned.
- **Vector compression:** large drawing streams are processed in bounded chunks. Balanced, Smallest, and High quality compact path coordinates with maximum page-space errors of 0.01, 0.02, and 0.001 PDF points respectively; text strings, colors, and transforms stay intact. Lossless preserves decoded drawing bytes.
- **Repeated shapes:** Figma writes text as outlines, so the same letter can repeat thousands of times. Balanced, Smallest, and High quality store each repeated filled outline once and place it by reference, within the same maximum errors. Text and artwork stay vector, and searchable text is unchanged.
- **Long pages:** each selected item uses native PDF export without an arbitrary pixel-height limit. Frames retain their original size, vector artwork, and listed order.
- **Large selections:** the plugin compresses native exports in batches and joins them into one PDF. The combined native exports can exceed 200 MiB. The limits are 300 frames, 200 MiB for any individual native frame, and 256 MiB for the compressed output. Figma must be able to export each frame.

## Import PDF

Run **Super PDF** and choose **Import PDF**. Drop a PDF or choose one, pick the pages, and import. Each page becomes a frame named after its page number, placed beside your view.

- **Editable layers:** text, shapes, gradients, and images become Figma layers. Each block of text becomes one text layer, with its line spacing, alignment, paragraph spacing, and superscripts such as m² kept. Illustrator PDFs are the main target.
- **Fonts:** text uses your fonts in Figma. For a missing font, pick a replacement; weight and italic carry over, and the summary lists every replacement.
- **Masks:** clipping that only crops artwork is applied directly, so layers stay easy to select. Real cut-outs and opacity masks become Figma masks.
- **Design systems:** check **This file** and any libraries added to the file. Colors bind to a variable only when the difference can't be seen, and text sizes and stroke widths only when they match exactly. When two systems match, the one higher in the list wins. Pick a variable mode to match against, and select the layers whose colors had no match. Text styles come from this file. Reading library variables uses Figma's team library permission.
- **Images:** import as **Images** to place each page as one picture that looks exactly like the PDF.
- **Not converted:** repeating patterns and mesh gradients are filled with grey, and text drawn with custom glyph shapes (Type 3 fonts) is left out. The summary says when this happens.
- **Your file stays the same:** the PDF is read on your computer and never changed.

## Development

Requires **Node.js 20.19+** and Google Chrome for browser tests.

```sh
npm ci
npm run verify
npm run check:distribution
```

Rebuild with `npm run build` after code changes and commit the updated `dist` files with the source. CI checks the code and tests, confirms the manifest's runtime files are tracked, and rejects bundles that differ from a fresh build.

Tests cover PDF import (text paragraphs, fonts, masks, gradients, images, design-system matching, and the import screens), components and instances, page order and dimensions, large vector streams, transform-aware coordinate precision, repeated shapes, the Figma message flow, cancellation and retry, worker fallback, PDF drawing commands, transparency masks, image placement, and the output size guard.

[Third-party notices](THIRD_PARTY_NOTICES.md).
