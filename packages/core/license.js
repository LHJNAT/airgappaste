/**
 * AirgapPaste Polar.sh License Activation & Validation Client
 * Zero external dependencies. Only communicates with api.polar.sh on explicit opt-in.
 */

export const POLAR_ACTIVATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/activate';
export const POLAR_VALIDATE_URL = 'https://api.polar.sh/v1/customer-portal/license-keys/validate';
export const OFFLINE_GRACE_MS = 14 * 86400 * 1000; // 14-day offline grace window

function isNotExpiredAt(expiresAt, nowMs) {
  if (!expiresAt) return true;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) && parsed > nowMs;
}

function buildInactiveResult({ key, organizationId, activationId, status, expiresAt = null, nowMs, error = null }) {
  const result = {
    active: false,
    tier: 'free',
    status,
    key,
    organizationId,
    activationId: activationId || null,
    expiresAt,
    cachedUntil: null,
    checkedAt: nowMs,
    offlineGrace: false,
  };
  if (error) result.error = error;
  return result;
}

function evaluateOfflineGrace({ cleanKey, organizationId, activationId, nowMs, cache, err }) {
  const cacheKeyMatches = Boolean(cache && cache.active === true && cache.key === cleanKey);
  const cacheActivationMatches = Boolean(
    !activationId || !cache?.activationId || cache.activationId === activationId,
  );
  const cacheGraceValid = Boolean(typeof cache?.cachedUntil === 'number' && nowMs <= cache.cachedUntil);
  const cacheExpiresValid = isNotExpiredAt(cache?.expiresAt, nowMs);

  if (cacheKeyMatches && cacheActivationMatches && cacheGraceValid && cacheExpiresValid) {
    return {
      active: true,
      tier: 'pro',
      status: 'offline_grace',
      key: cleanKey,
      organizationId,
      activationId: activationId || cache.activationId || null,
      expiresAt: cache.expiresAt ?? null,
      cachedUntil: cache.cachedUntil,
      checkedAt: nowMs,
      offlineGrace: true,
    };
  }

  const preservedActivationId =
    activationId || (cache && cache.key === cleanKey && cache.activationId ? cache.activationId : null);

  return buildInactiveResult({
    key: cleanKey,
    organizationId,
    activationId: preservedActivationId,
    status: 'offline_expired',
    nowMs,
    error: err instanceof Error ? err.message : String(err || 'Network error'),
  });
}

export async function validatePolarLicense({
  key,
  organizationId,
  activationId = null,
  nowMs,
  cache = null,
  fetchImpl = null,
} = {}) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const cleanKey = typeof key === 'string' ? key.trim() : '';
  const cleanOrg = typeof organizationId === 'string' ? organizationId.trim() : '';

  if (!cleanKey || !cleanOrg) {
    return buildInactiveResult({
      key: cleanKey,
      organizationId: cleanOrg,
      activationId,
      status: 'invalid_input',
      nowMs: now,
    });
  }

  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return evaluateOfflineGrace({
      cleanKey,
      organizationId: cleanOrg,
      activationId,
      nowMs: now,
      cache,
      err: new Error('Fetch API unavailable'),
    });
  }

  const payload = {
    key: cleanKey,
    organization_id: cleanOrg,
    ...(activationId ? { activation_id: activationId } : {}),
  };

  try {
    const resp = await fetchFn(POLAR_VALIDATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    let data = {};
    try {
      data = await resp.json();
    } catch (_parseErr) {
      data = {};
    }

    const status = data?.status || data?.license_key?.status || (resp.ok ? 'unknown' : `http_${resp.status}`);
    const expiresAt = data?.expires_at ?? data?.license_key?.expires_at ?? null;
    const notExpired = isNotExpiredAt(expiresAt, now);

    if (resp.ok && status === 'granted' && notExpired) {
      return {
        active: true,
        tier: 'pro',
        status: 'granted',
        key: cleanKey,
        organizationId: cleanOrg,
        activationId: activationId || data?.activation?.id || null,
        expiresAt,
        limitActivations: data?.limit_activations ?? null,
        usage: data?.usage ?? null,
        cachedUntil: now + OFFLINE_GRACE_MS,
        checkedAt: now,
        offlineGrace: false,
      };
    }

    return buildInactiveResult({
      key: cleanKey,
      organizationId: cleanOrg,
      activationId,
      status: !notExpired ? 'expired' : status,
      expiresAt,
      nowMs: now,
    });
  } catch (err) {
    return evaluateOfflineGrace({
      cleanKey,
      organizationId: cleanOrg,
      activationId,
      nowMs: now,
      cache,
      err,
    });
  }
}

export async function activateAndValidatePolarLicense({
  key,
  organizationId,
  label = 'AirgapPaste Browser',
  nowMs,
  cache = null,
  fetchImpl = null,
} = {}) {
  const now = typeof nowMs === 'number' ? nowMs : Date.now();
  const cleanKey = typeof key === 'string' ? key.trim() : '';
  const cleanOrg = typeof organizationId === 'string' ? organizationId.trim() : '';

  if (!cleanKey || !cleanOrg) {
    return buildInactiveResult({
      key: cleanKey,
      organizationId: cleanOrg,
      activationId: null,
      status: 'invalid_input',
      nowMs: now,
    });
  }

  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return evaluateOfflineGrace({
      cleanKey,
      organizationId: cleanOrg,
      activationId: cache?.activationId || null,
      nowMs: now,
      cache,
      err: new Error('Fetch API unavailable'),
    });
  }

  let activationId = null;
  try {
    const actResp = await fetchFn(POLAR_ACTIVATE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        key: cleanKey,
        organization_id: cleanOrg,
        label: label || 'AirgapPaste Browser',
      }),
    });

    let actData = {};
    try {
      actData = await actResp.json();
    } catch (_parseErr) {
      actData = {};
    }

    if (!actResp.ok) {
      return buildInactiveResult({
        key: cleanKey,
        organizationId: cleanOrg,
        activationId: null,
        status: `activation_http_${actResp.status}`,
        nowMs: now,
        error: actData?.detail ? String(actData.detail) : null,
      });
    }

    activationId = typeof actData?.id === 'string' && actData.id ? actData.id : null;
  } catch (err) {
    return evaluateOfflineGrace({
      cleanKey,
      organizationId: cleanOrg,
      activationId: cache?.activationId || null,
      nowMs: now,
      cache,
      err,
    });
  }

  return validatePolarLicense({
    key: cleanKey,
    organizationId: cleanOrg,
    activationId,
    nowMs: now,
    cache,
    fetchImpl: fetchFn,
  });
}
