import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { Font, FontNames, Encodings } from '@pdf-lib/standard-fonts';
import { writePsd } from 'ag-psd';
import { detect } from '../src/import/formats.js';
import { pixelScale } from '../src/import/image.js';
import { reread } from '../src/import/raster.js';
import { epsToPdf, unpack, LEFT_OUT } from '../src/import/ghostscript.js';
import { PDFDocument, PDFDict, PDFName, PDFRawStream, PDFOperator, PDFHexString, beginText, endText, setFontAndSize, moveText, showText, StandardFonts, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath, concatTransformationMatrix, drawObject, moveTo, lineTo, appendBezierCurve, fill, stroke, setFillingRgbColor, setStrokingRgbColor, setLineWidth, closePath } from 'pdf-lib';

// A page with one of everything the importer reads, at known positions.
// A superscript figure the PDF calls "2", as Illustrator writes m²: the font
// draws ², its text map says 2.
async function superscriptFixture() {
  const doc = await PDFDocument.create(), page = doc.addPage([100, 50]), n = PDFName.of;
  const sans = await readFile('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf');
  const toUnicode = doc.context.register(doc.context.stream('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Sup def /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def 1 begincodespacerange <00> <FF> endcodespacerange 4 beginbfchar <20> <0020> <32> <0032> <6D> <006D> <B2> <0032> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end'));
  page.node.setFontDictionary(n('FSup'), doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'LiberationSans', FirstChar: 32, LastChar: 255, Widths: Array(224).fill(556), Encoding: 'WinAnsiEncoding', ToUnicode: toUnicode,
    FontDescriptor: doc.context.obj({ Type: 'FontDescriptor', FontName: 'LiberationSans', Flags: 32, FontBBox: [-200, -300, 1200, 1000], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 700, StemV: 80, FontFile2: doc.context.register(doc.context.flateStream(sans, { Length1: sans.length })) }) })));
  page.pushOperators(beginText(), setFontAndSize('FSup', 9), moveText(20, 20), showText(PDFHexString.of('32206DB2')), endText());
  return doc.save();
}

// A rounded rectangle whose corners are each drawn as two curves.
function splitRounded(x, y, w, h, r) {
  const arc = (cx, cy, from) => [1, 2].map(j => { const at = a => [cx + r * Math.cos(a * Math.PI / 180), cy + r * Math.sin(a * Math.PI / 180)], p = at(from + 45 * j), q = at(from + 45 * (j - 1)); return appendBezierCurve(q[0], q[1], p[0], p[1], p[0], p[1]); });
  return [moveTo(x + r, y), lineTo(x + w - r, y), ...arc(x + w - r, y + r, -90), lineTo(x + w, y + h - r), ...arc(x + w - r, y + h - r, 0),
    lineTo(x + r, y + h), ...arc(x + r, y + h - r, 90), lineTo(x, y + r), ...arc(x + r, y + r, 180), closePath()];
}
// Shapes that are boxes and shapes that aren't, each in its own color.
async function boxFixture() {
  const doc = await PDFDocument.create(), page = doc.addPage([200, 200]), k = 0.5523;
  const rounded = (x, y, w, h, r, corners = [1, 1, 1, 1]) => {
    const arc = (on, cx, cy, ex, ey, c1, c2) => on ? [appendBezierCurve(...c1, ...c2, ex, ey)] : [lineTo(cx, cy), lineTo(ex, ey)];
    const [bl, br, tr, tl] = corners.map(c => c ? r : 0);
    return [moveTo(x + bl, y), lineTo(x + w - br, y), ...arc(br, x + w, y, x + w, y + br, [x + w - br + k * br, y], [x + w, y + br - k * br]),
      lineTo(x + w, y + h - tr), ...arc(tr, x + w, y + h, x + w - tr, y + h, [x + w, y + h - tr + k * tr], [x + w - tr + k * tr, y + h]),
      lineTo(x + tl, y + h), ...arc(tl, x, y + h, x, y + h - tl, [x + tl - k * tl, y + h], [x, y + h - tl + k * tl]),
      lineTo(x, y + bl), ...arc(bl, x, y, x + bl, y, [x, y + bl - k * bl], [x + bl - k * bl, y]), closePath()];
  };
  page.pushOperators(
    setFillingRgbColor(0.2, 0.4, 1), ...rounded(10, 10, 80, 30, 8), fill(),
    setFillingRgbColor(0.9, 0.9, 0.9), rectangle(100, 10, 60, 30), fill(),
    setFillingRgbColor(0.1, 0.6, 0.3), ...rounded(10, 60, 80, 24, 12), fill(),
    setFillingRgbColor(0.6, 0.1, 0.6), ...rounded(100, 60, 60, 30, 8, [0, 0, 1, 1]), fill(),
    setFillingRgbColor(0.3, 0.3, 0.3), rectangle(100, 120, 8, 8), fill(),
    setFillingRgbColor(1, 0.5, 0), moveTo(10, 120), lineTo(60, 120), lineTo(35, 160), closePath(), fill(),
    setFillingRgbColor(0.8, 0.8, 0.8), moveTo(110, 140), lineTo(190, 140), lineTo(190, 170), lineTo(100, 170), closePath(), fill(),
    setFillingRgbColor(0.4, 0.2, 0), ...splitRounded(10, 165, 80, 30, 10), fill());
  return doc.save();
}

async function importFixture() {
  const doc = await PDFDocument.create(), page = doc.addPage([400, 300]), font = await doc.embedFont(StandardFonts.Helvetica), n = PDFName.of;
  page.drawRectangle({ x: 20, y: 20, width: 100, height: 50, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: 20, y: 100, width: 100, height: 50, borderColor: rgb(0, 0, 1), borderWidth: 2, borderDashArray: [4, 2] });
  page.drawRectangle({ x: 140, y: 20, width: 40, height: 40, color: rgb(0, 0.5, 0), opacity: 0.5 });
  page.drawRectangle({ x: 300, y: 250, width: 10, height: 10, color: rgb(0.2, 0.2, 0.2) });
  page.drawRectangle({ x: 320, y: 250, width: 10, height: 10, color: rgb(0.2, 0.2, 0.2) });
  page.drawText('Hello\nWorld', { x: 30, y: 250, size: 12, lineHeight: 18, font, color: rgb(0, 0, 0) });
  // One text block as Illustrator writes it: a bigger lead-in on the first
  // line, and a footnote mark set small and raised after the last word.
  const say = (text, x, y, size) => page.drawText(text, { x, y, size, font, color: rgb(0, 0, 0) });
  say('Lead', 90, 215, 13.5); say(' acts as an', 90 + font.widthOfTextAtSize('Lead', 13.5), 215, 11.5);
  say('agonist that binds', 90, 196, 11.5); say('the receptor.', 90, 177, 11.5);
  say('1', 90 + font.widthOfTextAtSize('the receptor.', 11.5), 180.8, 6.7);
  // A centred box of criteria: a heading with space after it, bullets with
  // spaces left at their ends, a wrapped line moved right by half a hanging
  // indent, and a stray space set small after it.
  const centred = (text, y, shift = 0) => say(text, 312 - font.widthOfTextAtSize(text.trimEnd(), 9) / 2 + shift, y, 9);
  centred('Key criteria:', 92); centred('• Adults: 18 years ', 76.1); centred('• BMI 30 or more ', 65.3); centred('with a condition', 54.5, 3);
  say(' ', 315 + font.widthOfTextAtSize('with a condition', 9) / 2, 57, 5);
  const image = doc.context.register(PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 2, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }), new Uint8Array([255, 0, 0, 0, 0, 255])));
  page.node.setXObject(n('Pic'), image);
  const shading = doc.context.register(doc.context.obj({ ShadingType: 2, ColorSpace: 'DeviceRGB', Coords: [200, 100, 300, 100], Function: { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 0], C1: [0, 0, 1], N: 1 }, Extend: [true, true] }));
  page.node.Resources().set(n('Shading'), doc.context.obj({ Sh1: shading }));
  // An opacity mask as Illustrator writes one: a black backdrop with a white
  // window in it. Only the window shows what's painted under the mask.
  const maskArt = doc.context.register(doc.context.stream('0 g 210 70 50 20 re f 1 g 225 72 20 16 re f', { Type: 'XObject', Subtype: 'Form', BBox: [210, 70, 260, 90], Group: { S: 'Transparency', CS: 'DeviceGray' } }));
  page.node.setExtGState(n('GSm'), doc.context.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: maskArt } }));
  // What it masks is a group that turns masks off inside itself, as
  // Illustrator writes it: the mask still covers the whole group.
  page.node.setXObject(n('Under'), doc.context.register(doc.context.stream('/GSoff gs 0.65 0.2 0.48 rg 210 70 50 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [210, 70, 260, 90], Group: { S: 'Transparency' }, Resources: { ExtGState: { GSoff: doc.context.obj({ Type: 'ExtGState', SMask: 'None' }) } } })));
  // An inverted mask with a half-grey window: Illustrator's Invert Mask is a
  // transfer function. Turning masks off inside its artwork, as Illustrator
  // does, must not lose it.
  page.node.setExtGState(n('GSoff'), doc.context.obj({ Type: 'ExtGState', SMask: 'None' }));
  const grayArt = doc.context.register(doc.context.stream('/GSoff gs 0 g 130 70 50 20 re f 0.5 g 145 72 20 16 re f', { Type: 'XObject', Subtype: 'Form', BBox: [130, 70, 180, 90], Group: { S: 'Transparency', CS: 'DeviceGray' }, Resources: { ExtGState: { GSoff: doc.context.obj({ Type: 'ExtGState', SMask: 'None' }) } } }));
  const invert = doc.context.register(doc.context.stream('{1 exch sub}', { FunctionType: 4, Domain: [0, 1], Range: [0, 1] }));
  page.node.setExtGState(n('GSi'), doc.context.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: grayArt, TR: invert } }));
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(80, 0, 0, 40, 200, 20), drawObject('Pic'), popGraphicsState(),
    pushGraphicsState(), rectangle(200, 100, 100, 50), clip(), endPath(), PDFOperator.of('sh', [n('Sh1')]), popGraphicsState(),
    // Outlined lettering as Illustrator writes it: outlines that curve back to
    // their start with no close, an open one, and a stray move that draws nothing.
    pushGraphicsState(), setFillingRgbColor(0.5, 0, 0.5), moveTo(200, 250), appendBezierCurve(220, 270, 240, 270, 260, 250), appendBezierCurve(240, 230, 220, 230, 200, 250),
    moveTo(210, 250), lineTo(215, 255), lineTo(220, 250), moveTo(300, 200), fill(), popGraphicsState(),
    pushGraphicsState(), setStrokingRgbColor(0, 0.6, 0.6), moveTo(20, 200), lineTo(60, 200), lineTo(60, 220), stroke(), popGraphicsState(),
    // Clips as Illustrator nests them. This one only trims past the page edge.
    pushGraphicsState(), rectangle(350, 0, 50, 100), clip(), endPath(), setFillingRgbColor(1, 0.5, 0), rectangle(360, 10, 80, 30), fill(), popGraphicsState(),
    // The inner clip only trims what the outer one already cuts; the outer one really crops.
    pushGraphicsState(), rectangle(140, 100, 40, 30), clip(), endPath(), rectangle(130, 100, 50, 30), clip(), endPath(), setFillingRgbColor(0.5, 0.5, 0), rectangle(120, 105, 50, 20), fill(), popGraphicsState(),
    // A clip on a stroke's own outline cuts the outer half of the stroke.
    pushGraphicsState(), rectangle(330, 130, 40, 20), clip(), endPath(), setStrokingRgbColor(0.6, 0, 0), setLineWidth(4), rectangle(330, 130, 40, 20), stroke(), popGraphicsState(),
    // A photo cropped by a rectangle.
    pushGraphicsState(), rectangle(40, 160, 40, 20), clip(), endPath(), concatTransformationMatrix(80, 0, 0, 40, 20, 150), drawObject('Pic'), popGraphicsState(),
    // A photo turned 30° and cropped by a rectangle.
    pushGraphicsState(), rectangle(310, 170, 50, 40), clip(), endPath(), concatTransformationMatrix(69.282, 40, -20, 34.641, 300, 160), drawObject('Pic'), popGraphicsState(),
    // A photo cut to a triangle: a real mask.
    pushGraphicsState(), moveTo(10, 260), lineTo(60, 260), lineTo(35, 295), closePath(), clip(), endPath(), concatTransformationMatrix(50, 0, 0, 35, 10, 260), drawObject('Pic'), popGraphicsState(),
    // A gradient-filled triangle, written as a gradient painted through a triangle clip.
    pushGraphicsState(), moveTo(320, 260), lineTo(380, 260), lineTo(350, 295), closePath(), clip(), endPath(), PDFOperator.of('sh', [n('Sh1')]), popGraphicsState(),
    pushGraphicsState(), PDFOperator.of('gs', [n('GSm')]), drawObject('Under'), popGraphicsState(),
    pushGraphicsState(), PDFOperator.of('gs', [n('GSi')]), setFillingRgbColor(0, 0.5, 0.5), rectangle(130, 70, 50, 20), fill(), popGraphicsState());
  return doc.save();
}

// A Photoshop file with one of each kind of layer, written with ag-psd.
const pixels = (w, h, f) => { const data = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4); return { width: w, height: h, data }; };
const knot = (x, y, inX = x, inY = y, outX = x, outY = y) => ({ linked: false, points: [inX, inY, x, y, outX, outY] });
const square = (x0, y0, x1, y1) => [knot(x0, y0), knot(x1, y0), knot(x1, y1), knot(x0, y1)];
function roundedKnots(x, y, w, h, r) {
  const k = 0.5523 * r;
  return [knot(x + r, y, x + r - k, y), knot(x + w - r, y, x + w - r, y, x + w - r + k, y), knot(x + w, y + r, x + w, y + r - k), knot(x + w, y + h - r, x + w, y + h - r, x + w, y + h - r + k),
    knot(x + w - r, y + h, x + w - r + k, y + h), knot(x + r, y + h, x + r, y + h, x + r - k, y + h), knot(x, y + h - r, x, y + h - r + k), knot(x, y + r, x, y + r, x, y + r - k)];
}
function psdFixture() {
  const shape = (name, color, paths, extra = {}) => ({ name, vectorFill: { type: 'color', color }, vectorMask: { paths }, ...extra });
  const text = (name, value, transform, style, extra = {}) => ({ name, text: { text: value, transform, style, ...extra } });
  const half = pixels(60, 20, x => [x < 30 ? 255 : 0, 0, 0, 255]);
  return writePsd({
    width: 400, height: 300, imageData: pixels(400, 300, () => [250, 250, 250, 255]),
    children: [
      { name: 'Background', top: 0, left: 0, bottom: 300, right: 400, imageData: pixels(400, 300, () => [250, 250, 250, 255]) },
      { name: 'Photo', top: 20, left: 20, bottom: 70, right: 120, imageData: pixels(100, 50, (x, y) => [x * 2, y * 4, 100, 255]), opacity: 0.8, blendMode: 'multiply' },
      shape('Card', { r: 30, g: 90, b: 200 }, [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: roundedKnots(20, 100, 200, 60, 12) }],
        { effects: { dropShadow: [{ enabled: true, size: { units: 'Pixels', value: 8 }, distance: { units: 'Pixels', value: 4 }, angle: 90, useGlobalLight: false, color: { r: 0, g: 0, b: 0 }, opacity: 0.5, blendMode: 'multiply' }] } }),
      { name: 'Stripe', clipping: true, top: 100, left: 0, bottom: 130, right: 400, imageData: pixels(400, 30, (x, y) => [255, y * 8, 0, 255]) },
      text('Title', 'Sign up', [1, 0, 0, 1, 30, 132], { font: { name: 'Inter-Bold' }, fontSize: 20, fillColor: { r: 255, g: 255, b: 255 }, tracking: 50 }),
      { name: 'Copy', children: [
        { ...text('Draft note', 'Draft', [1, 0, 0, 1, 20, 216], { font: { name: 'Roboto-Regular' }, fontSize: 16 }), hidden: true },
        text('Body', 'Some longer body text that wraps in its box.', [1, 0, 0, 1, 200, 240], { font: { name: 'Roboto-Regular' }, fontSize: 14, fillColor: { r: 20, g: 20, b: 20 } }, { shapeType: 'box', boxBounds: [0, 0, 180, 50], paragraphStyle: { justification: 'center' } }),
      ] },
      shape('Ring', { r: 0, g: 160, b: 80 }, [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: square(250, 20, 330, 80) }, { open: false, operation: 'subtract', fillRule: 'non-zero', knots: square(270, 40, 310, 60) }]),
      shape('Dots', { r: 200, g: 0, b: 120 }, [{ open: false, operation: 'combine', fillRule: 'non-zero', knots: square(340, 20, 350, 30) }, { open: false, operation: 'combine', fillRule: 'non-zero', knots: square(360, 20, 370, 30) }]),
      { name: 'Levels', adjustment: { type: 'brightness/contrast', brightness: 10, contrast: 0 } },
      { name: 'Faded', top: 180, left: 20, bottom: 200, right: 80, imageData: half, mask: { top: 180, left: 20, bottom: 200, right: 80, defaultColor: 0, imageData: pixels(60, 20, x => x < 30 ? [255, 255, 255, 255] : [0, 0, 0, 255]) } },
    ],
  }, { generateThumbnail: false });
}

let browser, page, server, url, reader;
const files = new Map();
before(async () => {
  const bundle = await build({ entryPoints: ['src/import/read.js'], bundle: true, write: false, format: 'iife', globalName: 'Reader', platform: 'browser', target: 'chrome110', logLevel: 'error' });
  files.set('/read.js', Buffer.from(bundle.outputFiles[0].text));
  files.set('/fixture.pdf', Buffer.from(await importFixture()));
  files.set('/ui.html', await readFile('dist/ui.html'));
  files.set('/blocked-ui.html', files.get('/ui.html'));
  const psd = await build({ entryPoints: ['src/import/psd.js'], bundle: true, write: false, format: 'iife', globalName: 'Psd', platform: 'browser', target: 'chrome110', logLevel: 'error' });
  files.set('/psd.js', Buffer.from(psd.outputFiles[0].text));
  files.set('/fixture.psd', Buffer.from(psdFixture()));
  server = createServer((req, res) => {
    if (req.url === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<script src="/read.js"></script>'); return; }
    const file = files.get(req.url); if (!file) { res.writeHead(404); res.end(); return; }
    if (req.url === '/blocked-ui.html') res.setHeader('Content-Security-Policy', "worker-src 'none'");
    res.setHeader('Content-Type', req.url.endsWith('.html') ? 'text/html' : req.url.endsWith('.pdf') ? 'application/pdf' : 'text/javascript'); res.end(file);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ ...(process.env.CRISP_TEST_BROWSER ? { executablePath: process.env.CRISP_TEST_BROWSER } : { channel: 'chrome' }), headless: true });
  page = await browser.newPage(); await page.goto(url);
  reader = await page.evaluate(async () => { const pdf = await Reader.openPdf(new Uint8Array(await (await fetch('/fixture.pdf')).arrayBuffer())); return { pages: pdf.pages, fonts: await pdf.fonts, scene: await Reader.readPage(pdf.doc, 1) }; });
});
after(async () => { await browser?.close(); server?.closeAllConnections(); await new Promise(r => server?.close(r)); });

const near = (actual, expected, label, tolerance = 0.02) => expected.forEach((v, i) => assert.ok(Math.abs(actual[i] - v) <= tolerance, `${label}: ${JSON.stringify(actual)} should be ${JSON.stringify(expected)}`));
const all = nodes => nodes.flatMap(n => [n, ...all(n.children || [])]);

test('the reader puts shapes, text, images and gradients where the PDF draws them, top-left origin', () => {
  const { pages, fonts, scene } = reader, nodes = all(scene.nodes);
  assert.deepEqual(pages, [{ n: 1, width: 400, height: 300 }]);
  assert.deepEqual(fonts, [['Helvetica']]);
  const red = nodes.find(n => n.type === 'path' && n.fill?.color === '#ff0000');
  near(red.bounds, [20, 230, 120, 280], 'filled rectangle');
  const dashed = nodes.find(n => n.type === 'path' && n.stroke);
  assert.equal(dashed.fill, null); assert.equal(dashed.stroke.color, '#0000ff'); assert.equal(dashed.strokeWeight, 2); assert.deepEqual(dashed.dash, [4, 2]);
  const faded = nodes.find(n => n.type === 'path' && n.fill?.color === '#008000');
  assert.equal(faded.fill.opacity, 0.5);
  const text = nodes.find(n => n.type === 'text');
  assert.deepEqual(text.segments.map(s => s.text), ['Hello', '\nWorld']);
  assert.equal(text.segments[0].font, 'Helvetica'); assert.equal(text.segments[0].size, 12); assert.equal(text.lineHeight, 18); assert.equal(text.align, 'LEFT');
  near(text.origin, [30, 50], 'first baseline');
  const image = nodes.find(n => n.type === 'image');
  near(image.matrix, [80, 0, 0, -40, 200, 280], 'image placement');
  assert.ok(scene.images[image.id].length > 50, 'The image is encoded for Figma');
  const shape = nodes.find(n => n.type === 'path' && n.fill?.type === 'LINEAR');
  near(shape.bounds, [200, 150, 300, 200], 'The gradient fills its clip’s rectangle, with no mask');
  const gradient = shape.fill;
  assert.equal(gradient.type, 'LINEAR'); near(gradient.from, [200, 200], 'gradient start'); near(gradient.to, [300, 200], 'gradient end');
  assert.deepEqual(gradient.stops.map(s => s[1]), ['#ffff00', '#0000ff']);
});

test('a text block stays one layer: a bigger lead-in and a raised footnote mark keep it together', () => {
  const texts = all(reader.scene.nodes).filter(n => n.type === 'text');
  assert.deepEqual(texts.map(t => t.segments.map(s => s.text).join('')), ['Hello\nWorld', 'Lead acts as an\nagonist that binds\nthe receptor.¹', 'Key criteria:\n• Adults: 18 years\n• BMI 30 or more\nwith a condition']);
  const block = texts[1], mark = block.segments[block.segments.length - 1];
  assert.equal(block.lineHeight, 19); assert.equal(block.align, 'LEFT'); near(block.origin, [90, 85], 'first baseline');
  assert.deepEqual([block.segments[0].size, block.segments[1].size], [13.5, 11.5], 'The lead-in keeps its size');
  assert.equal(mark.text, '¹'); assert.equal(mark.size, 11.5, 'The mark is a superscript character at the text’s size');
});

test('a centred box is one layer: the gap under its heading is paragraph spacing, line-end spaces go, and widths come from the letters', async () => {
  const helvetica = Font.load(FontNames.Helvetica), plain = text => [...text].reduce((w, ch) => w + helvetica.getWidthOfGlyph(Encodings.WinAnsi.encodeUnicodeCodePoint(ch.codePointAt(0)).name), 0) * 9 / 1000;
  const box = all(reader.scene.nodes).find(n => n.type === 'text' && n.segments[0].text.startsWith('Key'));
  assert.equal(box.align, 'CENTER'); assert.equal(box.lineHeight, 10.8); assert.deepEqual(box.spacing, [5.1, 0, 0]);
  near([(box.left + box.right) / 2], [313.5], 'centre of the letters, half the indent included', 1.6);
  near(box.widths, ['Key criteria:', '• Adults: 18 years', '• BMI 30 or more', 'with a condition'].map(plain), 'each line’s width, without its end spaces', 0.02);
});

test('a digit drawn with the font’s superscript figure comes in as one, even when the PDF calls it a plain digit', async () => {
  files.set('/super.pdf', Buffer.from(await superscriptFixture()));
  const texts = await page.evaluate(async () => { const pdf = await Reader.openPdf(new Uint8Array(await (await fetch('/super.pdf')).arrayBuffer())); return (await Reader.readPage(pdf.doc, 1)).nodes.filter(n => n.type === 'text').map(n => n.segments.map(s => s.text).join('')); });
  assert.deepEqual(texts, ['2 m²'], 'The plain 2 stays a 2');
});

test('rectangles are known as boxes, each corner square or rounded on its own; other shapes are not', async () => {
  files.set('/boxes.pdf', Buffer.from(await boxFixture()));
  const paths = await page.evaluate(async () => { const pdf = await Reader.openPdf(new Uint8Array(await (await fetch('/boxes.pdf')).arrayBuffer())); return (await Reader.readPage(pdf.doc, 1)).nodes.filter(n => n.type === 'path').map(n => [n.fill.color, n.box ?? null]); });
  assert.deepEqual(Object.fromEntries(paths), { '#3366ff': { radii: [8, 8, 8, 8] }, '#e6e6e6': { radii: [0, 0, 0, 0] }, '#1a994c': { radii: [12, 12, 12, 12] }, '#991a99': { radii: [8, 8, 0, 0] },
    '#663300': { radii: [10, 10, 10, 10] }, '#4c4c4c': null, '#ff8000': null, '#cccccc': null },
    'Rounded, square, pill, top-rounded and two-curve-cornered boxes; a tiny square, a triangle and a diagonal end are not boxes');
});

test('soft masks become masks over what they cover; their own artwork is never painted', () => {
  const nodes = all(reader.scene.nodes), masks = nodes.filter(n => n.type === 'softmask');
  assert.equal(masks.length, 2);
  // White on black is a plain shape mask: just the window.
  const [art, ...under] = masks[0].children;
  assert.equal(art.mask, true, 'The mask’s artwork comes first'); assert.equal(masks[0].luminance, false);
  assert.deepEqual(art.children.map(n => n.fill.color), ['#ffffff']);
  near(art.children[0].bounds, [225, 212, 245, 228], 'the window in the mask');
  assert.deepEqual(all(under).filter(n => n.type === 'path').map(n => n.fill.color), ['#a6337a'], 'What the mask covers is inside it');
  // Inverted grey stays a luminance mask, its colors turned: the backdrop and the black become white, the grey window dark grey.
  const [gray, ...covered] = masks[1].children;
  assert.equal(masks[1].luminance, true);
  assert.deepEqual(gray.children.map(n => n.fill.color), ['#ffffff', '#ffffff', '#7f7f7f']);
  assert.deepEqual(covered.map(n => n.fill.color), ['#008080']);
  assert.deepEqual(nodes.filter(n => n.type === 'path' && n.fill?.color === '#000000'), [], 'No mask’s black is painted');
  assert.equal(reader.scene.warnings.softMasks, undefined, 'Nothing was left out');
});

test('filled outlines are closed the way the PDF fills them; lines stay open', () => {
  const nodes = all(reader.scene.nodes), letter = nodes.find(n => n.type === 'path' && n.fill?.color === '#800080');
  const outlines = letter.d.split(/(?=M )/).map(o => o.trim());
  assert.equal(outlines.length, 2, 'The stray move is left out');
  assert.ok(outlines.every(o => o.endsWith(' Z')), `Every filled outline closes: ${letter.d}`);
  near(letter.bounds, [200, 35, 260, 65], 'Bounds reach the curves’ tops, not their handles, and leave out the stray move');
  const line = nodes.find(n => n.type === 'path' && n.stroke?.color === '#009999');
  assert.equal(line.d, 'M 20 100 L 60 100 L 60 80', 'A stroked line keeps its open end');
});

test('clips are applied, not masked: shapes are cut, photos cropped, and only a real cut-out stays a mask', () => {
  const { nodes: top, images } = reader.scene, nodes = all(top), clips = nodes.filter(n => n.type === 'clip');
  const parentOf = node => nodes.find(n => n.children?.includes(node));
  const orange = nodes.find(n => n.type === 'path' && n.fill?.color === '#ff8000');
  assert.ok(top.includes(orange), 'Past the page edge the page already clips');
  near(orange.bounds, [360, 260, 440, 290], 'and the shape is left whole');
  const olive = nodes.find(n => n.type === 'path' && n.fill?.color === '#808000');
  assert.ok(top.includes(olive), 'Both nested clips are applied to the shape');
  near(olive.bounds, [140, 175, 170, 195], 'cut to the outer clip');
  assert.equal(olive.d, 'M 140 195 L 170 195 L 170 175 L 140 175 Z');
  const outline = nodes.find(n => n.type === 'path' && n.stroke?.color === '#990000');
  near(parentOf(outline).bounds, [330, 150, 370, 170], 'A clip that halves a stroke stays a mask: a stroke can’t be cut');
  const pictures = nodes.filter(n => n.type === 'image');
  const cropped = pictures[1];
  assert.ok(top.includes(cropped)); near(cropped.crop, [40, 120, 80, 140], 'crop'); near(cropped.matrix, [80, 0, 0, -40, 20, 150], 'the whole photo behind the crop');
  const turned = pictures[2];
  assert.ok(top.includes(turned) && turned.id === 'i2-crop0', 'The turned photo becomes an upright picture of what shows');
  near(turned.matrix, [50, 0, 0, -40, 310, 130], 'exactly the clip’s box'); assert.equal(turned.crop, undefined);
  assert.ok(images['i2-crop0'].length > 50); assert.equal(images.i2, undefined, 'The uncut photo isn’t sent');
  const triangle = parentOf(pictures[3]);
  assert.equal(triangle.type, 'clip'); near(triangle.bounds, [10, 5, 60, 40], 'The triangle cut-out stays a mask');
  const filled = nodes.find(n => n.type === 'path' && n.fill?.type === 'LINEAR' && n.bounds[0] === 320);
  assert.ok(top.includes(filled), 'A gradient through a triangle is a gradient-filled triangle');
  assert.equal(filled.d, 'M 320 40 L 380 40 L 350 5 Z');
  assert.deepEqual(clips, [parentOf(outline), triangle]);
});

test('neighbouring fills with one paint become one layer, never when they overlap', () => {
  const grey = all(reader.scene.nodes).filter(n => n.type === 'path' && n.fill?.color === '#333333');
  assert.equal(grey.length, 1);
  assert.equal(grey[0].d.match(/M /g).length, 2, 'Both squares are in one layer');
  near(grey[0].bounds, [300, 40, 330, 50], 'merged bounds');
});

// The Figma side, run against a small stand-in for the plugin API.
async function figmaSide() {
  const out = await build({ stdin: { contents: "export * from './src/import/build.ts'; export * from './src/import/tokens.ts';", resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
// remoteStyles: library text styles that layers elsewhere in the file use.
function figmaMock({ fonts = [['Inter', 'Regular'], ['Inter', 'Bold'], ['Poppins', 'Bold'], ['Poppins', 'Light'], ['Gill Sans', 'Regular'], ['Times New Roman', 'Bold']], variables = [], collections = [], textStyles = [], libraries = [], remoteStyles = [] } = {}) {
  const made = [], every = [...variables, ...libraries.flatMap(l => l.variables)];
  // Like Figma, text changes only once its fonts are loaded; a text style brings its own font.
  const loaded = new Set(), fontKey = f => `${f.family}/${f.style}`, unloaded = ['Missing'];
  const check = node => { const font = node.styleFont; if (font && !loaded.has(fontKey(font))) throw new Error(`Cannot write to node with unloaded font "${font.family} ${font.style}"`); };
  const detach = c => c.parent?.children.splice(c.parent.children.indexOf(c), 1);
  // A copy holds copies of what the node holds, in the same parent; removing a node removes what it holds.
  const copyOf = node => {
    if (node.type === 'TEXT') return node.clone();
    const copy = node.type === 'GROUP' ? base('GROUP') : figma[{ FRAME: 'createFrame', RECTANGLE: 'createRectangle', VECTOR: 'createVector' }[node.type]]();
    for (const [key, value] of Object.entries(node)) if (!['children', 'parent', 'id', 'removed', 'bound'].includes(key) && typeof value !== 'function') copy[key] = Array.isArray(value) ? [...value] : value;
    for (const child of node.children) copy.appendChild(copyOf(child));
    return copy;
  };
  // Where a layer is on the canvas, as Figma places it: a group doesn't move what it holds, and auto layout lines
  // its members up after its padding, one gap apart.
  const space = n => !n ? { x: 0, y: 0 } : n.type === 'GROUP' ? space(n.parent) : at(n);
  const at = n => {
    const p = n.parent, o = space(p);
    if (!p || !p.layoutMode || p.layoutMode === 'NONE') return { x: o.x + n.x, y: o.y + n.y };
    const row = p.layoutMode === 'HORIZONTAL'; let along = row ? p.paddingLeft : p.paddingTop;
    for (const c of p.children) { if (c === n) break; along += (row ? c.width : c.height) + p.itemSpacing; }
    return row ? { x: o.x + along, y: o.y + p.paddingTop } : { x: o.x + p.paddingLeft, y: o.y + along };
  };
  const base = type => { const node = { type, id: String(made.length + 1), children: [], x: 0, y: 0, width: 0, height: 0, fills: [], strokes: [], dashPattern: [], effects: [], visible: true, opacity: 1, removed: false, bound: {}, appendChild(c) { detach(c); c.parent = this; this.children.push(c); }, insertChild(i, c) { detach(c); c.parent = this; this.children.splice(i, 0, c); }, remove() { const gone = n => { n.removed = true; n.children.forEach(gone); }; gone(this); detach(this); }, clone() { const copy = copyOf(this); this.parent?.appendChild(copy); return copy; }, setBoundVariable(field, v) { this.bound[field] = v.id; }, setExplicitVariableModeForCollection(c, modeId) { (this.modes ??= {})[c.id] = modeId; } };
    Object.defineProperty(node, 'absoluteBoundingBox', { get() { return { ...at(this), width: this.width, height: this.height }; } });
    Object.defineProperty(node, 'absoluteTransform', { get() { const p = at(this); return [[1, 0, p.x], [0, 1, p.y]]; } });
    // Figma refuses a miter limit above 16.
    let miter = 4; Object.defineProperty(node, 'strokeMiterLimit', { get() { return miter; }, set(v) { if (!(v >= 0 && v <= 16)) throw new Error('strokeMiterLimit: expected number to be <=16'); miter = v; } });
    made.push(node); return node; };
  const CORNERS = ['topLeftRadius', 'topRightRadius', 'bottomRightRadius', 'bottomLeftRadius'];
  const sized = node => Object.defineProperty(Object.assign(node, { topLeftRadius: 0, topRightRadius: 0, bottomRightRadius: 0, bottomLeftRadius: 0, resize(w, h) { this.width = w; this.height = h; } }), 'cornerRadius',
    { get() { const r = CORNERS.map(c => this[c]); return r.every(v => v === r[0]) ? r[0] : 'mixed'; }, set(v) { CORNERS.forEach(c => { this[c] = v; }); } });
  const figma = {
    made,
    // Auto layout: a frame that hugs is as big as what it holds, with its padding and gaps, and never smaller than
    // its minimum; a member that stretches across doesn't count across.
    createFrame() {
      const node = Object.assign(sized(base('FRAME')), { layoutMode: 'NONE', paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, itemSpacing: 0, primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'AUTO', minWidth: null, minHeight: null, fixed: { width: 100, height: 100 } });
      const hugs = (n, axis) => n.layoutMode !== 'NONE' && ((n.layoutMode === 'HORIZONTAL') === (axis === 'width') ? n.primaryAxisSizingMode : n.counterAxisSizingMode) === 'AUTO';
      const hug = (n, axis) => {
        const along = (n.layoutMode === 'HORIZONTAL') === (axis === 'width'), members = n.children.filter(c => !c.removed);
        const pad = axis === 'width' ? n.paddingLeft + n.paddingRight : n.paddingTop + n.paddingBottom;
        const inner = along ? members.reduce((sum, c) => sum + c[axis], 0) + Math.max(0, members.length - 1) * n.itemSpacing : Math.max(0, ...members.filter(c => c.layoutAlign !== 'STRETCH').map(c => c[axis]));
        return Math.max(pad + inner, (axis === 'width' ? n.minWidth : n.minHeight) ?? 0);
      };
      for (const axis of ['width', 'height']) Object.defineProperty(node, axis, { get() { return hugs(this, axis) ? hug(this, axis) : this.fixed[axis]; }, set(v) { this.fixed = { ...this.fixed, [axis]: v }; } });
      return node;
    },
    createRectangle: () => Object.defineProperty(sized(base('RECTANGLE')), 'relativeTransform', { set(m) { this.transform = m; this.x = m[0][2]; this.y = m[1][2]; } }),
    createVector() {
      const node = base('VECTOR');
      Object.defineProperty(node, 'vectorPaths', { set(paths) { this.paths = paths; const v = paths[0].data.split(' ').filter(t => !/[A-Z]/.test(t)).map(Number), xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2); this.width = Math.max(...xs) - Math.min(...xs); this.height = Math.max(...ys) - Math.min(...ys); }, get() { return this.paths; } });
      return node;
    },
    createText() {
      const node = base('TEXT'); node.ranges = [];
      Object.assign(node, { setRangeFontName(s, e, f) { node.ranges.push(['font', s, e, f]); }, setRangeFontSize(s, e, v) { node.ranges.push(['size', s, e, v]); node.size = v; }, setRangeFills(s, e, v) { node.ranges.push(['fills', s, e, v]); }, setRangeLetterSpacing(s, e, v) { node.ranges.push(['spacing', s, e, v]); }, setRangeParagraphSpacing(s, e, v) { node.ranges.push(['paragraph', s, e, v]); },
        setRangeTextDecoration(s, e, v) { node.ranges.push(['decoration', s, e, v]); }, setRangeTextCase(s, e, v) { node.ranges.push(['case', s, e, v]); },
        setRangeBoundVariable(s, e, f, v) { node.ranges.push(['bound', s, e, f, v.id]); },
        // A style sets its own size and line height: the letters scale with it.
        async setRangeTextStyleIdAsync(s, e, id) {
          node.ranges.push(['style', s, e, id]);
          const style = [...textStyles, ...remoteStyles].find(t => t.id === id);
          if (style?.fontSize && node.size) node.scale = style.fontSize / node.size;
          if (style?.lineHeight) node.lineHeight = style.lineHeight;
          if (style) node.styleFont = style.fontName;
        },
        getRangeAllFontNames: () => [node.styleFont ?? node.fontName],
        insertCharacters(at, chars) { check(node); node.text = node.text.slice(0, at) + chars + node.text.slice(at); },
        deleteCharacters(s, e) { check(node); node.text = node.text.slice(0, s) + node.text.slice(e); },
        resize(w) { check(node); node.fixedWidth = w; node.autoResize = 'NONE'; },
        clone() { const copy = figma.createText(); Object.assign(copy, { text: node.text, ranges: [...node.ranges], size: node.size, scale: node.scale, lineHeight: node.lineHeight, styleFont: node.styleFont, fontName: node.fontName, autoResize: node.autoResize, fixedWidth: node.fixedWidth }); node.parent?.appendChild(copy); return copy; },
        getStyledTextSegments() {
          const last = kind => node.ranges.filter(r => r[0] === kind).at(-1)?.[3], fontName = last('font') ?? node.fontName;
          return [{ start: 0, end: node.characters.length, fills: last('fills') ?? [], fontSize: node.size, fontName, fontWeight: /semi/i.test(fontName.style) ? 600 : /bold/i.test(fontName.style) ? 700 : 400,
            lineHeight: node.lineHeight ?? { unit: 'AUTO' }, letterSpacing: last('spacing') ?? { unit: 'PIXELS', value: 0 }, paragraphSpacing: last('paragraph') ?? 0 }];
        } });
      Object.defineProperty(node, 'characters', { set(v) { this.text = v; }, get() { return this.text; } });
      Object.defineProperty(node, 'textAutoResize', { set(v) { check(node); this.autoResize = v; }, get() { return this.autoResize; } });
      // Every character 6 wide (scaled by a text style) plus its letter spacing; the widest line sets the width.
      // Text with a fixed width wraps its words inside it.
      const fixed = () => node.textAutoResize === 'HEIGHT' || node.textAutoResize === 'NONE';
      const wrapped = () => (node.text ?? '').split('\n').reduce((count, line) => {
        let rows = 1, used = 0;
        for (const word of line.split(' ')) { const w = word.length * 6 * (node.scale ?? 1), space = used ? 6 * (node.scale ?? 1) : 0; if (used && used + space + w > node.fixedWidth + 0.01) { rows++; used = w; } else used += space + w; }
        return count + rows;
      }, 0);
      Object.defineProperty(node, 'width', { set() {}, get() { if (fixed()) return this.fixedWidth; const spacing = i => node.ranges.filter(r => r[0] === 'spacing' && r[1] <= i && i < r[2]).at(-1)?.[3].value ?? 0; return Math.max(...(this.text ?? '').split('\n').reduce((acc, line) => { const from = acc.at; acc.at += line.length + 1; acc.widths.push([...line].reduce((w, _, k) => w + 6 * (node.scale ?? 1) + spacing(from + k), 0)); return acc; }, { at: 0, widths: [] }).widths); } });
      Object.defineProperty(node, 'height', { set() {}, get() { return (fixed() ? wrapped() : (this.text ?? '').split('\n').length) * (this.lineHeight?.value ?? 12); } });
      Object.defineProperty(node, 'relativeTransform', { set(m) { this.transform = m; this.x = m[0][2]; this.y = m[1][2]; } });
      // The glyphs start 3 below the layer's top.
      Object.defineProperty(node, 'absoluteRenderBounds', { get() { const p = at(this); return { x: p.x, y: p.y + 3, width: this.width, height: this.height - 3 }; } });
      return node;
    },
    createImage: bytes => ({ hash: 'hash' + bytes.length }),
    group(nodes, parent) { const g = base('GROUP'); parent.appendChild(g); nodes.forEach(n => g.appendChild(n)); return g; },
    ...Object.fromEntries(['union', 'subtract', 'intersect', 'exclude'].map(op => [op, (nodes, parent) => { const b = Object.assign(base('BOOLEAN_OPERATION'), { booleanOperation: op.toUpperCase() }); parent.appendChild(b); nodes.forEach(n => b.appendChild(n)); return b; }])),
    loadFontAsync: async font => { if (unloaded.includes(font.family)) throw new Error(`Font ${font.family} is not available`); loaded.add(fontKey(font)); },
    listAvailableFontsAsync: async () => fonts.map(([family, style]) => ({ fontName: { family, style } })),
    getLocalTextStylesAsync: async () => textStyles,
    loadAllPagesAsync: async () => {},
    root: { findAllWithCriteria: () => remoteStyles.map(s => ({ type: 'TEXT', textStyleId: s.id })) },
    getStyleByIdAsync: async id => [...textStyles, ...remoteStyles].find(s => s.id === id) ?? null,
    variables: {
      getLocalVariablesAsync: async type => type ? variables.filter(v => v.resolvedType === type) : variables,
      getVariableCollectionByIdAsync: async id => collections.find(c => c.id === id) ?? null,
      getVariableByIdAsync: async id => every.find(v => v.id === id) ?? null,
      setBoundVariableForPaint: (paint, field, v) => ({ ...paint, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: v.id } } }),
      importVariableByKeyAsync: async key => every.find(v => v.key === key),
    },
    // Each library: { key, libraryName, variables }; its variables import by key.
    teamLibrary: { getAvailableLibraryVariableCollectionsAsync: async () => libraries.map(({ key, libraryName }) => ({ key, libraryName, name: key })),
      getVariablesInLibraryCollectionAsync: async key => libraries.find(l => l.key === key)?.variables.map(v => ({ key: v.key, name: v.id, resolvedType: v.resolvedType })) ?? [] },
  };
  return figma;
}

const item0 = () => all(reader.scene.nodes).find(n => n.type === 'text');
test('layers land where the reader placed them: boxes, vectors, gradients, images, text baselines and clip masks', async () => {
  const { buildPage, emptyStats } = await figmaSide();
  globalThis.figma = figmaMock();
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]), stats = emptyStats();
  const frame = await buildPage({ ...reader.scene, images: { i0: new Uint8Array(100), i1: new Uint8Array(100) } }, 'Page 1', { x: 1000, y: 0 }, { fonts, system: null, stats });
  assert.equal(frame.name, 'Page 1'); assert.equal(frame.width, 400); assert.equal(frame.x, 1000);
  const items = figma.made.filter(n => !n.removed);
  const red = items.find(n => n.fills[0]?.color?.r === 1 && n.fills[0].color.g === 0);
  assert.equal(red.type, 'RECTANGLE', 'A rectangle is drawn as one');
  near([red.x, red.y, red.width, red.height], [20, 230, 100, 50], 'rectangle position'); assert.equal(red.cornerRadius, 0);
  const letter = items.find(n => n.type === 'VECTOR' && n.fills[0]?.color?.g === 0 && Math.abs(n.fills[0].color.r - 0.502) < 0.01);
  assert.ok(letter.paths[0].data.startsWith('M 0 15'), 'Path data is relative to the layer');
  assert.equal(stats.frames, 0, 'No box here holds text');
  const text = items.find(n => n.type === 'TEXT');
  assert.equal(text.characters, 'Hello\nWorld'); assert.deepEqual(text.lineHeight, { unit: 'PIXELS', value: 18 });
  assert.deepEqual(items.filter(n => n.type === 'TEXT').map(n => n.characters), ['Hello\nWorld', 'Lead acts as an\nagonist that binds\nthe receptor.¹', 'Key criteria:\n• Adults: 18 years\n• BMI 30 or more\nwith a condition'], 'Each text block is one text layer');
  // Figma's letters here are wider or narrower than the PDF's: letter spacing makes up the difference.
  near([text.width], [+(Math.max(...item0().widths)).toFixed(2)], 'the text keeps the PDF’s width', 0.05);
  const box = items.find(n => n.type === 'TEXT' && n.characters.startsWith('Key'));
  assert.deepEqual(box.ranges.filter(r => r[0] === 'paragraph'), [['paragraph', 0, 13, 5.1]], 'Space after the heading only');
  // The first baseline lands on the PDF's: top + half the extra line height + ascent.
  const item = item0(), em = (item.ascent - item.descent) * 12;
  near([text.y + (18 - em) / 2 + item.ascent * 12], [50], 'baseline', 0.05);
  const pictures = items.filter(n => n.type === 'RECTANGLE' && n.fills[0]?.type === 'IMAGE'), image = pictures[0];
  near([image.width, image.height, image.x, image.y], [80, 40, 200, 240], 'image box');
  // The cropped photo is one layer the size of the crop, with the photo placed behind it.
  const cropped = pictures[1];
  near([cropped.x, cropped.y, cropped.width, cropped.height], [40, 120, 40, 20], 'crop box');
  assert.equal(cropped.fills[0].scaleMode, 'CROP');
  const [[sx, , tx], [, sy, ty]] = cropped.fills[0].imageTransform;
  // The crop's corners land on the photo where the PDF cut it: a quarter and three quarters across, a quarter and three quarters down.
  near([tx, ty, tx + sx, ty + sy], [0.25, 0.25, 0.75, 0.75], 'crop inside the photo');
  const [shapeMask, grayMask] = items.filter(n => n.type === 'GROUP' && n.name === 'Mask group').map(g => g.children);
  assert.deepEqual(shapeMask.map(n => [n.type, n.isMask, n.maskType]), [['RECTANGLE', true, 'ALPHA'], ['GROUP', undefined, undefined]], 'A white-on-black mask is a shape mask');
  assert.deepEqual(grayMask.map(n => [n.type, n.isMask, n.maskType]), [['GROUP', true, 'LUMINANCE'], ['RECTANGLE', undefined, undefined]], 'Light parts of a grey mask show what it covers');
  assert.equal(grayMask[0].children.length, 3);
  const group = items.find(n => n.type === 'GROUP' && n.name === 'Clip group');
  assert.equal(group.children[0].isMask, true, 'The clip is the group’s bottom layer and masks the rest');
  const layer = items.find(n => n.fills[0]?.type === 'GRADIENT_LINEAR'), gradient = layer.fills[0];
  near([layer.x, layer.y, layer.width, layer.height], [200, 150, 100, 50], 'The gradient is one shape, cut to its clip');
  // Mapping the gradient's own start and end back into the layer gives the PDF's points.
  const [[a, c, e], [b, d, f]] = gradient.gradientTransform, det = a * d - b * c;
  const back = (x, y) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det];
  near(back(0, 0.5).map((v, i) => i ? layer.y + v * layer.height : layer.x + v * layer.width), [200, 200], 'gradient start');
  near(back(1, 0.5).map((v, i) => i ? layer.y + v * layer.height : layer.x + v * layer.width), [300, 200], 'gradient end');
  delete globalThis.figma;
});

// Scene items for builder tests: a box, and a one-line label whose layer top
// is at y (the stand-in sets 6 per letter and 16 per line).
const solid = color => ({ type: 'SOLID', color, opacity: 1 });
const rect = (x, y, w, h, { fill = '#3366ff', stroke = null, strokeWeight, radius = 0, radii = [radius, radius, radius, radius] } = {}) => ({ type: 'path', d: `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z`, bounds: [x, y, x + w, y + h], rule: 'NONZERO', fill: fill && solid(fill), stroke: stroke && solid(stroke), strokeWeight, blend: 'NORMAL', box: { radii } });
const line = (x0, y0, x1, y1) => ({ type: 'path', d: `M ${x0} ${y0} L ${x1} ${y1}`, bounds: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)], rule: 'NONZERO', fill: null, stroke: solid('#999999'), strokeWeight: 1, blend: 'NORMAL' });
const label = (text, x, y, color = '#1a1a1a') => ({ type: 'text', segments: [{ text, font: 'Helvetica', size: 12, fill: solid(color), stroke: null, letterSpacing: 0 }], align: 'LEFT', angle: 0, origin: [x, y + 11], left: x, right: x + text.length * 6, lineHeight: 16, size: 12, ascent: 0.75, descent: -0.25 });
const hexColor = hex => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 });

test('a box holding only text and icons becomes an auto-layout frame: boxes nest, and its padding, gap, radius and border bind to tokens', async () => {
  const { buildPage, loadSystem, emptyStats } = await figmaSide();
  const icon = { type: 'path', d: 'M 30 122 L 38 106 L 46 122 Z', bounds: [30, 106, 46, 122], rule: 'NONZERO', fill: solid('#1a1a1a'), stroke: null, blend: 'NORMAL' };
  const scene = { width: 400, height: 300, images: {}, warnings: {}, nodes: [
    rect(0, 0, 400, 300, { fill: '#f5f5f5' }),
    // A card with its border drawn as a second outline, a title and subtitle close together, and a button further down.
    rect(200, 20, 180, 150, { fill: '#ffffff', radius: 12 }), rect(200, 20, 180, 150, { fill: null, stroke: '#dddddd', strokeWeight: 1, radius: 12 }),
    label('Plan', 216, 36), label('Billed yearly', 216, 56), rect(216, 92, 100, 32, { radius: 16 }), label('Start', 251, 100),
    rect(20, 20, 100, 32, { radius: 16 }), label('Buy now', 49, 28),
    rect(20, 100, 60, 28, { fill: '#eeeeee', radius: 6 }), icon, label('Tag', 52, 106),
    // Something on top that covers part of a box and its text keeps the box as it is.
    rect(20, 200, 100, 40, { fill: '#cccccc' }), label('Note', 30, 212), rect(40, 190, 30, 30, { fill: '#ff0000' }),
  ] };
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }], defaultModeId: 'l' }], variable = variableIn('c');
  const color = hex => ({ l: hexColor(hex) });
  globalThis.figma = figmaMock({ collections, variables: [
    variable('space/4', 'FLOAT', { l: 4 }, ['GAP']), variable('space/8', 'FLOAT', { l: 8 }, ['GAP']), variable('space/16', 'FLOAT', { l: 16 }, ['GAP']),
    variable('radius/md', 'FLOAT', { l: 12 }, ['CORNER_RADIUS']), variable('radius/full', 'FLOAT', { l: 999 }, ['CORNER_RADIUS']), variable('border', 'FLOAT', { l: 1 }, ['STROKE_FLOAT']),
    variable('surface', 'COLOR', color('#ffffff')), variable('line', 'COLOR', color('#dddddd')), variable('ink', 'COLOR', color('#1a1a1a')),
  ] });
  const stats = emptyStats(), system = await loadSystem('file');
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]);
  const page = await buildPage(scene, 'Page 1', { x: 0, y: 0 }, { fonts, system, stats });
  assert.deepEqual(page.children.map(n => n.type), ['RECTANGLE', 'FRAME', 'FRAME', 'FRAME', 'RECTANGLE', 'TEXT', 'RECTANGLE'], 'The background and the covered box stay; three boxes became frames');
  assert.equal(stats.frames, 4, 'The button inside the card is a frame too');
  const [, card, buy, tag] = page.children, text = n => n.characters;
  assert.equal(card.name, 'Plan'); assert.equal(card.layoutMode, 'VERTICAL'); assert.equal(card.counterAxisAlignItems, 'MIN');
  assert.deepEqual([card.primaryAxisSizingMode, card.counterAxisSizingMode, card.width, card.height], ['FIXED', 'FIXED', 180, 150], 'A frame keeps the PDF box’s width and height');
  assert.equal(card.primaryAxisAlignItems, 'MIN', 'Content near the top stays at the top'); assert.equal(buy.primaryAxisAlignItems, 'CENTER', 'A centred label stays centred');
  assert.deepEqual([card.paddingTop, card.paddingRight, card.paddingBottom, card.paddingLeft, card.itemSpacing], [16, 16, 16, 16, 20], 'Padding and gap from the PDF; the far sides keep only the smaller padding, as the fixed size keeps the box');
  const [stack, start] = card.children;
  assert.equal(stack.name, 'Stack'); assert.deepEqual(stack.children.map(text), ['Plan', 'Billed yearly']); assert.equal(stack.itemSpacing, 4, 'Title and subtitle share their own frame');
  assert.deepEqual([stack.primaryAxisSizingMode, stack.counterAxisSizingMode], ['AUTO', 'AUTO'], 'A frame that is no PDF box hugs what it holds');
  assert.deepEqual([start.primaryAxisSizingMode, start.width, start.height], ['FIXED', 100, 32], 'The button inside keeps its own box’s size');
  assert.equal(start.name, 'Start'); assert.equal(start.layoutMode, 'HORIZONTAL'); assert.equal(start.counterAxisAlignItems, 'CENTER'); assert.deepEqual(start.children.map(text), ['Start']);
  assert.deepEqual([start.paddingTop, start.paddingRight, start.paddingBottom, start.paddingLeft], [8, 35, 8, 35]);
  assert.equal(card.cornerRadius, 12); assert.equal(card.strokes[0].color.r, 0xdd / 255, 'The separate outline is the frame’s border'); assert.equal(card.strokeWeight, 1);
  assert.deepEqual([buy.name, buy.x, buy.y, buy.cornerRadius], ['Buy now', 20, 20, 16]);
  assert.equal(tag.layoutMode, 'HORIZONTAL'); assert.equal(tag.counterAxisAlignItems, 'CENTER', 'A row lines up on the middle'); assert.deepEqual(tag.children.map(n => n.type), ['VECTOR', 'TEXT']); assert.equal(tag.itemSpacing, 6);
  assert.deepEqual([card.bound.paddingTop, card.bound.paddingLeft, card.bound.itemSpacing, card.bound.topLeftRadius, card.bound.strokeWeight], ['space/16', 'space/16', 'space/16', 'radius/md', 'border']);
  assert.equal(stack.bound.itemSpacing, 'space/4'); assert.equal(start.bound.topLeftRadius, 'radius/full', 'A pill button stays round');
  assert.ok([card, buy, tag, page].every(n => n.fills[0].boundVariables === undefined) && card.strokes[0].boundVariables === undefined, 'Fills and borders keep the PDF’s colors, even with color tokens the same');
  assert.ok(page.children[5].x === 30 && figma.made.every(n => n.type !== 'RECTANGLE' || n.removed || !n.parent?.layoutMode || n.parent.layoutMode === 'NONE'), 'No box is left inside a frame');
  // With no design system, boxes still become auto-layout frames, and nothing binds.
  globalThis.figma = figmaMock(); const none = emptyStats();
  const plain = await buildPage(scene, 'Page 2', { x: 0, y: 0 }, { fonts, system: null, stats: none });
  assert.equal(none.frames, 4); assert.deepEqual(plain.children.map(n => n.type), ['RECTANGLE', 'FRAME', 'FRAME', 'FRAME', 'RECTANGLE', 'TEXT', 'RECTANGLE']);
  assert.deepEqual(plain.children[1].bound, {}); assert.equal(plain.children[1].fills[0].boundVariables, undefined);
  delete globalThis.figma;
});

test('a bar rounded on one side becomes a frame with those corners; a line across its edge stays on top, but one through its text keeps the box', async () => {
  const { buildPage, loadSystem, emptyStats } = await figmaSide();
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }], defaultModeId: 'l' }], variable = variableIn('c');
  globalThis.figma = figmaMock({ collections, variables: [variable('radius/md', 'FLOAT', { l: 8 }, ['CORNER_RADIUS']), variable('radius/full', 'FLOAT', { l: 999 }, ['CORNER_RADIUS'])] });
  const scene = { width: 400, height: 300, images: {}, warnings: {}, nodes: [
    rect(20, 20, 200, 30, { fill: '#4b0082', radii: [15, 0, 0, 15] }), label('Glemway', 60, 27, '#ffffff'),
    rect(20, 80, 200, 30, { fill: '#333333', radii: [15, 0, 0, 15] }), label('Placebo', 60, 87, '#ffffff'),
    line(200, 0, 200, 140), line(0, 95, 300, 95),
  ] };
  const stats = emptyStats(), fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]);
  const page = await buildPage(scene, 'Page 1', { x: 0, y: 0 }, { fonts, system: await loadSystem('file'), stats });
  assert.deepEqual(page.children.map(n => n.type), ['FRAME', 'RECTANGLE', 'TEXT', 'VECTOR', 'VECTOR'], 'The first bar is a frame; the line through the second label keeps that bar as it is');
  const [bar] = page.children;
  assert.equal(bar.name, 'Glemway'); assert.equal(stats.frames, 1);
  assert.deepEqual([bar.topLeftRadius, bar.topRightRadius, bar.bottomRightRadius, bar.bottomLeftRadius], [15, 0, 0, 15], 'Rounded on the left, square on the right');
  assert.deepEqual(bar.bound.topLeftRadius, 'radius/full'); assert.deepEqual(bar.bound.bottomLeftRadius, 'radius/full', 'A side rounded to half the height stays round');
  assert.equal(bar.bound.topRightRadius, undefined, 'Square corners stay square');
  assert.equal(page.children.indexOf(bar) < page.children.findIndex(n => n.type === 'VECTOR'), true, 'The line stays on top');
  delete globalThis.figma;
});

test('building a page reports each step and how far it has got, so the panel can show Figma is busy', async () => {
  const { buildPage, loadSystem, emptyStats } = await figmaSide();
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }], defaultModeId: 'l' }], variable = variableIn('c');
  globalThis.figma = figmaMock({ collections, variables: [variable('radius/md', 'FLOAT', { l: 8 }, ['CORNER_RADIUS'])] });
  const scene = { width: 400, height: 300, images: {}, warnings: {}, nodes: [
    rect(20, 20, 200, 30, { fill: '#333333', radius: 8 }), label('Placebo', 60, 27, '#ffffff'), line(0, 200, 300, 200),
    { type: 'group', opacity: 1, blend: 'NORMAL', children: [rect(20, 100, 40, 40), rect(80, 100, 40, 40)] },
  ] };
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]), steps = [];
  const progress = async (phase, done, total) => { steps.push([phase, done, total]); };
  const page = await buildPage(scene, 'Page 1', { x: 0, y: 0 }, { fonts, system: await loadSystem('file'), stats: emptyStats(), progress });
  assert.deepEqual([...new Set(steps.map(([phase]) => phase))], ['tokens', 'layers', 'layout', 'binding'], 'In the order they happen');
  const layers = steps.filter(([phase]) => phase === 'layers'), binding = steps.filter(([phase]) => phase === 'binding');
  assert.deepEqual([layers[0], layers.at(-1)], [['layers', 0, 5], ['layers', 5, 5]], 'Every layer is counted, groups not, and the last one is always reported');
  assert.deepEqual(binding.at(-1), ['binding', binding[0][2], binding[0][2]], 'Binding ends at its total');
  assert.equal(binding[0][2], page.children.reduce(function count(n, node) { return n + 1 + (node.children ?? []).reduce(count, 0); }, 0));
  for (const [, done, total] of steps) assert.ok(done <= total);

  const quiet = await buildPage(scene, 'Page 2', { x: 0, y: 0 }, { fonts, system: null, stats: emptyStats() });
  assert.equal(quiet.children.length, page.children.length, 'Without a listener the page builds the same');
  delete globalThis.figma;
});

test('text keeps the PDF’s font, size and color and fills their colors, even with text styles and color tokens in the file; frames and the page keep the PDF’s size', async () => {
  const { buildPage, loadSystem, emptyStats } = await figmaSide();
  const para = (lines, x, y, align = 'LEFT') => ({ type: 'text', segments: lines.map((text, i) => ({ text: (i ? '\n' : '') + text, font: 'Helvetica', size: 10, fill: solid('#1a1a1a'), stroke: null, letterSpacing: 0 })),
    align, angle: 0, origin: [x, y + 10], left: x, right: x + Math.max(...lines.map(l => l.length)) * 6, lineHeight: 12, widths: lines.map(l => l.length * 6), size: 10, ascent: 0.75, descent: -0.25 });
  const scene = { width: 400, height: 300, images: {}, warnings: {}, nodes: [
    rect(20, 20, 200, 30, { fill: '#4b0082', radii: [15, 0, 0, 15] }), label('Glemway', 60, 27, '#ffffff'),
    para(['Relative change in body weight from', 'baseline to week 68.'], 20, 100),
    rect(20, 268, 70, 30, { fill: '#3399cc', radius: 6 }), para(['End of', 'treatment'], 28, 270, 'CENTER'),
  ] };
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }], defaultModeId: 'l' }], variable = variableIn('c');
  const textStyles = [{ id: 'body', type: 'TEXT', fontName: { family: 'Apis', style: 'Bold' }, fontSize: 15, lineHeight: { unit: 'PIXELS', value: 20 } }];
  globalThis.figma = figmaMock({ collections, textStyles, variables: [
    variable('Text/Primary', 'COLOR', { l: hexColor('#1a1a1a') }), variable('Text/Inverse', 'COLOR', { l: hexColor('#ffffff') }), variable('Background/Brand', 'COLOR', { l: hexColor('#4b0082') }),
    variable('font/size/sm', 'FLOAT', { l: 10 }, ['FONT_SIZE']), variable('line/height/sm', 'FLOAT', { l: 12 }, ['LINE_HEIGHT']),
  ] });
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]);
  const stats = emptyStats(), page = await buildPage(scene, 'Page 1', { x: 0, y: 0 }, { fonts, system: await loadSystem('file'), stats });
  const texts = figma.made.filter(n => n.type === 'TEXT' && !n.removed);
  assert.equal(texts.length, 3);
  for (const t of texts) {
    assert.deepEqual(t.ranges.filter(r => r[0] === 'style' || r[0] === 'bound'), [], 'No text style, and no size or line height variable');
    assert.equal(t.ranges.filter(r => r[0] === 'fills').at(-1)[3][0].boundVariables, undefined, 'The text color stays the PDF’s');
    assert.equal(t.textAutoResize, 'WIDTH_AND_HEIGHT');
  }
  const paragraph = texts.find(t => t.characters.startsWith('Relative'));
  assert.equal(paragraph.characters, 'Relative change in body weight from\nbaseline to week 68.', 'The PDF’s line breaks stay');
  assert.ok(paragraph.ranges.filter(r => r[0] === 'size').every(r => r[3] === 10), 'and its size');
  const [bar] = page.children, tag = page.children.find(n => n.name === 'End of');
  assert.deepEqual([bar.type, bar.width, bar.height, bar.x, bar.y], ['FRAME', 200, 30, 20, 20], 'The bar keeps its box');
  assert.deepEqual([tag.type, tag.width, tag.height, tag.x, tag.y], ['FRAME', 70, 30, 20, 268], 'The tag keeps its box, its two lines inside it');
  const rgbOf = hex => { const { r, g, b } = hexColor(hex); return { r, g, b }; };
  assert.deepEqual([bar, tag, page].map(n => [n.fills[0].color, n.fills[0].boundVariables]), [[rgbOf('#4b0082'), undefined], [rgbOf('#3399cc'), undefined], [rgbOf('#ffffff'), undefined]],
    'The bar, the tag and the page keep their colors, even with a background token the same as the bar');
  assert.equal(stats.numbers, 0, 'Font size and line height variables bind nothing');
  assert.deepEqual([page.width, page.height], [400, 300], 'The page keeps the PDF’s size');
  delete globalThis.figma;
});

test('each page shows the mode its sizes fit best, set on the page itself; colors don’t count', async () => {
  const { buildPage, loadSystem, emptyStats } = await figmaSide();
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }, { modeId: 'd', name: 'Dark' }], defaultModeId: 'l' }], variable = variableIn('c');
  // The colors would fit the other mode: they don't bind, so they don't count.
  const variables = [variable('radius/md', 'FLOAT', { l: 8, d: 12 }, ['CORNER_RADIUS']), variable('border/width', 'FLOAT', { l: 1, d: 2 }, ['STROKE_FLOAT']),
    variable('surface', 'COLOR', { l: hexColor('#ffffff'), d: hexColor('#1e1e1e') }), variable('line', 'COLOR', { l: hexColor('#dddddd'), d: hexColor('#444444') })];
  const scene = (radius, strokeWeight, bg, edge) => ({ width: 400, height: 300, images: {}, warnings: {}, nodes: [rect(20, 20, 100, 40, { fill: bg, stroke: edge, strokeWeight, radius }), label('Hi', 30, 32)] });
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]), stats = emptyStats();
  globalThis.figma = figmaMock({ collections, variables });
  const system = await loadSystem('file');
  const dark = await buildPage(scene(12, 2, '#ffffff', '#dddddd'), 'Page 1', { x: 0, y: 0 }, { fonts, system, stats });
  assert.deepEqual(dark.modes, { c: 'd' }, 'Sizes found in Dark set Dark, though the colors are Light’s');
  const box = dark.children[0];
  assert.deepEqual([box.type, box.bound.topLeftRadius, box.bound.strokeWeight], ['FRAME', 'radius/md', 'border/width']);
  assert.deepEqual([box.fills[0].boundVariables, box.strokes[0].boundVariables], [undefined, undefined], 'Colors stay the PDF’s');
  const light = await buildPage(scene(8, 1, '#1e1e1e', '#444444'), 'Page 2', { x: 0, y: 0 }, { fonts, system, stats });
  assert.deepEqual(light.modes, { c: 'l' }, 'Sizes found in Light set Light, whatever mode the Figma page is in');
  assert.deepEqual([...stats.modes], ['Dark'], 'The summary names only modes other than the default');
  // Where Figma won't set a mode, the page matches in the default mode instead.
  const make = figma.createFrame, refused = emptyStats();
  figma.createFrame = () => Object.assign(make(), { setExplicitVariableModeForCollection() { throw new Error('Not allowed'); } });
  const page3 = await buildPage(scene(12, 2, '#ffffff', '#dddddd'), 'Page 3', { x: 0, y: 0 }, { fonts, system, stats: refused });
  assert.deepEqual([...refused.modes], []);
  assert.equal(page3.children[0].bound.topLeftRadius, 'radius/md', 'Matched against Light, the radius takes the closest there');
  delete globalThis.figma;
});

test('PDF font names find their Figma fonts, and replacements keep weight and italic', async () => {
  const { fontIndex, matchFont, replacementFont } = await figmaSide();
  globalThis.figma = figmaMock({ fonts: [['Inter', 'Regular'], ['Inter', 'Bold'], ['Inter', 'Light Italic'], ['Inter', 'Italic'], ['Poppins', 'Bold'], ['Gill Sans', 'Regular'], ['Times New Roman', 'Bold'], ['Abhaya Libre', 'Regular']] });
  const index = await fontIndex();
  assert.deepEqual(matchFont('Poppins-Bold', index), { family: 'Poppins', style: 'Bold' });
  assert.deepEqual(matchFont('GillSans', index), { family: 'Gill Sans', style: 'Regular' });
  assert.deepEqual(matchFont('AbhayaLibre-Regular', index), { family: 'Abhaya Libre', style: 'Regular' });
  assert.deepEqual(matchFont('TimesNewRomanPS-BoldMT', index), { family: 'Times New Roman', style: 'Bold' });
  assert.equal(matchFont('BrandonGrotesque-Medium', index), null);
  assert.deepEqual(replacementFont('BrandonGrotesque-Bold', 'Inter', index), { family: 'Inter', style: 'Bold' });
  assert.deepEqual(replacementFont('Brandon-LightItalic', 'Inter', index), { family: 'Inter', style: 'Light Italic' });
  assert.deepEqual(replacementFont('Brandon-Medium', 'Inter', index).family, 'Inter');
  delete globalThis.figma;
});

const tokenSide = async () => {
  const out = await build({ entryPoints: ['src/import/tokens.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const variableIn = collection => (id, type, values, scopes = ['ALL_SCOPES'], name = id) => ({ id, key: id, name, resolvedType: type, variableCollectionId: collection, valuesByMode: values, scopes });
// Tokens for the systems checked, with collections set to the modes given; the rest show their default.
const tokensWith = ({ loadSystem, tokensIn }) => async (ids, modes = {}) => { const system = await loadSystem(ids); return system && tokensIn(system, new Map(Object.entries(modes))); };

test('colors never bind: fills, outlines and text keep the PDF’s, even with color tokens the same; a file with only colors is no design system', async () => {
  const side = await tokenSide(), { bindNode, emptyStats, designSystems, loadSystem, pickModes } = side, loadTokens = tokensWith(side);
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }, { modeId: 'd', name: 'Dark' }], defaultModeId: 'l' }], variable = variableIn('c');
  const red = { r: 0.8, g: 0.1, b: 0.1 }, blue = { r: 0.1, g: 0.1, b: 0.8 }, rgba = c => ({ ...c, a: 1 });
  const textStyles = [{ id: 'body', type: 'TEXT', fontName: { family: 'Inter', style: 'Regular' }, fontSize: 12 }];
  globalThis.figma = figmaMock({ collections, textStyles, variables: [
    variable('Border/Brand', 'COLOR', { l: rgba(red), d: rgba(blue) }, ['STROKE_COLOR']), variable('Background/Brand', 'COLOR', { l: rgba(red), d: rgba(blue) }, ['ALL_FILLS']),
    variable('Text/Primary', 'COLOR', { l: rgba(red), d: rgba(red) }, ['TEXT_FILL']),
    variable('radius', 'FLOAT', { l: 4, d: 12 }, ['CORNER_RADIUS']), variable('border', 'FLOAT', { l: 1, d: 1 }, ['STROKE_FLOAT']), variable('size', 'FLOAT', { l: 16, d: 16 }, ['FONT_SIZE']),
  ] });
  const system = await loadSystem('file'), modeFor = async numbers => [...await pickModes(system, numbers)];
  assert.deepEqual(await modeFor([12]), [['c', 'd']], 'A page with Dark’s sizes gets Dark');
  assert.deepEqual(await modeFor([4]), [['c', 'l']]); assert.deepEqual(await modeFor([]), [['c', 'l']], 'A tie keeps the default mode');
  const tokens = await loadTokens('file'), stats = emptyStats();
  const shape = { type: 'RECTANGLE', id: 'r', width: 40, height: 40, cornerRadius: 4, fills: [solid(red)], strokes: [solid(red)], strokeWeight: 1, bound: {}, setBoundVariable(f, v) { this.bound[f] = v.id; } };
  await bindNode(shape, tokens, stats);
  assert.deepEqual([shape.fills[0].boundVariables, shape.strokes[0].boundVariables], [undefined, undefined], 'The fill and the outline keep their red, though a background and a border token are the same red');
  assert.deepEqual([shape.bound.topLeftRadius, shape.bound.strokeWeight, stats.numbers], ['radius', 'border', 2], 'Its corners and outline width still bind');
  const text = figma.createText(); text.characters = 'Hi'; text.fontName = { family: 'Inter', style: 'Regular' }; text.setRangeFontSize(0, 2, 12); text.setRangeFills(0, 2, [solid(red)]);
  text.strokes = [solid(red)];
  await bindNode(text, tokens, emptyStats());
  assert.deepEqual(text.ranges.filter(r => r[0] === 'style' || r[0] === 'bound'), [], 'Text takes no style and no size variable');
  assert.equal(text.ranges.filter(r => r[0] === 'fills').at(-1)[3][0].boundVariables, undefined); assert.equal(text.strokes[0].boundVariables, undefined);
  // Only number variables bind: color variables or text styles alone don't make this file a design system.
  globalThis.figma = figmaMock({ collections, variables: [variable('Border/Default', 'COLOR', { l: rgba(red), d: rgba(red) }, ['STROKE_COLOR'])] });
  assert.deepEqual(await designSystems(), []);
  globalThis.figma = figmaMock({ textStyles });
  assert.deepEqual(await designSystems(), []);
  assert.equal(await loadSystem('none'), null); assert.equal(await loadSystem([]), null);
  delete globalThis.figma;
});

test('a page that fails part way leaves nothing on the canvas', async () => {
  const { buildPage, emptyStats } = await figmaSide();
  globalThis.figma = figmaMock();
  figma.createRectangle = () => { throw new Error('Out of memory'); };
  const scene = { width: 400, height: 300, images: {}, warnings: {}, nodes: [label('Title', 20, 20), rect(20, 60, 100, 40)] };
  await assert.rejects(buildPage(scene, 'Page 1', { x: 0, y: 0 }, { fonts: new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]), system: null, stats: emptyStats() }), /Out of memory/);
  const page = figma.made.find(n => n.name === 'Page 1');
  assert.equal(page.removed, true, 'The half-built page frame is removed'); assert.ok(figma.made.every(n => n.removed || n.type === 'PAGE' || !n.parent), 'and everything in it');
  delete globalThis.figma;
});

test('padding, gaps, radius and border widths take the closest token meant for them, or keep their values when there is none; paddings and gaps far past the largest keep theirs', async () => {
  const side = await tokenSide(), { bindNode, emptyStats } = side, loadTokens = tokensWith(side);
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }], defaultModeId: 'l' }], variable = variableIn('c');
  const shape = (type, props) => ({ type, id: type + JSON.stringify(props), fills: [], strokes: [], width: 100, height: 40, cornerRadius: 0, bound: {}, setBoundVariable(f, v) { this.bound[f] = v.id; }, ...props });
  globalThis.figma = figmaMock({ collections, variables: [
    // Scoped variables, and variables with every scope that say what they are for in their names.
    variable('space/2', 'FLOAT', { l: 8 }, ['GAP']), variable('space/3', 'FLOAT', { l: 12 }, ['GAP']), variable('space/0', 'FLOAT', { l: 0 }, ['GAP']),
    variable('radius/md', 'FLOAT', { l: 8 }, ['ALL_SCOPES'], 'radius/md'), variable('radius/full', 'FLOAT', { l: 999 }, ['ALL_SCOPES'], 'radius/full'),
    variable('font/size/body', 'FLOAT', { l: 14 }, ['ALL_SCOPES'], 'font/size/body'), variable('border/thin', 'FLOAT', { l: 1 }, ['STROKE_FLOAT']),
  ] });
  const tokens = await loadTokens('file'), stats = emptyStats();
  const card = shape('FRAME', { layoutMode: 'VERTICAL', paddingTop: 14, paddingRight: 11, paddingBottom: 0, paddingLeft: 9, itemSpacing: 0, cornerRadius: 7, strokes: [], strokeWeight: 1 });
  const half = shape('RECTANGLE', { height: 30, topLeftRadius: 15, topRightRadius: 0, bottomRightRadius: 0, bottomLeftRadius: 15 });
  const pill = shape('RECTANGLE', { height: 32, cornerRadius: 16 }), outlined = shape('VECTOR', { strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 }], strokeWeight: 1.5 });
  const bar = shape('FRAME', { layoutMode: 'HORIZONTAL', primaryAxisAlignItems: 'SPACE_BETWEEN', paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0, itemSpacing: 779 });
  const page = shape('FRAME', { layoutMode: 'HORIZONTAL', paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 40, itemSpacing: 15 });
  for (const node of [card, pill, outlined, half, bar, page]) await bindNode(node, tokens, stats);
  assert.deepEqual(bar.bound, {}, 'Members spread to both ends have no gap to bind');
  assert.deepEqual(page.bound, { itemSpacing: 'space/3' }, 'A padding well past the largest spacing token keeps its value; one a quarter past still takes it');
  assert.equal(stats.larger, 1);
  assert.deepEqual(card.bound, { topLeftRadius: 'radius/md', topRightRadius: 'radius/md', bottomLeftRadius: 'radius/md', bottomRightRadius: 'radius/md', paddingTop: 'space/3', paddingRight: 'space/3', paddingLeft: 'space/2' },
    'Closest of each kind; no padding stays unbound, and a font size is never a gap');
  assert.equal(pill.bound.topLeftRadius, 'radius/full', 'A pill stays round');
  assert.equal(outlined.bound.strokeWeight, 'border/thin');
  assert.deepEqual(half.bound, { topLeftRadius: 'radius/full', bottomLeftRadius: 'radius/full' }, 'Each corner on its own; square ones stay square');
  assert.equal(stats.numbers, 1 + 3 + 1 + 1 + 1 + 1); assert.deepEqual(stats.kept, { spacing: 0, radius: 0, border: 0 });
  // No radius or border tokens: those keep their values, and the summary counts them.
  // A number named for nothing in particular is no radius token, even at the same value.
  globalThis.figma = figmaMock({ collections, variables: [variable('space/2', 'FLOAT', { l: 8 }, ['GAP']), variable('Size/6', 'FLOAT', { l: 6 }), variable('Size/2', 'FLOAT', { l: 2 })] });
  const bare = emptyStats(), square = shape('RECTANGLE', { cornerRadius: 6, strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 }], strokeWeight: 2 });
  await bindNode(square, await loadTokens('file'), bare);
  assert.deepEqual(square.bound, {}); assert.deepEqual(bare.kept, { spacing: 0, radius: 1, border: 1 });
  delete globalThis.figma;
});

test('a number variable’s scope comes first, its name decides when the two disagree, and a component’s numbers are never used', async () => {
  const side = await tokenSide(), { bindNode, emptyStats } = side, loadTokens = tokensWith(side);
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }], defaultModeId: 'l' }], variable = variableIn('c');
  const number = (name, value, scopes) => variable(name, 'FLOAT', { l: value }, scopes);
  const stroke = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1 }];
  const box = props => ({ type: 'FRAME', id: JSON.stringify(props), fills: [], strokes: stroke, strokeWeight: 1, width: 100, height: 40, layoutMode: 'HORIZONTAL', paddingTop: 12, paddingRight: 12, paddingBottom: 12, paddingLeft: 12, itemSpacing: 0, cornerRadius: 8, bound: {}, setBoundVariable(f, v) { this.bound[f] = v.id; }, ...props });
  globalThis.figma = figmaMock({ collections, variables: [
    // A radius scoped to strokes by mistake, a border width, a button's padding, a hidden spacing primitive and a scoped gap.
    number('Radius/8', 8, ['STROKE_FLOAT']), number('Width/1', 1, ['STROKE_FLOAT']), number('Components/Button/Padding', 12, ['GAP']),
    number('Spacing/12', 12, []), number('Gap/16', 16, ['GAP']), number('Focus Ring Border Width', 8, ['STROKE_FLOAT']),
  ] });
  const card = box({}), thick = box({ strokeWeight: 8 });
  for (const node of [card, thick]) await bindNode(node, await loadTokens('file'), emptyStats());
  assert.equal(card.bound.topLeftRadius, 'Radius/8', 'Named a radius: a corner radius takes it, whatever its scope says');
  assert.equal(card.bound.strokeWeight, 'Width/1'); assert.equal(thick.bound.strokeWeight, 'Width/1', 'A radius is never a border width, nor is a focus ring’s width');
  assert.equal(card.bound.paddingLeft, 'Gap/16', 'A variable scoped for gaps comes before a hidden one named for them; a button’s padding is never used');
  // With nothing scoped for gaps, the hidden spacing variable named for them is used.
  globalThis.figma = figmaMock({ collections, variables: [number('Spacing/12', 12, []), number('Components/Card/Padding', 12, ['GAP'])] });
  const plain = box({}); await bindNode(plain, await loadTokens('file'), emptyStats());
  assert.equal(plain.bound.paddingLeft, 'Spacing/12');
  delete globalThis.figma;
});

test('a row of columns with dividers and a column of centred text: dividers stretch, columns keep their places, and both keep their boxes', async () => {
  const { buildPage, loadSystem, emptyStats } = await figmaSide();
  const para = (lines, x, y, align = 'LEFT') => ({ type: 'text', segments: lines.map((text, i) => ({ text: (i ? '\n' : '') + text, font: 'Helvetica', size: 10, fill: solid('#1a1a1a'), stroke: null, letterSpacing: 0 })),
    align, angle: 0, origin: [x, y + 10], left: x, right: x + Math.max(...lines.map(l => l.length)) * 6, lineHeight: 12, widths: lines.map(l => l.length * 6), size: 10, ascent: 0.75, descent: -0.25 });
  const scene = { width: 400, height: 300, images: {}, warnings: {}, nodes: [
    // Three columns on a panel, divided by lines; the middle one starts lower.
    rect(0, 200, 400, 60, { fill: '#f5f5f5' }), label('Alpha', 10, 210), line(90, 205, 90, 255), para(['Beta one', 'beta two'], 140, 220), line(238, 205, 238, 255), label('Gamma', 288, 210),
    // A narrow column of centred text, with a divider drawn a little past its edges.
    rect(300, 10, 90, 150, { fill: '#eeeeee' }), para(['Include:', '• Adults 18+'], 309, 20, 'CENTER'), line(295, 70.5, 395, 70.5), para(['Exclude:', '• T1D'], 321, 94, 'CENTER'),
  ] };
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]);
  globalThis.figma = figmaMock();
  const page = await buildPage(scene, 'Page 1', { x: 0, y: 0 }, { fonts, system: await loadSystem('file'), stats: emptyStats() });
  const row = page.children.find(n => n.name === 'Alpha'), column = page.children.find(n => n.name === 'Include:');
  assert.deepEqual([row.type, row.layoutMode, row.itemSpacing, row.counterAxisAlignItems], ['FRAME', 'HORIZONTAL', 50, 'MIN']);
  assert.deepEqual(row.children.map(n => n.type), ['TEXT', 'VECTOR', 'FRAME', 'VECTOR', 'TEXT'], 'Columns and dividers in one row');
  assert.deepEqual([row.children[1].layoutAlign, row.children[3].layoutAlign], ['STRETCH', 'STRETCH'], 'Dividers stretch across the row');
  assert.deepEqual([row.children[2].name, row.children[2].paddingTop], ['Offset', 11.5], 'The lower column keeps its place');
  assert.deepEqual([row.width, row.height, row.x, row.y], [400, 60, 0, 200], 'The row keeps its box');
  assert.deepEqual([column.layoutMode, column.counterAxisAlignItems, column.children.map(n => n.type)], ['VERTICAL', 'CENTER', ['TEXT', 'VECTOR', 'TEXT']], 'A divider past the column’s edges is still its divider');
  const include = column.children[0];
  assert.deepEqual([include.textAutoResize, include.width, include.characters], ['WIDTH_AND_HEIGHT', 72, 'Include:\n• Adults 18+'], 'Text keeps its lines and width');
  assert.deepEqual([column.width, column.height, column.x, column.y], [90, 150, 300, 10], 'The column keeps its box');
  assert.deepEqual([page.width, page.height], [400, 300]);
  delete globalThis.figma;
});

test('several design systems: this file wins a tie, then libraries in list order; each collection shows the mode that fits the page', async () => {
  const side = await tokenSide(), { designSystems, loadSystem, pickModes, modesOf, tokensIn, bindNode, emptyStats } = side;
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }, { modeId: 'd', name: 'Dark' }], defaultModeId: 'l' },
    { id: 'bc', modes: [{ modeId: 'bl', name: 'Light' }, { modeId: 'bx', name: 'Compact' }], defaultModeId: 'bl' }, { id: 'kc', modes: [{ modeId: 'k', name: 'Default' }], defaultModeId: 'k' }];
  // Each one a corner radius; a color in every system binds nothing.
  const variable = (id, collection, values, type = 'FLOAT', scopes = ['CORNER_RADIUS']) => ({ id, key: id, name: id, resolvedType: type, variableCollectionId: collection, valuesByMode: values, scopes });
  const red = { r: 0.8, g: 0.1, b: 0.1, a: 1 };
  globalThis.figma = figmaMock({
    collections,
    variables: [variable('radius/brand', 'c', { l: 4, d: 10 }), variable('Border/Red', 'c', { l: red, d: red }, 'COLOR', ['ALL_SCOPES'])],
    libraries: [
      { key: 'kit', libraryName: 'Product UI kit', variables: [variable('kitSix', 'kc', { k: 6 }), variable('kitTen', 'kc', { k: 10 })] },
      { key: 'brand', libraryName: 'Brand library', variables: [variable('libFour', 'bc', { bl: 4, bx: 4 }), variable('libSix', 'bc', { bl: 5, bx: 6 }), variable('libRed', 'bc', { bl: red, bx: red }, 'COLOR', ['ALL_SCOPES'])] },
    ],
  });
  const ids = ['file', 'library:Brand library', 'library:Product UI kit'];
  assert.deepEqual((await designSystems()).map(s => s.id), ids, 'This file first, then libraries by name');
  const system = await loadSystem([ids[2], ids[1], ids[0]]), stats = emptyStats();
  assert.equal(system.name, 'this file, Product UI kit and Brand library'); assert.deepEqual(system.libraries, ['Product UI kit', 'Brand library']);
  assert.ok(system.variables.every(v => v.variable.resolvedType === 'FLOAT'), 'Only number variables are read');
  // This file's Light has the 4 and its Dark the 10: a tie, so its default. The Brand library's Compact has both its sizes.
  const picked = await pickModes(system, [4, 6, 10]);
  assert.deepEqual([...picked], [['c', 'l'], ['bc', 'bx']], 'Single-mode collections need no pick');
  assert.deepEqual((await modesOf(system, picked)).map(m => [m.name, m.isDefault]), [['Light', true], ['Compact', false]]);
  const tokens = await tokensIn(system, picked);
  const box = radius => ({ type: 'RECTANGLE', id: 'r' + radius, width: 100, height: 100, cornerRadius: radius, fills: [], strokes: [], bound: {}, setBoundVariable(f, v) { this.bound[f] = v.id; } });
  const nodes = [box(4), box(6), box(10)];
  for (const node of nodes) await bindNode(node, tokens, stats);
  assert.deepEqual(nodes.map(n => n.bound.topLeftRadius), ['radius/brand', 'kitSix', 'kitTen'], 'Earlier systems win a tie');
  assert.equal(stats.numbers, 3);
  const listOrder = await tokensIn(await loadSystem(ids), picked), six = box(6);
  await bindNode(six, listOrder, emptyStats());
  assert.equal(six.bound.topLeftRadius, 'libSix', 'In list order Brand library comes before Product UI kit; its Compact 6 is picked');
  delete globalThis.figma;
});

test('the Import screens: choose a file, pick pages and options, import page by page, see the summary', async () => {
  const host = `<!doctype html><iframe name="plugin" id="plugin" src="/ui.html" style="width:440px;height:740px;border:0"></iframe><script>
    window.sent = []; window.held = null;
    window.release = async () => { while (!window.held) await new Promise(r => setTimeout(r, 10)); const answer = window.held; window.held = null; answer(); };
    const send = m => document.getElementById('plugin').contentWindow.postMessage({ pluginMessage: m }, '*');
    window.addEventListener('message', e => { const m = e.data.pluginMessage; if (!m) return; window.sent.push(m);
      if (m.type === 'ready') { send({ type: 'preferences', preferences: { preset: 'balanced', filename: 'x.pdf', importAs: 'layers', designSystem: 'lib', variableMode: 'Dark' } }); send({ type: 'command', mode: 'import' }); send({ type: 'selection', frames: [], ignored: 0 }); }
      if (m.type === 'import-fonts') send({ type: 'import-fonts', fonts: m.names.map(name => ({ name, found: null })), families: ['Inter', 'Myriad Pro', 'Poppins', 'Roboto', 'SignPainter'] });
      if (m.type === 'design-systems') send({ type: 'design-systems', systems: [{ id: 'file', name: 'This file' }, { id: 'lib', name: 'Brand library' }, { id: 'kit', name: 'Product UI kit' }] });
      // Figma's answers wait for the test, so it can look at the importing view.
      if (m.type === 'import-start') window.held = () => send({ type: 'import-ready', requestId: m.requestId });
      if (m.type === 'import-page') {
        send({ type: 'import-page-progress', requestId: m.requestId + 1, index: m.index, phase: 'binding', done: 9, total: 10 });
        send({ type: 'import-page-progress', requestId: m.requestId, index: m.index, phase: 'layers', done: 30, total: 120 });
        window.held = () => send({ type: 'import-page-done', requestId: m.requestId, index: m.index });
      }
      if (m.type === 'import-finish') send({ type: 'import-done', requestId: m.requestId, pages: 1, frames: 2, system: { name: 'Brand library', modes: ['Dark'] },
        numbers: 4, kept: { spacing: 0, radius: 2, border: 0 }, larger: 3, replaced: [{ from: 'Helvetica', to: 'Inter' }], warnings: { softMasks: 1 } });
    });</script>`;
  files.set('/import-host.html', Buffer.from(host));
  const ui = await browser.newPage({ viewport: { width: 440, height: 740 } }), errors = [];
  ui.on('pageerror', e => errors.push(e.message));
  await ui.goto(url + '/import-host.html');
  const panel = ui.frame({ name: 'plugin' });
  await panel.locator('#imp-run').waitFor();
  assert.equal(await panel.locator('#import-view').isVisible(), true, 'The Import PDF command opens on Import');
  assert.equal(await panel.locator('#imp-status').textContent(), 'Choose a file to import.');
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import');
  assert.deepEqual(await panel.locator('#imp-formats .badge').allTextContents(), ['PDF', 'AI', 'PSD', 'EPS', 'PNG', 'JPG']);
  await panel.locator('#imp-file').setInputFiles({ name: 'fixture.pdf', mimeType: 'application/pdf', buffer: files.get('/fixture.pdf') });
  await panel.locator('#imp-ready').waitFor();
  assert.equal(await panel.locator('#imp-name').textContent(), 'fixture.pdf');
  assert.equal(await panel.locator('#imp-badge').textContent(), 'PDF');
  assert.match(await panel.locator('#imp-meta').textContent(), /^1 page · \d+ KB$/);
  assert.equal(await panel.locator('#imp-pages-title').textContent(), 'Pages');
  assert.equal(await panel.locator('#imp-layers-section').isVisible(), false, 'Only Photoshop files list their layers');
  assert.equal(await panel.locator('.thumb').count(), 1);
  await panel.locator('.font-pick input').waitFor();
  assert.equal(await panel.locator('#imp-missing').textContent(), '1 missing');
  const pick = panel.locator('.font-pick input'), options = panel.locator('#font-picker [role=option]');
  assert.equal(await pick.inputValue(), 'Inter');
  await pick.click();
  assert.equal(await options.count(), 5, 'Opening shows every font, not only names containing the current one');
  assert.equal(await panel.locator('#font-picker [aria-selected=true]').textContent(), 'Inter', 'The current font is in view');
  await pick.pressSequentially('inter');
  assert.deepEqual(await options.allTextContents(), ['Inter', 'SignPainter'], 'Typing narrows the list, best match first');
  await pick.fill('myr');
  assert.deepEqual(await options.allTextContents(), ['Myriad Pro']);
  await pick.press('Escape');
  assert.equal(await pick.inputValue(), 'Inter', 'Escape keeps the last choice');
  assert.equal(await panel.locator('#font-picker').isVisible(), false);
  await pick.press('ArrowDown'); await pick.press('ArrowDown'); await pick.press('Enter');
  assert.equal(await pick.inputValue(), 'Myriad Pro', 'Arrow keys and Enter pick a font');
  await pick.click(); await options.filter({ hasText: 'Roboto' }).click();
  assert.equal(await pick.inputValue(), 'Roboto', 'Clicking picks a font');
  await pick.fill('Nope'); await pick.press('Tab');
  assert.equal(await pick.inputValue(), 'Roboto', 'A name that is not a font goes back to the last choice');
  await pick.fill('poppins'); await pick.press('Tab');
  assert.equal(await pick.inputValue(), 'Poppins', 'An exact font name typed in is kept');
  await panel.locator('#imp-system-value').filter({ hasText: 'Brand library' }).waitFor();
  assert.equal(await panel.locator('#imp-system-value').textContent(), 'Brand library', 'A single saved design system carries over');
  assert.equal(await panel.locator('#imp-mode').count(), 0, 'There is no variable mode to pick: the plugin picks it');
  const systemButton = panel.locator('#imp-system'), systemList = panel.locator('#imp-system-list'), boxes = systemList.locator('input[type=checkbox]');
  assert.equal(await systemList.isVisible(), false);
  await systemButton.click();
  assert.equal(await systemList.isVisible(), true); assert.equal(await systemButton.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await systemList.locator('label span:first-of-type').allTextContents(), ['None', 'This file', 'Brand library', 'Product UI kit']);
  assert.deepEqual(await boxes.evaluateAll(b => b.map(x => x.checked)), [false, false, true, false]);
  await systemList.getByText('None').click();
  assert.deepEqual(await boxes.evaluateAll(b => b.map(x => x.checked)), [true, false, false, false], 'None clears every pick');
  assert.equal(await panel.locator('#imp-system-value').textContent(), 'None');
  assert.equal(await panel.locator('#imp-status').isVisible(), false, 'A file ready to import needs no status line');
  await systemList.getByText('None').click();
  assert.equal(await boxes.first().isChecked(), true, 'None stays on until a system is picked');
  await systemList.getByText('Brand library').click();
  assert.deepEqual(await boxes.evaluateAll(b => b.map(x => x.checked)), [false, false, true, false], 'Picking a system turns None off');
  await systemList.getByText('Product UI kit').click(); await systemList.getByText('This file').click();
  assert.equal(await panel.locator('#imp-system-value').textContent(), 'This file, Brand library, Product UI kit', 'Picks show in list order, not click order');
  await boxes.nth(3).press('Escape');
  assert.equal(await systemList.isVisible(), false, 'Escape closes the list'); assert.equal(await systemButton.evaluate(b => b === document.activeElement), true, 'and returns to the button');
  await systemButton.click(); await systemList.getByText('Product UI kit').click();
  await panel.locator('#imp-name').click();
  assert.equal(await systemList.isVisible(), false, 'Clicking elsewhere closes the list');
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import 1 page');
  await panel.locator('.thumb').click(); assert.equal(await panel.locator('#imp-run').isDisabled(), true); await panel.locator('.thumb').click();
  await panel.locator('#imp-as').selectOption('images');
  for (const id of ['#imp-system-cell', '#imp-fonts-section']) assert.equal(await panel.locator(id).isVisible(), false, id + ' hides for pictures');
  assert.equal(await panel.locator('#imp-images-note').isVisible(), true);
  await panel.locator('#imp-as').selectOption('layers');
  await panel.locator('#tab-compress').click(); assert.equal(await panel.locator('#compress-view').isVisible(), true);
  await panel.locator('#tab-import').click(); assert.equal(await panel.locator('#imp-name').textContent(), 'fixture.pdf', 'Switching keeps the loaded PDF');
  await panel.locator('#imp-run').click();
  const phase = panel.locator('#imp-progress-phase'), bar = panel.locator('#imp-bar');
  await phase.filter({ hasText: 'Loading design system' }).waitFor();
  assert.equal(await panel.locator('#imp-progress-title').textContent(), 'Importing page 1 of 1', 'Something shows while Figma loads the tokens');
  assert.equal(await panel.locator('#imp-pages-list .spinner').evaluate(e => getComputedStyle(e).animationName), 'spin', 'The page’s icon turns');
  assert.equal(await bar.evaluate(e => getComputedStyle(e, '::after').animationName), 'sweep', 'and the bar keeps moving while Figma is busy');
  assert.equal(await bar.getAttribute('aria-valuenow'), '0');
  await ui.evaluate(() => window.release());
  await phase.filter({ hasText: 'Building layers · 30 of 120' }).waitFor();
  assert.equal(await bar.getAttribute('aria-valuenow'), '31', 'Layers fill the bar as they are made; reports from another import are ignored');
  await ui.evaluate(() => window.release());
  await panel.locator('#imp-done').waitFor();
  assert.equal(await bar.evaluate(e => e.classList.contains('busy')), false, 'The bar stops once the import ends');
  assert.equal(await panel.locator('#imp-done-title').textContent(), '1 page imported');
  assert.equal(await panel.locator('#imp-status').textContent(), 'Done. Your file was not changed.');
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import another file');
  const notes = await panel.locator('#imp-notes').textContent();
  assert.match(notes, /4 spacing, radius and border width values use tokens from Brand library\./);
  assert.match(notes, /Uses Dark mode, which fits this PDF best\./); assert.doesNotMatch(notes, /color/i);
  assert.match(notes, /No corner radius tokens in Brand library, so 2 corner radii kept their values\./);
  assert.match(notes, /3 paddings and gaps are much larger than any spacing token in Brand library, so they kept their values\./);
  assert.doesNotMatch(notes, /kept the PDF's size/);
  assert.doesNotMatch(notes, /text style/i);
  assert.match(notes, /2 boxes became auto-layout frames\./); assert.match(notes, /Helvetica now uses Inter/); assert.match(notes, /soft edges/);
  assert.equal(await panel.locator('#imp-select-unmatched').count(), 0, 'No colors bind, so there are no layers to review');
  const sent = await ui.evaluate(() => window.sent);
  const start = sent.find(m => m.type === 'import-start'), pageMsg = sent.find(m => m.type === 'import-page');
  assert.deepEqual(start.options, { arrange: 'row', designSystems: ['file', 'lib'], replacements: { Helvetica: 'Poppins' } });
  assert.equal(pageMsg.n, 1); assert.equal(pageMsg.name, 'Page 1'); assert.ok(pageMsg.page.nodes.length > 3);
  const prefs = sent.filter(m => m.type === 'preferences').at(-1).preferences;
  assert.equal(prefs.mode, 'import'); assert.equal(prefs.importAs, 'layers'); assert.deepEqual(prefs.designSystems, ['file', 'lib']); assert.equal(prefs.designSystem, undefined); assert.equal(prefs.variableMode, undefined, 'An old saved mode is dropped'); assert.deepEqual(prefs.replacements, { Helvetica: 'Poppins' });
  await panel.locator('#imp-run').click();
  for (const name of ['second.pdf', 'third.pdf']) {
    await panel.locator('#imp-file').setInputFiles({ name, mimeType: 'application/pdf', buffer: files.get('/fixture.pdf') });
    await panel.locator('#imp-name').filter({ hasText: name }).waitFor();
    assert.equal(await panel.locator('#imp-ready').isVisible(), true, `${name} opens after another PDF`);
  }
  assert.deepEqual(errors, []);
  await ui.close();
});

test('a Photoshop file reads as layers: text with its font and box, shapes and boxes, pictures, groups, clipping, masks, hidden and adjustment layers', async () => {
  const tab = await browser.newPage();
  await tab.goto(url); await tab.addScriptTag({ url: '/psd.js' });
  const out = await tab.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch('/fixture.psd')).arrayBuffer()), doc = Psd.openPsd(bytes, 'Hero banner.psd');
    const plain = p => JSON.parse(JSON.stringify(p, (k, v) => v instanceof Uint8Array ? v.length : v));
    return { pages: doc.pages.map(({ n, name, width, height, x, y }) => ({ n, name, width, height, x, y })), shown: Psd.census(doc, [0], false), all: Psd.census(doc, [0], true),
      fonts: Psd.psdFonts(doc, [0], false), hiddenFonts: Psd.psdFonts(doc, [0], true), page: plain(await Psd.readPsdPage(doc, 1)), hidden: plain(await Psd.readPsdPage(doc, 1, { hidden: true })), image: plain(await Psd.readPsdImage(doc, 1)) };
  });
  await tab.close();
  assert.deepEqual(out.pages, [{ n: 1, name: 'Hero banner', width: 400, height: 300, x: 0, y: 0 }], 'A file without artboards is one page named after the file');
  assert.deepEqual([out.shown.text, out.shown.shape, out.shown.pixel, out.shown.group, out.shown.adjustment, out.shown.hidden, out.shown.layers], [2, 3, 4, 1, 1, 1, 10]);
  assert.equal(out.all.layers, 11, 'Including hidden layers counts them too');
  assert.deepEqual(out.fonts, ['Inter-Bold', 'Roboto-Regular']);
  const nodes = out.page.nodes, named = name => all(nodes).find(n => n.name === name);
  assert.equal(out.page.background, null, 'A Photoshop canvas has no background of its own');
  assert.deepEqual(nodes.map(n => n.name), ['Background', 'Photo', 'Card', 'Clipping mask', 'Title', 'Copy', 'Ring', 'Dots', 'Faded'], 'Bottom layer first; the adjustment layer is left out');
  assert.deepEqual(out.page.warnings, { adjustments: 1 });
  const background = named('Background');
  assert.equal(background.type, 'path', 'A layer of one flat color is a rectangle, not a picture');
  assert.deepEqual([background.fill.color, background.box.radii], ['#fafafa', [0, 0, 0, 0]]);
  const photo = named('Photo');
  assert.deepEqual([photo.type, photo.matrix, photo.opacity, photo.layerOpacity, photo.blend], ['image', [100, 0, 0, -50, 20, 70], 1, 0.8, 'MULTIPLY'], 'The layer’s opacity is the layer’s, not its paint’s');
  const card = named('Card');
  assert.deepEqual(card.box.radii, [12, 12, 12, 12], 'A rounded rectangle shape is a box with its corner radius');
  assert.equal(card.fill.color, '#1e5ac8');
  assert.deepEqual(card.effects, [{ type: 'DROP_SHADOW', color: '#000000', opacity: 0.5, offset: [0, 4], radius: 8, spread: 0 }], 'A drop shadow lit from above falls straight down');
  const clip = named('Clipping mask');
  assert.equal(clip.luminance, false, 'A clipped layer shows only where the layer under it has paint');
  assert.deepEqual([clip.children[0].children[0].d, clip.children[0].children[0].name, clip.children[0].children[0].effects], [card.d, undefined, undefined], 'The mask is a plain copy of the layer under it');
  assert.equal(clip.children[1].name, 'Stripe');
  const title = named('Title'), [segment] = title.segments;
  assert.deepEqual([segment.text, segment.font, segment.size, segment.fill.color, segment.letterSpacing], ['Sign up', 'Inter-Bold', 20, '#ffffff', 1], 'Tracking is thousandths of the size');
  assert.deepEqual([title.origin, title.align, title.wrap, title.lineHeight], [[30, 132], 'LEFT', undefined, 24], 'Point text starts on its anchor, with auto leading');
  const body = named('Body');
  assert.deepEqual([body.wrap, body.left, body.right, body.align, body.origin], [180, 200, 380, 'CENTER', [200, 251.2]], 'Text in a box wraps at the box’s width');
  assert.deepEqual(named('Copy').children.map(n => n.name), ['Body'], 'A hidden layer stays out unless asked for');
  const draft = all(out.hidden.nodes).find(n => n.name === 'Draft note');
  assert.equal(draft.hidden, true, 'Included hidden layers come in hidden');
  const ring = named('Ring');
  assert.deepEqual(ring.parts.map(p => p.op), ['UNION', 'SUBTRACT'], 'A shape cut by another keeps how its parts join');
  assert.ok(ring.parts.every(p => p.bounds.length === 4 && p.bounds[2] > p.bounds[0]), 'Each part knows where it is drawn');
  assert.equal(named('Dots').parts, undefined, 'Parts that only add up without touching are one path');
  assert.equal(named('Faded').type, 'image', 'A layer mask fades the picture itself');
  assert.equal(out.image.nodes.length, 1); assert.deepEqual(out.image.nodes[0].matrix, [400, 0, 0, -300, 0, 300], 'One image is the flattened file');
});

test('file kinds are told apart by their first bytes, and a name where two start alike', () => {
  const bytes = text => new Uint8Array([...text].map(c => c.charCodeAt(0)));
  assert.equal(detect(bytes('%PDF-1.7\n'), 'a.pdf'), 'pdf');
  assert.equal(detect(bytes('%PDF-1.6\n'), 'Campaign.AI'), 'ai', 'An Illustrator file is a PDF inside');
  assert.equal(detect(bytes('8BPS\x00\x01'), 'x.psd'), 'psd');
  assert.equal(detect(bytes('8BPS\x00\x02'), 'x.psb'), 'psd', 'A large-document Photoshop file too');
  assert.equal(detect(bytes('%!PS-Adobe-3.0 EPSF-3.0\n'), 'logo.eps'), 'eps');
  assert.equal(detect(new Uint8Array([0xc5, 0xd0, 0xd3, 0xc6, 0, 0]), 'logo.eps'), 'eps', 'An EPS with a preview picture');
  assert.equal(detect(bytes('%!PS-Adobe-3.0\n'), 'old.ai'), 'ai-postscript', 'An Illustrator file with no PDF inside');
  assert.equal(detect(new Uint8Array([0x06, 0x06, 0xed, 0xf5, 0xd8, 0x1d, 0x46, 0xe5, 0xbd, 0x31, 0xef, 0xe7, 0xfe, 0x74, 0xb7, 0x1d]), 'Brochure.indd'), 'indesign');
  assert.equal(detect(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), 'photo.png'), 'png');
  assert.equal(detect(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'photo.jpg'), 'jpg');
  assert.equal(detect(bytes('GIF89a'), 'photo.gif'), 'image', 'Other pictures aren’t read');
  assert.equal(detect(bytes('hello'), 'notes.txt'), 'unknown');
});

// A plugin window whose Figma answers at once.
async function importPanel(src = '/ui.html') {
  const host = `<!doctype html><iframe name="plugin" id="plugin" src="${src}" style="width:440px;height:740px;border:0"></iframe><script>
    window.sent = [];
    const send = m => document.getElementById('plugin').contentWindow.postMessage({ pluginMessage: m }, '*');
    window.addEventListener('message', e => { const m = e.data.pluginMessage; if (!m) return; window.sent.push(m);
      if (m.type === 'ready') { send({ type: 'preferences', preferences: { preset: 'balanced', filename: 'x.pdf' } }); send({ type: 'command', mode: 'import' }); send({ type: 'selection', frames: [], ignored: 0 }); }
      if (m.type === 'import-fonts') send({ type: 'import-fonts', fonts: m.names.map(name => ({ name, found: name === 'Inter-Bold' ? { family: 'Inter', style: 'Bold' } : null })), families: ['Inter', 'Roboto'] });
      if (m.type === 'design-systems') send({ type: 'design-systems', systems: [{ id: 'file', name: 'This file' }] });
      if (m.type === 'import-start') send({ type: 'import-ready', requestId: m.requestId });
      if (m.type === 'import-page') send({ type: 'import-page-done', requestId: m.requestId, index: m.index });
      if (m.type === 'import-finish') send({ type: 'import-done', requestId: m.requestId, pages: window.sent.filter(s => s.type === 'import-page').length, frames: 0, system: null, numbers: 0, kept: {}, replaced: [], warnings: { adjustments: 1 } });
    });</script>`;
  files.set('/kinds-host.html', Buffer.from(host));
  const ui = await browser.newPage({ viewport: { width: 440, height: 740 } }), errors = [];
  ui.on('pageerror', e => errors.push(e.message));
  await ui.goto(url + '/kinds-host.html');
  const panel = ui.frame({ name: 'plugin' });
  await panel.locator('#imp-run').waitFor();
  return { ui, panel, errors };
}

test('a Photoshop file shows what its layers become, can bring its hidden layers, and imports as one frame named after it', async () => {
  const { ui, panel, errors } = await importPanel();
  await panel.locator('#imp-file').setInputFiles({ name: 'Hero banner.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: files.get('/fixture.psd') });
  await panel.locator('#imp-ready').waitFor();
  assert.equal(await panel.locator('#imp-badge').textContent(), 'PSD');
  assert.match(await panel.locator('#imp-meta').textContent(), /^Photoshop · 400 × 300 · 10 layers · \d+ KB$/);
  assert.equal(await panel.locator('#imp-pages-section').isVisible(), false, 'One design has no pages to pick');
  assert.equal(await panel.locator('#imp-preview-section').isVisible(), true, 'It shows a preview instead');
  await panel.locator('#imp-preview[src^="data:image/png"]').waitFor();
  assert.deepEqual((await panel.locator('#imp-layers .layer-row').allTextContents()), ['2 text layersEditable text', '3 shape layersVectors', '4 pixel layersImages', '1 groupGroups', '1 adjustment layerLeft out']);
  assert.equal(await panel.locator('#imp-hidden-label').textContent(), 'Include 1 hidden layer');
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import 10 layers');
  assert.equal(await panel.locator('#imp-status').textContent(), '10 layers ready. Adjustment layers are left out.');
  assert.equal(await panel.locator('#imp-arrange-cell').isVisible(), false, 'One design has nothing to arrange');
  assert.equal(await panel.locator('#imp-as-images').textContent(), 'One image');
  await panel.locator('.font-pick input').waitFor();
  assert.equal(await panel.locator('#imp-missing').textContent(), '1 missing', 'Roboto-Regular is not in this Figma');
  await panel.locator('#imp-hidden').check();
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import 11 layers');
  await panel.locator('#imp-run').click();
  await panel.locator('#imp-done').waitFor();
  assert.equal(await panel.locator('#imp-done-title').textContent(), '11 layers imported');
  assert.match(await panel.locator('#imp-notes').textContent(), /Adjustment layers were left out/);
  const sent = await ui.evaluate(() => window.sent), pageMsg = sent.find(m => m.type === 'import-page');
  assert.equal(pageMsg.name, 'Hero banner', 'The frame is named after the file');
  assert.ok(all(pageMsg.page.nodes).some(n => n.name === 'Draft note' && n.hidden), 'The hidden layer came along, hidden');
  assert.deepEqual(errors, []);
  await ui.close();
});

test('an Illustrator file imports its artboards; InDesign, pictures and AI files without a PDF copy each say what to do', async () => {
  const { ui, panel, errors } = await importPanel();
  const title = panel.locator('#imp-drop-title'), help = panel.locator('#imp-drop-help');
  await panel.locator('#imp-file').setInputFiles({ name: 'Campaign.ai', mimeType: 'application/postscript', buffer: files.get('/fixture.pdf') });
  await panel.locator('#imp-ready').waitFor();
  assert.equal(await panel.locator('#imp-badge').textContent(), 'AI');
  assert.match(await panel.locator('#imp-meta').textContent(), /^Illustrator · 1 artboard · \d+ KB$/);
  assert.equal(await panel.locator('#imp-pages-title').textContent(), 'Artboards');
  assert.equal(await panel.locator('#imp-arrange-label').textContent(), 'Arrange artboards');
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import 1 artboard');
  await panel.locator('#imp-run').click(); await panel.locator('#imp-done').waitFor();
  assert.equal(await panel.locator('#imp-done-title').textContent(), '1 artboard imported');
  assert.equal((await ui.evaluate(() => window.sent)).find(m => m.type === 'import-page').name, 'Artboard 1');
  await panel.locator('#imp-run').click();

  const noPdf = await PDFDocument.create(), font = await noPdf.embedFont(StandardFonts.Helvetica);
  noPdf.addPage([600, 400]).drawText('This is an Adobe Illustrator File that was saved without PDF Content.', { x: 20, y: 300, size: 10, font });
  const cases = [
    ['Old.ai', Buffer.from(await noPdf.save()), 'This Illustrator file has no PDF copy inside', /Create PDF Compatible File/],
    ['Brochure.indd', Buffer.from([0x06, 0x06, 0xed, 0xf5, 0xd8, 0x1d, 0x46, 0xe5, 0xbd, 0x31, 0xef, 0xe7, 0xfe, 0x74, 0xb7, 0x1d, 0, 0]), 'InDesign files can’t be read here', /Export, then Adobe PDF/],
    ['photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'This picture can’t be read', /^Try saving it again as PNG or JPG\./],
    ['photo.gif', Buffer.from('GIF89a\x01\x00\x01\x00'), 'DH Forge can’t open this kind of file', /^Choose a PDF, AI, PSD, EPS, PNG or JPG file\.$/],
    ['Broken.eps', Buffer.from('%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\nfoo bar\n'), 'This EPS file can’t be converted', /\/undefined in foo/],
  ];
  for (const [name, buffer, expected, advice] of cases) {
    await panel.locator('#imp-file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await title.filter({ hasText: expected }).waitFor();
    assert.match(await help.textContent(), advice, name);
    assert.equal(await panel.locator('#imp-formats').isVisible(), false, 'The format badges make way for the message');
    assert.equal(await panel.locator('#imp-drop-button').textContent(), 'Choose another file');
    assert.equal(await panel.locator('#imp-status').textContent(), expected + '.');
  }
  assert.deepEqual(errors, []);
  await ui.close();
});

// Illustrator's own copy of a document, as an EPS carries it after the
// PostScript: compressed, in ASCII85, in comment lines.
function ascii85(buffer) {
  let out = '';
  for (let i = 0; i < buffer.length; i += 4) {
    const chunk = [...buffer.subarray(i, i + 4)], n = chunk.length;
    while (chunk.length < 4) chunk.push(0);
    let v = ((chunk[0] << 24) | (chunk[1] << 16) | (chunk[2] << 8) | chunk[3]) >>> 0;
    if (v === 0 && n === 4) { out += 'z'; continue; }
    const digits = [];
    for (let j = 0; j < 5; j++) { digits.unshift(String.fromCharCode(33 + (v % 85))); v = Math.floor(v / 85); }
    out += digits.slice(0, n + 1).join('');
  }
  return out + '~>';
}
// A zstd frame of stored blocks, as a zstd reader takes them: Node can
// compress with zstd only from version 22.15, and the checks run on 20.
function zstdFrame(data) {
  const size = Buffer.alloc(4), parts = [Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0xa0]), size];
  size.writeUInt32LE(data.length);
  for (let at = 0; at < data.length; at += 131072) {
    const block = data.subarray(at, at + 131072), last = at + 131072 >= data.length ? 1 : 0, head = (block.length << 3) | last;
    parts.push(Buffer.from([head & 0xff, (head >> 8) & 0xff, (head >> 16) & 0xff]), block);
  }
  return Buffer.concat(parts);
}
function nativeCopy(native, { zlib = false } = {}) {
  const packed = zlib ? deflateSync(Buffer.from(native)) : zstdFrame(Buffer.from(native));
  return `%AI9_PrivateDataBegin\n%!PS-Adobe-3.0 EPSF-3.0\n%AI5_FileFormat 14.0\n${zlib ? '%AI12_CompressedData' : '%AI24_DataStream'}\n${ascii85(packed).match(/.{1,100}/g).map(l => '%' + l).join('\n')}\n%AI9_PrivateDataEnd\n`;
}
// The violet of an RGB document, as Illustrator writes it in an EPS's CMYK and
// in its own copy, and a grey of the document's tinted at 20%.
const NATIVE = '0 O\r0.915281891822815 1 0.051850154995918 0.034302283078432 0.243137254901961 0.03921568627451 0.56078431372549 Xa\r'
  + '0.12845 0.175418 0 0 0.242009282112122 0.040609933435917 0.567925333976746 (R=68 G=8 B=151) 0.8 1 XK\r';

// An EPS with a preview picture in front of its PostScript, as Illustrator
// saves it: colors in CMYK, its own copy of the document after the drawing,
// and a font whose one-storey a and raised 2 have names of their own.
function epsFixture() {
  const ps = Buffer.from(`%!PS-Adobe-3.0 EPSF-3.0
%%Creator: Adobe Illustrator(R) 28.0
%%BoundingBox: 10 20 210 120
%%EndComments
.915282 1 .0518502 .0343023 setcmykcolor 10 20 100 100 rectfill
.678248 .611475 .600397 .485298 setcmykcolor 110 20 100 100 rectfill
.12845 .175418 0 0 setcmykcolor 110 20 100 10 rectfill
/Helvetica findfont dup length dict begin
  { 1 index /FID ne { def } { pop pop } ifelse } forall
  /CharStrings CharStrings dup length 2 add dict copy def
  CharStrings /a.alt CharStrings /a get put
  CharStrings /two.numerator CharStrings /two get put
  /Encoding Encoding 256 array copy def
  Encoding 127 /a.alt put Encoding 33 /two.numerator put
  /FontName /AltHelvetica def currentdict /UniqueID undef currentdict /XUID undef
  currentdict
end /AltHelvetica exch definefont pop
1 setgray /Helvetica findfont 18 scalefont setfont 30 80 moveto (Hello EPS) show
/AltHelvetica findfont 18 scalefont setfont 30 50 moveto (Gr\\177phs in m!) show
showpage
%%EOF
${nativeCopy(NATIVE)}`);
  const preview = Buffer.from('TIFF preview'), head = Buffer.alloc(30);
  head.writeUInt32BE(0xc5d0d3c6, 0); head.writeUInt32LE(30, 4); head.writeUInt32LE(ps.length, 8); head.writeUInt32LE(30 + ps.length, 20); head.writeUInt32LE(preview.length, 24); head.writeUInt16LE(0xffff, 28);
  return Buffer.concat([head, ps, preview]);
}

// Illustrator's document settings list each artboard, a value before its key:
// two corners, in the copy's coordinates, and a name. Here the artwork spans
// 100 to 400 across and -50 to 50 up. Its layer has a red line 2 wide, from
// 120, 25 to 180, 23.
const artboards = boards => '%%HiResBoundingBox: 100 -50 400 50\r%_/Array :\r' + boards.map(([name, [x0, y0], [x1, y1]]) =>
  `%_/Dictionary :\r%_${x0} ${y0} /RealPointRelToROrigin\r%_ (PositionPoint1) ,\r%_(${name}) /UnicodeString (Name) ,\r%_0 /Int (DisplayMark) ,\r%_${x1} ${y1} /RealPointRelToROrigin\r%_ (PositionPoint2) ,\r%_/FillStyle : 0 1 0 0 0 Xy\r%_/Def ;\r%_ (EachArtboardColor) ,\r%_; ,\r`).join('') + '%_; (ArtboardArray) ,\r'
  + '%AI5_BeginLayer\r1 1 1 1 0 0 1 3 79 79 255 0 50 0 Lb\r(Layer 1) Ln\r0 J 0 j 2 w 10 M []0 d\r0 0.99 1 0 1 0 0 XA\r120 25 m\r180 23 L\rS\r%_/ArtDictionary :\r%_; \r0 0.99 1 0 1 0 0 Xa\r150 0 m\r160 0 L\rf\r%AI5_EndLayer--\r';

test('Illustrator’s own copy puts an EPS’s colors back to RGB, from Illustrator 2020 on and before, and says where its artboards are; other EPS files pass through', async () => {
  const { fromIllustrator } = await import('../src/import/eps-illustrator.js');
  const eps = (native, box = '0 0 300 100') => Buffer.from(`%!PS-Adobe-3.0 EPSF-3.0\n%%HiResBoundingBox: ${box}\n%%EndComments\n%%EndProlog\n.915282 1 .0518502 .0343023 cmyk\n0 0 1 0 setcmykcolor\n${native}`);
  for (const zlib of [false, true]) {
    const out = Buffer.from((await fromIllustrator(eps(nativeCopy(NATIVE, { zlib })))).eps).toString('latin1');
    assert.match(out, /\n0\.243137 0\.039216 0\.560784 setrgbcolor\n/, zlib ? 'zlib' : 'Zstandard');
    assert.match(out, /\n0 0 1 0 setcmykcolor\n/, 'A color with no pair stays CMYK');
  }
  const plain = eps('');
  assert.deepEqual(await fromIllustrator(plain), { eps: plain, artboards: [] }, 'An EPS without Illustrator’s copy is left as it is');
  const boards = artboards([['Logo', [100, 50], [200, -50]], ['Icon \\(dark\\) \\303\\251', [300, 50], [400, -50]]]), both = eps(nativeCopy(boards));
  const read = await fromIllustrator(both);
  assert.equal(read.eps, both);
  assert.deepEqual(read.artboards.map(({ name, box }) => ({ name, box })), [{ name: 'Logo', box: [0, 0, 100, 100] }, { name: 'Icon (dark) é', box: [200, 0, 300, 100] }],
    'Each artboard is placed where the artwork sits in the EPS');
  assert.deepEqual(read.artboards.map(a => a.strokes), [[{ draw: [0, 20, 25, 1, 80, 27], width: 2, cap: 0, join: 0, miter: 10, dash: [], color: [1, 0, 0] }], []],
    'The stroked line is on the first artboard, from its top left; the filled one isn’t a stroke');
  assert.deepEqual((await fromIllustrator(eps(nativeCopy(boards), '0 0 100 100'))).artboards, [], 'An EPS saved with Use Artboards is its artboard already');
});

test('an Illustrator EPS becomes a page for each artboard, named after it and holding only its own layers, its outlined strokes lines again', async () => {
  const { ui, panel, errors } = await importPanel();
  // The red line is drawn as its outline, as Illustrator's Medium Resolution
  // flattener saves it; a red triangle drawn after it joins it in one layer.
  const ps = `%!PS-Adobe-3.0 EPSF-3.0
%%Creator: Adobe Illustrator(R) 28.0
%%BoundingBox: 0 0 300 100
%%HiResBoundingBox: 0 0 300 100
%%EndComments
1 0 0 setrgbcolor 10 10 80 60 rectfill
19.967 74.001 moveto 79.967 72.001 lineto 80.033 73.999 lineto 20.033 75.999 lineto closepath fill
10 80 moveto 30 80 lineto 20 95 lineto closepath fill
0 0 1 setrgbcolor 220 20 60 70 rectfill
showpage
%%EOF
${nativeCopy(artboards([['Logo', [100, 50], [200, -50]], ['Icon', [300, 50], [400, -50]]]))}`;
  await panel.locator('#imp-file').setInputFiles({ name: 'Brand.eps', mimeType: 'application/postscript', buffer: Buffer.from(ps) });
  await panel.locator('#imp-ready').waitFor({ timeout: 30000 });
  assert.match(await panel.locator('#imp-meta').textContent(), /^2 pages · \d+ KB$/);
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import 2 pages');
  await panel.locator('#imp-run').click(); await panel.locator('#imp-done').waitFor();
  assert.equal(await panel.locator('#imp-done-title').textContent(), '2 pages imported');
  const pages = (await ui.evaluate(() => window.sent)).filter(m => m.type === 'import-page');
  assert.deepEqual(pages.map(m => [m.name, m.page.width, m.page.height]), [['Logo', 100, 100], ['Icon', 100, 100]], 'Each page is its artboard, not the whole artwork');
  assert.deepEqual(pages.map(m => all(m.page.nodes).filter(n => n.type === 'path').map(n => n.stroke ? [n.d, n.stroke.color, n.strokeWeight, n.cap] : [n.fill.color, n.bounds.map(v => Math.round(v * 100) / 100)])),
    [[['#ff0000', [10, 30, 90, 90]], ['M 20 25 L 80 27', '#ff0000', 2, 'NONE'], ['#ff0000', [10, 5, 30, 20]]], [['#0000ff', [20, 10, 80, 80]]]],
    'Each page holds only the layers on its artboard, where they sit on it; the outlined line is a line 2 wide again, and the triangle stays filled');
  assert.deepEqual(errors, []);
  await ui.close();
});

for (const [where, src] of [['in a worker', '/ui.html'], ['in the window when workers are blocked', '/blocked-ui.html']]) {
  test(`an EPS becomes a PDF ${where} and imports as one page named after the file, its text editable`, async () => {
    const { ui, panel, errors } = await importPanel(src);
    await panel.locator('#imp-file').setInputFiles({ name: 'Logo_final.eps', mimeType: 'application/postscript', buffer: epsFixture() });
    await panel.locator('#imp-ready').waitFor({ timeout: 30000 });
    assert.equal(await panel.locator('#imp-badge').textContent(), 'EPS');
    assert.match(await panel.locator('#imp-meta').textContent(), /^1 page · \d+ KB$/);
    assert.equal(await panel.locator('#imp-run').textContent(), 'Import 1 page');
    await panel.locator('#imp-thumbs .thumb img').waitFor();
    await panel.locator('#imp-run').click(); await panel.locator('#imp-done').waitFor();
    assert.equal(await panel.locator('#imp-done-title').textContent(), '1 page imported');
    const pageMsg = (await ui.evaluate(() => window.sent)).find(m => m.type === 'import-page'), nodes = all(pageMsg.page.nodes);
    assert.equal(pageMsg.name, 'Logo_final', 'The frame is named after the file');
    assert.deepEqual([pageMsg.page.width, pageMsg.page.height], [200, 100], 'The page is the EPS’s bounding box');
    assert.deepEqual(nodes.filter(n => n.type === 'text').map(n => n.segments.map(s => s.text).join('').trim()), ['Hello EPS\nGraphs in m²'], 'Letters drawn with alternate glyphs keep their letters');
    const fills = nodes.map(n => n.fill?.color).filter(Boolean);
    assert.ok(fills.includes('#3e0a8f'), `A violet CMYK can't print comes back as the document's RGB, from Illustrator's own copy: ${fills}`);
    assert.ok(fills.includes('#d8cee9'), `A tinted swatch comes back tinted: ${fills}`);
    assert.ok(fills.includes('#3e3e3e'), `A CMYK color with no RGB in the copy turns back through SWOP: ${fills}`);
    assert.deepEqual(errors, []);
    await ui.close();
  });
}

test('the plugin’s Ghostscript does without its less common standard fonts: text in one, or in a font it stands for, is drawn with a stand-in under its own name', async () => {
  const html = await readFile('dist/ui.html', 'utf8'), tag = '<script type="application/gzip" id="ghostscript">', from = html.indexOf(tag) + tag.length;
  const wasm = await unpack(html.slice(from, html.indexOf('</script>', from)).trim()), program = Buffer.from(wasm).toString('latin1');
  for (const name of LEFT_OUT) assert.ok(!program.includes(`${name}\0`) && program.includes(`~${name.slice(1)}\0`), `${name} is left out`);
  // Ghostscript picks Helvetica Narrow for a narrow font it lacks, Palatino for Garamond.
  const fonts = ['Palatino-Roman', 'Helvetica-Narrow-Bold', 'Bookman-Light', 'NewCenturySchlbk-Italic', 'AvantGarde-Demi', 'ZapfChancery-MediumItalic', 'Futura-Condensed', 'Garamond', 'Helvetica', 'Times-Roman'];
  const eps = `%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 300 ${20 * fonts.length + 20}\n%%EndComments\n`
    + fonts.map((font, i) => `/${font} findfont 12 scalefont setfont 10 ${20 + 20 * i} moveto (${font}) show\n`).join('') + 'showpage\n';
  const doc = await PDFDocument.load(await epsToPdf(wasm, new Uint8Array(Buffer.from(eps))));
  const names = [...doc.context.enumerateIndirectObjects()].map(([, o]) => o).filter(o => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Font'))
    .map(o => o.get(PDFName.of('BaseFont')).decodeText().replace(/^[A-Z]{6}\+/, ''));
  assert.deepEqual(names.sort(), [...fonts].sort());
});

test('a layered file’s layers keep their names, visibility, opacity, shadows and outlines; text in a box wraps; a cut shape is a boolean group', async () => {
  const { buildPage, emptyStats } = await figmaSide();
  globalThis.figma = figmaMock();
  const solid = color => ({ type: 'SOLID', color, opacity: 1 });
  const page = { width: 400, height: 400, background: null, images: {}, warnings: {}, nodes: [
    { type: 'path', name: 'Ring', d: 'M 250 20 L 330 20 L 330 80 L 250 80 Z M 270 40 L 310 40 L 310 60 L 270 60 Z', bounds: [250, 20, 330, 80], rule: 'NONZERO', fill: solid('#00a050'), stroke: null, blend: 'NORMAL',
      parts: [{ d: 'M 250 20 L 330 20 L 330 80 L 250 80 Z', rule: 'NONZERO', op: 'UNION', bounds: [250, 20, 330, 80] }, { d: 'M 270 40 L 310 40 L 310 60 L 270 60 Z', rule: 'NONZERO', op: 'SUBTRACT', bounds: [270, 40, 310, 60] }] },
    { type: 'path', name: 'Card', d: 'M 20 100 L 220 100 L 220 160 L 20 160 Z', bounds: [20, 100, 220, 160], rule: 'NONZERO', fill: solid('#1e5ac8'), stroke: solid('#000000'), strokeWeight: 2, align: 'INSIDE', miter: 100, blend: 'NORMAL', box: { radii: [12, 12, 12, 12] },
      layerOpacity: 0.5, effects: [{ type: 'DROP_SHADOW', color: '#000000', opacity: 0.5, offset: [0, 4], radius: 8, spread: 2 }] },
    { type: 'path', name: 'Rectangle 5 copy', d: 'M 0 340 L 400 340 L 400 370 L 0 370 Z', bounds: [0, 340, 400, 370], rule: 'NONZERO', fill: solid('#1e1e1e'), stroke: null, blend: 'NORMAL', box: { radii: [0, 0, 0, 0] } },
    { type: 'text', name: 'Notice', segments: [{ text: '© 2021', font: 'Roboto-Regular', size: 12, fill: solid('#ffffff'), stroke: null, letterSpacing: 0 }], align: 'LEFT', angle: 0, origin: [40, 360], left: 40, right: 40, lineHeight: null, size: 12, ascent: 0.8, descent: -0.2 },
    { type: 'text', name: 'Link', segments: [{ text: 'example.com', font: 'Roboto-Regular', size: 12, fill: solid('#ffffff'), stroke: null, letterSpacing: 0 }], align: 'LEFT', angle: 0, origin: [290, 360], left: 290, right: 290, lineHeight: null, size: 12, ascent: 0.8, descent: -0.2 },
    { type: 'text', name: 'Body', segments: [{ text: 'Some longer body text that wraps', font: 'Roboto-Regular', size: 14, fill: solid('#141414'), stroke: null, letterSpacing: 0, underline: true }], align: 'JUSTIFIED', angle: 0,
      origin: [200, 251.2], left: 200, right: 380, wrap: 180, lineHeight: 16.8, size: 14, ascent: 0.8, descent: -0.2, ink: [201, 243, 379, 280],
      outline: { paint: solid('#ffffff'), weight: 3, align: 'OUTSIDE' } },
    { type: 'text', name: 'Draft', hidden: true, segments: [{ text: 'Draft', font: 'Roboto-Regular', size: 16, fill: solid('#000000'), stroke: null, letterSpacing: 0, caps: true }], align: 'LEFT', angle: 0, origin: [20, 216], left: 20, right: 20, lineHeight: null, size: 16, ascent: 0.8, descent: -0.2 },
  ] };
  const frame = await buildPage(page, 'Hero banner', { x: 0, y: 0 }, { fonts: new Map([['Roboto-Regular', { family: 'Inter', style: 'Regular' }]]), system: null, stats: emptyStats() });
  assert.equal(frame.name, 'Hero banner'); assert.deepEqual(frame.fills, [], 'A canvas with no background stays clear');
  const made = figma.made.filter(n => !n.removed), byName = name => made.find(n => n.name === name);
  const ring = byName('Ring');
  assert.equal(ring.type, 'BOOLEAN_OPERATION'); assert.equal(ring.booleanOperation, 'SUBTRACT'); assert.equal(ring.children.length, 2);
  assert.ok(ring.children.every(c => c.fills.length === 1 && !c.strokes.length), 'Each part is filled, with no stroke: Figma combines an unfilled part by its stroke');
  assert.deepEqual(ring.children.map(c => [c.x, c.y, c.vectorPaths[0].data.split(' ').slice(0, 3).join(' ')]), [[250, 20, 'M 0 0'], [270, 40, 'M 0 0']], 'Each part sits where its own path starts');
  assert.equal(ring.fills[0].color.g.toFixed(3), (160 / 255).toFixed(3), 'The boolean group carries the paint');
  const card = byName('Card');
  assert.deepEqual([card.type, card.cornerRadius, card.opacity, card.strokeAlign, card.strokeMiterLimit], ['RECTANGLE', 12, 0.5, 'INSIDE', 16], 'Photoshop’s miter limit of 100 fits Figma’s 16');
  assert.deepEqual(card.effects.map(e => [e.type, e.offset, e.radius, e.spread, e.color.a]), [['DROP_SHADOW', { x: 0, y: 4 }, 8, 2, 0.5]]);
  const body = byName('Body');
  assert.deepEqual([body.autoResize, body.fixedWidth, body.x, body.textAlignHorizontal], ['HEIGHT', 180, 200, 'JUSTIFIED'], 'Text in a box keeps the box’s width and wraps in it');
  assert.ok(body.ranges.some(r => r[0] === 'decoration' && r[3] === 'UNDERLINE'));
  assert.deepEqual([body.strokes[0].color, body.strokeWeight, body.strokeAlign], [{ r: 1, g: 1, b: 1 }, 3, 'OUTSIDE'], 'A stroke effect is an outline');
  assert.equal(body.y, 243 - 3, 'The text moves until its glyphs start where they were drawn');
  const draft = byName('Draft');
  assert.equal(draft.visible, false); assert.ok(draft.ranges.some(r => r[0] === 'case' && r[3] === 'UPPER'));
  const bar = byName('Rectangle 5 copy');
  assert.deepEqual([bar.type, bar.layoutMode, bar.primaryAxisAlignItems, bar.children.map(c => c.name)], ['FRAME', 'HORIZONTAL', 'SPACE_BETWEEN', ['Notice', 'Link']], 'A named box keeps its name, and members at both ends stay at the ends');
  assert.equal(bar.paddingLeft, bar.paddingRight);
  delete globalThis.figma;
});

test('a picture’s pixels per point come from its file, and lines read again replace what was first read there', () => {
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8); return out; };
  const phys = ppm => { const d = Buffer.alloc(9); d.writeUInt32BE(ppm, 0); d.writeUInt32BE(ppm, 4); d[8] = 1; return d; };
  const png = ppm => new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.alloc(13)), ...(ppm ? [chunk('pHYs', phys(ppm))] : []), chunk('IDAT', Buffer.alloc(2))]));
  assert.equal(pixelScale(png(5669)), 2, 'A Retina screenshot: 144 dpi');
  assert.equal(pixelScale(png(2835)), 1, '72 dpi');
  assert.equal(pixelScale(png(0)), 1, 'No resolution: one pixel a point');
  const jfif = (units, dpi) => { const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, units, 0, 0, 0, 0, 0, 0, 0xff, 0xda]); b.writeUInt16BE(dpi, 14); b.writeUInt16BE(dpi, 16); return new Uint8Array(b); };
  assert.equal(pixelScale(jfif(1, 72)), 1);
  assert.equal(pixelScale(jfif(1, 216)), 3);
  assert.equal(pixelScale(jfif(2, 57)), 2, 'Dots per centimetre');
  const word = (text, x, pass = 0) => ({ text, box: [x, 10, x + 20, 20], pass, confidence: 90, letters: [] });
  const first = [word('Glemway®', 0), word('m', 40), word('2108)', 80), word('Elsewhere', 300)];
  const again = [[0, 5, 120, 25]];
  const out = reread(first, again, [word('Glemway®', 0), word('mg', 40), word('(n=2108)', 70)]);
  assert.deepEqual(out.map(w => w.text), ['Elsewhere', 'Glemway®', 'mg', '(n=2108)']);
  assert.equal(reread(first, again, [word('Gl', 0)]), first, 'A worse reading changes nothing');
});
