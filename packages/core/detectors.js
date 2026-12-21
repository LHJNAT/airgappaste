/**
 * AirgapPaste Core Detectors
 * Pure ES module with zero external dependencies.
 * Runs identically in Node 20+/26+ and modern browser/extension contexts.
 */

export function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isValidLuhn(digitsOnly) {
  if (!/^\d{13,19}$/.test(digitsOnly)) return false;
  if (/^(\d)\1+$/.test(digitsOnly)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let d = digitsOnly.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

const PAYMENT_CARD_IIN_RE =
  /^(?:4\d{12}(?:\d{3}|\d{6})?|5[1-5]\d{14}|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12}|3[47]\d{13}|3(?:0[0-5]|[689]\d)\d{11}|6(?:011|5\d{2}|4[4-9]\d)\d{12}|(?:2131|1800|35\d{3})\d{11}|62\d{14,17}|50\d{11,17}|5[6-9]\d{11,17}|6[0-9]\d{11,17})$/;

const IBAN_LENGTHS = Object.freeze({
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22,
  BH: 22, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22,
  DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FO: 18, FR: 27,
  GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28,
  IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20,
  LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25, MC: 27,
  MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24,
  SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25, SV: 28,
  TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20,
});

export function isValidIban(raw) {
  const clean = String(raw).replace(/\s+/g, '').toUpperCase();
  if (clean.length < 15 || clean.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(clean)) return false;
  const country = clean.slice(0, 2);
  const expectedLen = IBAN_LENGTHS[country];
  if (!expectedLen || clean.length !== expectedLen) return false;
  const checkDigits = Number(clean.slice(2, 4));
  if (checkDigits < 2 || checkDigits > 98) return false;

  const rearranged = clean.slice(4) + clean.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const val = code - 55; // A=10 .. Z=35
      remainder = (remainder * 10 + Math.floor(val / 10)) % 97;
      remainder = (remainder * 10 + (val % 10)) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

const TW_ID_LETTER_MAP = Object.freeze({
  A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 34,
  J: 18, K: 19, L: 20, M: 21, N: 22, O: 35, P: 23, Q: 24, R: 25,
  S: 26, T: 27, U: 28, V: 29, W: 32, X: 30, Y: 31, Z: 33,
});
const TW_ID_WEIGHTS = [1, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1];

export function isValidTaiwanId(raw) {
  const s = String(raw).toUpperCase();
  if (!/^[A-Z][1289]\d{8}$/.test(s)) return false;
  const mapped = TW_ID_LETTER_MAP[s[0]];
  if (mapped === undefined) return false;
  const digits = [Math.floor(mapped / 10), mapped % 10];
  for (let i = 1; i < 10; i++) {
    digits.push(s.charCodeAt(i) - 48);
  }
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    sum += digits[i] * TW_ID_WEIGHTS[i];
  }
  return sum % 10 === 0;
}

const TW_UBN_WEIGHTS = [1, 2, 1, 2, 1, 2, 4, 1];

/**
 * Validates Taiwan Unified Business Number (統一編號) under the 2023 MOF rule:
 * - Weighted digit sum with [1, 2, 1, 2, 1, 2, 4, 1], summing tens+ones of each product.
 * - Valid if total % 5 === 0 OR (7th digit === '7' && (total + 1) % 5 === 0).
 */
export function isValidTaiwanUbn(raw) {
  const s = String(raw);
  if (!/^\d{8}$/.test(s)) return false;
  if (s === '00000000') return false;
  let total = 0;
  for (let i = 0; i < 8; i++) {
    const p = (s.charCodeAt(i) - 48) * TW_UBN_WEIGHTS[i];
    total += Math.floor(p / 10) + (p % 10);
  }
  return total % 5 === 0 || (s[6] === '7' && (total + 1) % 5 === 0);
}

const UBN_COLUMN_HINT_RE =
  /(?:統一編號|統編|營利事業統一編號|公司統編|(?:\b|_)ubn(?:\b|_)|(?:\b|_)tax[\s_-]?(?:id|ubn|no|number)(?:\b|_)|(?:\b|_)vat(?:[\s_-]?(?:id|no|number))?(?:\b|_)|(?:\b|_)gui[\s_-]?(?:no|number)(?:\b|_))/i;

const SENSITIVE_COLUMN_HINT_RE =
  /(?:統一編號|統編|身分證|身份證|ubn|tax[\s_-]?(?:id|ubn|no|number)|vat|tw[\s_-]?id|national[\s_-]?id|ssn|social[\s_-]?security|phone|mobile|tel|cell|card|credit[\s_-]?card|pan|iban|email|e-mail|secret|token|api[\s_-]?key|password|passwd|db[\s_-]?uri)/i;

const UBN_INLINE_PREFIX_RE =
  /(?:營利事業統一編號|公司統編|統一編號|統編|(?:^|[\s,;({["'|=])(?:tw_?)?ubn|(?:^|[\s,;({["'|=])tax[\s_-]?(?:id|ubn|no|number)|(?:^|[\s,;({["'|=])vat(?:[\s_-]?(?:id|no|number))?|(?:^|[\s,;({["'|=])gui[\s_-]?(?:no|number))[為是\s:=：#"'(\[，,]*$/i;

const VERSION_PREFIX_RE = /(?:version|ver\.?|release|rev\.?|build|tag)\s+$/i;

export function isUbnColumnHint(columnHint) {
  if (!columnHint) return false;
  return UBN_COLUMN_HINT_RE.test(String(columnHint).trim());
}

export function isSensitiveColumnHint(columnHint) {
  if (!columnHint) return false;
  return SENSITIVE_COLUMN_HINT_RE.test(String(columnHint).trim());
}

function hasUbnContext(text, startIndex, options) {
  if (options && (options.forceContext || isUbnColumnHint(options.columnHint))) {
    return true;
  }
  const windowStart = Math.max(0, startIndex - 32);
  const before = text.slice(windowStart, startIndex);
  return UBN_INLINE_PREFIX_RE.test(before);
}

function isValidPhoneMatch(raw) {
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    return digits.length >= 8 && digits.length <= 15;
  }
  return digits.length >= 9 && digits.length <= 12;
}

export const DETECTOR_CATALOG = Object.freeze([
  {
    id: 'PRIVATE_KEY',
    tokenPrefix: 'SECRET',
    priority: 100,
    apacOnly: false,
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    id: 'DB_URI',
    tokenPrefix: 'DB_URI',
    priority: 95,
    apacOnly: false,
    regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql):\/\/[^:\s'"`<>()\[\]@]+:[^\s'"`<>()\[\]@]+@[^\s'"`<>()\[\]]+/g,
    trimTrailing: (m) => m.replace(/[.,;]+$/, ''),
  },
  {
    id: 'JWT',
    tokenPrefix: 'SECRET',
    priority: 90,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
  },
  {
    id: 'AWS_KEY',
    tokenPrefix: 'SECRET',
    priority: 86,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9])(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}(?![A-Za-z0-9])/g,
  },
  {
    id: 'GITHUB_TOKEN',
    tokenPrefix: 'SECRET',
    priority: 86,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g,
  },
  {
    id: 'ANTHROPIC_KEY',
    tokenPrefix: 'SECRET',
    priority: 86,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  },
  {
    id: 'OPENAI_KEY',
    tokenPrefix: 'SECRET',
    priority: 85,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_-])sk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  },
  {
    id: 'STRIPE_KEY',
    tokenPrefix: 'SECRET',
    priority: 85,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_])[rs]k_(?:live|test)_[A-Za-z0-9]{16,}(?![A-Za-z0-9_])/g,
  },
  {
    id: 'GOOGLE_KEY',
    tokenPrefix: 'SECRET',
    priority: 85,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{30,}(?![A-Za-z0-9_-])/g,
  },
  {
    id: 'SLACK_TOKEN',
    tokenPrefix: 'SECRET',
    priority: 85,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9_-])xox[baprs]-[0-9A-Za-z-]{20,}(?![A-Za-z0-9_-])/g,
  },
  {
    id: 'EMAIL',
    tokenPrefix: 'EMAIL',
    priority: 80,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9])?@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}(?![A-Za-z0-9_%+-]|\.[A-Za-z0-9])/g,
  },
  {
    id: 'IBAN',
    tokenPrefix: 'IBAN',
    priority: 75,
    apacOnly: false,
    regex: /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?(?![A-Za-z0-9])/g,
    validate: (matchStr) => isValidIban(matchStr),
  },
  {
    id: 'CREDIT_CARD',
    tokenPrefix: 'CARD',
    priority: 72,
    apacOnly: false,
    regex: /(?<![\dA-Za-z.-])(?:\d[ -]?){13,19}(?<=\d)(?![\dA-Za-z.-])/g,
    validate: (matchStr) => {
      // Reject mixed inconsistent separators or multi-dash patterns like dates
      if (/^\d{4}-\d{2}-\d{2}/.test(matchStr)) return false;
      const digits = matchStr.replace(/[\s-]/g, '');
      return PAYMENT_CARD_IIN_RE.test(digits) && isValidLuhn(digits);
    },
  },
  {
    id: 'SSN',
    tokenPrefix: 'SSN',
    priority: 70,
    apacOnly: false,
    regex: /(?<![\dA-Za-z-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\dA-Za-z-])/g,
  },
  {
    id: 'TW_ID',
    tokenPrefix: 'TW_ID',
    priority: 68,
    apacOnly: true,
    regex: /(?<![A-Za-z0-9])[A-Z][1289]\d{8}(?![A-Za-z0-9])/g,
    validate: (matchStr) => isValidTaiwanId(matchStr),
  },
  {
    id: 'TW_UBN',
    tokenPrefix: 'TW_UBN',
    priority: 66,
    apacOnly: true,
    regex: /(?<![\dA-Za-z-])\d{8}(?![\dA-Za-z-])/g,
    validate: (matchStr, text, startIndex, options) => {
      if (!isValidTaiwanUbn(matchStr)) return false;
      return hasUbnContext(text, startIndex, options);
    },
  },
  {
    id: 'PHONE',
    tokenPrefix: 'PHONE',
    priority: 60,
    apacOnly: false,
    regex: new RegExp(
      [
        // International E.164 with '+' prefix (e.g. +1 (415) 890-4421, +886-912-345-678, +44 20 7946 0958)
        '(?<![\\dA-Za-z+])\\+[1-9]\\d{0,2}[\\s.-]?(?:\\(\\d{1,4}\\)[\\s.-]?)?\\d{2,4}[\\s.-]\\d{2,4}(?:[\\s.-]\\d{2,4})?(?![\\dA-Za-z-])',
        // US / NANP formatted numbers (e.g. (415) 890-4421, 415-890-4421)
        '(?<![\\dA-Za-z-])(?:\\([2-9]\\d{2}\\)\\s?[2-9]\\d{2}[\\s.-]\\d{4}|[2-9]\\d{2}-[2-9]\\d{2}-\\d{4})(?![\\dA-Za-z-])',
        // Taiwan mobile (0912-345-678, 0912 345 678, 0912345678)
        '(?<![\\dA-Za-z-])09\\d{2}(?:[\\s-]?\\d{3}){2}(?![\\dA-Za-z-])',
        // Taiwan landline ((02) 2345-6789, 02-2345-6789, 03-512-3456)
        '(?<![\\dA-Za-z-])(?:\\(0[2-8]\\)\\s?\\d{3,4}-\\d{4}|0[2-8]-\\d{3,4}-\\d{4})(?![\\dA-Za-z-])',
        // Japan mobile (070/080/090-XXXX-XXXX)
        '(?<![\\dA-Za-z-])0[789]0-\\d{4}-\\d{4}(?![\\dA-Za-z-])',
      ].join('|'),
      'g',
    ),
    validate: (matchStr) => isValidPhoneMatch(matchStr),
  },
  {
    id: 'IPV4',
    tokenPrefix: 'IP',
    priority: 55,
    apacOnly: false,
    regex: /(?<![\dA-Za-z._-])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?!(?:\.\d|\d|[A-Za-z_-]))/g,
    validate: (_matchStr, text, startIndex) => {
      const before = text.slice(Math.max(0, startIndex - 16), startIndex);
      if (VERSION_PREFIX_RE.test(before)) return false;
      return true;
    },
  },
]);

function buildCustomTermDetectors(customTerms) {
  if (!Array.isArray(customTerms) || customTerms.length === 0) return [];
  const cleaned = [];
  const seen = new Set();
  for (const rawTerm of customTerms) {
    if (typeof rawTerm !== 'string') continue;
    const term = rawTerm.trim();
    if (!term || seen.has(term)) continue;
    seen.add(term);
    cleaned.push(term);
  }
  cleaned.sort((a, b) => b.length - a.length);

  return cleaned.map((term) => {
    const startBoundary = /^[A-Za-z0-9_]/.test(term) ? '(?<![A-Za-z0-9_])' : '';
    const endBoundary = /[A-Za-z0-9_]$/.test(term) ? '(?![A-Za-z0-9_])' : '';
    return {
      id: 'CUSTOM_ORG',
      tokenPrefix: 'ORG',
      priority: 50,
      regex: new RegExp(`${startBoundary}${escapeRegex(term)}${endBoundary}`, 'g'),
    };
  });
}

export function normalizeTokenPrefix(rawPrefix) {
  const cleaned = String(rawPrefix || 'CUSTOM')
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'CUSTOM';
  if (!/^[A-Z]/.test(cleaned)) return `CUSTOM_${cleaned}`;
  return cleaned;
}

function buildCustomPatternDetectors(customPatterns) {
  if (!Array.isArray(customPatterns) || customPatterns.length === 0) return [];
  const list = [];
  for (const entry of customPatterns) {
    if (!entry) continue;
    try {
      const rawSource = entry instanceof RegExp ? entry.source : entry.pattern;
      if (typeof rawSource !== 'string' || !rawSource) continue;
      const baseFlags = entry instanceof RegExp ? entry.flags : (entry.flags || '');
      const flags = baseFlags.includes('g') ? baseFlags : `${baseFlags}g`;
      const id = (entry.id || entry.name || 'CUSTOM_PATTERN').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      const rawTokenPrefix = (entry.tokenPrefix || 'CUSTOM').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      const tokenPrefix = normalizeTokenPrefix(entry.tokenPrefix);
      list.push({
        id,
        tokenPrefix,
        rawTokenPrefix,
        priority: typeof entry.priority === 'number' ? entry.priority : 45,
        regex: new RegExp(rawSource, flags),
      });
    } catch (_err) {
      // Skip malformed user-supplied custom regexes without crashing detection.
    }
  }
  return list;
}

/**
 * Resolves overlapping candidate spans deterministically:
 * higher priority wins, then longer span, then earlier start offset.
 */
export function resolveOverlaps(candidates) {
  if (candidates.length <= 1) return candidates.slice();
  const ranked = candidates.slice().sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const lenDiff = (b.end - b.start) - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const accepted = [];
  for (const cand of ranked) {
    let overlaps = false;
    for (let i = 0; i < accepted.length; i++) {
      const acc = accepted[i];
      if (cand.start < acc.end && cand.end > acc.start) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) {
      accepted.push(cand);
    }
  }
  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

/**
 * Runs all enabled detectors against `text` and returns non-overlapping sorted matches.
 */
export function detectSecrets(text, config = {}, callOptions = {}) {
  if (typeof text !== 'string' || text.length === 0) return [];

  const enableApac = config.enableApac !== false;
  const disabledSet = new Set(
    Array.isArray(config.disabledCategories)
      ? config.disabledCategories.map((c) => String(c).toUpperCase())
      : [],
  );

  const candidates = [];

  for (const det of DETECTOR_CATALOG) {
    if (det.apacOnly && !enableApac) continue;
    if (disabledSet.has(det.id) || disabledSet.has(det.tokenPrefix)) continue;

    const re = new RegExp(det.regex.source, det.regex.flags);
    let m;
    while ((m = re.exec(text)) !== null) {
      let value = m[0];
      if (value.length === 0) {
        re.lastIndex += 1;
        continue;
      }
      if (det.trimTrailing) {
        value = det.trimTrailing(value);
        if (value.length === 0) continue;
      }
      const start = m.index;
      const end = start + value.length;
      if (det.validate && !det.validate(value, text, start, callOptions)) {
        continue;
      }
      candidates.push({
        start,
        end,
        value,
        category: det.id,
        tokenPrefix: det.tokenPrefix,
        priority: det.priority,
      });
    }
  }

  if (!disabledSet.has('CUSTOM_ORG') && !disabledSet.has('ORG')) {
    const customOrgDetectors = config._compiledCustomTerms || buildCustomTermDetectors(config.customTerms);
    for (const det of customOrgDetectors) {
      const re = new RegExp(det.regex.source, det.regex.flags);
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex += 1;
          continue;
        }
        candidates.push({
          start: m.index,
          end: m.index + m[0].length,
          value: m[0],
          category: det.id,
          tokenPrefix: det.tokenPrefix,
          priority: det.priority,
        });
      }
    }
  }

  const customPatDetectors = config._compiledCustomPatterns || buildCustomPatternDetectors(config.customPatterns);
  for (const det of customPatDetectors) {
    if (
      disabledSet.has(det.id) ||
      disabledSet.has(det.tokenPrefix) ||
      (det.rawTokenPrefix && disabledSet.has(det.rawTokenPrefix))
    ) {
      continue;
    }
    const re = new RegExp(det.regex.source, det.regex.flags);
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      candidates.push({
        start: m.index,
        end: m.index + m[0].length,
        value: m[0],
        category: det.id,
        tokenPrefix: det.tokenPrefix,
        priority: det.priority,
      });
    }
  }

  return resolveOverlaps(candidates);
}

export function compileCustomConfig(config = {}) {
  return {
    enableApac: config.enableApac !== false,
    disabledCategories: Array.isArray(config.disabledCategories) ? config.disabledCategories.slice() : [],
    customTerms: Array.isArray(config.customTerms) ? config.customTerms.slice() : [],
    customPatterns: Array.isArray(config.customPatterns) ? config.customPatterns.slice() : [],
    _compiledCustomTerms: buildCustomTermDetectors(config.customTerms),
    _compiledCustomPatterns: buildCustomPatternDetectors(config.customPatterns),
  };
}
