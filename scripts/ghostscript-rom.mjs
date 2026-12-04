// Ghostscript's WebAssembly carries its own file system: fonts, encodings and
// start-up files, about 8 MB of its 15 MB. Some of those files the plugin
// never needs. They come out here before the program is packed: each one's
// name is changed so nothing finds it, and its bytes become zeros, which
// gzip all but removes. Nothing moves, so the program runs as it did.
//
// The file system's layout, as Ghostscript writes it: a file starts with its
// length (the top bit set when its blocks are compressed), then a length and
// an offset for each block of up to 16 KB, counted from the file's start, then
// its name, ended with a zero and padded to 4 bytes, then the blocks, each
// starting on a 4-byte boundary.

const BLOCK = 16384;

// The data section: where each segment goes in memory, and where its bytes
// are in the file.
function segments(wasm) {
  let i = 8;
  const out = [];
  const leb = () => { let value = 0, shift = 0, byte; do { byte = wasm[i++]; value |= (byte & 127) << shift; shift += 7; } while (byte & 128); return value >>> 0; };
  while (i < wasm.length) {
    const id = wasm[i++], length = leb(), next = i + length;
    if (id === 11) {
      for (let n = leb(); n > 0; n--) {
        if (leb() !== 0 || wasm[i++] !== 0x41) throw new Error('Ghostscript: a data segment of a kind this build does not know');
        const mem = leb();
        if (wasm[i++] !== 0x0b) throw new Error('Ghostscript: a data segment of a kind this build does not know');
        const size = leb();
        out.push({ mem, size, file: i });
        i += size;
      }
    }
    i = next;
  }
  if (!out.length) throw new Error('Ghostscript: no data section');
  return out;
}

// The file that has this name, if the bytes around it are laid out as one.
function fileAt(memory, at, name) {
  const u32 = offset => memory.readUInt32BE(offset), pad = (name.length + 1 + 3) & ~3;
  for (let blocks = 1; blocks < 4096; blocks++) {
    const start = at - 4 - 8 * blocks;
    if (start < 0) return null;
    if (u32(start + 8) !== 4 + 8 * blocks + pad) continue;
    const length = u32(start) & 0x7fffffff;
    if (blocks !== Math.max(1, Math.ceil(length / BLOCK))) continue;
    let fits = true;
    for (let k = 1; k < blocks && fits; k++) fits = u32(start + 8 + 8 * k) === ((u32(start + 8 * k) + u32(start + 8 * k - 4) + 3) & ~3);
    if (!fits) continue;
    const last = start + 8 * blocks - 4;
    return { name: at, data: at + pad, end: start + u32(last + 4) + u32(last) };
  }
  return null;
}

// The program with these files taken out, and how many bytes they held.
export function trimGhostscript(wasm, names) {
  const out = Buffer.from(wasm), parts = segments(out);
  const memory = Buffer.alloc(Math.max(...parts.map(s => s.mem + s.size)));
  for (const s of parts) out.copy(memory, s.mem, s.file, s.file + s.size);
  const fileOffset = mem => { const s = parts.find(s => mem >= s.mem && mem < s.mem + s.size); return s ? s.file + mem - s.mem : -1; };
  let bytes = 0;
  for (const name of names) {
    const found = [], key = Buffer.from(`${name}\0`, 'latin1');
    for (let at = memory.indexOf(key); at >= 0; at = memory.indexOf(key, at + 1)) {
      const file = fileAt(memory, at, name);
      if (file) found.push(file);
    }
    // A Ghostscript that lays its files out another way fails the build, not the plugin.
    if (found.length !== 1) throw new Error(`Ghostscript: expected one file named ${name}, found ${found.length}`);
    const [file] = found, at = fileOffset(file.name);
    if (at < 0) throw new Error(`Ghostscript: the name ${name} is not in the program's data`);
    out[at] = 0x7e; // "~esource/…": no path Ghostscript asks for
    for (const s of parts) {
      const from = Math.max(file.data, s.mem), to = Math.min(file.end, s.mem + s.size);
      if (from < to) out.fill(0, s.file + from - s.mem, s.file + to - s.mem);
    }
    bytes += file.end - file.data;
  }
  return { wasm: out, bytes };
}
