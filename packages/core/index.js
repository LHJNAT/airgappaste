/**
 * AirgapPaste Core Public Entrypoint
 * Re-exports all deterministic detectors, vault, ZIP/OOXML, file sanitizer, and Polar license primitives.
 */

export {
  DETECTOR_CATALOG,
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
} from './detectors.js';

export {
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
} from './zip_ooxml.js';

export {
  SUPPORTED_FILE_FORMATS,
  detectFileFormat,
  rehydrateFile,
  sanitizeFile,
} from './file_sanitizer.js';

export {
  AIRGAP_VERSION,
  createVault,
  sha256Hex,
} from './vault.js';

export {
  OFFLINE_GRACE_MS,
  POLAR_ACTIVATE_URL,
  POLAR_VALIDATE_URL,
  activateAndValidatePolarLicense,
  validatePolarLicense,
} from './license.js';
