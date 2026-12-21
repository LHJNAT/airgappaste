/**
 * AirgapPaste Reproducible Zero-Dependency Bundler (Node 20+ / Node 26 ESM)
 *
 * Produces standalone classic non-module IIFE bundles (zero top-level ESM
 * import/export syntax, zero external runtime dependencies, zero CDNs) for:
 *   - dist/edge/     + dist/airgappaste-edge.zip     (Microsoft Edge / Chromium MV3)
 *   - dist/firefox/  + dist/airgappaste-firefox.zip  (Firefox 140+ MV3 / AMO)
 *   - dist/web/                                      (Offline Companion Web Workbench)
 *
 * Reproducibility guarantees (for Firefox AMO source verification):
 *   - Lexicographically sorted ZIP entries with POSIX forward-slash paths
 *   - Fixed DOS timestamp inside ZIP headers so repeated builds yield identical SHA-256 hashes
 *   - LF-normalized UTF-8 JS bundles verified free of top-level ESM syntax
 *
 * Optional build-time Polar.sh configuration (for release builds):
 *   POLAR_ORG_ID                 Replaces default organization slug ('airgappaste') across all targets
 *   POLAR_ORGANIZATION_ID        Alias for POLAR_ORG_ID (used if POLAR_ORG_ID is unset)
 *   POLAR_CHECKOUT_LIFETIME_URL  Checkout URL for $19 Early-Bird Lifetime (default: https://buy.polar.sh/airgappaste-lifetime; falls back to POLAR_CHECKOUT_URL)
 *   POLAR_CHECKOUT_MONTHLY_URL   Checkout URL for $9/mo Monthly (default: https://buy.polar.sh/airgappaste-monthly; falls back to POLAR_CHECKOUT_URL)
 *   POLAR_CHECKOUT_URL           Optional shared fallback checkout URL if lifetime/monthly URLs are unset
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT_DIR, 'packages');
const CORE_DIR = path.join(PACKAGES_DIR, 'core');
const EXT_DIR = path.join(PACKAGES_DIR, 'extension');
const WEB_DIR = path.join(PACKAGES_DIR, 'web');
const ICONS_SRC_DIR = path.join(ROOT_DIR, 'store_assets', 'icons');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const CORE_FILES_IN_ORDER = [
  'detectors.js',
  'zip_ooxml.js',
  'file_sanitizer.js',
  'vault.js',
  'license.js',
];

const EXTENSION_ICON_FILES = [
  'icon16.png',
  'icon32.png',
  'icon48.png',
  'icon128.png',
];

const ESM_LEAK_RE = /^\s*(?:import\s+[\w*{]|export\s+(?:default|const|let|var|function|class|\{))/m;

// Fixed deterministic DOS timestamp: 2026-12-21 00:00:00 UTC
const DETERMINISTIC_DOS_TIME = 0x0000;
const DETERMINISTIC_DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 21;

// IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeLf(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function readUtf8(filePath) {
  return normalizeLf(fs.readFileSync(filePath, 'utf8'));
}

function writeUtf8(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, normalizeLf(content), 'utf8');
}

function copyFileDeterministic(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const ext = path.extname(srcPath).toLowerCase();
  if (ext === '.js' || ext === '.html' || ext === '.css' || ext === '.json') {
    writeUtf8(destPath, readUtf8(srcPath));
  } else {
    fs.copyFileSync(srcPath, destPath);
  }
}

const DEFAULT_POLAR_ORG_ID = 'airgappaste';
const DEFAULT_POLAR_CHECKOUT_LIFETIME_URL = 'https://buy.polar.sh/airgappaste-lifetime';
const DEFAULT_POLAR_CHECKOUT_MONTHLY_URL = 'https://buy.polar.sh/airgappaste-monthly';

function validatePolarCheckoutUrl(urlStr, envName) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch (_err) {
    throw new Error(`Invalid ${envName}: ${urlStr}`);
  }
  if (
    parsed.protocol !== 'https:' ||
    (parsed.hostname !== 'buy.polar.sh' && parsed.hostname !== 'polar.sh')
  ) {
    throw new Error(
      `${envName} must use https://buy.polar.sh or https://polar.sh (got ${urlStr})`,
    );
  }
  return urlStr;
}

function getPolarBuildOverrides() {
  const orgId = (process.env.POLAR_ORG_ID || process.env.POLAR_ORGANIZATION_ID || '').trim();
  const sharedCheckoutUrl = (process.env.POLAR_CHECKOUT_URL || '').trim();
  const rawLifetimeUrl = (process.env.POLAR_CHECKOUT_LIFETIME_URL || '').trim();
  const rawMonthlyUrl = (process.env.POLAR_CHECKOUT_MONTHLY_URL || '').trim();

  if (sharedCheckoutUrl) {
    validatePolarCheckoutUrl(sharedCheckoutUrl, 'POLAR_CHECKOUT_URL');
  }
  if (rawLifetimeUrl) {
    validatePolarCheckoutUrl(rawLifetimeUrl, 'POLAR_CHECKOUT_LIFETIME_URL');
  }
  if (rawMonthlyUrl) {
    validatePolarCheckoutUrl(rawMonthlyUrl, 'POLAR_CHECKOUT_MONTHLY_URL');
  }

  const checkoutLifetimeUrl =
    rawLifetimeUrl || sharedCheckoutUrl || DEFAULT_POLAR_CHECKOUT_LIFETIME_URL;
  const checkoutMonthlyUrl =
    rawMonthlyUrl || sharedCheckoutUrl || DEFAULT_POLAR_CHECKOUT_MONTHLY_URL;

  return {
    orgId,
    effectiveOrgId: orgId || DEFAULT_POLAR_ORG_ID,
    checkoutLifetimeUrl,
    checkoutMonthlyUrl,
  };
}

function buildPolarConfigBlock(overrides) {
  return [
    '  const AIRGAP_POLAR_CONFIG = Object.freeze({',
    `    organizationId: ${JSON.stringify(overrides.effectiveOrgId)},`,
    `    checkoutLifetimeUrl: ${JSON.stringify(overrides.checkoutLifetimeUrl)},`,
    `    checkoutMonthlyUrl: ${JSON.stringify(overrides.checkoutMonthlyUrl)},`,
    '  });',
  ].join('\n');
}

function applyPolarOverrides(text, overrides, label = '') {
  let out = text;

  if (overrides.orgId) {
    const jsOrg = JSON.stringify(overrides.orgId);
    const htmlOrg = overrides.orgId
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    out = out
      .replace(
        /const BG_DEFAULT_POLAR_ORG_ID = 'airgappaste';/g,
        `const BG_DEFAULT_POLAR_ORG_ID = ${jsOrg};`,
      )
      .replace(
        /const DEFAULT_POLAR_ORG = 'airgappaste';/g,
        `const DEFAULT_POLAR_ORG = ${jsOrg};`,
      )
      .replace(
        /orgInput \? orgInput\.value\.trim\(\) : 'airgappaste'/g,
        `orgInput ? (orgInput.value.trim() || ${jsOrg}) : ${jsOrg}`,
      )
      .replace(
        /([:=|?]\s*)(['"])airgappaste\2/g,
        `$1${jsOrg}`,
      )
      .replace(/value="airgappaste"/g, `value="${htmlOrg}"`);
  }

  out = out
    .replace(/https:\/\/buy\.polar\.sh\/airgappaste-lifetime/g, overrides.checkoutLifetimeUrl)
    .replace(/https:\/\/buy\.polar\.sh\/airgappaste-monthly/g, overrides.checkoutMonthlyUrl)
    .replace(/https:\/\/buy\.polar\.sh\/airgappaste-pro/g, overrides.checkoutLifetimeUrl);

  if (overrides.orgId && overrides.orgId !== DEFAULT_POLAR_ORG_ID) {
    if (/(?:['"]airgappaste['"]|value="airgappaste")/.test(out)) {
      throw new Error(
        `Residual hardcoded 'airgappaste' Polar org fallback detected in ${label || 'output'}`,
      );
    }
  }

  return out;
}

/**
 * Strip static top-level ESM import/export syntax so modules can be concatenated
 * inside a classic browser/MV3 IIFE without a third-party bundler.
 */
function stripModuleSyntax(source, label) {
  let code = normalizeLf(source);

  // Remove static multiline and single-line `import ... from '...';` statements
  code = code.replace(
    /^import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"][^'"]+['"];?[ \t]*\n?/gm,
    '',
  );

  // Remove bare side-effect `import '...';` statements
  code = code.replace(/^import\s+['"][^'"]+['"];?[ \t]*\n?/gm, '');

  // Remove standalone re-export blocks `export { ... } from '...';` or `export { ... };`
  code = code.replace(
    /^export\s+\{[\s\S]*?\}(?:\s+from\s+['"][^'"]+['"])?;?[ \t]*\n?/gm,
    '',
  );

  // Convert `export const|let|var|function|async function|class` into local declarations
  code = code.replace(
    /^export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm,
    '',
  );

  if (ESM_LEAK_RE.test(code)) {
    throw new Error(`Residual ESM import/export syntax detected after stripping ${label}`);
  }

  return code.trim();
}

function buildIifeBundle({ banner, modules, footer = '', overrides }) {
  const parts = [
    `/* ${banner} */`,
    '(function airgapPasteBundle() {',
    "  'use strict';",
    '',
    buildPolarConfigBlock(overrides),
    '',
  ];

  for (const mod of modules) {
    const raw = readUtf8(mod.filePath);
    const stripped = stripModuleSyntax(raw, mod.label);
    const transformed = applyPolarOverrides(stripped, overrides, mod.label);
    parts.push(`  // === MODULE: ${mod.label} ===`);
    parts.push(transformed);
    parts.push('');
  }

  if (footer) {
    parts.push(applyPolarOverrides(footer.trim(), overrides, `${banner} footer`));
    parts.push('');
  }

  parts.push('})();');
  parts.push('');

  const output = parts.join('\n');
  if (ESM_LEAK_RE.test(output)) {
    throw new Error(`Bundled output "${banner}" contains forbidden top-level ESM syntax`);
  }
  return output;
}

const WEB_CORE_EXPOSURE_FOOTER = `
  // === EXPOSE FROZEN CORE API FOR OFFLINE WORKBENCH & VERIFICATION ===
  const AIRGAP_CORE_API = Object.freeze({
    AIRGAP_VERSION,
    DETECTOR_CATALOG,
    SUPPORTED_FILE_FORMATS,
    OFFLINE_GRACE_MS,
    POLAR_ACTIVATE_URL,
    POLAR_VALIDATE_URL,
    compileCustomConfig,
    detectSecrets,
    escapeRegex,
    isSensitiveColumnHint,
    isUbnColumnHint,
    isValidIban,
    isValidLuhn,
    isValidTaiwanId,
    isValidTaiwanUbn,
    normalizeTokenPrefix,
    resolveOverlaps,
    base64ToBytes,
    bytesToBase64,
    crc32,
    inflateRaw,
    parseZip,
    rehydrateDocxBytes,
    rehydrateXlsxBytes,
    sanitizeDocxBytes,
    sanitizeXlsxBytes,
    writeZip,
    xmlEscape,
    xmlUnescape,
    detectFileFormat,
    rehydrateFile,
    sanitizeFile,
    createVault,
    sha256Hex,
    activateAndValidatePolarLicense,
    validatePolarLicense,
  });
  if (typeof window !== 'undefined') {
    window.__AIRGAP_CORE__ = AIRGAP_CORE_API;
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.__AIRGAP_CORE__ = AIRGAP_CORE_API;
  }
`;

function collectFilesRecursive(dirPath, baseDir = dirPath) {
  const results = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath, baseDir));
    } else if (entry.isFile()) {
      const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
      results.push({ relPosix, fullPath });
    }
  }
  results.sort((a, b) => (a.relPosix < b.relPosix ? -1 : a.relPosix > b.relPosix ? 1 : 0));
  return results;
}

/**
 * Create a clean, deterministic ZIP archive using Node stdlib zlib only.
 * Uses forward-slash POSIX paths, sorted entries, and a fixed DOS timestamp.
 */
function createDeterministicZip(sourceDir, outZipPath) {
  const files = collectFilesRecursive(sourceDir);
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = Buffer.from(file.relPosix, 'utf8');
    const rawData = fs.readFileSync(file.fullPath);
    const checksum = crc32(rawData);

    const deflated = zlib.deflateRawSync(rawData, { level: 9 });
    const useDeflate = deflated.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawData;

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // General purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(method, 8); // Compression method
    localHeader.writeUInt16LE(DETERMINISTIC_DOS_TIME, 10);
    localHeader.writeUInt16LE(DETERMINISTIC_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localChunks.push(localHeader, nameBytes, payload);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Version made by (Unix / 2.0)
    centralHeader.writeUInt16LE(20, 6); // Version needed to extract (2.0)
    centralHeader.writeUInt16LE(0x0800, 8); // General purpose bit flag (UTF-8)
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DETERMINISTIC_DOS_TIME, 12);
    centralHeader.writeUInt16LE(DETERMINISTIC_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra field length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // External file attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralChunks.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.length;
  }

  const centralDirBuffer = Buffer.concat(centralChunks);

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(files.length, 8); // Central directory records on this disk
  eocd.writeUInt16LE(files.length, 10); // Total central directory records
  eocd.writeUInt32LE(centralDirBuffer.length, 12); // Size of central directory
  eocd.writeUInt32LE(offset, 16); // Offset of start of central directory
  eocd.writeUInt16LE(0, 20); // Comment length

  const archiveBuffer = Buffer.concat([...localChunks, centralDirBuffer, eocd]);
  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  fs.writeFileSync(outZipPath, archiveBuffer);

  return {
    entryCount: files.length,
    byteLength: archiveBuffer.length,
    sha256: crypto.createHash('sha256').update(archiveBuffer).digest('hex'),
  };
}

function buildExtensionTarget(targetName, manifestFileName, coreModules, bundles, overrides) {
  const outDir = path.join(DIST_DIR, targetName);
  fs.mkdirSync(outDir, { recursive: true });

  // Manifest
  copyFileDeterministic(
    path.join(EXT_DIR, manifestFileName),
    path.join(outDir, 'manifest.json'),
  );

  // Bundled classic MV3 scripts
  writeUtf8(path.join(outDir, 'background.js'), bundles.backgroundJs);
  writeUtf8(path.join(outDir, 'content.js'), bundles.contentJs);
  writeUtf8(path.join(outDir, 'workbench.js'), bundles.workbenchJs);

  // Popup (already classic IIFE script) + HTML + CSS
  const rawPopupJs = readUtf8(path.join(EXT_DIR, 'popup.js'));
  const popupWithConfig = rawPopupJs.replace(
    /^(\s*'use strict';\s*\n)/m,
    `$1\n${buildPolarConfigBlock(overrides)}\n`,
  );
  const popupJs = applyPolarOverrides(popupWithConfig, overrides, 'packages/extension/popup.js');
  if (ESM_LEAK_RE.test(popupJs)) {
    throw new Error('packages/extension/popup.js contains forbidden top-level ESM syntax');
  }
  writeUtf8(path.join(outDir, 'popup.js'), popupJs);

  const popupHtml = applyPolarOverrides(
    readUtf8(path.join(EXT_DIR, 'popup.html')),
    overrides,
    'packages/extension/popup.html',
  );
  writeUtf8(path.join(outDir, 'popup.html'), popupHtml);
  copyFileDeterministic(path.join(EXT_DIR, 'popup.css'), path.join(outDir, 'popup.css'));

  const workbenchHtml = applyPolarOverrides(
    readUtf8(path.join(EXT_DIR, 'workbench.html')),
    overrides,
    'packages/extension/workbench.html',
  );
  writeUtf8(path.join(outDir, 'workbench.html'), workbenchHtml);

  // Extension PNG icons
  for (const iconName of EXTENSION_ICON_FILES) {
    const srcIcon = path.join(ICONS_SRC_DIR, iconName);
    if (!fs.existsSync(srcIcon)) {
      throw new Error(`Missing required icon asset: ${srcIcon}`);
    }
    copyFileDeterministic(srcIcon, path.join(outDir, 'icons', iconName));
  }

  return outDir;
}

function buildWebTarget(coreModules, overrides) {
  const outDir = path.join(DIST_DIR, 'web');
  fs.mkdirSync(outDir, { recursive: true });

  // Bundle core + __AIRGAP_CORE__ exposure + web workbench runtime into a single classic script
  const webAppJs = buildIifeBundle({
    banner: 'AirgapPaste Offline Companion Web Workbench — Bundled Classic Script',
    modules: [
      ...coreModules,
    ],
    footer: `${WEB_CORE_EXPOSURE_FOOTER}\n\n  // === MODULE: packages/web/app.js ===\n${readUtf8(path.join(WEB_DIR, 'app.js'))}`,
    overrides,
  });
  writeUtf8(path.join(outDir, 'app.js'), webAppJs);

  const indexHtml = applyPolarOverrides(
    readUtf8(path.join(WEB_DIR, 'index.html')),
    overrides,
    'packages/web/index.html',
  );
  writeUtf8(path.join(outDir, 'index.html'), indexHtml);

  copyFileDeterministic(path.join(WEB_DIR, 'styles.css'), path.join(outDir, 'styles.css'));
  copyFileDeterministic(path.join(WEB_DIR, 'privacy.html'), path.join(outDir, 'privacy.html'));
  copyFileDeterministic(path.join(WEB_DIR, 'sw.js'), path.join(outDir, 'sw.js'));

  const icon128Src = path.join(ICONS_SRC_DIR, 'icon128.png');
  if (!fs.existsSync(icon128Src)) {
    throw new Error(`Missing required web icon asset: ${icon128Src}`);
  }
  copyFileDeterministic(icon128Src, path.join(outDir, 'icons', 'icon128.png'));

  return outDir;
}

function main() {
  const overrides = getPolarBuildOverrides();

  // Clean dist/ before building to prevent stale files
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const coreModules = CORE_FILES_IN_ORDER.map((name) => ({
    label: `packages/core/${name}`,
    filePath: path.join(CORE_DIR, name),
  }));

  const domEngineModule = {
    label: 'packages/extension/dom_engine.js',
    filePath: path.join(EXT_DIR, 'dom_engine.js'),
  };

  // Pre-build shared MV3 extension bundles once for identical Edge & Firefox outputs
  const sharedExtensionBundles = {
    backgroundJs: buildIifeBundle({
      banner: 'AirgapPaste MV3 Background Worker — Bundled Classic Script',
      modules: [
        ...coreModules,
        { label: 'packages/extension/background.js', filePath: path.join(EXT_DIR, 'background.js') },
      ],
      overrides,
    }),
    contentJs: buildIifeBundle({
      banner: 'AirgapPaste MV3 Content Script — Bundled Classic Script',
      modules: [
        ...coreModules,
        domEngineModule,
        { label: 'packages/extension/content.js', filePath: path.join(EXT_DIR, 'content.js') },
      ],
      overrides,
    }),
    workbenchJs: buildIifeBundle({
      banner: 'AirgapPaste Extension Offline File Workbench — Bundled Classic Script',
      modules: [
        ...coreModules,
        { label: 'packages/extension/workbench.js', filePath: path.join(EXT_DIR, 'workbench.js') },
      ],
      overrides,
    }),
  };

  const edgeDir = buildExtensionTarget('edge', 'manifest.edge.json', coreModules, sharedExtensionBundles, overrides);
  const firefoxDir = buildExtensionTarget('firefox', 'manifest.firefox.json', coreModules, sharedExtensionBundles, overrides);
  const webDir = buildWebTarget(coreModules, overrides);

  const edgeZipInfo = createDeterministicZip(edgeDir, path.join(DIST_DIR, 'airgappaste-edge.zip'));
  const firefoxZipInfo = createDeterministicZip(firefoxDir, path.join(DIST_DIR, 'airgappaste-firefox.zip'));

  const summary = {
    built: {
      edge: path.relative(ROOT_DIR, edgeDir).split(path.sep).join('/'),
      firefox: path.relative(ROOT_DIR, firefoxDir).split(path.sep).join('/'),
      web: path.relative(ROOT_DIR, webDir).split(path.sep).join('/'),
    },
    archives: {
      edgeZip: {
        path: 'dist/airgappaste-edge.zip',
        entries: edgeZipInfo.entryCount,
        bytes: edgeZipInfo.byteLength,
        sha256: edgeZipInfo.sha256,
      },
      firefoxZip: {
        path: 'dist/airgappaste-firefox.zip',
        entries: firefoxZipInfo.entryCount,
        bytes: firefoxZipInfo.byteLength,
        sha256: firefoxZipInfo.sha256,
      },
    },
  };

  console.log('AirgapPaste build complete:');
  console.log(JSON.stringify(summary, null, 2));
}

main();
