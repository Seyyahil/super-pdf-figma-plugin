// Ghostscript, compiled to WebAssembly, turns an EPS into a PDF here, so it
// imports like any other PDF. Its program ships inside the plugin, gzipped
// and in base64; this runs in a worker, or in the window when workers are
// blocked.
import Ghostscript from '@okathira/ghostpdl-wasm';
export { unpack } from './unpack.js';

// The EPS in, a one-page PDF out, sized to the EPS's bounding box. Pictures
// stay lossless; Ghostscript otherwise turns photos into JPEGs.
// Illustrator writes an RGB document's EPS in CMYK, through U.S. Web Coated
// (SWOP), relative colorimetric with black point compensation. Ghostscript's
// own CMYK profile is SWOP: turned back the same way, every color CMYK can
// print comes back as it was in the document.
// Every font the EPS brings stays in the PDF. Ghostscript would leave out its
// own copies of Helvetica, Times and the other standard fonts, and with them
// the widths of any extra glyphs they carry.
// After Ghostscript's own font map comes the one that stands in for the
// fonts the plugin leaves out (STAND_INS).
export const ARGS = ['-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=pdfwrite', '-dEPSCrop', '-dAutoRotatePages=/None',
  '-sColorConversionStrategy=RGB', '-dRenderIntent=1', '-dBlackPtComp=1',
  '-dAutoFilterColorImages=false', '-dAutoFilterGrayImages=false', '-dColorImageFilter=/FlateEncode', '-dGrayImageFilter=/FlateEncode',
  '-sFONTMAP=Fontmap:/stand-ins', '-sOutputFile=/out.pdf', '-c', '<< /NeverEmbed [ ] >> setdistillerparams', '-f', '/in.eps'];

// Ghostscript's copies of the less common standard fonts (Palatino, Bookman,
// New Century Schoolbook, Avant Garde, Zapf Chancery, Helvetica Narrow) and
// of its Chinese, Japanese and Korean fallback font are left out of the
// plugin to keep it small (scripts/ghostscript-rom.mjs). Text in one of
// those fonts that the EPS doesn't bring with it is drawn with Helvetica or
// Times outlines, under its own font name. Ghostscript stands in for a font
// it lacks with the closest standard font (Helvetica Narrow for a condensed
// one, Palatino for Garamond), which leads here too. Its fallback font only
// fills in fonts missing from a PDF it reads, never from an EPS.
const SANS = 'NimbusSans-', SERIF = 'NimbusRoman-';
export const STAND_INS = {
  'NimbusSansNarrow-Regular': `${SANS}Regular`, 'NimbusSansNarrow-Oblique': `${SANS}Italic`, 'NimbusSansNarrow-Bold': `${SANS}Bold`, 'NimbusSansNarrow-BoldOblique': `${SANS}BoldItalic`,
  'URWGothic-Book': `${SANS}Regular`, 'URWGothic-BookOblique': `${SANS}Italic`, 'URWGothic-Demi': `${SANS}Bold`, 'URWGothic-DemiOblique': `${SANS}BoldItalic`,
  'URWBookman-Light': `${SERIF}Regular`, 'URWBookman-LightItalic': `${SERIF}Italic`, 'URWBookman-Demi': `${SERIF}Bold`, 'URWBookman-DemiItalic': `${SERIF}BoldItalic`,
  'C059-Roman': `${SERIF}Regular`, 'C059-Italic': `${SERIF}Italic`, 'C059-Bold': `${SERIF}Bold`, 'C059-BdIta': `${SERIF}BoldItalic`,
  'P052-Roman': `${SERIF}Regular`, 'P052-Italic': `${SERIF}Italic`, 'P052-Bold': `${SERIF}Bold`, 'P052-BoldItalic': `${SERIF}BoldItalic`,
  'Z003-MediumItalic': `${SERIF}Italic`,
};
export const LEFT_OUT = [...Object.keys(STAND_INS).map(font => `Resource/Font/${font}`), 'Resource/CIDFSubst/DroidSansFallback.ttf'];
const FONTMAP = Object.entries(STAND_INS).map(([font, standIn]) => `/${font} /${standIn} ;\n`).join('');

export async function epsToPdf(wasmBinary, eps) {
  const log = [];
  // The program is given, not fetched; bundled, its loader has no address to
  // find it at, so it gets a name it will not use.
  const gs = await Ghostscript({ wasmBinary, locateFile: file => file, print: line => log.push(line), printErr: line => log.push(line) });
  gs.FS.writeFile('/in.eps', eps);
  gs.FS.writeFile('/stand-ins', FONTMAP);
  let code;
  // callMain adds the program's name to the list it is given: it gets a copy.
  try { code = gs.callMain([...ARGS]); } catch (error) { code = error?.status ?? 1; if (!log.length) log.push(error?.message || String(error)); }
  let pdf = null;
  try { pdf = gs.FS.readFile('/out.pdf'); } catch {}
  // Ghostscript names the PostScript error on a line of its own.
  const reason = () => (log.find(line => /Error:/.test(line)) ?? log.find(Boolean) ?? 'Ghostscript stopped').trim();
  if (code !== 0 || !pdf?.length) throw new Error(reason());
  return pdf;
}
