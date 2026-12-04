// Ghostscript writes each font's text map from its glyph names and leaves out
// the names it doesn't know, such as Illustrator's a.alt for a one-storey a or
// two.numerator for a raised 2. The glyphs draw, but their letters are lost.
// The names still say which letter each one is, read as the Adobe Glyph List
// reads them: what comes before a dot, each part between underscores, and
// uniXXXX or uXXXX for a code point. Those letters are added to the map, in
// the loaded document.
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { Encodings } from '@pdf-lib/standard-fonts';

const NAMES = new Map();
for (const encoding of [Encodings.WinAnsi, Encodings.Symbol])
  for (const [point, [, name]] of Object.entries(encoding.unicodeMappings)) if (!NAMES.has(name)) NAMES.set(name, String.fromCodePoint(+point));
// Ligatures stay letters, so the text can be edited.
for (const name of ['ff', 'fi', 'fl', 'ffi', 'ffl', 'ft', 'st']) NAMES.set(name, name);
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹', LOWERED = '₀₁₂₃₄₅₆₇₈₉';

export function letterOf(name) {
  const [base, suffix = ''] = name.split(/\.(.*)/s);
  // A raised or lowered digit reads as one, as in m² or H₂O.
  const digit = DIGITS.indexOf(base);
  if (digit >= 0 && /^(sups|superior|numerator|numr)\b/.test(suffix)) return RAISED[digit];
  if (digit >= 0 && /^(subs|inferior|sinf|denominator|dnom)\b/.test(suffix)) return LOWERED[digit];
  let text = '';
  for (const part of base.split('_')) {
    const known = NAMES.get(part), uni = /^uni((?:[0-9A-F]{4})+)$/.exec(part), u = /^u([0-9A-F]{4,6})$/.exec(part);
    if (known) text += known;
    else if (uni) text += String.fromCharCode(...uni[1].match(/.{4}/g).map(h => parseInt(h, 16)));
    else if (u && parseInt(u[1], 16) <= 0x10ffff) text += String.fromCodePoint(parseInt(u[1], 16));
    else return '';
  }
  return text;
}

const hex = text => [...text].map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
// The codes a map already gives letters to.
function mapped(cmap) {
  const codes = new Set();
  for (const [, block] of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const [, src] of block.matchAll(/<([0-9a-fA-F]+)>\s*(?:<[0-9a-fA-F]*>|\/\S+)/g)) codes.add(parseInt(src, 16));
  for (const [, block] of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    // Each range is a whole entry: low, high, then a code or a list of them.
    for (const [, lo, hi] of block.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<[0-9a-fA-F]*>|\[[^\]]*\])/g)) for (let c = parseInt(lo, 16); c <= parseInt(hi, 16); c++) codes.add(c);
  return codes;
}
const EMPTY = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapType 2 def\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';

export function fillTextMaps(doc) {
  const { context } = doc;
  for (const [, font] of context.enumerateIndirectObjects()) {
    if (!(font instanceof PDFDict) || font.get(PDFName.of('Type')) !== PDFName.of('Font')) continue;
    const encoding = font.lookup(PDFName.of('Encoding')), differences = encoding instanceof PDFDict ? encoding.lookup(PDFName.of('Differences')) : null;
    if (!(differences instanceof PDFArray)) continue;
    const names = new Map();
    let code = 0;
    for (const item of differences.asArray()) {
      if (item instanceof PDFNumber) code = item.asNumber();
      else if (item instanceof PDFName) names.set(code++, item.decodeText());
    }
    const stream = font.lookup(PDFName.of('ToUnicode'));
    const cmap = stream instanceof PDFRawStream ? new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode()) : EMPTY;
    const known = mapped(cmap), added = [];
    for (const [c, name] of names) {
      const text = known.has(c) ? '' : letterOf(name);
      if (text) added.push(`<${c.toString(16).padStart(2, '0')}> <${hex(text)}>`);
    }
    if (!added.length) continue;
    // CMaps take at most 100 entries a block.
    const blocks = [];
    for (let i = 0; i < added.length; i += 100) blocks.push(`${Math.min(100, added.length - i)} beginbfchar\n${added.slice(i, i + 100).join('\n')}\nendbfchar\n`);
    const at = cmap.lastIndexOf('endcmap');
    font.set(PDFName.of('ToUnicode'), context.register(context.flateStream(cmap.slice(0, at) + blocks.join('') + cmap.slice(at))));
  }
}
