/**
 * AirgapPaste DOM Interception & Non-Destructive Unmask Engine
 * Pure ES module with zero external dependencies.
 * Runs identically in Node 20+/26+ unit harnesses and MV3 browser extension bundles.
 */

const DOM_ENGINE_INLINE_TAGS = new Set([
  'SPAN',
  'CODE',
  'STRONG',
  'EM',
  'B',
  'I',
  'U',
  'S',
  'A',
  'MARK',
  'SMALL',
  'SUB',
  'SUP',
  'ABBR',
  'CITE',
  'KBD',
  'SAMP',
  'VAR',
  'TIME',
  'FONT',
]);

const DOM_ENGINE_EDITABLE_TAGS = new Set(['TEXTAREA', 'INPUT']);

const DOM_ENGINE_INLINE_TEXT_EXTS = new Set([
  'txt',
  'csv',
  'tsv',
  'json',
  'yaml',
  'yml',
  'env',
  'log',
  'sql',
  'md',
  'markdown',
  'ini',
  'conf',
  'cfg',
  'xml',
]);

const DOM_ENGINE_BINARY_EXTS = new Set([
  'docx',
  'xlsx',
  'pptx',
  'pdf',
  'zip',
  'doc',
  'xls',
  'ppt',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'tar',
  'gz',
  '7z',
  'rar',
  'bin',
  'exe',
  'dll',
  'wasm',
  'sqlite',
  'db',
]);

const DOM_ENGINE_PARTIAL_TOKEN_END_RE = /\[[A-Z][A-Z0-9_]*$/;
const DOM_ENGINE_PARTIAL_TOKEN_START_RE = /^[A-Z0-9_]*\d+\]/;

function domEngineGetExtension(fileName) {
  const lower = String(fileName || '').trim().toLowerCase();
  const base = lower.split(/[\\/]/).pop() || '';
  if (base === '.env' || base.startsWith('.env.') || base.endsWith('.env')) {
    return 'env';
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx < 0) return '';
  return base.slice(dotIdx + 1);
}

function domEngineHasSupportedInlineExtOrMime(file) {
  if (!file || typeof file !== 'object') return false;
  const ext = domEngineGetExtension(file.name);
  if (ext && DOM_ENGINE_BINARY_EXTS.has(ext)) return false;
  if (ext && DOM_ENGINE_INLINE_TEXT_EXTS.has(ext)) return true;
  const mime = String(file.type || '').toLowerCase().split(';')[0].trim();
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/x-yaml' ||
    mime === 'application/yaml' ||
    mime === 'application/sql' ||
    mime === 'application/x-sql'
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true for supported plain-text / structured-text files suitable for inline drop sanitization,
 * supporting both real browser File objects (async file.text()) and synchronous string-payload objects.
 */
export function isSupportedInlineDropFile(file) {
  if (!domEngineHasSupportedInlineExtOrMime(file)) return false;
  return typeof file.text === 'string' || typeof file.text === 'function';
}

function domEngineIsInlineTextFile(file) {
  if (!domEngineHasSupportedInlineExtOrMime(file)) return false;
  return typeof file.text === 'string';
}

function domEngineGetBlockContainer(node) {
  let curr = node && node.nodeType === 3 ? node.parentElement || node.parentNode || null : node;
  let lastValid = curr;
  const visited = new Set();
  while (curr && typeof curr === 'object' && !visited.has(curr)) {
    visited.add(curr);
    lastValid = curr;
    const tag = typeof curr.tagName === 'string' ? curr.tagName.toUpperCase() : '';
    if (tag && !DOM_ENGINE_INLINE_TAGS.has(tag)) {
      return curr;
    }
    curr = curr.parentElement || (curr.parentNode && curr.parentNode !== curr ? curr.parentNode : null);
  }
  return lastValid;
}

function domEngineParseDelimitedPreserving(text, delimiter) {
  const rows = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    const row = [];
    while (true) {
      let quoted = false;
      let value = '';
      if (i < len && text[i] === '"') {
        quoted = true;
        i += 1;
        let segStart = i;
        while (i < len) {
          if (text[i] === '"') {
            value += text.slice(segStart, i);
            if (i + 1 < len && text[i + 1] === '"') {
              value += '"';
              i += 2;
              segStart = i;
            } else {
              i += 1;
              segStart = i;
              break;
            }
          } else {
            i += 1;
          }
        }
        if (segStart < i) {
          value += text.slice(segStart, i);
        }
        while (i < len && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') {
          value += text[i++];
        }
      } else {
        const segStart = i;
        while (i < len && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') {
          i += 1;
        }
        value = text.slice(segStart, i);
      }

      let sepAfter = '';
      let endOfRow = false;
      if (i < len && text[i] === delimiter) {
        sepAfter = delimiter;
        i += 1;
      } else if (i < len && text[i] === '\r') {
        if (i + 1 < len && text[i + 1] === '\n') {
          sepAfter = '\r\n';
          i += 2;
        } else {
          sepAfter = '\r';
          i += 1;
        }
        endOfRow = true;
      } else if (i < len && text[i] === '\n') {
        sepAfter = '\n';
        i += 1;
        endOfRow = true;
      } else {
        endOfRow = true;
      }

      row.push({ value, quoted, sepAfter });
      if (endOfRow) break;
    }
    rows.push(row);
  }
  return rows;
}

function domEngineSerializeDelimitedCell(value, originallyQuoted, delimiter) {
  const needsQuote =
    originallyQuoted ||
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r');
  if (needsQuote) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function domEngineSanitizeDelimitedSync(text, delimiter, vault) {
  const rows = domEngineParseDelimitedPreserving(text, delimiter);
  const headers = rows.length > 0 ? rows[0].map((c) => c.value.trim()) : [];
  const allMatches = [];
  const counts = {};
  const out = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      let val = cell.value;
      if (r > 0 && val.length > 0) {
        const hint = headers[c] || undefined;
        const res = vault.sanitizeText(val, hint ? { columnHint: hint } : {});
        val = res.sanitized;
        for (const m of res.matches) {
          allMatches.push(m);
          counts[m.category] = (counts[m.category] || 0) + 1;
        }
      } else if (r === 0 && val.length > 0) {
        const res = vault.sanitizeText(val);
        val = res.sanitized;
        for (const m of res.matches) {
          allMatches.push(m);
          counts[m.category] = (counts[m.category] || 0) + 1;
        }
      }
      out.push(domEngineSerializeDelimitedCell(val, cell.quoted, delimiter));
      out.push(cell.sepAfter);
    }
  }

  return { sanitized: out.join(''), matches: allMatches, counts };
}

function domEngineSanitizeJsonSync(text, vault) {
  const allMatches = [];
  const counts = {};
  try {
    const parsed = JSON.parse(text);
    const walk = (node, keyHint) => {
      if (typeof node === 'string') {
        const res = vault.sanitizeText(node, keyHint ? { columnHint: keyHint } : {});
        for (const m of res.matches) {
          allMatches.push(m);
          counts[m.category] = (counts[m.category] || 0) + 1;
        }
        return res.sanitized;
      }
      if (typeof node === 'number' && keyHint) {
        const res = vault.sanitizeText(String(node), { columnHint: keyHint });
        if (res.matches.length > 0) {
          for (const m of res.matches) {
            allMatches.push(m);
            counts[m.category] = (counts[m.category] || 0) + 1;
          }
          return res.sanitized;
        }
        return node;
      }
      if (Array.isArray(node)) {
        return node.map((item) => walk(item, keyHint));
      }
      if (node && typeof node === 'object') {
        const copy = Object.create(null);
        for (const [k, v] of Object.entries(node)) {
          const keyRes = vault.sanitizeText(k);
          for (const m of keyRes.matches) {
            allMatches.push(m);
            counts[m.category] = (counts[m.category] || 0) + 1;
          }
          copy[keyRes.sanitized] = walk(v, k);
        }
        return copy;
      }
      return node;
    };
    const sanitizedObj = walk(parsed, undefined);
    return { sanitized: JSON.stringify(sanitizedObj, null, 2), matches: allMatches, counts };
  } catch (_err) {
    const res = vault.sanitizeText(text);
    return { sanitized: res.sanitized, matches: res.matches, counts: res.counts };
  }
}

const DOM_ENGINE_PEM_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

function domEngineSanitizeMultilinePemSync(text, vault, allMatches, counts) {
  if (!text || !text.includes('-----BEGIN ')) return text;
  if (typeof vault.isCategoryEnabled === 'function' && !vault.isCategoryEnabled('PRIVATE_KEY', 'SECRET')) {
    return text;
  }
  const pemRe = new RegExp(DOM_ENGINE_PEM_RE.source, 'g');
  const parts = [];
  let cursor = 0;
  let matchedAny = false;
  let m;
  while ((m = pemRe.exec(text)) !== null) {
    const block = m[0];
    const res = vault.sanitizeText(block);
    if (!res.matches.some((hit) => hit.category === 'PRIVATE_KEY')) continue;
    matchedAny = true;
    parts.push(text.slice(cursor, m.index));
    parts.push(res.sanitized);
    for (const hit of res.matches) {
      allMatches.push({ ...hit, start: m.index + hit.start, end: m.index + hit.end });
      counts[hit.category] = (counts[hit.category] || 0) + 1;
    }
    cursor = m.index + block.length;
  }
  if (!matchedAny) return text;
  parts.push(text.slice(cursor));
  return parts.join('');
}

function domEngineSanitizeKeyValueSync(text, pattern, vault) {
  const allMatches = [];
  const counts = {};
  const preSanitized = domEngineSanitizeMultilinePemSync(text, vault, allMatches, counts);
  const parts = preSanitized.split(/(\r\n|\n|\r)/);
  const out = [];

  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    if (i % 2 === 1) {
      out.push(line);
      continue;
    }
    const m = pattern.exec(line);
    if (m && m[4].length > 0) {
      const hint = m[2].trim().replace(/^['"]|['"]$/g, '');
      const res = vault.sanitizeText(m[4], { columnHint: hint });
      for (const hit of res.matches) {
        allMatches.push(hit);
        counts[hit.category] = (counts[hit.category] || 0) + 1;
      }
      out.push(m[1] + m[2] + m[3] + res.sanitized);
    } else {
      const res = vault.sanitizeText(line);
      for (const hit of res.matches) {
        allMatches.push(hit);
        counts[hit.category] = (counts[hit.category] || 0) + 1;
      }
      out.push(res.sanitized);
    }
  }

  return { sanitized: out.join(''), matches: allMatches, counts };
}

function domEngineSanitizeInlineTextSync(text, ext, vault) {
  if (ext === 'csv') {
    return domEngineSanitizeDelimitedSync(text, ',', vault);
  }
  if (ext === 'tsv') {
    return domEngineSanitizeDelimitedSync(text, '\t', vault);
  }
  if (ext === 'json') {
    return domEngineSanitizeJsonSync(text, vault);
  }
  if (ext === 'yaml' || ext === 'yml') {
    return domEngineSanitizeKeyValueSync(text, /^(\s*(?:-\s+)?)([^#:\r\n][^:\r\n]*?)(\s*:\s*)(.*)$/, vault);
  }
  if (ext === 'env') {
    return domEngineSanitizeKeyValueSync(text, /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/, vault);
  }
  const res = vault.sanitizeText(text);
  return { sanitized: res.sanitized, matches: res.matches, counts: res.counts };
}

/**
 * Intercepts a pasted text payload and sanitizes all sensitive spans using the session vault.
 */
export function interceptPastePayload(rawText, vault) {
  const input = typeof rawText === 'string' ? rawText : String(rawText ?? '');
  if (!vault || typeof vault.sanitizeText !== 'function') {
    throw new TypeError('interceptPastePayload requires a valid AirgapPaste vault');
  }
  if (input.length === 0) {
    return {
      intercepted: false,
      sanitizedText: '',
      matches: [],
      counts: {},
    };
  }
  const res = vault.sanitizeText(input);
  return {
    intercepted: res.matches.length > 0,
    sanitizedText: res.sanitized,
    matches: res.matches,
    counts: res.counts,
  };
}

/**
 * Traverses the real DOM parentElement chain to determine whether a node lives inside an editable control.
 * Never trusts custom or non-standard properties.
 */
export function isNodeEditable(node) {
  if (!node || typeof node !== 'object') return false;
  let curr = node.nodeType === 3 ? node.parentElement || node.parentNode || null : node;
  const visited = new Set();

  while (curr && typeof curr === 'object' && !visited.has(curr)) {
    visited.add(curr);
    if (curr.isContentEditable === true) {
      return true;
    }
    const tag = typeof curr.tagName === 'string' ? curr.tagName.toUpperCase() : '';
    if (DOM_ENGINE_EDITABLE_TAGS.has(tag)) {
      return true;
    }
    if (typeof curr.getAttribute === 'function') {
      const ceAttr = curr.getAttribute('contenteditable');
      if (ceAttr === '' || ceAttr === 'true' || ceAttr === 'plaintext-only') {
        return true;
      }
    }
    curr = curr.parentElement || (curr.parentNode && curr.parentNode !== curr ? curr.parentNode : null);
  }

  return false;
}

/**
 * Collects read-only text nodes without EVER mutating host DOM nodeValue/textContent.
 * Merges adjacent read-only spans inside the same block container (or across split token boundaries
 * such as `[EMAIL_` + `01]`) and builds overlay entries exclusively for groups containing vault tokens.
 */
export function buildUnmaskOverlayData(textNodes, vault) {
  if (!Array.isArray(textNodes) || textNodes.length === 0 || !vault || typeof vault.rehydrateText !== 'function') {
    return {
      entries: [],
      combinedRestored: '',
      totalRestored: 0,
    };
  }

  const groups = [];

  for (const node of textNodes) {
    if (!node || typeof node !== 'object') continue;
    if (isNodeEditable(node)) continue;
    const rawVal = typeof node.nodeValue === 'string' ? node.nodeValue : '';
    if (rawVal.length === 0) continue;

    const container = domEngineGetBlockContainer(node);
    const prevGroup = groups.length > 0 ? groups[groups.length - 1] : null;
    const sameContainer = Boolean(prevGroup && container && prevGroup.container === container);
    const bridgesSplitToken = Boolean(
      prevGroup &&
        DOM_ENGINE_PARTIAL_TOKEN_END_RE.test(prevGroup.text) &&
        DOM_ENGINE_PARTIAL_TOKEN_START_RE.test(rawVal),
    );

    if (sameContainer || bridgesSplitToken) {
      prevGroup.text += rawVal;
    } else {
      groups.push({ container, text: rawVal });
    }
  }

  const entries = [];
  let totalRestored = 0;

  for (const group of groups) {
    const rehydrated = vault.rehydrateText(group.text);
    if (rehydrated.replacedCount > 0) {
      entries.push({
        originalMasked: group.text,
        restoredText: rehydrated.restored,
        replacedCount: rehydrated.replacedCount,
      });
      totalRestored += rehydrated.replacedCount;
    }
  }

  return {
    entries,
    combinedRestored: entries.map((e) => e.restoredText).join('\n\n'),
    totalRestored,
  };
}

/**
 * Synchronous fail-closed drag-and-drop file handler.
 * Cancels the raw host drop immediately so zero unredacted bytes can reach an AI chat dropzone.
 * Plain-text / structured-text entries carrying inline `.text` are sanitized synchronously;
 * binary or async File objects are routed to the Offline File Workbench.
 */
export function handleFileDropSync(files, vault) {
  if (!vault || typeof vault.sanitizeText !== 'function') {
    throw new TypeError('handleFileDropSync requires a valid AirgapPaste vault');
  }
  const list = files ? Array.from(files) : [];
  if (list.length === 0) {
    return {
      preventDefault: false,
      stopImmediatePropagation: false,
      sanitizedInlineFiles: [],
      workbenchRequiredFiles: [],
    };
  }

  const sanitizedInlineFiles = [];
  const workbenchRequiredFiles = [];

  for (const file of list) {
    if (!file || typeof file !== 'object') continue;
    const name = typeof file.name === 'string' && file.name ? file.name : 'unnamed-file';
    if (domEngineIsInlineTextFile(file)) {
      const ext = domEngineGetExtension(name);
      const res = domEngineSanitizeInlineTextSync(file.text, ext, vault);
      sanitizedInlineFiles.push({
        name,
        type: typeof file.type === 'string' && file.type ? file.type : 'text/plain',
        text: res.sanitized,
        matches: res.matches,
        counts: res.counts,
        totalRedacted: res.matches.length,
      });
    } else {
      workbenchRequiredFiles.push(name);
    }
  }

  return {
    preventDefault: true,
    stopImmediatePropagation: true,
    sanitizedInlineFiles,
    workbenchRequiredFiles,
  };
}
