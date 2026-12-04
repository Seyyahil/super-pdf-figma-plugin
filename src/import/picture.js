// A picture read as a design: the text Tesseract finds in it first, then its
// areas, lines and the rest (raster.js). This runs in a worker, or in the
// window when workers are blocked.
import { textReader, toGray, enlarge, cut } from './ocr.js';
import { onWhite, tolerances, segment, textOnWhite, enlargement, readRaster, reread } from './raster.js';

// `program` and `model` are Tesseract's; `scale` is how many pixels make one
// unit of the page. `say` hears each step as it starts: 'text', 'shapes'.
export async function readPicture({ program, model }, image, { scale = 1, say = () => {} } = {}) {
  say('text');
  const white = onWhite(image), tol = tolerances(white), seg = segment(white, tol, Math.max(6, Math.round(12 * scale * scale))), k = enlargement(seg);
  // Two looks at the text: each letter dark on white against what it sits
  // on, which finds light text on dark, and the picture in grey.
  const looks = [textOnWhite(white, seg), toGray(white)];
  const reader = await textReader(program, model);
  try {
    const words = reader.read(looks.map(look => ({ image: enlarge(look, k), k })));
    say('shapes');
    let page = readRaster(image, words, { scale });
    // Lines with letters left over are read again, one at a time.
    if (page.again.length) {
      const more = reader.read(page.again.flatMap(box => looks.map(look => ({ image: enlarge(cut(look, box), k), k, at: box, line: true }))));
      const merged = reread(words, page.again, more);
      if (merged !== words) page = readRaster(image, merged, { scale });
    }
    return page;
  } finally { reader.end(); }
}
