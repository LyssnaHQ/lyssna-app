// LZW over UTF-8 with one character per code. Codes stop short of the
// surrogate range, which storage may not hand back unchanged.
const MARK = "\u0001lzw:";
const CODES = 0xd800;

export const isPacked = (value: string) => value.startsWith(MARK);

export function packText(text: string) {
  const bytes = new TextEncoder().encode(text);
  const known = new Map<number, number>();
  const parts = [MARK];
  let codes: number[] = [];
  const put = (code: number) => {
    codes.push(code);
    if (codes.length < 8192) return;
    parts.push(String.fromCharCode(...codes));
    codes = [];
  };
  let next = 256;
  let run = -1;
  for (const byte of bytes) {
    if (run < 0) {
      run = byte;
      continue;
    }
    const key = run * 256 + byte;
    const longer = known.get(key);
    if (longer !== undefined) {
      run = longer;
      continue;
    }
    put(run);
    if (next < CODES) known.set(key, next++);
    run = byte;
  }
  if (run >= 0) put(run);
  parts.push(String.fromCharCode(...codes));
  return parts.join("");
}

/** Text that was never packed comes back as it is; damaged text throws. */
export function unpackText(value: string) {
  if (!isPacked(value)) return value;
  const prefix = new Int32Array(CODES);
  const last = new Uint8Array(CODES);
  const length = new Uint32Array(CODES);
  for (let code = 0; code < 256; code++) {
    prefix[code] = -1;
    last[code] = code;
    length[code] = 1;
  }
  let next = 256;
  let out = new Uint8Array(value.length * 8);
  let size = 0;
  let previous = -1;
  for (let index = MARK.length; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code > next || (code === next && (previous < 0 || next >= CODES)))
      throw new Error("Damaged save");
    if (previous >= 0 && next < CODES) {
      prefix[next] = previous;
      length[next] = length[previous] + 1;
      let first = code === next ? previous : code;
      while (prefix[first] >= 0) first = prefix[first];
      last[next++] = first;
    }
    const end = size + length[code];
    if (end > out.length) {
      const grown = new Uint8Array(Math.max(end, out.length * 2));
      grown.set(out);
      out = grown;
    }
    for (let at = end - 1, walk = code; walk >= 0; walk = prefix[walk])
      out[at--] = last[walk];
    size = end;
    previous = code;
  }
  return new TextDecoder().decode(out.subarray(0, size));
}
