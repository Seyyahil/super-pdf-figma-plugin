DH Forge bundles these open-source libraries:

- pdf-lib 1.17.1 — MIT — https://github.com/Hopding/pdf-lib
- @pdf-lib/standard-fonts 1.0.0 — MIT — https://github.com/Hopding/standard-fonts
- pako 2.1.0 — MIT and Zlib — https://github.com/nodeca/pako
- PDF.js (pdfjs-dist) 6.5.438 — Apache-2.0 — https://github.com/mozilla/pdf.js
- ag-psd 34.2.3 — MIT — https://github.com/Agamnentzar/ag-psd
- base64-js 1.5.1 — MIT — https://github.com/beatgammit/base64-js
- fzstd 0.1.1 — MIT — https://github.com/101arrowz/fzstd
- Tesseract OCR 5, compiled to WebAssembly by tesseract.js-core 7.0.0 — Apache-2.0 — Copyright the Tesseract and tesseract.js authors — reads text in PNG and JPG pictures. Source: https://github.com/tesseract-ocr/tesseract and https://github.com/naptha/tesseract.js-core. Licence: licenses/tesseract.txt. The WebAssembly build also contains Leptonica (BSD-2-Clause), libpng, zlib, libjpeg (based in part on the work of the Independent JPEG Group), LibTIFF and libwebp; their notices are in licenses/ocr-libraries.txt.
- Tesseract's English model (tessdata_best, integer) — Apache-2.0 — packaged by @tesseract.js-data/eng 1.0.0 (MIT). Modified for DH Forge: its word list is removed when the plugin is built (scripts/tessdata.mjs). Notices: licenses/ocr-libraries.txt.
- Ghostscript (GhostPDL) 10.06.0, compiled to WebAssembly by @okathira/ghostpdl-wasm 1.1.0 — AGPL-3.0-or-later — Copyright Artifex Software, Inc. — converts EPS files to PDF. Source: https://github.com/ArtifexSoftware/ghostpdl and, for the WebAssembly build, https://github.com/okathira/ghostpdl-wasm
  Modified for DH Forge: when the plugin is built (scripts/ghostscript-rom.mjs), files are removed from Ghostscript's built-in file system: the fonts listed in src/import/ghostscript.js (URW Palatino, Bookman, New Century Schoolbook, Avant Garde, Zapf Chancery and Helvetica Narrow) and the DroidSansFallback.ttf CJK fallback font. A font map passed at run time sends those fonts to Ghostscript's Helvetica and Times. Ghostscript's code is unchanged.

Their license notices are retained in the compiled JavaScript. Build and test tools are development dependencies only. Complete license texts are also included in the packaged licenses directory.
