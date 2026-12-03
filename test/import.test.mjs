import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { Font, FontNames, Encodings } from '@pdf-lib/standard-fonts';
import { PDFDocument, PDFName, PDFRawStream, PDFOperator, PDFHexString, beginText, endText, setFontAndSize, moveText, showText, StandardFonts, rgb, pushGraphicsState, popGraphicsState, rectangle, clip, endPath, concatTransformationMatrix, drawObject, moveTo, lineTo, appendBezierCurve, fill, stroke, setFillingRgbColor, setStrokingRgbColor, setLineWidth, closePath } from 'pdf-lib';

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

let browser, page, server, url, reader;
const files = new Map();
before(async () => {
  const bundle = await build({ entryPoints: ['src/import/read.js'], bundle: true, write: false, format: 'iife', globalName: 'Reader', platform: 'browser', target: 'chrome110', logLevel: 'error' });
  files.set('/read.js', Buffer.from(bundle.outputFiles[0].text));
  files.set('/fixture.pdf', Buffer.from(await importFixture()));
  files.set('/ui.html', await readFile('dist/ui.html'));
  server = createServer((req, res) => {
    if (req.url === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<script src="/read.js"></script>'); return; }
    const file = files.get(req.url); if (!file) { res.writeHead(404); res.end(); return; }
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
  const out = await build({ entryPoints: ['src/import/build.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error' });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
}
function figmaMock({ fonts = [['Inter', 'Regular'], ['Inter', 'Bold'], ['Poppins', 'Bold'], ['Poppins', 'Light'], ['Gill Sans', 'Regular'], ['Times New Roman', 'Bold']], variables = [], collections = [], textStyles = [], libraries = [] } = {}) {
  const made = [], every = [...variables, ...libraries.flatMap(l => l.variables)];
  const base = type => { const node = { type, id: String(made.length + 1), children: [], x: 0, y: 0, width: 0, height: 0, fills: [], strokes: [], removed: false, bound: {}, appendChild(c) { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = this; this.children.push(c); }, remove() { this.removed = true; this.parent?.children.splice(this.parent.children.indexOf(this), 1); }, setBoundVariable(field, v) { this.bound[field] = v.id; } }; made.push(node); return node; };
  const figma = {
    made,
    createFrame: () => Object.assign(base('FRAME'), { resize(w, h) { this.width = w; this.height = h; } }),
    createRectangle: () => Object.defineProperty(Object.assign(base('RECTANGLE'), { resize(w, h) { this.width = w; this.height = h; } }), 'relativeTransform', { set(m) { this.transform = m; this.x = m[0][2]; this.y = m[1][2]; } }),
    createVector() {
      const node = base('VECTOR');
      Object.defineProperty(node, 'vectorPaths', { set(paths) { this.paths = paths; const v = paths[0].data.split(' ').filter(t => !/[A-Z]/.test(t)).map(Number), xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2); this.width = Math.max(...xs) - Math.min(...xs); this.height = Math.max(...ys) - Math.min(...ys); }, get() { return this.paths; } });
      return node;
    },
    createText() {
      const node = base('TEXT'); node.ranges = [];
      Object.assign(node, { setRangeFontName(s, e, f) { node.ranges.push(['font', s, e, f]); }, setRangeFontSize(s, e, v) { node.ranges.push(['size', s, e, v]); node.size = v; }, setRangeFills(s, e, v) { node.ranges.push(['fills', s, e, v]); }, setRangeLetterSpacing(s, e, v) { node.ranges.push(['spacing', s, e, v]); }, setRangeParagraphSpacing(s, e, v) { node.ranges.push(['paragraph', s, e, v]); },
        setRangeBoundVariable(s, e, f, v) { node.ranges.push(['bound', s, e, f, v.id]); }, async setRangeTextStyleIdAsync(s, e, id) { node.ranges.push(['style', s, e, id]); },
        getStyledTextSegments() { return [{ start: 0, end: node.characters.length, fills: node.ranges.filter(r => r[0] === 'fills').at(-1)?.[3] ?? [], fontSize: node.size, fontName: node.fontName }]; } });
      Object.defineProperty(node, 'characters', { set(v) { this.text = v; }, get() { return this.text; } });
      // Every character 6 wide plus its letter spacing; the widest line sets the width.
      Object.defineProperty(node, 'width', { set() {}, get() { const spacing = i => node.ranges.filter(r => r[0] === 'spacing' && r[1] <= i && i < r[2]).at(-1)?.[3].value ?? 0; return Math.max(...(this.text ?? '').split('\n').reduce((acc, line) => { const from = acc.at; acc.at += line.length + 1; acc.widths.push([...line].reduce((w, _, k) => w + 6 + spacing(from + k), 0)); return acc; }, { at: 0, widths: [] }).widths); } });
      Object.defineProperty(node, 'relativeTransform', { set(m) { this.transform = m; this.x = m[0][2]; this.y = m[1][2]; } });
      return node;
    },
    createImage: bytes => ({ hash: 'hash' + bytes.length }),
    group(nodes, parent) { const g = base('GROUP'); parent.appendChild(g); nodes.forEach(n => g.appendChild(n)); return g; },
    loadFontAsync: async () => {},
    listAvailableFontsAsync: async () => fonts.map(([family, style]) => ({ fontName: { family, style } })),
    getLocalTextStylesAsync: async () => textStyles,
    variables: {
      getLocalVariablesAsync: async () => variables,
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
test('layers land where the reader placed them: vectors, gradients, images, text baselines and clip masks', async () => {
  const { buildPage } = await figmaSide();
  globalThis.figma = figmaMock();
  const fonts = new Map([['Helvetica', { family: 'Inter', style: 'Regular' }]]);
  const frame = await buildPage({ ...reader.scene, images: { i0: new Uint8Array(100), i1: new Uint8Array(100) } }, 'Page 1', { x: 1000, y: 0 }, { fonts, tokens: null, stats: null });
  assert.equal(frame.name, 'Page 1'); assert.equal(frame.width, 400); assert.equal(frame.x, 1000);
  const items = figma.made;
  const red = items.find(n => n.type === 'VECTOR' && n.fills[0]?.color?.r === 1 && n.fills[0].color.g === 0);
  near([red.x, red.y, red.width, red.height], [20, 230, 100, 50], 'vector position');
  assert.ok(red.paths[0].data.startsWith('M 0 50'), 'Path data is relative to the layer');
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
  const image = items.find(n => n.type === 'RECTANGLE');
  near([image.width, image.height, image.x, image.y], [80, 40, 200, 240], 'image box');
  assert.equal(image.fills[0].type, 'IMAGE');
  // The cropped photo is one layer the size of the crop, with the photo placed behind it.
  const cropped = items.filter(n => n.type === 'RECTANGLE')[1];
  near([cropped.x, cropped.y, cropped.width, cropped.height], [40, 120, 40, 20], 'crop box');
  assert.equal(cropped.fills[0].scaleMode, 'CROP');
  const [[sx, , tx], [, sy, ty]] = cropped.fills[0].imageTransform;
  // The crop's corners land on the photo where the PDF cut it: a quarter and three quarters across, a quarter and three quarters down.
  near([tx, ty, tx + sx, ty + sy], [0.25, 0.25, 0.75, 0.75], 'crop inside the photo');
  const [shapeMask, grayMask] = items.filter(n => n.type === 'GROUP' && n.name === 'Mask group').map(g => g.children);
  assert.deepEqual(shapeMask.map(n => [n.type, n.isMask, n.maskType]), [['VECTOR', true, 'ALPHA'], ['GROUP', undefined, undefined]], 'A white-on-black mask is a shape mask');
  assert.deepEqual(grayMask.map(n => [n.type, n.isMask, n.maskType]), [['GROUP', true, 'LUMINANCE'], ['VECTOR', undefined, undefined]], 'Light parts of a grey mask show what it covers');
  assert.equal(grayMask[0].children.length, 3);
  const group = items.find(n => n.type === 'GROUP' && n.name === 'Clip group');
  assert.equal(group.children[0].isMask, true, 'The clip is the group’s bottom layer and masks the rest');
  const layer = items.find(n => n.type === 'VECTOR' && n.fills[0]?.type === 'GRADIENT_LINEAR'), gradient = layer.fills[0];
  near([layer.x, layer.y, layer.width, layer.height], [200, 150, 100, 50], 'The gradient is one shape, cut to its clip');
  // Mapping the gradient's own start and end back into the layer gives the PDF's points.
  const [[a, c, e], [b, d, f]] = gradient.gradientTransform, det = a * d - b * c;
  const back = (x, y) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det];
  near(back(0, 0.5).map((v, i) => i ? layer.y + v * layer.height : layer.x + v * layer.width), [200, 200], 'gradient start');
  near(back(1, 0.5).map((v, i) => i ? layer.y + v * layer.height : layer.x + v * layer.width), [300, 200], 'gradient end');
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

test('design-system binding uses only invisible color differences, exact sizes, and the chosen mode', async () => {
  const out = await build({ entryPoints: ['src/import/tokens.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error' });
  const { loadTokens, bindNode, emptyStats } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }, { modeId: 'd', name: 'Dark' }], defaultModeId: 'l' }];
  const variable = (id, type, light, dark, scopes = ['ALL_SCOPES']) => ({ id, key: id, resolvedType: type, variableCollectionId: 'c', valuesByMode: { l: light, d: dark }, scopes });
  const variables = [
    variable('brand', 'COLOR', { r: 0.8, g: 0.1, b: 0.1, a: 1 }, { r: 0.1, g: 0.1, b: 0.8, a: 1 }),
    variable('alias', 'COLOR', { type: 'VARIABLE_ALIAS', id: 'brand' }, { type: 'VARIABLE_ALIAS', id: 'brand' }, ['TEXT_FILL']),
    variable('size', 'FLOAT', 12, 12, ['FONT_SIZE']),
    variable('line', 'FLOAT', 2, 2, ['STROKE_FLOAT']),
    variable('gap', 'FLOAT', 2, 2, ['GAP']),
  ];
  globalThis.figma = figmaMock({ variables, collections });
  const light = await loadTokens('file', 'Light'), dark = await loadTokens('file', 'Dark'), stats = emptyStats();
  const vector = (r, g, b, strokeWeight) => ({ type: 'VECTOR', id: 'v' + r + g + b, fills: [{ type: 'SOLID', color: { r, g, b }, opacity: 1 }], strokes: strokeWeight ? [{ type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5 }, opacity: 1 }] : [], strokeWeight, bound: {}, setBoundVariable(f, v) { this.bound[f] = v.id; } });
  const close = vector(0.802, 0.1, 0.1), far = vector(0.7, 0.1, 0.1), stroked = vector(0.8, 0.1, 0.1, 2);
  for (const node of [close, far, stroked]) await bindNode(node, light, stats);
  assert.equal(close.fills[0].boundVariables.color.id, 'brand', 'An invisible difference binds');
  assert.equal(far.fills[0].boundVariables, undefined, 'A visible difference keeps its own color');
  assert.equal(stroked.bound.strokeWeight, 'line', 'Stroke width binds only to a stroke-width variable');
  assert.equal(stats.colors.size, 2, 'Two near-identical reds both bind'); assert.equal(stats.unmatched.size, 2); assert.ok(stats.unmatchedNodes.includes(far.id));
  const blueInLight = vector(0.1, 0.1, 0.8); await bindNode(blueInLight, light, emptyStats());
  assert.equal(blueInLight.fills[0].boundVariables, undefined);
  const blueInDark = vector(0.1, 0.1, 0.8); await bindNode(blueInDark, dark, emptyStats());
  assert.equal(blueInDark.fills[0].boundVariables.color.id, 'brand', 'The chosen mode decides the values');
  const text = figma.createText(); text.characters = 'Hi'; text.fontName = { family: 'Inter', style: 'Regular' }; text.setRangeFontSize(0, 2, 12); text.setRangeFills(0, 2, [{ type: 'SOLID', color: { r: 0.8, g: 0.1, b: 0.1 }, opacity: 1 }]);
  const textStats = emptyStats(); await bindNode(text, light, textStats);
  assert.ok(text.ranges.some(r => r[0] === 'bound' && r[3] === 'fontSize' && r[4] === 'size'));
  assert.equal(text.ranges.filter(r => r[0] === 'fills').at(-1)[3][0].boundVariables.color.id, 'brand');
  assert.equal(textStats.sizes.size, 1);
  assert.equal(await loadTokens('none', 'Light'), null); assert.equal(await loadTokens([], 'Light'), null);
  delete globalThis.figma;
});

test('several design systems: this file wins a tie, then libraries in list order; modes are every name across them', async () => {
  const out = await build({ entryPoints: ['src/import/tokens.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error' });
  const { designSystems, designSystemModes, loadTokens, bindNode, emptyStats } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
  const collections = [{ id: 'c', modes: [{ modeId: 'l', name: 'Light' }, { modeId: 'd', name: 'Dark' }], defaultModeId: 'l' },
    { id: 'bc', modes: [{ modeId: 'bl', name: 'Light' }, { modeId: 'bx', name: 'Compact' }], defaultModeId: 'bl' }, { id: 'kc', modes: [{ modeId: 'k', name: 'Default' }], defaultModeId: 'k' }];
  const rgb = (r, g, b) => ({ r, g, b, a: 1 }), red = rgb(0.8, 0.1, 0.1), green = rgb(0.1, 0.5, 0.2), blue = rgb(0.1, 0.1, 0.8);
  const variable = (id, collection, values, type = 'COLOR', scopes = ['ALL_SCOPES']) => ({ id, key: id, resolvedType: type, variableCollectionId: collection, valuesByMode: values, scopes });
  globalThis.figma = figmaMock({
    collections, textStyles: [{ id: 's1', fontName: { family: 'Inter', style: 'Bold' }, fontSize: 30 }],
    variables: [variable('brand', 'c', { l: red, d: blue }), variable('size', 'c', { l: 12, d: 12 }, 'FLOAT', ['FONT_SIZE'])],
    libraries: [
      { key: 'kit', libraryName: 'Product UI kit', variables: [variable('kitGreen', 'kc', { k: green }), variable('kitBlue', 'kc', { k: blue })] },
      { key: 'brand', libraryName: 'Brand library', variables: [variable('libRed', 'bc', { bl: red, bx: red }), variable('libGreen', 'bc', { bl: rgb(0.1, 0.6, 0.2), bx: green }), variable('libSize', 'bc', { bl: 12, bx: 12 }, 'FLOAT', ['FONT_SIZE'])] },
    ],
  });
  const ids = ['file', 'library:Brand library', 'library:Product UI kit'];
  assert.deepEqual((await designSystems()).map(s => s.id), ids, 'This file first, then libraries by name');
  assert.deepEqual(await designSystemModes(ids), ['Light', 'Dark', 'Compact', 'Default']);
  const tokens = await loadTokens([ids[2], ids[1], ids[0]], 'Compact'), stats = emptyStats();
  assert.equal(tokens.name, 'this file, Product UI kit and Brand library');
  assert.equal(tokens.textStyles.length, 1, 'Text styles come from this file');
  assert.equal((await loadTokens([ids[1]], 'Light')).textStyles.length, 0, 'A library alone brings no text styles');
  const vector = color => ({ type: 'VECTOR', id: 'v' + color.r + color.g + color.b, fills: [{ type: 'SOLID', color, opacity: 1 }], strokes: [], bound: {} });
  const nodes = [vector(red), vector(green), vector(blue)];
  for (const node of nodes) await bindNode(node, tokens, stats);
  // This file has no Compact mode, so it uses its default (Light): its red wins over the library's same red.
  assert.deepEqual(nodes.map(n => n.fills[0].boundVariables?.color.id), ['brand', 'kitGreen', 'kitBlue'], 'Earlier systems win a tie');
  assert.equal(stats.colors.size, 3); assert.equal(stats.unmatched.size, 0);
  const listOrder = await loadTokens(ids, 'Compact'), green2 = vector(green);
  await bindNode(green2, listOrder, emptyStats());
  assert.equal(green2.fills[0].boundVariables.color.id, 'libGreen', 'In list order Brand library comes before Product UI kit; its Compact green is picked');
  const text = figma.createText(); text.characters = 'Hi'; text.fontName = { family: 'Inter', style: 'Regular' }; text.setRangeFontSize(0, 2, 12); text.setRangeFills(0, 2, [{ type: 'SOLID', color: red, opacity: 1 }]);
  await bindNode(text, listOrder, emptyStats());
  assert.ok(text.ranges.some(r => r[0] === 'bound' && r[3] === 'fontSize' && r[4] === 'size'), 'A size in this file wins over the same size in a library');
  delete globalThis.figma;
});

test('the Import screens: choose a file, pick pages and options, import page by page, see the summary', async () => {
  const host = `<!doctype html><iframe name="plugin" id="plugin" src="/ui.html" style="width:440px;height:740px;border:0"></iframe><script>
    window.sent = [];
    const send = m => document.getElementById('plugin').contentWindow.postMessage({ pluginMessage: m }, '*');
    window.addEventListener('message', e => { const m = e.data.pluginMessage; if (!m) return; window.sent.push(m);
      if (m.type === 'ready') { send({ type: 'preferences', preferences: { preset: 'balanced', filename: 'x.pdf', importAs: 'layers', designSystem: 'lib', variableMode: 'Dark' } }); send({ type: 'command', mode: 'import' }); send({ type: 'selection', frames: [], ignored: 0 }); }
      if (m.type === 'import-fonts') send({ type: 'import-fonts', fonts: m.names.map(name => ({ name, found: null })), families: ['Inter', 'Myriad Pro', 'Poppins', 'Roboto', 'SignPainter'] });
      if (m.type === 'design-systems') send({ type: 'design-systems', systems: [{ id: 'file', name: 'This file' }, { id: 'lib', name: 'Brand library' }, { id: 'kit', name: 'Product UI kit' }] });
      if (m.type === 'design-system-modes') send({ type: 'design-system-modes', ids: m.ids, modes: m.ids.includes('kit') ? ['Light', 'Dark', 'Compact'] : ['Light', 'Dark'] });
      if (m.type === 'import-start') send({ type: 'import-ready', requestId: m.requestId });
      if (m.type === 'import-page') send({ type: 'import-page-done', requestId: m.requestId, index: m.index });
      if (m.type === 'import-finish') send({ type: 'import-done', requestId: m.requestId, pages: 1, system: { name: 'Brand library', mode: 'Dark' }, colors: 3, sizes: 1, strokes: 0, unmatched: 2, unmatchedNodes: ['9:1'], replaced: [{ from: 'Helvetica', to: 'Inter' }], warnings: { softMasks: 1 } });
    });</script>`;
  files.set('/import-host.html', Buffer.from(host));
  const ui = await browser.newPage({ viewport: { width: 440, height: 740 } }), errors = [];
  ui.on('pageerror', e => errors.push(e.message));
  await ui.goto(url + '/import-host.html');
  const panel = ui.frame({ name: 'plugin' });
  await panel.locator('#imp-run').waitFor();
  assert.equal(await panel.locator('#import-view').isVisible(), true, 'The Import PDF command opens on Import');
  assert.equal(await panel.locator('#imp-status').textContent(), 'Choose a PDF to import.');
  await panel.locator('#imp-file').setInputFiles({ name: 'fixture.pdf', mimeType: 'application/pdf', buffer: files.get('/fixture.pdf') });
  await panel.locator('#imp-ready').waitFor();
  assert.equal(await panel.locator('#imp-name').textContent(), 'fixture.pdf');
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
  await panel.locator('#imp-mode option[value=Dark]').waitFor({ state: 'attached' });
  assert.equal(await panel.locator('#imp-system-value').textContent(), 'Brand library', 'A single saved design system carries over');
  assert.equal(await panel.locator('#imp-mode').inputValue(), 'Dark', 'Remembered design system and mode');
  const systemButton = panel.locator('#imp-system'), systemList = panel.locator('#imp-system-list'), boxes = systemList.locator('input[type=checkbox]');
  assert.equal(await systemList.isVisible(), false);
  await systemButton.click();
  assert.equal(await systemList.isVisible(), true); assert.equal(await systemButton.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await systemList.locator('label span:first-of-type').allTextContents(), ['None', 'This file', 'Brand library', 'Product UI kit']);
  assert.deepEqual(await boxes.evaluateAll(b => b.map(x => x.checked)), [false, false, true, false]);
  await systemList.getByText('None').click();
  assert.deepEqual(await boxes.evaluateAll(b => b.map(x => x.checked)), [true, false, false, false], 'None clears every pick');
  assert.equal(await panel.locator('#imp-system-value').textContent(), 'None');
  assert.equal(await panel.locator('#imp-mode-cell').isVisible(), false); assert.equal(await panel.locator('#imp-status').textContent(), '1 page ready.');
  await systemList.getByText('None').click();
  assert.equal(await boxes.first().isChecked(), true, 'None stays on until a system is picked');
  await systemList.getByText('Brand library').click();
  assert.deepEqual(await boxes.evaluateAll(b => b.map(x => x.checked)), [false, false, true, false], 'Picking a system turns None off');
  await systemList.getByText('Product UI kit').click(); await systemList.getByText('This file').click();
  assert.equal(await panel.locator('#imp-system-value').textContent(), 'This file, Brand library, Product UI kit', 'Picks show in list order, not click order');
  await panel.locator('#imp-mode option[value=Compact]').waitFor({ state: 'attached' });
  assert.deepEqual(await panel.locator('#imp-mode option').allTextContents(), ['Light', 'Dark', 'Compact'], 'Modes from every picked system');
  assert.equal(await panel.locator('#imp-mode').inputValue(), 'Dark');
  assert.equal(await panel.locator('#imp-status').textContent(), '1 page ready. Colors and text will use this file, Brand library and Product UI kit tokens.');
  await boxes.nth(3).press('Escape');
  assert.equal(await systemList.isVisible(), false, 'Escape closes the list'); assert.equal(await systemButton.evaluate(b => b === document.activeElement), true, 'and returns to the button');
  await systemButton.click(); await systemList.getByText('Product UI kit').click();
  await panel.locator('#imp-mode option[value=Compact]').waitFor({ state: 'detached' });
  await panel.locator('#imp-name').click();
  assert.equal(await systemList.isVisible(), false, 'Clicking elsewhere closes the list');
  assert.equal(await panel.locator('#imp-status').textContent(), '1 page ready. Colors and text will use this file and Brand library tokens.');
  assert.equal(await panel.locator('#imp-run').textContent(), 'Import 1 page');
  await panel.locator('.thumb').click(); assert.equal(await panel.locator('#imp-run').isDisabled(), true); await panel.locator('.thumb').click();
  await panel.locator('#imp-as').selectOption('images');
  for (const id of ['#imp-system-cell', '#imp-mode-cell', '#imp-fonts-section']) assert.equal(await panel.locator(id).isVisible(), false, id + ' hides for pictures');
  assert.equal(await panel.locator('#imp-images-note').isVisible(), true);
  await panel.locator('#imp-as').selectOption('layers');
  await panel.locator('#tab-compress').click(); assert.equal(await panel.locator('#compress-view').isVisible(), true);
  await panel.locator('#tab-import').click(); assert.equal(await panel.locator('#imp-name').textContent(), 'fixture.pdf', 'Switching keeps the loaded PDF');
  await panel.locator('#imp-run').click();
  await panel.locator('#imp-done').waitFor();
  assert.equal(await panel.locator('#imp-done-title').textContent(), '1 page imported');
  const notes = await panel.locator('#imp-notes').textContent();
  assert.match(notes, /3 colors and 1 text size use Brand library tokens/); assert.match(notes, /Dark mode\. 2 colors had no close match/); assert.match(notes, /Helvetica now uses Inter/); assert.match(notes, /soft edges/);
  await panel.locator('#imp-select-unmatched').click();
  await ui.waitForFunction(() => window.sent.at(-1)?.type === 'select-nodes');
  const sent = await ui.evaluate(() => window.sent);
  const start = sent.find(m => m.type === 'import-start'), pageMsg = sent.find(m => m.type === 'import-page');
  assert.deepEqual(start.options, { arrange: 'row', designSystems: ['file', 'lib'], variableMode: 'Dark', replacements: { Helvetica: 'Poppins' } });
  assert.equal(pageMsg.n, 1); assert.ok(pageMsg.page.nodes.length > 3);
  assert.deepEqual(sent.at(-1), { type: 'select-nodes', ids: ['9:1'] });
  const prefs = sent.filter(m => m.type === 'preferences').at(-1).preferences;
  assert.equal(prefs.mode, 'import'); assert.equal(prefs.importAs, 'layers'); assert.deepEqual(prefs.designSystems, ['file', 'lib']); assert.equal(prefs.designSystem, undefined); assert.deepEqual(prefs.replacements, { Helvetica: 'Poppins' });
  await panel.locator('#imp-run').click();
  for (const name of ['second.pdf', 'third.pdf']) {
    await panel.locator('#imp-file').setInputFiles({ name, mimeType: 'application/pdf', buffer: files.get('/fixture.pdf') });
    await panel.locator('#imp-name').filter({ hasText: name }).waitFor();
    assert.equal(await panel.locator('#imp-ready').isVisible(), true, `${name} opens after another PDF`);
  }
  assert.deepEqual(errors, []);
  await ui.close();
});
