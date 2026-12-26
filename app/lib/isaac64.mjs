// WxIsaac64 — keystream generator for 视频号 (WeChat Channels) video decryption.
//
// Pure-JS reimplementation of the official WebAssembly `Module.WxIsaac64` used by
// WeChat's web player (wasm_video_decode.wasm, embind class `WxIsaac64`).
// Output is byte-identical to the WASM for any decimal uint64 decodeKey.
//
// 视频号 only obfuscates the first 131072 bytes of the file; the rest is plain.
//
// HOW THE ORACLE PRODUCES ITS BUFFER  (this is the part that is easy to get wrong)
// -------------------------------------------------------------------------------
// The embind class exposes `generate(size)`, whose native implementation writes the
// 256-word ISAAC blocks into the destination buffer *backwards*, one 64-bit word at
// a time, from the end of the buffer towards the start:
//
//     totalWords = ceil(size / 8)
//     done = 0
//     while (done < totalWords):
//         block = next_block()                     // 256 x uint64, little-endian in wasm
//         take  = min(totalWords - done, 256)
//         dst   = totalWords - done - take         // word offset
//         memcpy(out + dst*8, block[256-take .. 256], take*8)
//         done += take
//
// So for the default 131072 bytes (64 x 2048-byte blocks) the *memory* order is
// B63 B62 ... B1 B0, i.e. the blocks come out in reverse generation order while the
// words inside each block keep their order and stay little-endian.
//
// The JS bridge in wasmDecrypt.js then does `Buffer.from(heap.subarray(ptr, ptr+len)).reverse()`,
// i.e. it byte-reverses the whole buffer before use. Net result for the default size:
// the keystream that is actually XORed is
//
//     reverse(B0) || reverse(B1) || ... || reverse(B63)
//
// (each 2048-byte block byte-reversed, block order preserved). `bytes(size)` below
// returns the raw memory-order buffer; `decryptionArray()` applies the final reverse.

const MASK64 = (1n << 64n) - 1n;
const KEYSTREAM_SIZE = 131072;

const WORD_BYTES = 8;
const BLOCK_WORDS = 256;
const BLOCK_BYTES = BLOCK_WORDS * WORD_BYTES; // 2048

const u64 = (x) => x & MASK64;

function mix(values) {
  let [a, b, c, d, e, f, g, h] = values;
  a = u64(a - e);
  f = u64(f ^ (h >> 9n));
  h = u64(h + a);
  b = u64(b - f);
  g = u64(g ^ u64(a << 9n));
  a = u64(a + b);
  c = u64(c - g);
  h = u64(h ^ (b >> 23n));
  b = u64(b + c);
  d = u64(d - h);
  a = u64(a ^ u64(c << 15n));
  c = u64(c + d);
  e = u64(e - a);
  b = u64(b ^ (d >> 14n));
  d = u64(d + e);
  f = u64(f - b);
  c = u64(c ^ u64(e << 20n));
  e = u64(e + f);
  g = u64(g - c);
  d = u64(d ^ (f >> 17n));
  f = u64(f + g);
  h = u64(h - d);
  e = u64(e ^ u64(g << 14n));
  g = u64(g + h);
  return [a, b, c, d, e, f, g, h].map(u64);
}

// Pre-scrambled ISAAC64 state (golden ratio after the four scramble rounds).
const INIT_VALUES = [
  0x647c4677a2884b7cn,
  0xb9f8b322c73ac862n,
  0x8c0ea5053d4712a0n,
  0xb29b2e824a595524n,
  0x82f053db8355e0cen,
  0x48fe4a0fa5a09315n,
  0xae985bf2cbfc89edn,
  0x98f5704f6c44c0abn,
];

export class WxIsaac64 {
  constructor(seed) {
    this.mem = new Array(256).fill(0n);
    this.mem[0] = u64(BigInt(seed));
    this.a = 0n;
    this.b = 0n;
    this.c = 0n;
    this._initMemory();
  }

  _initMemory() {
    let values = INIT_VALUES.slice();
    for (let round = 0; round < 2; round++) {
      for (let index = 0; index < 256; index += 8) {
        values = values.map((v, off) => u64(v + this.mem[index + off]));
        values = mix(values);
        for (let off = 0; off < 8; off++) this.mem[index + off] = values[off];
      }
    }
  }

  _ind(value) {
    return this.mem[Number((value & 2040n) >> 3n)];
  }

  /** Generate one 256-word ISAAC64 block, returned as BigInt words in order. */
  block() {
    this.c = u64(this.c + 1n);
    let a = this.a;
    let b = u64(this.b + this.c);
    const result = new Array(BLOCK_WORDS);
    for (let index = 0; index < BLOCK_WORDS; index++) {
      let mixed;
      switch (index & 3) {
        case 0: mixed = u64(~(a ^ u64(a << 21n))); break;
        case 1: mixed = u64(a ^ (a >> 5n)); break;
        case 2: mixed = u64(a ^ u64(a << 12n)); break;
        default: mixed = u64(a ^ (a >> 33n)); break;
      }
      const x = this.mem[index];
      a = u64(mixed + this.mem[(index + 128) & 255]);
      const y = u64(this._ind(x) + a + b);
      this.mem[index] = y;
      b = u64(this._ind(y >> 8n) + x);
      result[index] = b;
    }
    this.a = a;
    this.b = b;
    return result;
  }

  /**
   * Raw (pre-reversal) keystream of `size` bytes, exactly as the native
   * `generate(size)` lays it out in WASM memory: blocks written backwards,
   * word by word, from the end of the buffer.
   */
  bytes(size) {
    if (size <= 0) return Buffer.alloc(0);
    const totalWords = Math.ceil(size / WORD_BYTES);
    // The native code writes whole 64-bit words, so it may touch up to 7 bytes
    // past `size`; those are simply discarded by the caller (heap.subarray).
    const buf = Buffer.allocUnsafe(totalWords * WORD_BYTES);
    let remaining = totalWords;
    while (remaining > 0) {
      const words = this.block();
      const take = Math.min(remaining, BLOCK_WORDS);
      let offset = (remaining - take) * WORD_BYTES;
      for (let i = BLOCK_WORDS - take; i < BLOCK_WORDS; i++) {
        buf.writeBigUInt64LE(words[i], offset);
        offset += WORD_BYTES;
      }
      remaining -= take;
    }
    return buf.subarray(0, size);
  }
}

/** Decimal uint64 decodeKey -> BigInt seed */
export function decodeKeyToSeed(decodeKey) {
  const value = String(decodeKey ?? '').trim();
  if (!/^\d+$/.test(value)) throw new Error('decodeKey 必须是十进制数字');
  const seed = BigInt(value);
  if (seed < 0n || seed > MASK64) throw new Error('decodeKey 超出 uint64 范围');
  return seed;
}

/**
 * Keystream of `size` bytes, already byte-reversed exactly like the Emscripten
 * bridge does (`Buffer.from(heap.subarray(ptr, ptr + len)).reverse()`).
 * These bytes can be XORed directly against the encrypted file header.
 */
export function decryptionArray(decodeKey, size = KEYSTREAM_SIZE) {
  const seed = decodeKeyToSeed(decodeKey);
  const raw = new WxIsaac64(seed).bytes(size);
  return Buffer.from(raw).reverse();
}

/**
 * XOR-decrypt an in-memory buffer. Mirrors the official decryptBuffer(): the key
 * stream is always generated for the full KEYSTREAM_SIZE and only the first
 * min(KEYSTREAM_SIZE, buffer.length) bytes are XORed.
 */
export function decryptBuffer(buf, decodeKey) {
  if (!decodeKey) return { buffer: buf, decrypted: 0 };
  const key = decryptionArray(decodeKey, KEYSTREAM_SIZE);
  const n = Math.min(key.length, buf.length);
  for (let i = 0; i < n; i++) buf[i] ^= key[i];
  return { buffer: buf, decrypted: n };
}

export { KEYSTREAM_SIZE };
