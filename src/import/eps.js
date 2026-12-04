// An EPS becomes a PDF before it opens. Ghostscript runs in a worker, so this
// window keeps drawing, and the worker closes when it is done, taking
// Ghostscript's memory with it. Hosts that block workers run it here.
import { PDFDocument, PDFName, PDFPage } from 'pdf-lib';
import { epsToPdf, unpack } from './ghostscript.js';
import { fillTextMaps } from './glyphs.js';
import { fromIllustrator } from './eps-illustrator.js';

// Illustrator's RGB colors put back first, then Ghostscript's PDF, with the
// letters its text maps leave out put back and a page for each artboard.
// The names are the artboards', when there are several; the strokes are the
// lines on each, for when the EPS has them only as outlines.
export async function convertEps(eps) {
  const illustrator = await fromIllustrator(eps);
  const doc = await PDFDocument.load(await toPdf(illustrator.eps), { updateMetadata: false });
  fillTextMaps(doc);
  const { artboards } = illustrator;
  if (artboards.length) toArtboards(doc, artboards);
  return { pdf: await doc.save(), names: artboards.length > 1 ? artboards.map(a => a.name) : [], strokes: artboards.map(a => a.strokes) };
}

// Every artboard's page shows the same drawing through its own box; the
// layers outside it are left out when the page is read.
function toArtboards(doc, artboards) {
  const [first] = doc.getPages();
  const copy = () => { const leaf = first.node.clone(); return doc.addPage(PDFPage.of(leaf, doc.context.register(leaf), doc)); };
  artboards.forEach(({ box: [x0, y0, x1, y1] }, i) => {
    const page = i ? copy() : first;
    for (const key of ['TrimBox', 'BleedBox', 'ArtBox']) page.node.delete(PDFName.of(key));
    page.setMediaBox(x0, y0, x1 - x0, y1 - y0); page.setCropBox(x0, y0, x1 - x0, y1 - y0);
  });
}

async function toPdf(eps) {
  // The program waits in the page as text and is read only for an EPS.
  const program = document.getElementById('ghostscript')?.textContent.trim();
  if (!program) throw new Error('This build of DH Forge has no EPS converter');
  const here = async () => epsToPdf(await unpack(program), eps);
  let worker;
  const url = URL.createObjectURL(new Blob([__EPS_WORKER_SOURCE__], { type: 'text/javascript' }));
  try { worker = new Worker(url); } catch { return here(); } finally { URL.revokeObjectURL(url); }
  return new Promise((resolve, reject) => {
    let started = false;
    const end = () => { worker.onmessage = worker.onerror = null; worker.terminate(); };
    worker.onmessage = ({ data }) => {
      if (data.started) { started = true; return; }
      end(); data.error ? reject(new Error(data.error)) : resolve(data.pdf);
    };
    // A worker that never starts was blocked: the conversion runs here instead.
    worker.onerror = event => { event.preventDefault?.(); end(); started ? reject(new Error('The EPS converter stopped. The file may be too large.')) : here().then(resolve, reject); };
    worker.postMessage({ program, eps });
  });
}
