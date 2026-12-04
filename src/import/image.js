// A PNG or JPG becomes a design. The picture is read away from this window
// (picture.js): its text in a font the user picks, its flat areas as shapes
// and boxes, its lines as strokes, and the rest, like photos and icons, as
// pictures cut from it.
import { boxShape, canvasBytes, textLayer } from './read.js';
import { readPicture } from './picture.js';
import { unpack } from './unpack.js';

const MAX_IMAGE = 4096; // Figma's largest image side
const MOST = 12e6; // The most pixels read; a bigger picture is read smaller.

// How many of the picture's pixels make one unit: what its file says its
// resolution is, over 72 dots per inch. A Retina screenshot says 144: 2.
export function pixelScale(bytes) {
  const dpi = resolution(bytes);
  return dpi >= 100 ? Math.min(4, Math.max(1, Math.round(dpi / 72))) : 1;
}
function resolution(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), name = (from, n) => String.fromCharCode(...bytes.subarray(from, from + n));
  // PNG: a pHYs chunk, in pixels per metre, before the picture's data.
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    for (let at = 8; at + 12 <= bytes.length;) {
      const length = view.getUint32(at), type = name(at + 4, 4);
      if (type === 'pHYs' && length >= 9 && at + 17 <= bytes.length) return bytes[at + 16] === 1 ? view.getUint32(at + 8) * 0.0254 : 0;
      if (type === 'IDAT' || type === 'IEND') return 0;
      at += 12 + length;
    }
    return 0;
  }
  // JPEG: a JFIF segment, in dots per inch or per centimetre.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 16 <= bytes.length && bytes[at] === 0xff;) {
      const marker = bytes[at + 1];
      if (marker === 0xda) return 0;
      if (marker === 0xe0 && name(at + 4, 5) === 'JFIF\0') {
        const units = bytes[at + 11], x = view.getUint16(at + 12);
        return units === 1 ? x : units === 2 ? x * 2.54 : 0;
      }
      at += 2 + view.getUint16(at + 2);
    }
  }
  return 0;
}

export async function openPicture(bytes, kind, name) {
  const blob = new Blob([bytes], { type: kind === 'png' ? 'image/png' : 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);
  let url = null;
  return { kind, bytes, bitmap, width: bitmap.width, height: bitmap.height, scale: pixelScale(bytes), title: name.replace(/\.[^.]+$/, '') || 'Picture',
    url: () => (url ??= URL.createObjectURL(blob)), close() { bitmap.close(); if (url) URL.revokeObjectURL(url); } };
}

// The picture drawn `f` times its size, on a canvas.
function canvasOf(picture, f) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * f)); canvas.height = Math.max(1, Math.round(picture.height * f));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(picture.bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}
// The picture as a design, `scale` pixels to a unit. `say` hears each step.
export async function readPicturePage(picture, scale, say = () => {}) {
  const f = Math.min(1, Math.sqrt(MOST / (picture.width * picture.height)), MAX_IMAGE / Math.max(picture.width, picture.height));
  const canvas = canvasOf(picture, f), { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const read = await inWorker({ width: canvas.width, height: canvas.height, data }, scale * f, say);
  const images = {};
  for (const crop of read.crops) {
    const piece = document.createElement('canvas');
    piece.width = crop.width; piece.height = crop.height;
    piece.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(crop.data.buffer, crop.data.byteOffset, crop.data.length), crop.width, crop.height), 0, 0);
    images[crop.id] = await canvasBytes(piece, false);
  }
  // A rectangle, round or square cornered, is a box: what sits in it can
  // become an auto-layout frame.
  const nodes = read.nodes.map(node => { const box = node.type === 'path' && boxShape(node.d, node.bounds); return box ? { ...node, box } : node; });
  // A paragraph's runs, line by line: one text layer, which starts where its
  // letters' tops are in the picture.
  const paragraphs = new Map();
  for (const run of read.runs) paragraphs.set(run.group, [...(paragraphs.get(run.group) ?? []), run]);
  for (const runs of paragraphs.values()) {
    const rows = [];
    for (const run of runs) { const row = rows[rows.length - 1]; if (row && row[0].start[1] === run.start[1]) { run.text = ' ' + run.text; row.push(run); } else rows.push([run]); }
    const lines = rows.map(row => ({ runs: row, start: row[0].start, end: row[row.length - 1].end, angle: 0, size: row[0].size, left: row[0].ink[0], right: row[row.length - 1].ink[1] }));
    const text = textLayer(lines, runs[0].align);
    nodes.push({ ...text, ink: [text.left, rows[0][0].top, text.right, lines[lines.length - 1].start[1]] });
  }
  return { width: read.width, height: read.height, background: read.background, nodes, images, warnings: {}, counts: read.counts };
}

// Tesseract's program and English model wait in the page as text, and are
// read only for a picture. It runs in a worker, so this window keeps
// drawing; hosts that block workers run it here.
async function inWorker(image, scale, say) {
  const program = document.getElementById('ocr-program')?.textContent.trim(), model = document.getElementById('ocr-model')?.textContent.trim();
  if (!program || !model) throw new Error('This build of DH Forge has no text reader');
  const here = async () => readPicture({ program: await unpack(program), model: await unpack(model) }, image, { scale, say });
  let worker;
  const url = URL.createObjectURL(new Blob([__PICTURE_WORKER_SOURCE__], { type: 'text/javascript' }));
  try { worker = new Worker(url); } catch { return here(); } finally { URL.revokeObjectURL(url); }
  return new Promise((resolve, reject) => {
    let started = false;
    const end = () => { worker.onmessage = worker.onerror = null; worker.terminate(); };
    worker.onmessage = ({ data }) => {
      if (data.started) { started = true; return; }
      if (data.step) { say(data.step); return; }
      end(); data.error ? reject(new Error(data.error)) : resolve(data.page);
    };
    // A worker that never starts was blocked: the picture is read here instead.
    worker.onerror = event => { event.preventDefault?.(); end(); started ? reject(new Error('Reading the picture stopped. It may be too large.')) : here().then(resolve, reject); };
    worker.postMessage({ program, model, image, scale });
  });
}
