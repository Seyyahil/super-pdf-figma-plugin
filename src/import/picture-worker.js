// Reads one picture away from the plugin's window; the window closes this
// worker when it answers.
import { unpack } from './unpack.js';
import { readPicture } from './picture.js';

self.onmessage = async ({ data }) => {
  self.postMessage({ started: true });
  try {
    const [program, model] = await Promise.all([unpack(data.program), unpack(data.model)]);
    const page = await readPicture({ program, model }, data.image, { scale: data.scale, say: step => self.postMessage({ step }) });
    self.postMessage({ page }, page.crops.map(crop => crop.data.buffer));
  } catch (error) { self.postMessage({ error: error?.message || String(error) }); }
};
