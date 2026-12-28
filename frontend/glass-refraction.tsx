const SIZE = 64;

function rampByte(t: number) {
  if (t <= 0.22) return Math.round(255 - (t / 0.22) * 127);
  if (t >= 0.78) return Math.round(128 - ((t - 0.78) / 0.22) * 128);
  return 128;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array) {
  let a = 1,
    b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Pre-baked 64x64 RGB PNG where R = horizontal ramp and G = vertical ramp. */
const DISPLACEMENT_MAP = (() => {
  const rowBytes = 1 + SIZE * 3;
  const raw = new Uint8Array(rowBytes * SIZE);
  const ramp = new Uint8Array(SIZE);
  for (let i = 0; i < SIZE; i++) ramp[i] = rampByte(i / (SIZE - 1));
  for (let y = 0; y < SIZE; y++) {
    const gy = ramp[y];
    let offset = y * rowBytes + 1;
    for (let x = 0; x < SIZE; x++) {
      raw[offset++] = ramp[x];
      raw[offset++] = gy;
      raw[offset++] = 0;
    }
  }
  // Uncompressed zlib stream (single stored block; raw.length = 12,352 < 65,535).
  const zlib = new Uint8Array(2 + 5 + raw.length + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  zlib[2] = 0x01;
  zlib[3] = raw.length & 0xff;
  zlib[4] = (raw.length >>> 8) & 0xff;
  zlib[5] = ~raw.length & 0xff;
  zlib[6] = (~raw.length >>> 8) & 0xff;
  zlib.set(raw, 7);
  new DataView(zlib.buffer).setUint32(7 + raw.length, adler32(raw));

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, SIZE);
  ihdrView.setUint32(4, SIZE);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, part) => sum + part.length, 0);
  const png = new Uint8Array(total);
  let pos = 0;
  for (const part of chunks) {
    png.set(part, pos);
    pos += part.length;
  }
  let binary = "";
  for (let i = 0; i < png.length; i++) binary += String.fromCharCode(png[i]);
  return `data:image/png;base64,${btoa(binary)}`;
})();

/** Rendered once while refraction is on; glass controls reference it. */
export function GlassRefractionFilter() {
  return (
    <svg className="glass-refraction-defs" aria-hidden="true" focusable="false">
      <filter
        id="glass-refraction"
        x="0"
        y="0"
        width="1"
        height="1"
        primitiveUnits="objectBoundingBox"
        colorInterpolationFilters="sRGB"
      >
        <feImage
          href={DISPLACEMENT_MAP}
          x="0"
          y="0"
          width="1"
          height="1"
          preserveAspectRatio="none"
          result="map"
        />
        <feDisplacementMap
          in="SourceGraphic"
          in2="map"
          scale={0.13}
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </svg>
  );
}
