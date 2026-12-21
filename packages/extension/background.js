/**
 * AirgapPaste MV3 Background Worker / Event Page (Edge Service Worker + Firefox Background Script)
 * - Uses RAM-only api.storage.session for active vault state persistence across 30s MV3 sleep
 * - Maintains monotonic vaultEpoch to prevent stale sync races from resurrecting cleared secrets
 * - Uses collision-safe vault merge so concurrent AI chat tabs never overwrite each other's tokens
 * - Stores non-sensitive settings & Polar license cache/activationId in api.storage.local
 * - Zero background telemetry: Polar /activate and /validate are invoked ONLY on explicit user action
 */

import {
  AIRGAP_VERSION,
  activateAndValidatePolarLicense,
  createVault,
  validatePolarLicense,
} from '../core/index.js';

const api = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;

const BG_VAULT_SESSION_KEY = 'airgap_vault_session_v1';
const BG_VAULT_META_LOCAL_KEY = 'airgap_vault_meta_v1';
const BG_SETTINGS_LOCAL_KEY = 'airgap_settings_v1';
const BG_LICENSE_LOCAL_KEY = 'airgap_license_v1';
const BG_DEFAULT_POLAR_ORG_ID = 'airgappaste';
const BG_TOKEN_FORMAT_RE = /^\[([A-Z][A-Z0-9_]*)_(\d+)\]$/;

const BG_DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  enableApac: true,
  customTerms: [],
  customPatterns: [],
  organizationId: BG_DEFAULT_POLAR_ORG_ID,
});

const BG_DEFAULT_LICENSE = Object.freeze({
  active: false,
  tier: 'free',
  status: 'free',
  key: '',
  organizationId: BG_DEFAULT_POLAR_ORG_ID,
  activationId: null,
  expiresAt: null,
  cachedUntil: null,
  checkedAt: null,
  offlineGrace: false,
});

let bgMemoryFallbackVault = null;
let bgMemoryVaultEpoch = 0;

// Allow MV3 content scripts to observe storage.session changes in Chromium/Edge when supported
if (
  api &&
  api.storage &&
  api.storage.session &&
  typeof api.storage.session.setAccessLevel === 'function'
) {
  try {
    const res = api.storage.session.setAccessLevel({
      accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS',
    });
    if (res && typeof res.catch === 'function') {
      res.catch(() => undefined);
    }
  } catch (_err) {
    // Ignored in runtimes where setAccessLevel is unavailable
  }
}

function bgStorageGet(area, key) {
  if (!area || typeof area.get !== 'function') {
    return Promise.resolve({});
  }
  try {
    const res = area.get(key);
    if (res && typeof res.then === 'function') {
      return res.catch(() => ({}));
    }
    return new Promise((resolve) => {
      area.get(key, (items) => resolve(items || {}));
    });
  } catch (_err) {
    return Promise.resolve({});
  }
}

function bgStorageSet(area, obj) {
  if (!area || typeof area.set !== 'function') {
    return Promise.resolve();
  }
  try {
    const res = area.set(obj);
    if (res && typeof res.then === 'function') {
      return res.catch(() => undefined);
    }
    return new Promise((resolve) => {
      area.set(obj, () => resolve());
    });
  } catch (_err) {
    return Promise.resolve();
  }
}

function bgNormalizeEpoch(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

function bgCreateEmptyVaultState(vaultEpoch, lastClearedAt = null) {
  const state = {
    version: AIRGAP_VERSION,
    entries: [],
    counters: {},
    cumulativeCounts: {},
    cumulativeTotal: 0,
    vaultEpoch: bgNormalizeEpoch(vaultEpoch),
  };
  if (typeof lastClearedAt === 'number' && Number.isFinite(lastClearedAt)) {
    state.lastClearedAt = lastClearedAt;
  }
  return state;
}

async function bgReadVaultEpoch() {
  let epoch = bgMemoryVaultEpoch;

  if (api && api.storage && api.storage.session) {
    const data = await bgStorageGet(api.storage.session, BG_VAULT_SESSION_KEY);
    const stored = data && data[BG_VAULT_SESSION_KEY];
    if (stored && typeof stored === 'object') {
      epoch = Math.max(epoch, bgNormalizeEpoch(stored.vaultEpoch));
    }
  }

  if (api && api.storage && api.storage.local) {
    const metaData = await bgStorageGet(api.storage.local, BG_VAULT_META_LOCAL_KEY);
    const meta = metaData && metaData[BG_VAULT_META_LOCAL_KEY];
    if (meta && typeof meta === 'object') {
      epoch = Math.max(epoch, bgNormalizeEpoch(meta.vaultEpoch));
    }
  }

  bgMemoryVaultEpoch = epoch;
  return epoch;
}

async function bgReadSessionVault() {
  let stored = null;
  if (api && api.storage && api.storage.session) {
    const data = await bgStorageGet(api.storage.session, BG_VAULT_SESSION_KEY);
    if (data && data[BG_VAULT_SESSION_KEY] && typeof data[BG_VAULT_SESSION_KEY] === 'object') {
      stored = data[BG_VAULT_SESSION_KEY];
      bgMemoryFallbackVault = stored;
    }
  } else {
    stored = bgMemoryFallbackVault;
  }

  const epoch = await bgReadVaultEpoch();
  if (!stored) {
    return null;
  }

  const storedEpoch = bgNormalizeEpoch(stored.vaultEpoch);
  if (storedEpoch < epoch) {
    // Stale session snapshot older than the last clear epoch — return wiped state
    const empty = bgCreateEmptyVaultState(epoch);
    bgMemoryFallbackVault = empty;
    return empty;
  }

  if (stored.vaultEpoch !== epoch) {
    return { ...stored, vaultEpoch: epoch };
  }
  return stored;
}

async function bgWriteSessionVault(vaultState) {
  const epoch = Math.max(bgMemoryVaultEpoch, bgNormalizeEpoch(vaultState && vaultState.vaultEpoch));
  bgMemoryVaultEpoch = epoch;
  const payload = {
    ...(vaultState || bgCreateEmptyVaultState(epoch)),
    vaultEpoch: epoch,
  };
  bgMemoryFallbackVault = payload;
  if (api && api.storage && api.storage.session) {
    await bgStorageSet(api.storage.session, { [BG_VAULT_SESSION_KEY]: payload });
  }
  return payload;
}

async function bgBroadcastToTabs(payload) {
  if (
    !api ||
    !api.tabs ||
    typeof api.tabs.query !== 'function' ||
    typeof api.tabs.sendMessage !== 'function'
  ) {
    return;
  }
  try {
    const queryRes = api.tabs.query({});
    const tabs =
      queryRes && typeof queryRes.then === 'function'
        ? await queryRes.catch(() => [])
        : await new Promise((resolve) => {
            try {
              api.tabs.query({}, (list) => resolve(Array.isArray(list) ? list : []));
            } catch (_err) {
              resolve([]);
            }
          });

    if (!Array.isArray(tabs)) return;
    for (const tab of tabs) {
      if (!tab || typeof tab.id !== 'number') continue;
      try {
        const msgRes = api.tabs.sendMessage(tab.id, payload);
        if (msgRes && typeof msgRes.catch === 'function') {
          msgRes.catch(() => undefined);
        }
      } catch (_err) {
        // Ignore tabs without an active AirgapPaste content script
      }
    }
  } catch (_err) {
    // Ignore when optional tabs API is unavailable
  }
}

async function bgClearSessionVault() {
  const currentEpoch = await bgReadVaultEpoch();
  const nextEpoch = currentEpoch + 1;
  const lastClearedAt = Date.now();
  const clearedState = bgCreateEmptyVaultState(nextEpoch, lastClearedAt);

  bgMemoryVaultEpoch = nextEpoch;
  bgMemoryFallbackVault = clearedState;

  // Persist wiped vault + incremented monotonic epoch to RAM-only storage.session
  if (api && api.storage && api.storage.session) {
    await bgStorageSet(api.storage.session, { [BG_VAULT_SESSION_KEY]: clearedState });
  }

  // Persist non-sensitive monotonic clear epoch to storage.local so ALL content scripts
  // (including Firefox MV3 where storage.session is not exposed to content scripts)
  // immediately receive storage.onChanged without needing the tabs permission.
  if (api && api.storage && api.storage.local) {
    await bgStorageSet(api.storage.local, {
      [BG_VAULT_META_LOCAL_KEY]: { vaultEpoch: nextEpoch, lastClearedAt },
    });
  }

  // Best-effort direct broadcast when tabs API is available
  await bgBroadcastToTabs({
    type: 'AIRGAP_VAULT_CLEARED',
    vaultEpoch: nextEpoch,
    lastClearedAt,
  });

  return {
    vaultEpoch: nextEpoch,
    lastClearedAt,
    vaultState: clearedState,
  };
}

function bgParseTokenParts(token, fallbackPrefix) {
  const match = typeof token === 'string' ? BG_TOKEN_FORMAT_RE.exec(token) : null;
  if (match) {
    return {
      prefix: fallbackPrefix || match[1],
      num: parseInt(match[2], 10) || 0,
    };
  }
  return {
    prefix: fallbackPrefix || 'SECRET',
    num: 0,
  };
}

function bgMergeCountsMonotonic(existingState, incomingState, minTotal) {
  const mergedCounts = {};
  const addFrom = (src) => {
    if (!src || typeof src !== 'object') return;
    for (const [cat, count] of Object.entries(src)) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
        mergedCounts[cat] = Math.max(mergedCounts[cat] || 0, count);
      }
    }
  };
  addFrom(existingState && existingState.cumulativeCounts);
  addFrom(incomingState && incomingState.cumulativeCounts);
  const sumCounts = Object.values(mergedCounts).reduce((acc, n) => acc + n, 0);
  const existingTotal =
    existingState && typeof existingState.cumulativeTotal === 'number' ? existingState.cumulativeTotal : 0;
  const incomingTotal =
    incomingState && typeof incomingState.cumulativeTotal === 'number' ? incomingState.cumulativeTotal : 0;
  return {
    cumulativeCounts: mergedCounts,
    cumulativeTotal: Math.max(existingTotal, incomingTotal, sumCounts, minTotal || 0),
  };
}

/**
 * Collision-safe merge of an incoming tab vault into the canonical session vault.
 * Uses core vault.mergeEntries when present and guarantees that two tabs allocating
 * the same token (e.g. [EMAIL_01]) for different secrets NEVER overwrite each other.
 */
function bgMergeVaultCollisionSafe(existingState, incomingState, vaultEpoch) {
  const mergedVault = createVault({ initialState: existingState || undefined });
  const incomingEntries =
    incomingState && Array.isArray(incomingState.entries) ? incomingState.entries : [];
  const remaps = {};

  if (incomingEntries.length > 0 && typeof mergedVault.mergeEntries === 'function') {
    const existingRawSet = new Set(mergedVault.exportState().entries.map((item) => item[0]));
    let mergeResult = null;
    try {
      mergeResult = mergedVault.mergeEntries(incomingEntries);
    } catch (_err) {
      mergeResult = null;
    }

    const afterFirstRaws = new Set(mergedVault.exportState().entries.map((item) => item[0]));
    const missingAfterArray = incomingEntries.some(
      (item) => Array.isArray(item) && typeof item[0] === 'string' && !afterFirstRaws.has(item[0]),
    );
    if (missingAfterArray && incomingState && typeof incomingState === 'object') {
      try {
        mergeResult = mergedVault.mergeEntries(incomingState);
      } catch (_err) {
        mergeResult = null;
      }
    }

    const afterCoreState = mergedVault.exportState();
    const afterCoreRaws = new Set(afterCoreState.entries.map((item) => item[0]));
    const allExistingKept = Array.from(existingRawSet).every((r) => afterCoreRaws.has(r));
    const allIncomingPresent = incomingEntries.every(
      (item) => !Array.isArray(item) || typeof item[0] !== 'string' || afterCoreRaws.has(item[0]),
    );

    if (allExistingKept && allIncomingPresent) {
      const explicitRemaps =
        mergeResult && typeof mergeResult === 'object'
          ? mergeResult.remaps ||
            mergeResult.tokenRemaps ||
            mergeResult.remapped ||
            (mergeResult instanceof Map ? Object.fromEntries(mergeResult) : mergeResult)
          : null;
      if (explicitRemaps && typeof explicitRemaps === 'object') {
        for (const [oldTok, newTok] of Object.entries(explicitRemaps)) {
          if (typeof oldTok === 'string' && typeof newTok === 'string' && oldTok !== newTok) {
            remaps[oldTok] = newTok;
          }
        }
      }
      const rawToToken = new Map(afterCoreState.entries.map((item) => [item[0], item[1]]));
      for (const item of incomingEntries) {
        if (!Array.isArray(item) || item.length < 2) continue;
        const [raw, incomingTok] = item;
        const canonicalTok = rawToToken.get(raw);
        if (canonicalTok && canonicalTok !== incomingTok) {
          remaps[incomingTok] = canonicalTok;
        }
      }
      const counts = bgMergeCountsMonotonic(existingState, incomingState, afterCoreState.entries.length);
      return {
        nextState: {
          ...afterCoreState,
          cumulativeCounts: counts.cumulativeCounts,
          cumulativeTotal: counts.cumulativeTotal,
          vaultEpoch,
        },
        remaps,
      };
    }
  }

  // Deterministic collision-safe merge preserving every existing mapping and re-allocating colliding tokens
  const rawToToken = new Map();
  const tokenToRaw = new Map();
  const tokenMeta = new Map();
  const prefixCounters = new Map();

  const seedEntries =
    existingState && Array.isArray(existingState.entries) ? existingState.entries : [];
  for (const item of seedEntries) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const [raw, token, category = 'UNKNOWN', explicitPrefix] = item;
    if (typeof raw !== 'string' || typeof token !== 'string') continue;
    const parsed = bgParseTokenParts(token, typeof explicitPrefix === 'string' && explicitPrefix ? explicitPrefix : null);
    rawToToken.set(raw, token);
    tokenToRaw.set(token, raw);
    tokenMeta.set(token, { category, tokenPrefix: parsed.prefix });
    if (parsed.num > (prefixCounters.get(parsed.prefix) || 0)) {
      prefixCounters.set(parsed.prefix, parsed.num);
    }
  }

  const mergeCountersObj = (countersObj) => {
    if (!countersObj || typeof countersObj !== 'object') return;
    for (const [prefix, n] of Object.entries(countersObj)) {
      if (typeof n === 'number' && Number.isFinite(n) && n > (prefixCounters.get(prefix) || 0)) {
        prefixCounters.set(prefix, n);
      }
    }
  };
  mergeCountersObj(existingState && existingState.counters);

  for (const item of incomingEntries) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const [raw, incomingToken, category = 'UNKNOWN', explicitPrefix] = item;
    if (typeof raw !== 'string' || typeof incomingToken !== 'string') continue;
    const parsed = bgParseTokenParts(
      incomingToken,
      typeof explicitPrefix === 'string' && explicitPrefix ? explicitPrefix : null,
    );

    if (rawToToken.has(raw)) {
      const canonicalToken = rawToToken.get(raw);
      if (canonicalToken !== incomingToken) {
        remaps[incomingToken] = canonicalToken;
      }
      continue;
    }

    if (!tokenToRaw.has(incomingToken)) {
      rawToToken.set(raw, incomingToken);
      tokenToRaw.set(incomingToken, raw);
      tokenMeta.set(incomingToken, { category, tokenPrefix: parsed.prefix });
      if (parsed.num > (prefixCounters.get(parsed.prefix) || 0)) {
        prefixCounters.set(parsed.prefix, parsed.num);
      }
      continue;
    }

    // Token collision: incomingToken is already bound to a different secret.
    // Allocate the next free sequential token under the same prefix and record remap.
    let nextNum = (prefixCounters.get(parsed.prefix) || 0) + 1;
    let allocatedToken = `[${parsed.prefix}_${String(nextNum).padStart(2, '0')}]`;
    while (tokenToRaw.has(allocatedToken)) {
      nextNum += 1;
      allocatedToken = `[${parsed.prefix}_${String(nextNum).padStart(2, '0')}]`;
    }
    prefixCounters.set(parsed.prefix, nextNum);
    rawToToken.set(raw, allocatedToken);
    tokenToRaw.set(allocatedToken, raw);
    tokenMeta.set(allocatedToken, { category, tokenPrefix: parsed.prefix });
    remaps[incomingToken] = allocatedToken;
  }

  mergeCountersObj(incomingState && incomingState.counters);

  const entries = [];
  for (const [token, raw] of tokenToRaw.entries()) {
    const meta = tokenMeta.get(token) || { category: 'UNKNOWN', tokenPrefix: 'SECRET' };
    entries.push([raw, token, meta.category, meta.tokenPrefix]);
  }
  const counters = {};
  for (const [prefix, n] of prefixCounters.entries()) {
    counters[prefix] = n;
  }
  const counts = bgMergeCountsMonotonic(existingState, incomingState, entries.length);

  return {
    nextState: {
      version: AIRGAP_VERSION,
      entries,
      counters,
      cumulativeCounts: counts.cumulativeCounts,
      cumulativeTotal: counts.cumulativeTotal,
      vaultEpoch,
    },
    remaps,
  };
}

async function bgReadSettings() {
  if (!api || !api.storage || !api.storage.local) {
    return { ...BG_DEFAULT_SETTINGS };
  }
  const data = await bgStorageGet(api.storage.local, BG_SETTINGS_LOCAL_KEY);
  const stored = data && data[BG_SETTINGS_LOCAL_KEY];
  if (!stored || typeof stored !== 'object') {
    return { ...BG_DEFAULT_SETTINGS };
  }
  return {
    enabled: stored.enabled !== false,
    enableApac: stored.enableApac !== false,
    customTerms: Array.isArray(stored.customTerms) ? stored.customTerms : [],
    customPatterns: Array.isArray(stored.customPatterns) ? stored.customPatterns : [],
    organizationId:
      typeof stored.organizationId === 'string' && stored.organizationId.trim()
        ? stored.organizationId.trim()
        : BG_DEFAULT_POLAR_ORG_ID,
  };
}

async function bgWriteSettings(nextSettings) {
  const clean = {
    enabled: nextSettings.enabled !== false,
    enableApac: nextSettings.enableApac !== false,
    customTerms: Array.isArray(nextSettings.customTerms)
      ? nextSettings.customTerms.map((s) => String(s).trim()).filter(Boolean)
      : [],
    customPatterns: Array.isArray(nextSettings.customPatterns) ? nextSettings.customPatterns : [],
    organizationId:
      typeof nextSettings.organizationId === 'string' && nextSettings.organizationId.trim()
        ? nextSettings.organizationId.trim()
        : BG_DEFAULT_POLAR_ORG_ID,
  };
  if (api && api.storage && api.storage.local) {
    await bgStorageSet(api.storage.local, { [BG_SETTINGS_LOCAL_KEY]: clean });
  }
  return clean;
}

function bgEvaluateCachedLicenseLocally(stored) {
  if (!stored || typeof stored !== 'object' || !stored.key) {
    return { ...BG_DEFAULT_LICENSE };
  }
  const now = Date.now();
  const notExpired =
    !stored.expiresAt ||
    (Number.isFinite(Date.parse(stored.expiresAt)) && Date.parse(stored.expiresAt) > now);
  const withinGrace = typeof stored.cachedUntil === 'number' && now <= stored.cachedUntil;

  if (stored.active === true && notExpired && withinGrace) {
    return {
      ...BG_DEFAULT_LICENSE,
      ...stored,
      active: true,
      tier: 'pro',
    };
  }

  return {
    ...BG_DEFAULT_LICENSE,
    ...stored,
    active: false,
    tier: 'free',
    status: !notExpired
      ? 'expired'
      : !withinGrace && stored.key
        ? 'recheck_required'
        : stored.status || 'free',
  };
}

function bgIsProLicense(license) {
  return Boolean(license && license.active === true && license.tier === 'pro');
}

async function bgReadLicense() {
  if (!api || !api.storage || !api.storage.local) {
    return { ...BG_DEFAULT_LICENSE };
  }
  const data = await bgStorageGet(api.storage.local, BG_LICENSE_LOCAL_KEY);
  return bgEvaluateCachedLicenseLocally(data && data[BG_LICENSE_LOCAL_KEY]);
}

async function bgWriteLicense(license) {
  if (api && api.storage && api.storage.local) {
    await bgStorageSet(api.storage.local, { [BG_LICENSE_LOCAL_KEY]: license });
  }
  return license;
}

function bgGetVaultStats(vaultState) {
  if (!vaultState || typeof vaultState !== 'object') {
    return { uniqueSecrets: 0, totalRedacted: 0, countsByCategory: {} };
  }
  const uniqueSecrets = Array.isArray(vaultState.entries) ? vaultState.entries.length : 0;
  const totalRedacted =
    typeof vaultState.cumulativeTotal === 'number' ? vaultState.cumulativeTotal : 0;
  const countsByCategory =
    vaultState.cumulativeCounts && typeof vaultState.cumulativeCounts === 'object'
      ? { ...vaultState.cumulativeCounts }
      : {};
  return { uniqueSecrets, totalRedacted, countsByCategory };
}

async function bgHandleMessage(message) {
  if (!message || typeof message !== 'object') {
    return { ok: false, error: 'Invalid message payload' };
  }

  switch (message.type) {
    case 'AIRGAP_GET_STATE': {
      const [vaultState, vaultEpoch, settings, license] = await Promise.all([
        bgReadSessionVault(),
        bgReadVaultEpoch(),
        bgReadSettings(),
        bgReadLicense(),
      ]);
      return {
        ok: true,
        version: AIRGAP_VERSION,
        vaultEpoch,
        vaultState,
        stats: bgGetVaultStats(vaultState),
        settings,
        license,
      };
    }

    case 'AIRGAP_SYNC_VAULT': {
      const currentEpoch = await bgReadVaultEpoch();
      const existing = await bgReadSessionVault();
      const incomingEpoch =
        typeof message.vaultEpoch === 'number' && Number.isFinite(message.vaultEpoch)
          ? message.vaultEpoch
          : typeof message.vaultState?.vaultEpoch === 'number' &&
              Number.isFinite(message.vaultState.vaultEpoch)
            ? message.vaultState.vaultEpoch
            : 0;

      // Reject/ignore stale sync payloads from a prior epoch so cleared secrets can NEVER resurrect
      if (incomingEpoch < currentEpoch) {
        const safeState = existing || bgCreateEmptyVaultState(currentEpoch);
        return {
          ok: false,
          stale: true,
          ignored: true,
          error: 'Stale vaultEpoch ignored',
          vaultEpoch: currentEpoch,
          vaultState: safeState,
          entries: safeState.entries || [],
          remaps: {},
          stats: bgGetVaultStats(safeState),
        };
      }

      const targetEpoch = Math.max(currentEpoch, bgNormalizeEpoch(incomingEpoch));
      const { nextState, remaps } = bgMergeVaultCollisionSafe(
        existing,
        message.vaultState && typeof message.vaultState === 'object' ? message.vaultState : null,
        targetEpoch,
      );

      const persisted = await bgWriteSessionVault(nextState);
      return {
        ok: true,
        vaultEpoch: targetEpoch,
        vaultState: persisted,
        entries: persisted.entries,
        remaps,
        stats: bgGetVaultStats(persisted),
      };
    }

    case 'AIRGAP_CLEAR_VAULT': {
      const cleared = await bgClearSessionVault();
      return {
        ok: true,
        vaultEpoch: cleared.vaultEpoch,
        lastClearedAt: cleared.lastClearedAt,
        vaultState: cleared.vaultState,
        stats: { uniqueSecrets: 0, totalRedacted: 0, countsByCategory: {} },
      };
    }

    case 'AIRGAP_UPDATE_SETTINGS': {
      const [current, license] = await Promise.all([bgReadSettings(), bgReadLicense()]);
      const isPro = bgIsProLicense(license);
      const incoming =
        message.settings && typeof message.settings === 'object' ? message.settings : {};
      const nextPatch = {};
      if (incoming.enabled !== undefined) {
        nextPatch.enabled = incoming.enabled !== false;
      }
      if (incoming.organizationId !== undefined) {
        nextPatch.organizationId = incoming.organizationId;
      }
      let proGatedIgnored = false;
      if (isPro) {
        if (incoming.enableApac !== undefined) {
          nextPatch.enableApac = incoming.enableApac !== false;
        }
        if (incoming.customTerms !== undefined) {
          nextPatch.customTerms = incoming.customTerms;
        }
        if (incoming.customPatterns !== undefined) {
          nextPatch.customPatterns = incoming.customPatterns;
        }
      } else if (
        incoming.enableApac !== undefined ||
        incoming.customTerms !== undefined ||
        incoming.customPatterns !== undefined
      ) {
        proGatedIgnored = true;
      }

      const updated = await bgWriteSettings({
        ...current,
        ...nextPatch,
      });
      await bgBroadcastToTabs({
        type: 'AIRGAP_SETTINGS_UPDATED',
        settings: updated,
      });
      return { ok: true, settings: updated, proGatedIgnored };
    }

    case 'AIRGAP_ACTIVATE_LICENSE': {
      const settings = await bgReadSettings();
      const existing = await bgReadLicense();
      const key = typeof message.key === 'string' ? message.key.trim() : '';
      const organizationId =
        typeof message.organizationId === 'string' && message.organizationId.trim()
          ? message.organizationId.trim()
          : settings.organizationId || BG_DEFAULT_POLAR_ORG_ID;
      const label =
        typeof message.label === 'string' && message.label.trim()
          ? message.label.trim()
          : 'AirgapPaste Extension';

      const result = await activateAndValidatePolarLicense({
        key,
        organizationId,
        label,
        cache: existing,
      });
      await bgWriteLicense(result);
      if (organizationId !== settings.organizationId) {
        const updatedSettings = await bgWriteSettings({ ...settings, organizationId });
        await bgBroadcastToTabs({
          type: 'AIRGAP_SETTINGS_UPDATED',
          settings: updatedSettings,
        });
      }
      await bgBroadcastToTabs({
        type: 'AIRGAP_LICENSE_UPDATED',
        license: result,
      });
      return { ok: true, license: result };
    }

    case 'AIRGAP_VALIDATE_LICENSE': {
      const settings = await bgReadSettings();
      const existing = await bgReadLicense();
      const key = (typeof message.key === 'string' && message.key.trim()) || existing.key || '';
      const organizationId =
        (typeof message.organizationId === 'string' && message.organizationId.trim()) ||
        existing.organizationId ||
        settings.organizationId ||
        BG_DEFAULT_POLAR_ORG_ID;
      const activationId =
        (typeof message.activationId === 'string' && message.activationId.trim()) ||
        existing.activationId ||
        null;

      const result = await validatePolarLicense({
        key,
        organizationId,
        activationId,
        cache: existing,
      });
      await bgWriteLicense(result);
      await bgBroadcastToTabs({
        type: 'AIRGAP_LICENSE_UPDATED',
        license: result,
      });
      return { ok: true, license: result };
    }

    case 'AIRGAP_DEACTIVATE_LICENSE': {
      const cleared = { ...BG_DEFAULT_LICENSE };
      await bgWriteLicense(cleared);
      await bgBroadcastToTabs({
        type: 'AIRGAP_LICENSE_UPDATED',
        license: cleared,
      });
      return { ok: true, license: cleared };
    }

    case 'AIRGAP_OPEN_WORKBENCH': {
      const url =
        api && api.runtime && typeof api.runtime.getURL === 'function'
          ? api.runtime.getURL('workbench.html')
          : 'workbench.html';
      if (api && api.tabs && typeof api.tabs.create === 'function') {
        try {
          await api.tabs.create({ url });
          return { ok: true, opened: true, url };
        } catch (_err) {
          return { ok: true, opened: false, url };
        }
      }
      return { ok: true, opened: false, url };
    }

    default:
      return { ok: false, error: `Unknown message type: ${String(message.type)}` };
  }
}

if (
  api &&
  api.runtime &&
  api.runtime.onMessage &&
  typeof api.runtime.onMessage.addListener === 'function'
) {
  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    bgHandleMessage(message)
      .then((response) => sendResponse(response))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  });
}
