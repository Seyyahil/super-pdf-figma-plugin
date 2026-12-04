// What kind of file was chosen, from its first bytes and, where two kinds
// start alike, its name: an Illustrator file is a PDF inside.
const starts = (bytes, ...codes) => codes.every((c, i) => bytes[i] === c);
const text = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, Math.min(to, bytes.length)));
// InDesign's own files start with this ID.
const INDESIGN = [0x06, 0x06, 0xed, 0xf5, 0xd8, 0x1d, 0x46, 0xe5, 0xbd, 0x31, 0xef, 0xe7, 0xfe, 0x74, 0xb7, 0x1d];

export function detect(bytes, name = '') {
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  if (starts(bytes, 0x38, 0x42, 0x50, 0x53)) return 'psd'; // 8BPS
  if (text(bytes, 0, 1024).includes('%PDF-')) return ext === 'ai' ? 'ai' : 'pdf';
  // PostScript, or PostScript behind a preview picture: an EPS, or an
  // Illustrator file from before Illustrator saved a PDF inside.
  if (text(bytes, 0, 11) === '%!PS-Adobe-' || starts(bytes, 0xc5, 0xd0, 0xd3, 0xc6)) return ext === 'ai' ? 'ai-postscript' : 'eps';
  if (starts(bytes, ...INDESIGN) || ext === 'indd' || ext === 'idml') return 'indesign';
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47)) return 'png';
  if (starts(bytes, 0xff, 0xd8, 0xff)) return 'jpg';
  // Other pictures, which aren't read.
  if (text(bytes, 0, 4) === 'GIF8' || (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 12) === 'WEBP')) return 'image';
  return 'unknown';
}
