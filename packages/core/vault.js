/**
 * AirgapPaste Local Vault & Pure-JS SHA-256 Audit Receipt Engine
 * Zero external dependencies. Runs identically in Node 20+/26+ and offline browsers.
 */

import { compileCustomConfig, detectSecrets } from './detectors.js';
import { rehydrateFile, sanitizeFile } from './file_sanitizer.js';

export const AIRGAP_VERSION = '1.0.0';

const VAULT_UTF8_ENCODER = new TextEncoder();
const VAULT_TOKEN_RE = /\[[A-Z0-9][A-Z0-9_]*_\d+\]/g;
const VAULT_TOKEN_PARSE_RE = /^\[([A-Z0-9][A-Z0-9_]*)_(\d+)\]$/;

// --- Pure-JS Synchronous FIPS 180-4 SHA-256 ---

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Hex(input) {
  let bytes;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    bytes = VAULT_UTF8_ENCODER.encode(String(input ?? ''));
  }

  const len = bytes.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000) >>> 0;
  const bitLenLo = (len * 8) >>> 0;

  // Pad to multiple of 64 bytes: original + 0x80 + zeros + 8-byte length
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = sha256Rotr(w[i - 15], 7) ^ sha256Rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = sha256Rotr(w[i - 2], 17) ^ sha256Rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = sha256Rotr(e, 6) ^ sha256Rotr(e, 11) ^ sha256Rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = sha256Rotr(a, 2) ^ sha256Rotr(a, 13) ^ sha256Rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

// --- Vault Factory ---

export function createVault(options = {}) {
  let config = compileCustomConfig(options);

  const rawToToken = new Map();
  const tokenToRaw = new Map();
  const tokenMeta = new Map();
  const prefixCounters = new Map();
  let cumulativeCounts = {};
  let cumulativeTotal = 0;
  let lastRawSha256 = sha256Hex('');
  let lastSanitizedSha256 = sha256Hex('');

  function allocateToken(rawValue, tokenPrefix, category) {
    const existing = rawToToken.get(rawValue);
    if (existing) return existing;
    let nextNum = (prefixCounters.get(tokenPrefix) || 0) + 1;
    let token = `[${tokenPrefix}_${String(nextNum).padStart(2, '0')}]`;
    while (tokenToRaw.has(token)) {
      nextNum += 1;
      token = `[${tokenPrefix}_${String(nextNum).padStart(2, '0')}]`;
    }
    prefixCounters.set(tokenPrefix, nextNum);
    rawToToken.set(rawValue, token);
    tokenToRaw.set(token, rawValue);
    tokenMeta.set(token, { category, tokenPrefix });
    return token;
  }

  function isCategoryEnabled(categoryId, tokenPrefix) {
    if (!Array.isArray(config.disabledCategories) || config.disabledCategories.length === 0) {
      return true;
    }
    const catUpper = categoryId ? String(categoryId).toUpperCase() : '';
    const prefUpper = tokenPrefix ? String(tokenPrefix).toUpperCase() : '';
    for (const disabled of config.disabledCategories) {
      const d = String(disabled).toUpperCase();
      if ((catUpper && d === catUpper) || (prefUpper && d === prefUpper)) {
        return false;
      }
    }
    return true;
  }

  function sanitizeText(text, callOptions = {}) {
    const str = typeof text === 'string' ? text : String(text ?? '');
    if (str.length === 0) {
      return { sanitized: '', matches: [], counts: {}, totalRedacted: 0 };
    }

    const detected = detectSecrets(str, config, callOptions);
    if (detected.length === 0) {
      lastRawSha256 = sha256Hex(str);
      lastSanitizedSha256 = lastRawSha256;
      return { sanitized: str, matches: [], counts: {}, totalRedacted: 0 };
    }

    const parts = [];
    const matches = [];
    const counts = {};
    let cursor = 0;

    for (const hit of detected) {
      const token = allocateToken(hit.value, hit.tokenPrefix, hit.category);
      parts.push(str.slice(cursor, hit.start));
      parts.push(token);
      cursor = hit.end;

      counts[hit.category] = (counts[hit.category] || 0) + 1;
      cumulativeCounts[hit.category] = (cumulativeCounts[hit.category] || 0) + 1;
      cumulativeTotal += 1;

      matches.push({
        category: hit.category,
        tokenPrefix: hit.tokenPrefix,
        token,
        start: hit.start,
        end: hit.end,
        length: hit.end - hit.start,
      });
    }
    parts.push(str.slice(cursor));

    const sanitized = parts.join('');
    lastRawSha256 = sha256Hex(str);
    lastSanitizedSha256 = sha256Hex(sanitized);

    return {
      sanitized,
      matches,
      counts,
      totalRedacted: matches.length,
    };
  }

  function rehydrateText(text) {
    const str = typeof text === 'string' ? text : String(text ?? '');
    if (str.length === 0 || tokenToRaw.size === 0) {
      return { restored: str, replacedCount: 0, tokensReplaced: [] };
    }

    let replacedCount = 0;
    const tokensReplaced = [];
    // Replacement callback guarantees $&, $$, $1, $' inside original secrets are NEVER interpreted.
    const restored = str.replace(VAULT_TOKEN_RE, (tok) => {
      if (!tokenToRaw.has(tok)) return tok;
      replacedCount += 1;
      tokensReplaced.push(tok);
      return tokenToRaw.get(tok);
    });

    return { restored, replacedCount, tokensReplaced };
  }

  function getAuditReceipt(rawInput, sanitizedOutput, countsOverride) {
    const hasExplicitPayload = rawInput !== undefined && sanitizedOutput !== undefined;
    const rawSha256 = hasExplicitPayload ? sha256Hex(rawInput) : lastRawSha256;
    const sanitizedSha256 = hasExplicitPayload ? sha256Hex(sanitizedOutput) : lastSanitizedSha256;

    const countsSource = countsOverride && typeof countsOverride === 'object' ? countsOverride : cumulativeCounts;
    const countsByCategory = {};
    let totalRedacted = 0;
    for (const [cat, count] of Object.entries(countsSource)) {
      if (typeof count === 'number' && count > 0) {
        countsByCategory[cat] = count;
        totalRedacted += count;
      }
    }
    const categories = Object.keys(countsByCategory).sort();

    return {
      tool: 'AirgapPaste',
      version: AIRGAP_VERSION,
      timestamp: new Date().toISOString(),
      rawSha256,
      sanitizedSha256,
      totalRedacted,
      countsByCategory,
      categories,
    };
  }

  function getTokenMap() {
    const out = {};
    for (const [tok, raw] of tokenToRaw.entries()) {
      out[tok] = raw;
    }
    return out;
  }

  function exportState() {
    const entries = [];
    for (const [token, raw] of tokenToRaw.entries()) {
      const meta = tokenMeta.get(token) || { category: 'UNKNOWN', tokenPrefix: 'SECRET' };
      entries.push([raw, token, meta.category, meta.tokenPrefix]);
    }
    const counters = {};
    for (const [prefix, n] of prefixCounters.entries()) {
      counters[prefix] = n;
    }
    return {
      version: AIRGAP_VERSION,
      entries,
      counters,
      cumulativeCounts: { ...cumulativeCounts },
      cumulativeTotal,
    };
  }

  function bumpPrefixCounterFromToken(token, fallbackPrefix) {
    const m = VAULT_TOKEN_PARSE_RE.exec(token);
    if (m) {
      const parsedPrefix = m[1];
      const parsedNum = parseInt(m[2], 10);
      if (Number.isInteger(parsedNum) && parsedNum > (prefixCounters.get(parsedPrefix) || 0)) {
        prefixCounters.set(parsedPrefix, parsedNum);
      }
      if (fallbackPrefix && fallbackPrefix !== parsedPrefix) {
        if (Number.isInteger(parsedNum) && parsedNum > (prefixCounters.get(fallbackPrefix) || 0)) {
          prefixCounters.set(fallbackPrefix, parsedNum);
        }
      }
      return parsedPrefix;
    }
    return fallbackPrefix || 'SECRET';
  }

  function normalizeIncomingEntries(entries) {
    if (!entries) return [];
    if (Array.isArray(entries)) {
      const out = [];
      for (const item of entries) {
        if (Array.isArray(item) && item.length >= 2) {
          out.push({
            raw: item[0],
            token: item[1],
            category: item[2],
            tokenPrefix: item[3],
          });
        } else if (item && typeof item === 'object') {
          out.push({
            raw: item.raw,
            token: item.token,
            category: item.category,
            tokenPrefix: item.tokenPrefix,
          });
        }
      }
      return out;
    }
    if (typeof entries === 'object') {
      const out = [];
      for (const [token, raw] of Object.entries(entries)) {
        out.push({ raw, token, category: undefined, tokenPrefix: undefined });
      }
      return out;
    }
    return [];
  }

  function mergeEntries(entries) {
    const remap = {};
    const normalized = normalizeIncomingEntries(entries);
    for (const item of normalized) {
      const { raw, token } = item;
      if (typeof raw !== 'string' || typeof token !== 'string' || !token) continue;

      const parsedMatch = VAULT_TOKEN_PARSE_RE.exec(token);
      const effectivePrefix =
        typeof item.tokenPrefix === 'string' && item.tokenPrefix
          ? item.tokenPrefix
          : parsedMatch
            ? parsedMatch[1]
            : 'SECRET';
      const effectiveCategory =
        typeof item.category === 'string' && item.category
          ? item.category
          : effectivePrefix || 'UNKNOWN';

      // If this raw secret is already vaulted, keep its existing token and remap incoming token if different.
      const existingTokenForRaw = rawToToken.get(raw);
      if (existingTokenForRaw !== undefined) {
        if (existingTokenForRaw !== token) {
          remap[token] = existingTokenForRaw;
        }
        continue;
      }

      // If incoming token is already bound to a DIFFERENT raw secret, allocate a fresh non-colliding token.
      const existingRawForToken = tokenToRaw.get(token);
      if (existingRawForToken !== undefined && existingRawForToken !== raw) {
        bumpPrefixCounterFromToken(token, effectivePrefix);
        const freshToken = allocateToken(raw, effectivePrefix, effectiveCategory);
        remap[token] = freshToken;
        continue;
      }

      rawToToken.set(raw, token);
      tokenToRaw.set(token, raw);
      tokenMeta.set(token, { category: effectiveCategory, tokenPrefix: effectivePrefix });
      bumpPrefixCounterFromToken(token, effectivePrefix);
    }
    return remap;
  }

  function mergeState(state) {
    if (!state || typeof state !== 'object') return {};
    const remap = Array.isArray(state.entries) ? mergeEntries(state.entries) : {};
    if (state.counters && typeof state.counters === 'object') {
      for (const [prefix, n] of Object.entries(state.counters)) {
        if (typeof n === 'number' && n > (prefixCounters.get(prefix) || 0)) {
          prefixCounters.set(prefix, n);
        }
      }
    }
    if (state.cumulativeCounts && typeof state.cumulativeCounts === 'object') {
      for (const [cat, count] of Object.entries(state.cumulativeCounts)) {
        if (typeof count === 'number' && count > (cumulativeCounts[cat] || 0)) {
          cumulativeCounts[cat] = count;
        }
      }
    }
    if (typeof state.cumulativeTotal === 'number' && state.cumulativeTotal > cumulativeTotal) {
      cumulativeTotal = state.cumulativeTotal;
    }
    return remap;
  }

  function importState(state, importOptions = {}) {
    if (!state || typeof state !== 'object') return {};
    if (importOptions && importOptions.overwrite === true) {
      clear();
    }
    return mergeState(state);
  }

  function updateConfig(nextOptions = {}) {
    config = compileCustomConfig({
      enableApac: nextOptions.enableApac !== undefined ? nextOptions.enableApac : config.enableApac,
      customTerms: nextOptions.customTerms !== undefined ? nextOptions.customTerms : config.customTerms,
      customPatterns: nextOptions.customPatterns !== undefined ? nextOptions.customPatterns : config.customPatterns,
      disabledCategories:
        nextOptions.disabledCategories !== undefined ? nextOptions.disabledCategories : config.disabledCategories,
    });
  }

  function clear() {
    rawToToken.clear();
    tokenToRaw.clear();
    tokenMeta.clear();
    prefixCounters.clear();
    cumulativeCounts = {};
    cumulativeTotal = 0;
    lastRawSha256 = sha256Hex('');
    lastSanitizedSha256 = sha256Hex('');
  }

  function getStats() {
    return {
      uniqueSecrets: tokenToRaw.size,
      totalRedacted: cumulativeTotal,
      countsByCategory: { ...cumulativeCounts },
    };
  }

  if (options.initialState) {
    importState(options.initialState);
  }

  const vault = {
    sanitizeText,
    rehydrateText,
    getAuditReceipt,
    getTokenMap,
    exportState,
    importState,
    mergeEntries,
    mergeState,
    isCategoryEnabled,
    updateConfig,
    clear,
    getStats,
    hasTokens: () => tokenToRaw.size > 0,
    sanitizeFile: (input) => sanitizeFile(input, vault),
    rehydrateFile: (input) => rehydrateFile(input, vault),
  };

  return vault;
}
