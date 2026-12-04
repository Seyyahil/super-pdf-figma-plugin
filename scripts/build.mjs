import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import pako from 'pako';
// gzip in JavaScript: the same bytes on every machine and Node version, so a
// build on the checks' Linux matches the committed one. Node's own zlib can
// pack the same file differently from one processor to another.
const gzip = bytes => Buffer.from(pako.gzip(bytes, { level:9 }));
import { withoutWordList } from './tessdata.mjs';
import { trimGhostscript } from './ghostscript-rom.mjs';
import { LEFT_OUT } from '../src/import/ghostscript.js';
await mkdir('dist', { recursive:true });
const worker = await build({ entryPoints:['src/worker.js'], bundle:true, write:false, format:'iife', platform:'browser', target:'chrome110', minify:true, legalComments:'inline' });
// Ghostscript's loader also runs in Node, where it imports 'module': never in the plugin.
const epsWorker = await build({ entryPoints:['src/import/eps-worker.js'], bundle:true, write:false, format:'iife', platform:'browser', target:'chrome110', minify:true, legalComments:'inline', external:['module'], logOverride:{ 'empty-import-meta':'silent' } });
// Tesseract's loader also runs in Node, where it needs 'fs' and 'crypto': never in the plugin.
const pictureWorker = await build({ entryPoints:['src/import/picture-worker.js'], bundle:true, write:false, format:'iife', platform:'browser', target:'chrome110', minify:true, legalComments:'inline', external:['module','fs','crypto'] });
const ui = await build({ entryPoints:['src/ui.js'], bundle:true, write:false, format:'iife', platform:'browser', target:'chrome110', minify:true, legalComments:'inline', external:['module','fs','crypto'], logOverride:{ 'empty-import-meta':'silent' }, define:{ __WORKER_SOURCE__:JSON.stringify(worker.outputFiles[0].text), __EPS_WORKER_SOURCE__:JSON.stringify(epsWorker.outputFiles[0].text), __PICTURE_WORKER_SOURCE__:JSON.stringify(pictureWorker.outputFiles[0].text) } });
new vm.Script(ui.outputFiles[0].text);
new vm.Script(worker.outputFiles[0].text);
new vm.Script(epsWorker.outputFiles[0].text);
new vm.Script(pictureWorker.outputFiles[0].text);
// Ghostscript's WebAssembly, less the built-in files the plugin does without,
// gzipped, waits in the page as base64 text.
const gs = trimGhostscript(await readFile('node_modules/@okathira/ghostpdl-wasm/dist/gs.wasm'), LEFT_OUT);
const ghostscript = gzip(gs.wasm).toString('base64');
// Tesseract's WebAssembly and its English model, less the word list, the same way.
const ocrProgram = gzip(await readFile('node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm')).toString('base64');
const ocrModel = gzip(withoutWordList(gunzipSync(await readFile('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz')))).toString('base64');
await build({ entryPoints:['src/code.ts'], bundle:true, outfile:'dist/code.js', format:'iife', platform:'browser', target:'es2017', minify:false });
// A callback prevents literal $&, $` and $' in bundled libraries from being
// interpreted as String.replace substitution patterns and corrupting the source.
const html = (await readFile('src/ui.html','utf8')).replace('/*__GHOSTSCRIPT__*/', () => ghostscript).replace('/*__OCR_PROGRAM__*/', () => ocrProgram).replace('/*__OCR_MODEL__*/', () => ocrModel).replace('/*__BUNDLE__*/', () => ui.outputFiles[0].text.replace(/<\/script/gi,'<\\/script'));
new vm.Script(html.slice(html.indexOf('<script>')+8, html.lastIndexOf('</script>')));
await writeFile('dist/ui.html',html);
// Figma imports the root manifest, which points to these compiled files.
await rm('dist/manifest.json', { force:true });
await copyFile('THIRD_PARTY_NOTICES.md','dist/THIRD_PARTY_NOTICES.md');
await rm('dist/licenses', {recursive:true,force:true});
await mkdir('dist/licenses', {recursive:true});
for(const [from,to] of [['node_modules/pdf-lib/LICENSE.md','pdf-lib.txt'],['node_modules/pako/LICENSE','pako.txt'],['node_modules/pdfjs-dist/LICENSE','pdfjs.txt'],['node_modules/ag-psd/LICENSE','ag-psd.txt'],['node_modules/base64-js/LICENSE','base64-js.txt'],['node_modules/@okathira/ghostpdl-wasm/LICENSE','ghostscript.txt'],['node_modules/fzstd/LICENSE','fzstd.txt'],['node_modules/@pdf-lib/standard-fonts/LICENSE.md','pdf-lib-standard-fonts.txt'],['node_modules/tesseract.js-core/LICENSE','tesseract.txt'],['licenses/ocr-libraries.txt','ocr-libraries.txt']]) await copyFile(from,'dist/licenses/'+to);
console.log(`Built DH Forge: ${(Buffer.byteLength(html)/1e6).toFixed(2)} MB, fully bundled with no network dependencies.`);
