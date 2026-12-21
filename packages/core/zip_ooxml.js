/**
 * AirgapPaste Pure-JS ZIP & OOXML (DOCX / XLSX) Engine
 * Zero external dependencies. Works identically in Node 20+/26+ and offline browsers.
 * - Reads ZIP archives via End of Central Directory (EOCD) & Central Directory headers
 *   (fully compatible with MS Office bit-3 data descriptors).
 * - Implements RFC 1951 raw DEFLATE decompression (stored, fixed Huffman, dynamic Huffman)
 *   and IEEE 802.3 CRC-32 verification.
 * - Writes valid standard ZIP archives with UTF-8 flags and exact CRC-32 checksums.
 * - Sanitizes & rehydrates DOCX (split <w:r><w:t> runs, headers/footers/comments, docProps/core.xml)
 *   and XLSX (sharedStrings, inlineStr, numeric-cell safe conversion to inlineStr, docProps/core.xml).
 */

import { isUbnColumnHint } from './detectors.js';

const ZIP_UTF8_ENCODER = new TextEncoder();
const ZIP_UTF8_DECODER = new TextDecoder('utf-8');

// --- Pure-JS Base64 (stack-safe for large binary files) ---

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_DECODE_TABLE = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i++) {
    table[B64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function bytesToBase64(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const len = bytes.length;
  if (len === 0) return '';
  const chunks = [];
  const CHUNK_SIZE = 3 * 1024;
  for (let offset = 0; offset < len; offset += CHUNK_SIZE) {
    const end = Math.min(len, offset + CHUNK_SIZE);
    let out = '';
    for (let i = offset; i < end; i += 3) {
      const b0 = bytes[i];
      const has1 = i + 1 < end;
      const has2 = i + 2 < end;
      const b1 = has1 ? bytes[i + 1] : 0;
      const b2 = has2 ? bytes[i + 2] : 0;
      const trip = (b0 << 16) | (b1 << 8) | b2;
      out += B64_ALPHABET[(trip >> 18) & 0x3f];
      out += B64_ALPHABET[(trip >> 12) & 0x3f];
      out += has1 ? B64_ALPHABET[(trip >> 6) & 0x3f] : '=';
      out += has2 ? B64_ALPHABET[trip & 0x3f] : '=';
    }
    chunks.push(out);
  }
  return chunks.join('');
}

export function base64ToBytes(b64) {
  const clean = String(b64).replace(/[\r\n\s]+/g, '');
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error('Invalid base64 string length');
  }
  let pad = 0;
  if (clean.endsWith('==')) pad = 2;
  else if (clean.endsWith('=')) pad = 1;
  const outLen = (clean.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let outPos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    const v0 = c0 < 128 ? B64_DECODE_TABLE[c0] : -1;
    const v1 = c1 < 128 ? B64_DECODE_TABLE[c1] : -1;
    const v2 = c2 === 61 ? 0 : (c2 < 128 ? B64_DECODE_TABLE[c2] : -1);
    const v3 = c3 === 61 ? 0 : (c3 < 128 ? B64_DECODE_TABLE[c3] : -1);
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('Invalid character in base64 input');
    }
    const trip = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outPos < outLen) out[outPos++] = (trip >> 16) & 0xff;
    if (outPos < outLen) out[outPos++] = (trip >> 8) & 0xff;
    if (outPos < outLen) out[outPos++] = trip & 0xff;
  }
  return out;
}

// --- IEEE 802.3 CRC-32 ---

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// --- Pure-JS RFC 1951 Raw Inflate (DEFLATE Decompressor) ---

const INFLATE_LEN_BASE = new Int32Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]);
const INFLATE_LEN_EXTRA = new Int32Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const INFLATE_DIST_BASE = new Int32Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
]);
const INFLATE_DIST_EXTRA = new Int32Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
const INFLATE_CL_ORDER = new Int32Array([
  16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
]);

function buildHuffmanTable(lengths, startIdx, count) {
  const blCounts = new Int32Array(16);
  let maxBits = 0;
  let totalSymbols = 0;
  for (let i = 0; i < count; i++) {
    const len = lengths[startIdx + i];
    if (len > 15) throw new Error('Invalid Huffman bit length > 15');
    if (len > 0) {
      blCounts[len] += 1;
      totalSymbols += 1;
      if (len > maxBits) maxBits = len;
    }
  }
  const offsets = new Int32Array(16);
  let acc = 0;
  for (let bits = 1; bits <= 15; bits++) {
    offsets[bits] = acc;
    acc += blCounts[bits];
  }
  const symbols = new Int32Array(totalSymbols);
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[startIdx + sym];
    if (len > 0) {
      symbols[offsets[len]] = sym;
      offsets[len] += 1;
    }
  }
  return { counts: blCounts, symbols, maxBits };
}

const FIXED_LIT_TABLE = (() => {
  const lens = new Int32Array(288);
  for (let i = 0; i <= 143; i++) lens[i] = 8;
  for (let i = 144; i <= 255; i++) lens[i] = 9;
  for (let i = 256; i <= 279; i++) lens[i] = 7;
  for (let i = 280; i <= 287; i++) lens[i] = 8;
  return buildHuffmanTable(lens, 0, 288);
})();

const FIXED_DIST_TABLE = (() => {
  const lens = new Int32Array(32);
  lens.fill(5);
  return buildHuffmanTable(lens, 0, 32);
})();

export function inflateRaw(input) {
  const src = input instanceof Uint8Array ? input : new Uint8Array(input);
  let bytePos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  function readBit() {
    if (bitCount === 0) {
      if (bytePos >= src.length) throw new Error('Unexpected end of DEFLATE stream');
      bitBuf = src[bytePos++];
      bitCount = 8;
    }
    const bit = bitBuf & 1;
    bitBuf >>>= 1;
    bitCount -= 1;
    return bit;
  }

  function readBits(n) {
    if (n === 0) return 0;
    while (bitCount < n) {
      if (bytePos >= src.length) throw new Error('Unexpected end of DEFLATE stream');
      bitBuf |= src[bytePos++] << bitCount;
      bitCount += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  }

  function decodeSymbol(table) {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= table.maxBits; len++) {
      code |= readBit();
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('Corrupt Huffman code in DEFLATE stream');
  }

  let out = new Uint8Array(Math.max(256, src.length * 3));
  let outLen = 0;

  function ensureCapacity(extra) {
    const needed = outLen + extra;
    if (needed <= out.length) return;
    let nextCap = out.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(out.subarray(0, outLen));
    out = next;
  }

  let isFinal = 0;
  while (!isFinal) {
    isFinal = readBit();
    const btype = readBits(2);

    if (btype === 0) {
      // Stored (uncompressed) block
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > src.length) throw new Error('Truncated stored DEFLATE block');
      const len = src[bytePos] | (src[bytePos + 1] << 8);
      const nlen = src[bytePos + 2] | (src[bytePos + 3] << 8);
      bytePos += 4;
      if (((len ^ 0xffff) & 0xffff) !== nlen) {
        throw new Error('Invalid LEN/NLEN complement in stored DEFLATE block');
      }
      if (bytePos + len > src.length) throw new Error('Truncated stored block payload');
      ensureCapacity(len);
      out.set(src.subarray(bytePos, bytePos + len), outLen);
      outLen += len;
      bytePos += len;
    } else if (btype === 1 || btype === 2) {
      let litTable;
      let distTable;
      if (btype === 1) {
        litTable = FIXED_LIT_TABLE;
        distTable = FIXED_DIST_TABLE;
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLengths = new Int32Array(19);
        for (let i = 0; i < hclen; i++) {
          clLengths[INFLATE_CL_ORDER[i]] = readBits(3);
        }
        const clTable = buildHuffmanTable(clLengths, 0, 19);
        const combined = new Int32Array(hlit + hdist);
        let idx = 0;
        while (idx < combined.length) {
          const sym = decodeSymbol(clTable);
          if (sym < 16) {
            combined[idx++] = sym;
          } else if (sym === 16) {
            if (idx === 0) throw new Error('Repeat code 16 with no previous length');
            const prev = combined[idx - 1];
            const rep = 3 + readBits(2);
            if (idx + rep > combined.length) throw new Error('Code length overflow (16)');
            for (let r = 0; r < rep; r++) combined[idx++] = prev;
          } else if (sym === 17) {
            const rep = 3 + readBits(3);
            if (idx + rep > combined.length) throw new Error('Code length overflow (17)');
            for (let r = 0; r < rep; r++) combined[idx++] = 0;
          } else if (sym === 18) {
            const rep = 11 + readBits(7);
            if (idx + rep > combined.length) throw new Error('Code length overflow (18)');
            for (let r = 0; r < rep; r++) combined[idx++] = 0;
          } else {
            throw new Error(`Invalid code-length symbol: ${sym}`);
          }
        }
        litTable = buildHuffmanTable(combined, 0, hlit);
        distTable = buildHuffmanTable(combined, hlit, hdist);
      }

      while (true) {
        const sym = decodeSymbol(litTable);
        if (sym < 256) {
          ensureCapacity(1);
          out[outLen++] = sym;
        } else if (sym === 256) {
          break;
        } else if (sym <= 285) {
          const lenIdx = sym - 257;
          const length = INFLATE_LEN_BASE[lenIdx] + readBits(INFLATE_LEN_EXTRA[lenIdx]);
          const distSym = decodeSymbol(distTable);
          if (distSym > 29) throw new Error(`Invalid distance symbol: ${distSym}`);
          const distance = INFLATE_DIST_BASE[distSym] + readBits(INFLATE_DIST_EXTRA[distSym]);
          if (distance > outLen) throw new Error('DEFLATE distance exceeds output window');
          ensureCapacity(length);
          for (let k = 0; k < length; k++) {
            out[outLen] = out[outLen - distance];
            outLen += 1;
          }
        } else {
          throw new Error(`Invalid literal/length symbol: ${sym}`);
        }
      }
    } else {
      throw new Error(`Invalid DEFLATE block type: ${btype}`);
    }
  }

  return out.subarray(0, outLen);
}

// --- Pure-JS ZIP Parser (EOCD + Central Directory) & Writer ---

function readU16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32LE(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function writeU16LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

export function parseZip(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) {
    throw new Error('Invalid ZIP archive: file too small');
  }

  // Locate End of Central Directory (EOCD) record (signature 0x06054b50)
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.length - 22; pos >= minOffset; pos--) {
    if (
      bytes[pos] === 0x50 &&
      bytes[pos + 1] === 0x4b &&
      bytes[pos + 2] === 0x05 &&
      bytes[pos + 3] === 0x06
    ) {
      const commentLen = readU16LE(bytes, pos + 20);
      if (pos + 22 + commentLen === bytes.length) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
  }

  const entryCount = readU16LE(bytes, eocdOffset + 10);
  const cdSize = readU32LE(bytes, eocdOffset + 12);
  const cdOffset = readU32LE(bytes, eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Invalid ZIP archive: Central Directory out of bounds');
  }

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.length || readU32LE(bytes, cursor) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory header at entry ${i}`);
    }
    const compressionMethod = readU16LE(bytes, cursor + 10);
    const modTime = readU16LE(bytes, cursor + 12);
    const modDate = readU16LE(bytes, cursor + 14);
    const expectedCrc = readU32LE(bytes, cursor + 16);
    const compressedSize = readU32LE(bytes, cursor + 20);
    const uncompressedSize = readU32LE(bytes, cursor + 24);
    const nameLen = readU16LE(bytes, cursor + 28);
    const extraLen = readU16LE(bytes, cursor + 30);
    const commentLen = readU16LE(bytes, cursor + 32);
    const localHeaderOffset = readU32LE(bytes, cursor + 42);

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = ZIP_UTF8_DECODER.decode(nameBytes);
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > bytes.length || readU32LE(bytes, localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid Local File Header for ${name}`);
    }
    const localNameLen = readU16LE(bytes, localHeaderOffset + 26);
    const localExtraLen = readU16LE(bytes, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > bytes.length) {
      throw new Error(`Truncated payload for ZIP entry ${name}`);
    }
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);

    let data;
    if (compressionMethod === 0) {
      data = new Uint8Array(compressed);
    } else if (compressionMethod === 8) {
      data = inflateRaw(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod} for ${name}`);
    }

    if (data.length !== uncompressedSize) {
      throw new Error(`Size mismatch for ${name}: got ${data.length}, expected ${uncompressedSize}`);
    }
    if (expectedCrc !== 0 || data.length > 0) {
      const actualCrc = crc32(data);
      if (actualCrc !== expectedCrc) {
        throw new Error(`CRC-32 mismatch for ${name}: got 0x${actualCrc.toString(16)}, expected 0x${expectedCrc.toString(16)}`);
      }
    }

    entries.push({
      name,
      data,
      compressionMethod,
      modTime,
      modDate,
    });
  }

  return entries;
}

export function writeZip(entries) {
  const prepared = [];
  let localTotal = 0;
  let cdTotal = 0;

  for (const entry of entries) {
    const nameBytes = ZIP_UTF8_ENCODER.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : ZIP_UTF8_ENCODER.encode(String(entry.data));
    const checksum = crc32(data);
    const modTime = typeof entry.modTime === 'number' ? entry.modTime : 0;
    const modDate = typeof entry.modDate === 'number' ? entry.modDate : 0x5821;
    prepared.push({
      nameBytes,
      data,
      checksum,
      modTime,
      modDate,
      localHeaderOffset: localTotal,
    });
    localTotal += 30 + nameBytes.length + data.length;
    cdTotal += 46 + nameBytes.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  let pos = 0;

  // Local File Headers + Stored Payloads
  for (const item of prepared) {
    writeU32LE(out, pos, 0x04034b50);
    writeU16LE(out, pos + 4, 20); // version needed: 2.0
    writeU16LE(out, pos + 6, 0x0800); // UTF-8 filename flag
    writeU16LE(out, pos + 8, 0); // Stored (method 0)
    writeU16LE(out, pos + 10, item.modTime);
    writeU16LE(out, pos + 12, item.modDate);
    writeU32LE(out, pos + 14, item.checksum);
    writeU32LE(out, pos + 18, item.data.length);
    writeU32LE(out, pos + 22, item.data.length);
    writeU16LE(out, pos + 26, item.nameBytes.length);
    writeU16LE(out, pos + 28, 0);
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    out.set(item.data, pos);
    pos += item.data.length;
  }

  // Central Directory Headers
  const cdOffset = pos;
  for (const item of prepared) {
    writeU32LE(out, pos, 0x02014b50);
    writeU16LE(out, pos + 4, 20); // version made by
    writeU16LE(out, pos + 6, 20); // version needed
    writeU16LE(out, pos + 8, 0x0800); // UTF-8 filename flag
    writeU16LE(out, pos + 10, 0); // Stored (method 0)
    writeU16LE(out, pos + 12, item.modTime);
    writeU16LE(out, pos + 14, item.modDate);
    writeU32LE(out, pos + 16, item.checksum);
    writeU32LE(out, pos + 20, item.data.length);
    writeU32LE(out, pos + 24, item.data.length);
    writeU16LE(out, pos + 28, item.nameBytes.length);
    writeU16LE(out, pos + 30, 0); // extra len
    writeU16LE(out, pos + 32, 0); // comment len
    writeU16LE(out, pos + 34, 0); // disk start
    writeU16LE(out, pos + 36, 0); // internal attrs
    writeU32LE(out, pos + 38, 0); // external attrs
    writeU32LE(out, pos + 42, item.localHeaderOffset);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // End of Central Directory (EOCD)
  writeU32LE(out, pos, 0x06054b50);
  writeU16LE(out, pos + 4, 0);
  writeU16LE(out, pos + 6, 0);
  writeU16LE(out, pos + 8, prepared.length);
  writeU16LE(out, pos + 10, prepared.length);
  writeU32LE(out, pos + 12, cdTotal);
  writeU32LE(out, pos + 16, cdOffset);
  writeU16LE(out, pos + 20, 0);

  return out;
}

// --- XML Escaping & Run-Preserving Projection Helpers ---

export function xmlEscape(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const XML_NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
});

export function xmlUnescape(str) {
  return String(str).replace(
    /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(amp|lt|gt|quot|apos));/g,
    (full, hex, dec, named) => {
      if (named) {
        return XML_NAMED_ENTITIES[named];
      }
      const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) {
        return full;
      }
      return String.fromCodePoint(cp);
    },
  );
}

function ensureXmlSpacePreserve(openTag, text) {
  if (!/^\s|\s$/.test(text)) return openTag;
  if (/\bxml:space\s*=/.test(openTag)) return openTag;
  return openTag.slice(0, -1) + ' xml:space="preserve">';
}

/**
 * Projects non-overlapping text replacements back across split XML runs (<w:t> or <t>)
 * while preserving every enclosing run's formatting tags and attributes.
 */
function transformXmlTextRuns(segmentXml, tagName, mode, vault, callOptions, excludeRanges = null) {
  const tagRe = new RegExp(`(<${tagName}(?:\\s+[^>]*(?<!\\/))?>)([\\s\\S]*?)(<\\/${tagName}>)`, 'g');
  const runs = [];
  let joined = '';
  let m;
  while ((m = tagRe.exec(segmentXml)) !== null) {
    if (excludeRanges && excludeRanges.length > 0) {
      const mStart = m.index;
      let excluded = false;
      for (let exIdx = 0; exIdx < excludeRanges.length; exIdx++) {
        const ex = excludeRanges[exIdx];
        if (mStart >= ex.start && mStart < ex.end) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;
    }
    const decoded = xmlUnescape(m[2]);
    const joinStart = joined.length;
    joined += decoded;
    const joinEnd = joined.length;
    runs.push({
      matchStart: m.index,
      matchEnd: m.index + m[0].length,
      openTag: m[1],
      closeTag: m[3],
      decoded,
      joinStart,
      joinEnd,
    });
  }

  if (runs.length === 0 || joined.length === 0) {
    return {
      xml: segmentXml,
      joinedText: joined,
      transformedText: joined,
      matches: [],
      replacedCount: 0,
    };
  }

  let spans = [];
  let matches = [];
  let replacedCount = 0;
  let transformedText = joined;

  if (mode === 'sanitize') {
    const res = vault.sanitizeText(joined, callOptions);
    matches = res.matches;
    transformedText = res.sanitized;
    spans = res.matches.map((hit) => ({
      start: hit.start,
      end: hit.end,
      replacement: hit.token,
    }));
  } else {
    const tokenMap = vault.getTokenMap();
    const tokenRe = /\[[A-Z0-9][A-Z0-9_]*_\d+\]/g;
    let tm;
    while ((tm = tokenRe.exec(joined)) !== null) {
      const tok = tm[0];
      if (Object.prototype.hasOwnProperty.call(tokenMap, tok)) {
        spans.push({
          start: tm.index,
          end: tm.index + tok.length,
          replacement: tokenMap[tok],
        });
        replacedCount += 1;
      }
    }
    if (spans.length > 0) {
      const parts = [];
      let cur = 0;
      for (const sp of spans) {
        parts.push(joined.slice(cur, sp.start));
        parts.push(sp.replacement);
        cur = sp.end;
      }
      parts.push(joined.slice(cur));
      transformedText = parts.join('');
    }
  }

  if (spans.length === 0) {
    return {
      xml: segmentXml,
      joinedText: joined,
      transformedText: joined,
      matches,
      replacedCount,
    };
  }

  const xmlParts = [];
  let xmlCursor = 0;

  for (const run of runs) {
    const rStart = run.joinStart;
    const rEnd = run.joinEnd;
    let newText = '';
    if (rStart < rEnd) {
      let pos = rStart;
      for (let i = 0; i < spans.length; i++) {
        const sp = spans[i];
        if (sp.end <= rStart) continue;
        if (sp.start >= rEnd) break;
        if (sp.start > pos) {
          newText += joined.slice(pos, sp.start);
        }
        if (sp.start >= rStart && sp.start < rEnd) {
          newText += sp.replacement;
        }
        pos = Math.min(rEnd, sp.end);
      }
      if (pos < rEnd) {
        newText += joined.slice(pos, rEnd);
      }
    }

    const updatedOpen = ensureXmlSpacePreserve(run.openTag, newText);
    xmlParts.push(segmentXml.slice(xmlCursor, run.matchStart));
    xmlParts.push(updatedOpen + xmlEscape(newText) + run.closeTag);
    xmlCursor = run.matchEnd;
  }
  xmlParts.push(segmentXml.slice(xmlCursor));

  return {
    xml: xmlParts.join(''),
    joinedText: joined,
    transformedText,
    matches,
    replacedCount,
  };
}

function transformCorePropertiesXml(xmlText, mode, vault) {
  const leafRe = /(<(?:dc|cp):[A-Za-z0-9_]+(?:\s[^>]*)?>)([^<]+)(<\/(?:dc|cp):[A-Za-z0-9_]+>)/g;
  const matches = [];
  let replacedCount = 0;
  const out = xmlText.replace(leafRe, (full, openTag, rawBody, closeTag) => {
    const decoded = xmlUnescape(rawBody);
    if (mode === 'sanitize') {
      const res = vault.sanitizeText(decoded);
      if (res.matches.length === 0) return full;
      matches.push(...res.matches);
      return openTag + xmlEscape(res.sanitized) + closeTag;
    }
    const res = vault.rehydrateText(decoded);
    if (res.replacedCount === 0) return full;
    replacedCount += res.replacedCount;
    return openTag + xmlEscape(res.restored) + closeTag;
  });
  return { xml: out, matches, replacedCount };
}

// --- DOCX Sanitizer & Rehydrator ---

function isDocxTextPart(name) {
  return (
    name === 'word/document.xml' ||
    /^word\/header\d*\.xml$/.test(name) ||
    /^word\/footer\d*\.xml$/.test(name) ||
    name === 'word/comments.xml' ||
    name === 'word/footnotes.xml' ||
    name === 'word/endnotes.xml'
  );
}

const WORD_P_TAG_RE = /<(\/)?w:p(?=\s|\/|>)(?:[^>"']|"[^"]*"|'[^']*')*>/g;

function findTopLevelWordParagraphs(xmlSlice) {
  const tagRe = new RegExp(WORD_P_TAG_RE.source, 'g');
  const spans = [];
  let depth = 0;
  let curStart = -1;
  let curOpenEnd = -1;
  let m;

  while ((m = tagRe.exec(xmlSlice)) !== null) {
    const tagStr = m[0];
    const tagEnd = m.index + tagStr.length;
    const isClose = Boolean(m[1]);
    const isSelfClosing = !isClose && tagStr.endsWith('/>');
    if (isSelfClosing) continue;

    if (!isClose) {
      if (depth === 0) {
        curStart = m.index;
        curOpenEnd = tagEnd;
      }
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0) {
        spans.push({
          start: curStart,
          openEnd: curOpenEnd,
          closeStart: m.index,
          end: tagEnd,
        });
        curStart = -1;
        curOpenEnd = -1;
      }
    }
  }
  return spans;
}

function transformWordParagraphXml(paraXml, openLen, closeLen, mode, vault, state, previewLines) {
  const openTag = paraXml.slice(0, openLen);
  const closeTag = paraXml.slice(paraXml.length - closeLen);
  const bodyXml = paraXml.slice(openLen, paraXml.length - closeLen);

  // Fast path: leaf paragraph with no nested <w:p>
  if (!bodyXml.includes('<w:p')) {
    const res = transformXmlTextRuns(bodyXml, 'w:t', mode, vault, {});
    if (res.transformedText.trim().length > 0) {
      state.paragraphCount += 1;
      if (previewLines) previewLines.push(res.transformedText);
    }
    if (res.matches.length > 0) state.matches.push(...res.matches);
    state.replacedCount += res.replacedCount;
    return openTag + res.xml + closeTag;
  }

  const childSpans = findTopLevelWordParagraphs(bodyXml);
  if (childSpans.length === 0) {
    const res = transformXmlTextRuns(bodyXml, 'w:t', mode, vault, {});
    if (res.transformedText.trim().length > 0) {
      state.paragraphCount += 1;
      if (previewLines) previewLines.push(res.transformedText);
    }
    if (res.matches.length > 0) state.matches.push(...res.matches);
    state.replacedCount += res.replacedCount;
    return openTag + res.xml + closeTag;
  }

  // Nested <w:p> present (e.g. text boxes in <w:drawing>/<w:txbxContent>):
  // transform outer segments before/between/after nested <w:p> AND recursively transform every nested <w:p>.
  const bodyParts = [];
  const outerTexts = [];
  const childPreviewLines = previewLines ? [] : null;
  let cursor = 0;

  for (const child of childSpans) {
    if (child.start > cursor) {
      const seg = bodyXml.slice(cursor, child.start);
      const segRes = transformXmlTextRuns(seg, 'w:t', mode, vault, {});
      bodyParts.push(segRes.xml);
      if (segRes.transformedText.length > 0) outerTexts.push(segRes.transformedText);
      if (segRes.matches.length > 0) state.matches.push(...segRes.matches);
      state.replacedCount += segRes.replacedCount;
    }
    const childXml = bodyXml.slice(child.start, child.end);
    const childOpenLen = child.openEnd - child.start;
    const childCloseLen = child.end - child.closeStart;
    bodyParts.push(
      transformWordParagraphXml(childXml, childOpenLen, childCloseLen, mode, vault, state, childPreviewLines),
    );
    cursor = child.end;
  }

  if (cursor < bodyXml.length) {
    const tail = bodyXml.slice(cursor);
    const tailRes = transformXmlTextRuns(tail, 'w:t', mode, vault, {});
    bodyParts.push(tailRes.xml);
    if (tailRes.transformedText.length > 0) outerTexts.push(tailRes.transformedText);
    if (tailRes.matches.length > 0) state.matches.push(...tailRes.matches);
    state.replacedCount += tailRes.replacedCount;
  }

  const outerCombined = outerTexts.join('');
  if (outerCombined.trim().length > 0) {
    state.paragraphCount += 1;
    if (previewLines) previewLines.push(outerCombined);
  }
  if (previewLines && childPreviewLines && childPreviewLines.length > 0) {
    previewLines.push(...childPreviewLines);
  }

  return openTag + bodyParts.join('') + closeTag;
}

function transformWordXmlPart(xmlText, mode, vault, previewLines) {
  const topSpans = findTopLevelWordParagraphs(xmlText);
  const state = { matches: [], replacedCount: 0, paragraphCount: 0 };
  if (topSpans.length === 0) {
    return { xml: xmlText, matches: [], replacedCount: 0, paragraphCount: 0 };
  }

  const outParts = [];
  let cursor = 0;
  for (const span of topSpans) {
    if (span.start > cursor) {
      outParts.push(xmlText.slice(cursor, span.start));
    }
    const paraXml = xmlText.slice(span.start, span.end);
    const openLen = span.openEnd - span.start;
    const closeLen = span.end - span.closeStart;
    outParts.push(transformWordParagraphXml(paraXml, openLen, closeLen, mode, vault, state, previewLines));
    cursor = span.end;
  }
  if (cursor < xmlText.length) {
    outParts.push(xmlText.slice(cursor));
  }

  return {
    xml: outParts.join(''),
    matches: state.matches,
    replacedCount: state.replacedCount,
    paragraphCount: state.paragraphCount,
  };
}

export function sanitizeDocxBytes(zipBytes, vault) {
  const entries = parseZip(zipBytes);
  const allMatches = [];
  const previewLines = [];
  let rowCount = 0;

  const outEntries = entries.map((entry) => {
    if (isDocxTextPart(entry.name)) {
      const xml = ZIP_UTF8_DECODER.decode(entry.data);
      const trackPreview = entry.name === 'word/document.xml' ? previewLines : null;
      const res = transformWordXmlPart(xml, 'sanitize', vault, trackPreview);
      allMatches.push(...res.matches);
      if (entry.name === 'word/document.xml') rowCount += res.paragraphCount;
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(res.xml) };
    }
    if (entry.name === 'docProps/core.xml') {
      const xml = ZIP_UTF8_DECODER.decode(entry.data);
      const res = transformCorePropertiesXml(xml, 'sanitize', vault);
      allMatches.push(...res.matches);
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(res.xml) };
    }
    return entry;
  });

  return {
    bytes: writeZip(outEntries),
    matches: allMatches,
    rowCount,
    previewText: previewLines.join('\n'),
  };
}

export function rehydrateDocxBytes(zipBytes, vault) {
  const entries = parseZip(zipBytes);
  let replacedCount = 0;
  const previewLines = [];

  const outEntries = entries.map((entry) => {
    if (isDocxTextPart(entry.name)) {
      const xml = ZIP_UTF8_DECODER.decode(entry.data);
      const trackPreview = entry.name === 'word/document.xml' ? previewLines : null;
      const res = transformWordXmlPart(xml, 'rehydrate', vault, trackPreview);
      replacedCount += res.replacedCount;
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(res.xml) };
    }
    if (entry.name === 'docProps/core.xml') {
      const xml = ZIP_UTF8_DECODER.decode(entry.data);
      const res = transformCorePropertiesXml(xml, 'rehydrate', vault);
      replacedCount += res.replacedCount;
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(res.xml) };
    }
    return entry;
  });

  return {
    bytes: writeZip(outEntries),
    replacedCount,
    previewText: previewLines.join('\n'),
  };
}

// --- XLSX Sanitizer & Rehydrator ---

const XLSX_RPH_RE = /<rPh(?:\s+[^>]*(?<!\/))?>[\s\S]*?<\/rPh>/g;

function transformXlsxTextRuns(containerXml, mode, vault, callOptions) {
  const excludeRanges = [];
  if (containerXml.includes('<rPh')) {
    const rphScanRe = new RegExp(XLSX_RPH_RE.source, 'g');
    let rm;
    while ((rm = rphScanRe.exec(containerXml)) !== null) {
      excludeRanges.push({ start: rm.index, end: rm.index + rm[0].length });
    }
  }

  // Pass 1: transform ONLY display <t> runs (never concatenated with <rPh><t> phonetic ruby text)
  const displayRes = transformXmlTextRuns(containerXml, 't', mode, vault, callOptions, excludeRanges);
  if (excludeRanges.length === 0) {
    return displayRes;
  }

  // Pass 2: transform each <rPh>...</rPh> block independently so secrets inside phonetic runs
  // are also redacted/rehydrated while harmless phonetic ruby text is preserved cleanly.
  const allMatches = displayRes.matches.slice();
  let totalReplaced = displayRes.replacedCount;
  const rphReplaceRe = new RegExp(XLSX_RPH_RE.source, 'g');
  const finalXml = displayRes.xml.replace(rphReplaceRe, (rphXml) => {
    const rphRes = transformXmlTextRuns(rphXml, 't', mode, vault, {});
    if (rphRes.matches.length > 0) allMatches.push(...rphRes.matches);
    totalReplaced += rphRes.replacedCount;
    return rphRes.xml;
  });

  return {
    xml: finalXml,
    joinedText: displayRes.joinedText,
    transformedText: displayRes.transformedText,
    matches: allMatches,
    replacedCount: totalReplaced,
  };
}

function parseSharedStringTexts(sharedXml) {
  const items = [];
  if (!sharedXml) return items;
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(sharedXml)) !== null) {
    // Exclude phonetic <rPh> blocks when extracting display text
    const cleanBody = m[1].replace(new RegExp(XLSX_RPH_RE.source, 'g'), '');
    const tRe = /<t(?:\s+[^>]*(?<!\/))?>([\s\S]*?)<\/t>/g;
    let tm;
    let text = '';
    while ((tm = tRe.exec(cleanBody)) !== null) {
      text += xmlUnescape(tm[1]);
    }
    items.push(text);
  }
  return items;
}

function getXmlAttr(attrStr, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(['"])([^'"]*)\\1`);
  const m = re.exec(attrStr);
  return m ? m[2] : null;
}

function extractInlineStrText(cellBody) {
  const cleanBody = cellBody.replace(new RegExp(XLSX_RPH_RE.source, 'g'), '');
  const tRe = /<t(?:\s+[^>]*(?<!\/))?>([\s\S]*?)<\/t>/g;
  let tm;
  let text = '';
  while ((tm = tRe.exec(cleanBody)) !== null) {
    text += xmlUnescape(tm[1]);
  }
  return text;
}

function extractWorksheetHeaderMap(sheetXml, sharedStrings) {
  const colHeaders = new Map();
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let headerRowBody = null;
  let rm;
  while ((rm = rowRe.exec(sheetXml)) !== null) {
    const rAttr = getXmlAttr(rm[1], 'r');
    if (rAttr === '1' || headerRowBody === null) {
      headerRowBody = rm[2];
      if (rAttr === '1') break;
    }
  }
  if (!headerRowBody) return colHeaders;

  const cellRe = /<c\b([^>]*)(?<!\/)>([\s\S]*?)<\/c>/g;
  let cm;
  while ((cm = cellRe.exec(headerRowBody)) !== null) {
    const attrs = cm[1];
    const body = cm[2];
    const ref = getXmlAttr(attrs, 'r') || '';
    const colMatch = /^([A-Z]+)(\d+)$/i.exec(ref);
    if (!colMatch) continue;
    const col = colMatch[1].toUpperCase();
    const cType = getXmlAttr(attrs, 't') || 'n';
    let val = '';
    if (cType === 's') {
      const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
      if (vm) {
        const idx = parseInt(vm[1].trim(), 10);
        if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
          val = sharedStrings[idx];
        }
      }
    } else if (cType === 'inlineStr') {
      val = extractInlineStrText(body);
    } else {
      const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
      if (vm) val = xmlUnescape(vm[1]);
    }
    if (val) colHeaders.set(col, val);
  }
  return colHeaders;
}

function collectSharedStringUsage(sheetXml, colHeaders, usageMap) {
  const cellRe = /<c\b([^>]*)(?<!\/)>([\s\S]*?)<\/c>/g;
  let cm;
  while ((cm = cellRe.exec(sheetXml)) !== null) {
    const attrs = cm[1];
    const cType = getXmlAttr(attrs, 't') || 'n';
    if (cType !== 's') continue;
    const ref = getXmlAttr(attrs, 'r') || '';
    const colMatch = /^([A-Z]+)(\d+)$/i.exec(ref);
    if (!colMatch) continue;
    const col = colMatch[1].toUpperCase();
    const rowNum = parseInt(colMatch[2], 10);
    if (rowNum <= 1) continue;
    const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(cm[2]);
    if (!vm) continue;
    const idx = parseInt(vm[1].trim(), 10);
    if (!Number.isInteger(idx)) continue;
    const hint = colHeaders.get(col) || '';
    let set = usageMap.get(idx);
    if (!set) {
      set = new Set();
      usageMap.set(idx, set);
    }
    set.add(hint);
  }
}

function replaceCellTypeAttr(attrs, newType) {
  if (/\bt\s*=\s*['"][^'"]*['"]/.test(attrs)) {
    return attrs.replace(/\bt\s*=\s*['"][^'"]*['"]/, `t="${newType}"`);
  }
  return `${attrs} t="${newType}"`;
}

export function sanitizeXlsxBytes(zipBytes, vault) {
  const entries = parseZip(zipBytes);
  const allMatches = [];
  const previewRows = [];
  let rowCount = 0;

  const sharedEntry = entries.find((e) => e.name === 'xl/sharedStrings.xml');
  const rawSharedXml = sharedEntry ? ZIP_UTF8_DECODER.decode(sharedEntry.data) : null;
  const originalSharedStrings = parseSharedStringTexts(rawSharedXml);

  // First pass: extract column headers for every worksheet and shared-string context usage
  const sheetHeadersByName = new Map();
  const sharedUsage = new Map();
  for (const entry of entries) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name)) {
      const sheetXml = ZIP_UTF8_DECODER.decode(entry.data);
      const colHeaders = extractWorksheetHeaderMap(sheetXml, originalSharedStrings);
      sheetHeadersByName.set(entry.name, colHeaders);
      collectSharedStringUsage(sheetXml, colHeaders, sharedUsage);
    }
  }

  // Decide which sharedString indices can safely receive a uniform UBN column hint
  const uniformUbnHintByIdx = new Map();
  for (const [idx, hints] of sharedUsage.entries()) {
    const arr = Array.from(hints);
    if (arr.length > 0 && arr.every((h) => isUbnColumnHint(h))) {
      uniformUbnHintByIdx.set(idx, arr[0]);
    }
  }

  // Sanitize sharedStrings.xml first so sanitized preview values are available
  let updatedSharedXml = rawSharedXml;
  const sanitizedSharedStrings = originalSharedStrings.slice();
  if (rawSharedXml) {
    let siIndex = 0;
    updatedSharedXml = rawSharedXml.replace(/<si\b[^>]*>[\s\S]*?<\/si>/g, (siXml) => {
      const idx = siIndex++;
      const ubnHint = uniformUbnHintByIdx.get(idx);
      const res = transformXlsxTextRuns(siXml, 'sanitize', vault, ubnHint ? { columnHint: ubnHint } : {});
      if (res.matches.length > 0) allMatches.push(...res.matches);
      sanitizedSharedStrings[idx] = res.transformedText;
      return res.xml;
    });
  }

  const outEntries = entries.map((entry) => {
    if (entry.name === 'xl/sharedStrings.xml' && updatedSharedXml !== null) {
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(updatedSharedXml) };
    }

    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name)) {
      const sheetXml = ZIP_UTF8_DECODER.decode(entry.data);
      const colHeaders = sheetHeadersByName.get(entry.name) || new Map();

      const updatedSheet = sheetXml.replace(/<row\b([^>]*)>([\s\S]*?)<\/row>/g, (rowFull, rowAttrs, rowBody) => {
        const rowVals = [];
        rowCount += 1;

        const updatedRowBody = rowBody.replace(/<c\b([^>]*)(?<!\/)>([\s\S]*?)<\/c>/g, (cellFull, attrs, body) => {
          const ref = getXmlAttr(attrs, 'r') || '';
          const colMatch = /^([A-Z]+)(\d+)$/i.exec(ref);
          const col = colMatch ? colMatch[1].toUpperCase() : '';
          const rowNum = colMatch ? parseInt(colMatch[2], 10) : 0;
          const columnHint = rowNum > 1 ? colHeaders.get(col) : undefined;
          const cType = getXmlAttr(attrs, 't') || 'n';

          if (cType === 'inlineStr') {
            const res = transformXlsxTextRuns(body, 'sanitize', vault, columnHint ? { columnHint } : {});
            if (res.matches.length > 0) allMatches.push(...res.matches);
            rowVals.push(res.transformedText);
            return `<c${attrs}>${res.xml}</c>`;
          }

          if (cType === 'str') {
            const vm = /(<v[^>]*>)([\s\S]*?)(<\/v>)/.exec(body);
            if (!vm) return cellFull;
            const decoded = xmlUnescape(vm[2]);
            const res = vault.sanitizeText(decoded, columnHint ? { columnHint } : {});
            rowVals.push(res.sanitized);
            if (res.matches.length === 0) return cellFull;
            allMatches.push(...res.matches);
            const newBody = body.slice(0, vm.index) + vm[1] + xmlEscape(res.sanitized) + vm[3] + body.slice(vm.index + vm[0].length);
            return `<c${attrs}>${newBody}</c>`;
          }

          if (cType === 's') {
            const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
            if (!vm) return cellFull;
            const idx = parseInt(vm[1].trim(), 10);
            if (!Number.isInteger(idx) || idx < 0 || idx >= sanitizedSharedStrings.length) return cellFull;

            // If this sharedString was used in mixed UBN + non-UBN columns, convert just this UBN cell to inlineStr
            if (columnHint && isUbnColumnHint(columnHint) && !uniformUbnHintByIdx.has(idx)) {
              const origText = originalSharedStrings[idx];
              const res = vault.sanitizeText(origText, { columnHint });
              if (res.matches.length > 0) {
                allMatches.push(...res.matches);
                rowVals.push(res.sanitized);
                const newAttrs = replaceCellTypeAttr(attrs, 'inlineStr');
                const escaped = xmlEscape(res.sanitized);
                const tTag = /^\s|\s$/.test(res.sanitized) ? `<t xml:space="preserve">${escaped}</t>` : `<t>${escaped}</t>`;
                return `<c${newAttrs}><is>${tTag}</is></c>`;
              }
            }

            rowVals.push(sanitizedSharedStrings[idx]);
            return cellFull;
          }

          // Numeric cell (t omitted or t="n"): NEVER place string tokens inside numeric <v>!
          if (cType === 'n') {
            if (/<f\b/.test(body)) {
              const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
              if (vm) rowVals.push(vm[1]);
              return cellFull;
            }
            const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
            if (!vm) return cellFull;
            const rawNum = vm[1].trim();
            if (!rawNum) return cellFull;
            const res = vault.sanitizeText(rawNum, columnHint ? { columnHint } : {});
            if (res.matches.length === 0) {
              rowVals.push(rawNum);
              return cellFull;
            }
            allMatches.push(...res.matches);
            rowVals.push(res.sanitized);
            const newAttrs = replaceCellTypeAttr(attrs, 'inlineStr');
            const escaped = xmlEscape(res.sanitized);
            const tTag = /^\s|\s$/.test(res.sanitized) ? `<t xml:space="preserve">${escaped}</t>` : `<t>${escaped}</t>`;
            return `<c${newAttrs}><is>${tTag}</is></c>`;
          }

          return cellFull;
        });

        if (rowVals.length > 0) previewRows.push(rowVals.join('\t'));
        return `<row${rowAttrs}>${updatedRowBody}</row>`;
      });

      return { ...entry, data: ZIP_UTF8_ENCODER.encode(updatedSheet) };
    }

    if (entry.name === 'docProps/core.xml') {
      const xml = ZIP_UTF8_DECODER.decode(entry.data);
      const res = transformCorePropertiesXml(xml, 'sanitize', vault);
      allMatches.push(...res.matches);
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(res.xml) };
    }

    return entry;
  });

  return {
    bytes: writeZip(outEntries),
    matches: allMatches,
    rowCount,
    previewText: previewRows.join('\n'),
  };
}

export function rehydrateXlsxBytes(zipBytes, vault) {
  const entries = parseZip(zipBytes);
  let replacedCount = 0;
  const restoredShared = [];
  const previewRows = [];

  // Rehydrate sharedStrings first
  const sharedEntry = entries.find((e) => e.name === 'xl/sharedStrings.xml');
  let updatedSharedXml = null;
  if (sharedEntry) {
    const rawSharedXml = ZIP_UTF8_DECODER.decode(sharedEntry.data);
    updatedSharedXml = rawSharedXml.replace(/<si\b[^>]*>[\s\S]*?<\/si>/g, (siXml) => {
      const res = transformXlsxTextRuns(siXml, 'rehydrate', vault, {});
      replacedCount += res.replacedCount;
      restoredShared.push(res.transformedText);
      return res.xml;
    });
  }

  const outEntries = entries.map((entry) => {
    if (entry.name === 'xl/sharedStrings.xml' && updatedSharedXml !== null) {
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(updatedSharedXml) };
    }

    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name)) {
      const sheetXml = ZIP_UTF8_DECODER.decode(entry.data);
      const updatedSheet = sheetXml.replace(/<row\b([^>]*)>([\s\S]*?)<\/row>/g, (_rowFull, rowAttrs, rowBody) => {
        const rowVals = [];
        const updatedRowBody = rowBody.replace(/<c\b([^>]*)(?<!\/)>([\s\S]*?)<\/c>/g, (cellFull, attrs, body) => {
          const cType = getXmlAttr(attrs, 't') || 'n';

          if (cType === 'inlineStr') {
            const res = transformXlsxTextRuns(body, 'rehydrate', vault, {});
            replacedCount += res.replacedCount;
            rowVals.push(res.transformedText);
            return `<c${attrs}>${res.xml}</c>`;
          }

          if (cType === 'str') {
            const vm = /(<v[^>]*>)([\s\S]*?)(<\/v>)/.exec(body);
            if (!vm) return cellFull;
            const decoded = xmlUnescape(vm[2]);
            const res = vault.rehydrateText(decoded);
            rowVals.push(res.restored);
            if (res.replacedCount === 0) return cellFull;
            replacedCount += res.replacedCount;
            const newBody = body.slice(0, vm.index) + vm[1] + xmlEscape(res.restored) + vm[3] + body.slice(vm.index + vm[0].length);
            return `<c${attrs}>${newBody}</c>`;
          }

          if (cType === 's') {
            const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
            if (vm) {
              const idx = parseInt(vm[1].trim(), 10);
              if (Number.isInteger(idx) && idx >= 0 && idx < restoredShared.length) {
                rowVals.push(restoredShared[idx]);
              }
            }
            return cellFull;
          }

          const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
          if (vm) rowVals.push(vm[1]);
          return cellFull;
        });

        if (rowVals.length > 0) previewRows.push(rowVals.join('\t'));
        return `<row${rowAttrs}>${updatedRowBody}</row>`;
      });

      return { ...entry, data: ZIP_UTF8_ENCODER.encode(updatedSheet) };
    }

    if (entry.name === 'docProps/core.xml') {
      const xml = ZIP_UTF8_DECODER.decode(entry.data);
      const res = transformCorePropertiesXml(xml, 'rehydrate', vault);
      replacedCount += res.replacedCount;
      return { ...entry, data: ZIP_UTF8_ENCODER.encode(res.xml) };
    }

    return entry;
  });

  return {
    bytes: writeZip(outEntries),
    replacedCount,
    previewText: previewRows.join('\n'),
  };
}
