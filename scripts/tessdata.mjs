// Tesseract's English model, less its word list. A traineddata file starts
// with how many parts it has room for, then each part's offset (-1 for a part
// it lacks), then the parts, in that order; each runs to the next one. The
// word list (lstm_system_dawg) is 3.7 MB of the model's 5.2 MB. Designs are
// read as well without it: their names, figures and labels aren't words.
const WORD_LIST = 19;

export function withoutWordList(model) {
  const count = model.readInt32LE(0);
  if (count < WORD_LIST + 1 || count > 64) throw new Error(`Tesseract's model: ${count} parts is not a layout this build knows`);
  const offsets = Array.from({ length: count }, (_, i) => Number(model.readBigInt64LE(4 + 8 * i)));
  const ends = offsets.map((offset, i) => offset < 0 ? -1 : (offsets.slice(i + 1).find(next => next >= 0) ?? model.length));
  if (offsets[WORD_LIST] < 0) throw new Error("Tesseract's model has no word list to take out");
  const head = Buffer.alloc(4 + 8 * count), parts = [];
  head.writeInt32LE(count, 0);
  let at = head.length;
  offsets.forEach((offset, i) => {
    if (offset < 0 || i === WORD_LIST) { head.writeBigInt64LE(-1n, 4 + 8 * i); return; }
    head.writeBigInt64LE(BigInt(at), 4 + 8 * i);
    parts.push(model.subarray(offset, ends[i]));
    at += ends[i] - offset;
  });
  return Buffer.concat([head, ...parts]);
}
