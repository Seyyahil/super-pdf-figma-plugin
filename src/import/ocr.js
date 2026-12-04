// Text in a picture, found by Tesseract (its LSTM reader, English), compiled
// to WebAssembly. Its program and English model ship inside the plugin,
// gzipped and in base64, like Ghostscript's. The model leaves out Tesseract's
// word list: it makes the plugin 3.7 MB smaller and reads designs as well,
// since their names, figures and labels aren't dictionary words.
import TesseractCore from 'tesseract.js-core/tesseract-core-simd-lstm.js';

// Tesseract's own layout: blocks of paragraphs of lines of words.
const SPARSE_TEXT = '11'; // A design's text sits anywhere, in any order.
const ONE_LINE = '7'; // A line read again on its own.
const LSTM_ONLY = 1;

// The picture in grey, on white where it is see-through.
export function toGray({ width, height, data }) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    const a = data[j + 3], luma = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
    gray[i] = (luma * a + 255 * (255 - a)) / 255;
  }
  return { width, height, data: gray };
}

// A grey picture made bigger, smoothly (bicubic). Tesseract reads letters
// best when they are 20 to 30 pixels tall; a design's text, seen at 1x, is
// often under 10.
export function enlarge({ width, height, data }, k) {
  if (k === 1) return { width, height, data };
  const w = Math.round(width * k), h = Math.round(height * k), out = new Uint8Array(w * h);
  const at = (x, y) => data[(y < 0 ? 0 : y >= height ? height - 1 : y) * width + (x < 0 ? 0 : x >= width ? width - 1 : x)];
  const cubic = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const row = new Float64Array(4);
  for (let y = 0; y < h; y++) {
    const sy = (y + 0.5) / k - 0.5, y0 = Math.floor(sy), ty = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = (x + 0.5) / k - 0.5, x0 = Math.floor(sx), tx = sx - x0;
      for (let d = 0; d < 4; d++) row[d] = cubic(at(x0 - 1, y0 + d - 1), at(x0, y0 + d - 1), at(x0 + 1, y0 + d - 1), at(x0 + 2, y0 + d - 1), tx);
      const v = Math.round(cubic(row[0], row[1], row[2], row[3], ty));
      out[y * w + x] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return { width: w, height: h, data: out };
}

// The picture as a greyscale PGM file, which Tesseract reads directly.
function pgm({ width, height, data }) {
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`), out = new Uint8Array(head.length + width * height);
  out.set(head);
  out.set(data, head.length);
  return out;
}

// A piece of a grey picture: one line, to read again on its own.
export function cut({ width, data }, [x0, y0, x1, y1]) {
  const w = x1 - x0, h = y1 - y0, out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) out.set(data.subarray((y0 + y) * width + x0, (y0 + y) * width + x1), y * w);
  return { width: w, height: h, data: out };
}

// Tesseract, started with its model, ready to read grey pictures. `read`
// gives every word it reads in each picture, made `k` times bigger than the
// part of the picture it shows, which starts `at` a point (the top left
// corner if not given): its text, how sure it is (0 to 100), its box, its
// line's baseline and its letters' boxes, all in the picture's own pixels.
// A picture marked `line` is one line of text. `pass` says which picture a
// word was read in. `end` lets Tesseract go.
export async function textReader(wasmBinary, model) {
  const log = [];
  const core = await TesseractCore({ wasmBinary, print: line => log.push(line), printErr: line => log.push(line) });
  core.FS.writeFile('./eng.traineddata', model);
  const api = new core.TessBaseAPI();
  if (api.Init(null, 'eng', LSTM_ONLY) !== 0) throw new Error(`The text reader could not start. ${log.join(' ')}`.trim());
  return {
    read(passes) {
      const words = [];
      passes.forEach(({ image, k, at = [0, 0], line = false }, pass) => {
        api.SetVariable('tessedit_pageseg_mode', line ? ONE_LINE : SPARSE_TEXT);
        core.FS.writeFile('/input', pgm(image));
        if (api.SetImageFile(1, 0) === 1) throw new Error('The text reader could not read the picture');
        api.Recognize(null);
        const box = b => [at[0] + b.x0 / k, at[1] + b.y0 / k, at[0] + b.x1 / k, at[1] + b.y1 / k];
        for (const block of JSON.parse(api.GetJSONText()).blocks ?? []) for (const para of block.paragraphs ?? []) for (const row of para.lines ?? []) {
          const base = row.baseline && box(row.baseline);
          for (const word of row.words ?? []) {
            words.push({ text: word.text, confidence: word.confidence, box: box(word.bbox), pass, baseline: base,
              letters: (word.symbols ?? []).map(s => ({ text: s.text, box: box(s.bbox), confidence: s.confidence })) });
          }
        }
      });
      return words;
    },
    end() { api.End(); },
  };
}

export async function findWords(wasmBinary, model, passes) {
  const reader = await textReader(wasmBinary, model);
  try { return reader.read(passes); } finally { reader.end(); }
}
