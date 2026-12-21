/**
 * AirgapPaste Structured File Sanitizer & Rehydrator
 * Supports 9 structured formats: csv, tsv, json, yaml, env, log, sql, docx, xlsx (plus plain txt fallback).
 * Zero external dependencies. Runs identically in Node 20+/26+ and offline browsers.
 */

import {
  base64ToBytes,
  bytesToBase64,
  rehydrateDocxBytes,
  rehydrateXlsxBytes,
  sanitizeDocxBytes,
  sanitizeXlsxBytes,
} from './zip_ooxml.js';

const FILE_UTF8_ENCODER = new TextEncoder();
const FILE_PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

function sanitizeMultilinePemBlocks(text, vault, allMatches) {
  if (!text || !text.includes('-----BEGIN ')) {
    return text;
  }
  if (typeof vault.isCategoryEnabled === 'function' && !vault.isCategoryEnabled('PRIVATE_KEY', 'SECRET')) {
    return text;
  }
  const pemRe = new RegExp(FILE_PEM_PRIVATE_KEY_RE.source, 'g');
  const parts = [];
  let cursor = 0;
  let matchedAny = false;
  let m;

  while ((m = pemRe.exec(text)) !== null) {
    const block = m[0];
    const res = vault.sanitizeText(block);
    const hasPemMatch = res.matches.some((hit) => hit.category === 'PRIVATE_KEY');
    if (!hasPemMatch) {
      continue;
    }
    matchedAny = true;
    parts.push(text.slice(cursor, m.index));
    parts.push(res.sanitized);
    for (const hit of res.matches) {
      allMatches.push({
        ...hit,
        start: m.index + hit.start,
        end: m.index + hit.end,
      });
    }
    cursor = m.index + block.length;
  }

  if (!matchedAny) return text;
  parts.push(text.slice(cursor));
  return parts.join('');
}

export const SUPPORTED_FILE_FORMATS = Object.freeze([
  'csv',
  'tsv',
  'json',
  'yaml',
  'env',
  'log',
  'sql',
  'docx',
  'xlsx',
]);

export function detectFileFormat(name = '', explicitFormat = '') {
  if (explicitFormat) {
    const norm = String(explicitFormat).trim().toLowerCase().replace(/^\./, '');
    if (norm === 'yml') return 'yaml';
    if (norm) return norm;
  }
  const lower = String(name || '').trim().toLowerCase();
  const base = lower.split(/[\\/]/).pop() || '';
  if (base === '.env' || base.startsWith('.env.') || base.endsWith('.env')) return 'env';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx < 0) return 'txt';
  const ext = base.slice(dotIdx + 1);
  if (ext === 'yml') return 'yaml';
  if (SUPPORTED_FILE_FORMATS.includes(ext)) return ext;
  return 'txt';
}

function summarizeMatchCounts(matches) {
  const counts = {};
  for (const m of matches) {
    counts[m.category] = (counts[m.category] || 0) + 1;
  }
  return counts;
}

function splitLinesPreservingEndings(text) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') {
        lines.push({ body: text.slice(start, i), eol: '\r\n' });
        i += 1;
      } else {
        lines.push({ body: text.slice(start, i), eol: '\r' });
      }
      start = i + 1;
    } else if (ch === '\n') {
      lines.push({ body: text.slice(start, i), eol: '\n' });
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push({ body: text.slice(start), eol: '' });
  }
  return lines;
}

// --- RFC-4180 Quote- & Delimiter-Preserving CSV / TSV ---

function parseDelimitedPreserving(text, delimiter) {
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
        if (segStart < i) value += text.slice(segStart, i);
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

function serializeDelimitedCell(value, originallyQuoted, delimiter) {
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

function sanitizeDelimitedText(text, delimiter, vault) {
  const rows = parseDelimitedPreserving(text, delimiter);
  const headers = rows.length > 0 ? rows[0].map((c) => c.value.trim()) : [];
  const allMatches = [];
  const outParts = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      let val = cell.value;
      if (r > 0 && val.length > 0) {
        const columnHint = headers[c] || undefined;
        const res = vault.sanitizeText(val, columnHint ? { columnHint } : {});
        val = res.sanitized;
        if (res.matches.length > 0) allMatches.push(...res.matches);
      } else if (r === 0 && val.length > 0) {
        // Still sanitize headers if they happen to contain direct secrets (without forcing UBN cue)
        const res = vault.sanitizeText(val);
        val = res.sanitized;
        if (res.matches.length > 0) allMatches.push(...res.matches);
      }
      outParts.push(serializeDelimitedCell(val, cell.quoted, delimiter));
      outParts.push(cell.sepAfter);
    }
  }

  return {
    sanitizedText: outParts.join(''),
    matches: allMatches,
    rowCount: rows.length,
  };
}

function rehydrateDelimitedText(text, delimiter, vault) {
  const rows = parseDelimitedPreserving(text, delimiter);
  let replacedCount = 0;
  const outParts = [];

  for (const row of rows) {
    for (const cell of row) {
      const res = vault.rehydrateText(cell.value);
      replacedCount += res.replacedCount;
      outParts.push(serializeDelimitedCell(res.restored, cell.quoted, delimiter));
      outParts.push(cell.sepAfter);
    }
  }

  return {
    restoredText: outParts.join(''),
    replacedCount,
  };
}

// --- JSON ---

function sanitizeJsonText(text, vault) {
  const allMatches = [];
  let leafCount = 0;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_err) {
    // Graceful fallback for NDJSON / malformed JSON snippets
    const res = vault.sanitizeText(text);
    return {
      sanitizedText: res.sanitized,
      matches: res.matches,
      rowCount: splitLinesPreservingEndings(text).length,
    };
  }

  function walk(node, keyHint) {
    if (typeof node === 'string') {
      leafCount += 1;
      const res = vault.sanitizeText(node, keyHint ? { columnHint: keyHint } : {});
      if (res.matches.length > 0) allMatches.push(...res.matches);
      return res.sanitized;
    }
    if (typeof node === 'number') {
      leafCount += 1;
      if (keyHint) {
        const asStr = String(node);
        const res = vault.sanitizeText(asStr, { columnHint: keyHint });
        if (res.matches.length > 0) {
          allMatches.push(...res.matches);
          return res.sanitized;
        }
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item, keyHint));
    }
    if (node && typeof node === 'object') {
      const out = Object.create(null);
      for (const [k, v] of Object.entries(node)) {
        const keyRes = vault.sanitizeText(k);
        if (keyRes.matches.length > 0) allMatches.push(...keyRes.matches);
        out[keyRes.sanitized] = walk(v, k);
      }
      return out;
    }
    return node;
  }

  const sanitizedObj = walk(parsed, undefined);
  return {
    sanitizedText: JSON.stringify(sanitizedObj, null, 2),
    matches: allMatches,
    rowCount: leafCount,
  };
}

function rehydrateJsonText(text, vault) {
  let replacedCount = 0;
  try {
    const parsed = JSON.parse(text);
    function walk(node) {
      if (typeof node === 'string') {
        const res = vault.rehydrateText(node);
        replacedCount += res.replacedCount;
        return res.restored;
      }
      if (Array.isArray(node)) return node.map(walk);
      if (node && typeof node === 'object') {
        const out = Object.create(null);
        for (const [k, v] of Object.entries(node)) {
          const keyRes = vault.rehydrateText(k);
          replacedCount += keyRes.replacedCount;
          out[keyRes.restored] = walk(v);
        }
        return out;
      }
      return node;
    }
    const restoredObj = walk(parsed);
    return {
      restoredText: JSON.stringify(restoredObj, null, 2),
      replacedCount,
    };
  } catch (_err) {
    const res = vault.rehydrateText(text);
    return { restoredText: res.restored, replacedCount: res.replacedCount };
  }
}

// --- YAML ---

function sanitizeYamlText(text, vault) {
  const originalRowCount = splitLinesPreservingEndings(text).length;
  const allMatches = [];
  const preSanitized = sanitizeMultilinePemBlocks(text, vault, allMatches);
  const lines = splitLinesPreservingEndings(preSanitized);
  const outParts = [];
  const kvRe = /^(\s*(?:-\s+)?)([^#:\r\n][^:\r\n]*?)(\s*:\s*)(.*)$/;

  for (const line of lines) {
    const m = kvRe.exec(line.body);
    if (m && m[4].length > 0) {
      const key = m[2].trim().replace(/^['"]|['"]$/g, '');
      const res = vault.sanitizeText(m[4], { columnHint: key });
      if (res.matches.length > 0) allMatches.push(...res.matches);
      outParts.push(m[1] + m[2] + m[3] + res.sanitized + line.eol);
    } else {
      const res = vault.sanitizeText(line.body);
      if (res.matches.length > 0) allMatches.push(...res.matches);
      outParts.push(res.sanitized + line.eol);
    }
  }

  return {
    sanitizedText: outParts.join(''),
    matches: allMatches,
    rowCount: originalRowCount,
  };
}

// --- .env ---

function sanitizeEnvText(text, vault) {
  const originalRowCount = splitLinesPreservingEndings(text).length;
  const allMatches = [];
  const preSanitized = sanitizeMultilinePemBlocks(text, vault, allMatches);
  const lines = splitLinesPreservingEndings(preSanitized);
  const outParts = [];
  const assignRe = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)(\s*=\s*)(.*)$/;

  for (const line of lines) {
    const m = assignRe.exec(line.body);
    if (m) {
      const key = m[2];
      const res = vault.sanitizeText(m[4], { columnHint: key });
      if (res.matches.length > 0) allMatches.push(...res.matches);
      outParts.push(m[1] + m[2] + m[3] + res.sanitized + line.eol);
    } else {
      const res = vault.sanitizeText(line.body);
      if (res.matches.length > 0) allMatches.push(...res.matches);
      outParts.push(res.sanitized + line.eol);
    }
  }

  return {
    sanitizedText: outParts.join(''),
    matches: allMatches,
    rowCount: originalRowCount,
  };
}

// --- .log & plain text ---

function sanitizeLineByLineText(text, vault) {
  const originalRowCount = splitLinesPreservingEndings(text).length;
  const allMatches = [];
  const preSanitized = sanitizeMultilinePemBlocks(text, vault, allMatches);
  const lines = splitLinesPreservingEndings(preSanitized);
  const outParts = [];

  for (const line of lines) {
    const res = vault.sanitizeText(line.body);
    if (res.matches.length > 0) allMatches.push(...res.matches);
    outParts.push(res.sanitized + line.eol);
  }

  return {
    sanitizedText: outParts.join(''),
    matches: allMatches,
    rowCount: originalRowCount,
  };
}

// --- .sql (column-aware INSERT ... VALUES + general SQL text) ---

function splitSqlTopLevel(segment, sepChar) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (inSingle) {
      if (ch === "'" && segment[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"' && segment[i + 1] === '"') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === sepChar && depth === 0) {
      parts.push(segment.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(segment.slice(start));
  return parts;
}

function splitSqlStatements(text) {
  const statements = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  const len = text.length;

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && text[i + 1] === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'" && text[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"' && text[i + 1] === '"') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inBacktick) {
      if (ch === '`' && text[i + 1] === '`') {
        i += 1;
      } else if (ch === '`') {
        inBacktick = false;
      }
      continue;
    }

    if (ch === '-' && text[i + 1] === '-') {
      inLineComment = true;
      i += 1;
    } else if (ch === '/' && text[i + 1] === '*') {
      inBlockComment = true;
      i += 1;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === '`') {
      inBacktick = true;
    } else if (ch === ';') {
      statements.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }

  if (start < len) {
    statements.push(text.slice(start));
  }
  return statements;
}

function skipSqlLeadingTrivia(stmt) {
  let i = 0;
  const len = stmt.length;
  while (i < len) {
    const ch = stmt[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
    } else if (ch === '-' && stmt[i + 1] === '-') {
      i += 2;
      while (i < len && stmt[i] !== '\n') i += 1;
    } else if (ch === '/' && stmt[i + 1] === '*') {
      i += 2;
      while (i < len && !(stmt[i] === '*' && stmt[i + 1] === '/')) i += 1;
      if (i < len) i += 2;
    } else {
      break;
    }
  }
  return i;
}

function sanitizeSqlValuesBlock(valuesBlock, columns, vault, allMatches) {
  const out = [];
  let i = 0;
  const len = valuesBlock.length;

  while (i < len) {
    const gapStart = i;
    while (i < len) {
      const ch = valuesBlock[i];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === ',') {
        i += 1;
      } else if (ch === '-' && valuesBlock[i + 1] === '-') {
        i += 2;
        while (i < len && valuesBlock[i] !== '\n') i += 1;
      } else if (ch === '/' && valuesBlock[i + 1] === '*') {
        i += 2;
        while (i < len && !(valuesBlock[i] === '*' && valuesBlock[i + 1] === '/')) i += 1;
        if (i < len) i += 2;
      } else {
        break;
      }
    }
    if (i > gapStart) {
      const gap = valuesBlock.slice(gapStart, i);
      if (gap.includes('--') || gap.includes('/*')) {
        const res = vault.sanitizeText(gap);
        if (res.matches.length > 0) allMatches.push(...res.matches);
        out.push(res.sanitized);
      } else {
        out.push(gap);
      }
    }
    if (i >= len) break;

    if (valuesBlock[i] !== '(') {
      const tail = valuesBlock.slice(i);
      const res = vault.sanitizeText(tail);
      if (res.matches.length > 0) allMatches.push(...res.matches);
      out.push(res.sanitized);
      break;
    }

    // Find matching closing ')' respecting SQL string literals and nested parens
    const tupleStart = i + 1;
    let depth = 1;
    let inSingle = false;
    let inDouble = false;
    i += 1;
    while (i < len && depth > 0) {
      const c = valuesBlock[i];
      if (inSingle) {
        if (c === "'" && valuesBlock[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (c === "'") inSingle = false;
      } else if (inDouble) {
        if (c === '"' && valuesBlock[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (c === '"') inDouble = false;
      } else {
        if (c === "'") inSingle = true;
        else if (c === '"') inDouble = true;
        else if (c === '(') depth += 1;
        else if (c === ')') depth -= 1;
      }
      if (depth > 0) i += 1;
    }
    const tupleInner = valuesBlock.slice(tupleStart, i);
    const exprs = splitSqlTopLevel(tupleInner, ',');
    const sanExprs = exprs.map((expr, idx) => {
      const colHint =
        idx < columns.length
          ? columns[idx]
          : columns.length > 0
            ? columns[columns.length - 1]
            : undefined;
      const res = vault.sanitizeText(expr, colHint ? { columnHint: colHint } : {});
      if (res.matches.length > 0) allMatches.push(...res.matches);
      return res.sanitized;
    });
    out.push('(' + sanExprs.join(',') + (i < len ? ')' : ''));
    if (i < len) i += 1;
  }

  return out.join('');
}

function sanitizeSqlText(text, vault) {
  const originalRowCount = splitLinesPreservingEndings(text).length;
  const allMatches = [];
  const preSanitized = sanitizeMultilinePemBlocks(text, vault, allMatches);
  const statements = splitSqlStatements(preSanitized);
  const insertHeaderRe =
    /^(INSERT\s+(?:OR\s+\w+\s+|IGNORE\s+)?INTO\s+(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\w.])+\s*\(([^)]+)\)\s*VALUES\s*)/i;
  const parts = [];

  for (const stmt of statements) {
    const bodyStart = skipSqlLeadingTrivia(stmt);
    const body = stmt.slice(bodyStart);
    const m = insertHeaderRe.exec(body);
    if (!m) {
      const res = vault.sanitizeText(stmt);
      if (res.matches.length > 0) allMatches.push(...res.matches);
      parts.push(res.sanitized);
      continue;
    }
    if (bodyStart > 0) {
      const leading = vault.sanitizeText(stmt.slice(0, bodyStart));
      if (leading.matches.length > 0) allMatches.push(...leading.matches);
      parts.push(leading.sanitized);
    }
    const prefix = m[1];
    const columns = splitSqlTopLevel(m[2], ',').map((col) =>
      col.trim().replace(/^["'`\[]+|["'`\]]+$/g, ''),
    );
    const valuesTail = body.slice(m[0].length);
    const sanitizedValues = sanitizeSqlValuesBlock(valuesTail, columns, vault, allMatches);
    parts.push(prefix + sanitizedValues);
  }

  return {
    sanitizedText: parts.join(''),
    matches: allMatches,
    rowCount: originalRowCount,
  };
}

// --- Unified Public File API ---

function extractInputBytes(input) {
  if (input.bytes instanceof Uint8Array) return input.bytes;
  if (input.bytes instanceof ArrayBuffer) return new Uint8Array(input.bytes);
  if (typeof input.bytesBase64 === 'string') return base64ToBytes(input.bytesBase64);
  throw new Error('Binary format requires bytes (Uint8Array/ArrayBuffer) or bytesBase64');
}

export async function sanitizeFile(input, vault) {
  if (!input || typeof input !== 'object') {
    throw new Error('sanitizeFile requires an input object');
  }
  if (!vault || typeof vault.sanitizeText !== 'function') {
    throw new Error('sanitizeFile requires a valid AirgapPaste vault');
  }

  const format = detectFileFormat(input.name, input.format);

  if (format === 'docx' || format === 'xlsx') {
    const rawBytes = extractInputBytes(input);
    const result =
      format === 'docx'
        ? sanitizeDocxBytes(rawBytes, vault)
        : sanitizeXlsxBytes(rawBytes, vault);
    const counts = summarizeMatchCounts(result.matches);
    const auditReceipt = vault.getAuditReceipt(rawBytes, result.bytes, counts);
    return {
      sanitizedText: result.previewText,
      sanitizedBytes: result.bytes,
      sanitizedBytesBase64: bytesToBase64(result.bytes),
      format,
      matches: result.matches,
      counts,
      rowCount: result.rowCount,
      auditReceipt,
    };
  }

  const rawText = typeof input.text === 'string' ? input.text : '';
  let res;
  if (format === 'csv') {
    res = sanitizeDelimitedText(rawText, ',', vault);
  } else if (format === 'tsv') {
    res = sanitizeDelimitedText(rawText, '\t', vault);
  } else if (format === 'json') {
    res = sanitizeJsonText(rawText, vault);
  } else if (format === 'yaml') {
    res = sanitizeYamlText(rawText, vault);
  } else if (format === 'env') {
    res = sanitizeEnvText(rawText, vault);
  } else if (format === 'sql') {
    res = sanitizeSqlText(rawText, vault);
  } else {
    res = sanitizeLineByLineText(rawText, vault);
  }

  const counts = summarizeMatchCounts(res.matches);
  const sanitizedBytes = FILE_UTF8_ENCODER.encode(res.sanitizedText);
  const auditReceipt = vault.getAuditReceipt(rawText, res.sanitizedText, counts);

  return {
    sanitizedText: res.sanitizedText,
    sanitizedBytes,
    sanitizedBytesBase64: bytesToBase64(sanitizedBytes),
    format,
    matches: res.matches,
    counts,
    rowCount: res.rowCount,
    auditReceipt,
  };
}

export async function rehydrateFile(input, vault) {
  if (!input || typeof input !== 'object') {
    throw new Error('rehydrateFile requires an input object');
  }
  if (!vault || typeof vault.rehydrateText !== 'function') {
    throw new Error('rehydrateFile requires a valid AirgapPaste vault');
  }

  const format = detectFileFormat(input.name, input.format);

  if (format === 'docx' || format === 'xlsx') {
    const rawBytes = extractInputBytes(input);
    const result =
      format === 'docx'
        ? rehydrateDocxBytes(rawBytes, vault)
        : rehydrateXlsxBytes(rawBytes, vault);
    return {
      restoredText: result.previewText,
      restoredBytes: result.bytes,
      restoredBytesBase64: bytesToBase64(result.bytes),
      replacedCount: result.replacedCount,
    };
  }

  const text = typeof input.text === 'string' ? input.text : '';
  let res;
  if (format === 'csv') {
    res = rehydrateDelimitedText(text, ',', vault);
  } else if (format === 'tsv') {
    res = rehydrateDelimitedText(text, '\t', vault);
  } else if (format === 'json') {
    res = rehydrateJsonText(text, vault);
  } else {
    const r = vault.rehydrateText(text);
    res = { restoredText: r.restored, replacedCount: r.replacedCount };
  }

  const restoredBytes = FILE_UTF8_ENCODER.encode(res.restoredText);
  return {
    restoredText: res.restoredText,
    restoredBytes,
    restoredBytesBase64: bytesToBase64(restoredBytes),
    replacedCount: res.replacedCount,
  };
}
