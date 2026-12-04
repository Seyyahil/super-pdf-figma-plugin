// Converts one EPS to a PDF away from the plugin's window; the window closes
// this worker when it answers.
import { epsToPdf, unpack } from './ghostscript.js';

self.onmessage = async ({ data }) => {
  self.postMessage({ started: true });
  try { self.postMessage({ pdf: await epsToPdf(await unpack(data.program), data.eps) }); }
  catch (error) { self.postMessage({ error: error?.message || String(error) }); }
};
