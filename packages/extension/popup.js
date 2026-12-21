/**
 * AirgapPaste MV3 Popup Controller
 * Classic script (zero ESM syntax, strict MV3 CSP compliant).
 * Checks host permissions explicitly via api.permissions.contains / api.permissions.request (Firefox MV3 essential).
 * Enforces real Free vs Pro gating for APAC Compliance Pack & Custom Org Dictionary.
 */
(function () {
  'use strict';

  const api = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;

  const DEFAULT_POLAR_ORG_ID = 'airgappaste';
  const DEFAULT_POLAR_CHECKOUT_LIFETIME_URL = 'https://buy.polar.sh/airgappaste-pro';
  const DEFAULT_POLAR_CHECKOUT_MONTHLY_URL = 'https://buy.polar.sh/airgappaste-monthly';

  const POPUP_VAULT_SESSION_KEY = 'airgap_vault_session_v1';
  const POPUP_SETTINGS_LOCAL_KEY = 'airgap_settings_v1';
  const POPUP_LICENSE_LOCAL_KEY = 'airgap_license_v1';

  const POPUP_AI_ORIGINS = [
    'https://chatgpt.com/*',
    'https://chat.openai.com/*',
    'https://claude.ai/*',
    'https://gemini.google.com/*',
    'https://www.perplexity.ai/*',
    'https://perplexity.ai/*',
    'https://chat.deepseek.com/*',
    'https://copilot.microsoft.com/*',
  ];

  const popupState = {
    isPro: false,
    license: { active: false, tier: 'free', status: 'free' },
    settings: {
      enabled: true,
      enableApac: true,
      customTerms: [],
      organizationId: DEFAULT_POLAR_ORG_ID,
    },
  };

  function computeIsPro(license) {
    if (!license || typeof license !== 'object') return false;
    if (license.active !== true || license.tier !== 'pro') return false;
    const now = Date.now();
    if (license.expiresAt) {
      const expMs = Date.parse(license.expiresAt);
      if (!Number.isFinite(expMs) || expMs <= now) return false;
    }
    if (typeof license.cachedUntil === 'number' && now > license.cachedUntil) {
      return false;
    }
    return true;
  }

  function sendBgMessage(payload) {
    if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function') {
      return Promise.resolve({ ok: false, error: 'Extension runtime unavailable' });
    }
    try {
      const result = api.runtime.sendMessage(payload);
      if (result && typeof result.then === 'function') {
        return result.catch((err) => ({
          ok: false,
          error: err && err.message ? err.message : String(err),
        }));
      }
      return new Promise((resolve) => {
        api.runtime.sendMessage(payload, (resp) => {
          resolve(resp || { ok: false });
        });
      });
    } catch (err) {
      return Promise.resolve({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  }

  function permissionsContains(origins) {
    if (!api || !api.permissions || typeof api.permissions.contains !== 'function') {
      return Promise.resolve(true);
    }
    try {
      const res = api.permissions.contains({ origins });
      if (res && typeof res.then === 'function') {
        return res.catch(() => false);
      }
      return new Promise((resolve) => {
        api.permissions.contains({ origins }, (granted) => resolve(Boolean(granted)));
      });
    } catch (_err) {
      return Promise.resolve(false);
    }
  }

  function permissionsRequest(origins) {
    if (!api || !api.permissions || typeof api.permissions.request !== 'function') {
      return Promise.resolve(false);
    }
    try {
      const res = api.permissions.request({ origins });
      if (res && typeof res.then === 'function') {
        return res.catch(() => false);
      }
      return new Promise((resolve) => {
        api.permissions.request({ origins }, (granted) => resolve(Boolean(granted)));
      });
    } catch (_err) {
      return Promise.resolve(false);
    }
  }

  function parseTermsInput(raw) {
    return String(raw || '')
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function byId(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function setStatus(el, text, tone) {
    if (!el) return;
    el.textContent = text || '';
    el.className = tone ? `status-msg ${tone}` : 'status-msg';
  }

  function deriveStatsFromVaultState(vaultState) {
    if (!vaultState || typeof vaultState !== 'object') {
      return { uniqueSecrets: 0, totalRedacted: 0, countsByCategory: {} };
    }
    return {
      uniqueSecrets: Array.isArray(vaultState.entries) ? vaultState.entries.length : 0,
      totalRedacted: typeof vaultState.cumulativeTotal === 'number' ? vaultState.cumulativeTotal : 0,
      countsByCategory:
        vaultState.cumulativeCounts && typeof vaultState.cumulativeCounts === 'object'
          ? { ...vaultState.cumulativeCounts }
          : {},
    };
  }

  function renderStats(stats) {
    const safeStats = stats || { totalRedacted: 0, uniqueSecrets: 0, countsByCategory: {} };
    const totalEl = byId('stat-redacted');
    const uniqueEl = byId('stat-unique');
    const chipsEl = byId('category-chips');

    if (totalEl) totalEl.textContent = String(safeStats.totalRedacted || 0);
    if (uniqueEl) uniqueEl.textContent = String(safeStats.uniqueSecrets || 0);

    if (chipsEl) {
      while (chipsEl.firstChild) chipsEl.removeChild(chipsEl.firstChild);
      const entries = Object.entries(safeStats.countsByCategory || {}).filter(([, count]) => count > 0);
      if (entries.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'muted';
        empty.textContent = 'No secrets intercepted yet in this session.';
        chipsEl.appendChild(empty);
      } else {
        for (const [cat, count] of entries) {
          const chip = document.createElement('span');
          chip.className = 'chip';
          chip.textContent = `${cat}: ${count}`;
          chipsEl.appendChild(chip);
        }
      }
    }
  }

  function applyProUiGate() {
    const isPro = popupState.isPro;
    const apacToggle = byId('toggle-apac');
    const termsInput = byId('custom-terms-input');
    const saveDictBtn = byId('btn-save-dict');
    const apacBadge = byId('apac-pro-badge');
    const dictBadge = byId('dict-pro-badge');
    const dictStatus = byId('dict-status');

    if (apacBadge) {
      apacBadge.textContent = isPro ? 'PRO UNLOCKED' : 'PRO';
      apacBadge.className = isPro ? 'badge badge-emerald' : 'badge badge-amber';
    }
    if (dictBadge) {
      dictBadge.textContent = isPro ? 'PRO UNLOCKED' : 'PRO';
      dictBadge.className = isPro ? 'badge badge-emerald' : 'badge badge-amber';
    }
    if (apacToggle) {
      apacToggle.disabled = !isPro;
      apacToggle.checked = isPro ? popupState.settings.enableApac !== false : false;
    }
    if (termsInput) {
      termsInput.disabled = !isPro;
      if (Array.isArray(popupState.settings.customTerms)) {
        termsInput.value = popupState.settings.customTerms.join('\n');
      }
    }
    if (saveDictBtn) {
      saveDictBtn.disabled = !isPro;
      saveDictBtn.textContent = isPro ? 'Save Dictionary' : 'Save Dictionary (Pro)';
    }
    if (dictStatus) {
      if (!isPro) {
        setStatus(
          dictStatus,
          'Pro feature — activate a Polar Pro license below to unlock APAC & Custom Org Dictionary.',
          'warn',
        );
      } else if (dictStatus.textContent && dictStatus.textContent.indexOf('Pro feature') !== -1) {
        setStatus(dictStatus, 'Pro unlocked — APAC & Custom Org Dictionary active.', 'ok');
      }
    }
  }

  function applySettingsToUi(settings) {
    if (!settings || typeof settings !== 'object') return;
    popupState.settings = {
      enabled: settings.enabled !== false,
      enableApac: settings.enableApac !== false,
      customTerms: Array.isArray(settings.customTerms) ? settings.customTerms : [],
      organizationId:
        typeof settings.organizationId === 'string' && settings.organizationId.trim()
          ? settings.organizationId.trim()
          : DEFAULT_POLAR_ORG_ID,
    };

    const enabledToggle = byId('toggle-enabled');
    const orgInput = byId('license-org-input');
    if (enabledToggle) enabledToggle.checked = popupState.settings.enabled;
    if (orgInput && popupState.settings.organizationId) {
      orgInput.value = popupState.settings.organizationId;
    }
    applyProUiGate();
  }

  function renderLicense(license) {
    const lic = license && typeof license === 'object' ? license : { active: false, tier: 'free', status: 'free' };
    popupState.license = lic;
    popupState.isPro = computeIsPro(lic);

    const tierBadge = byId('tier-badge');
    const statusBadge = byId('license-status-badge');
    const keyInput = byId('license-key-input');
    const orgInput = byId('license-org-input');
    const removeBtn = byId('btn-remove-license');
    const msgEl = byId('license-message');

    if (keyInput && lic.key && !keyInput.value) {
      keyInput.value = lic.key;
    }
    if (orgInput) {
      orgInput.value = lic.organizationId || popupState.settings.organizationId || DEFAULT_POLAR_ORG_ID;
    }

    if (popupState.isPro) {
      if (tierBadge) {
        tierBadge.textContent = 'Pro';
        tierBadge.className = 'badge badge-emerald';
      }
      if (statusBadge) {
        statusBadge.textContent = lic.offlineGrace ? 'Offline Grace' : 'Pro Active';
        statusBadge.className = lic.offlineGrace ? 'badge badge-amber' : 'badge badge-emerald';
      }
      if (removeBtn) removeBtn.classList.remove('hidden');
      if (lic.cachedUntil) {
        const daysLeft = Math.max(0, Math.ceil((lic.cachedUntil - Date.now()) / (86400 * 1000)));
        setStatus(
          msgEl,
          lic.offlineGrace
            ? `Offline grace active (${daysLeft}d remaining before online re-check).`
            : `Polar license active (${daysLeft}d offline grace cached).`,
          'ok',
        );
      } else {
        setStatus(msgEl, 'Polar Pro license active.', 'ok');
      }
    } else {
      if (tierBadge) {
        tierBadge.textContent = 'Free';
        tierBadge.className = 'badge';
      }
      const statusLabel =
        lic.status === 'revoked'
          ? 'Revoked'
          : lic.status === 'disabled'
            ? 'Disabled'
            : lic.status === 'expired'
              ? 'Expired'
              : lic.status === 'recheck_required'
                ? 'Re-check Needed'
                : 'Free Tier';
      if (statusBadge) {
        statusBadge.textContent = statusLabel;
        statusBadge.className =
          lic.status === 'revoked' || lic.status === 'disabled' || lic.status === 'expired'
            ? 'badge badge-red'
            : 'badge';
      }
      if (removeBtn) {
        if (lic.key) removeBtn.classList.remove('hidden');
        else removeBtn.classList.add('hidden');
      }
      if (lic.status && lic.status !== 'free') {
        setStatus(
          msgEl,
          lic.error ? `${statusLabel}: ${lic.error}` : `License status: ${statusLabel}`,
          'warn',
        );
      }
    }

    applyProUiGate();
  }

  async function refreshPermissionBanner() {
    const banner = byId('permission-banner');
    const okBar = byId('permission-ok-bar');
    const granted = await permissionsContains(POPUP_AI_ORIGINS);
    if (granted) {
      if (banner) banner.classList.add('hidden');
      if (okBar) okBar.classList.remove('hidden');
    } else {
      if (banner) banner.classList.remove('hidden');
      if (okBar) okBar.classList.add('hidden');
    }
  }

  async function initPopup() {
    const lifetimeLink = byId('link-upgrade-lifetime');
    if (lifetimeLink) lifetimeLink.href = DEFAULT_POLAR_CHECKOUT_LIFETIME_URL;
    const monthlyLink = byId('link-upgrade-monthly');
    if (monthlyLink) monthlyLink.href = DEFAULT_POLAR_CHECKOUT_MONTHLY_URL;
    const initialOrgInput = byId('license-org-input');
    if (initialOrgInput && !initialOrgInput.value.trim()) {
      initialOrgInput.value = DEFAULT_POLAR_ORG_ID;
    }

    await refreshPermissionBanner();

    const stateResp = await sendBgMessage({ type: 'AIRGAP_GET_STATE' });
    if (stateResp && stateResp.ok) {
      const versionEl = byId('version-label');
      if (versionEl && stateResp.version) {
        versionEl.textContent = `v${stateResp.version}`;
      }
      renderStats(stateResp.stats);
      if (stateResp.settings) {
        applySettingsToUi(stateResp.settings);
      }
      renderLicense(stateResp.license);
    } else {
      applyProUiGate();
    }

    // Live sync while popup is open
    if (
      api &&
      api.storage &&
      api.storage.onChanged &&
      typeof api.storage.onChanged.addListener === 'function'
    ) {
      api.storage.onChanged.addListener((changes, areaName) => {
        if (!changes || typeof changes !== 'object') return;
        if ((areaName === 'local' || !areaName) && Object.prototype.hasOwnProperty.call(changes, POPUP_SETTINGS_LOCAL_KEY)) {
          applySettingsToUi(changes[POPUP_SETTINGS_LOCAL_KEY].newValue || {});
        }
        if ((areaName === 'local' || !areaName) && Object.prototype.hasOwnProperty.call(changes, POPUP_LICENSE_LOCAL_KEY)) {
          renderLicense(changes[POPUP_LICENSE_LOCAL_KEY].newValue || null);
        }
        if ((areaName === 'session' || !areaName) && Object.prototype.hasOwnProperty.call(changes, POPUP_VAULT_SESSION_KEY)) {
          renderStats(deriveStatsFromVaultState(changes[POPUP_VAULT_SESSION_KEY].newValue));
        }
      });
    }

    // Grant AI Site Access button (direct user gesture for Firefox MV3 permissions.request)
    const grantBtn = byId('btn-grant-permissions');
    if (grantBtn) {
      grantBtn.addEventListener('click', async () => {
        const granted = await permissionsRequest(POPUP_AI_ORIGINS);
        await refreshPermissionBanner();
        const permMsg = byId('permission-message');
        if (!granted && permMsg) {
          permMsg.textContent =
            'Permission request was not granted. Click again or enable site access in browser extension settings.';
        }
      });
    }

    // Master Shield toggle (always available in Free & Pro)
    const enabledToggle = byId('toggle-enabled');
    if (enabledToggle) {
      enabledToggle.addEventListener('change', async () => {
        popupState.settings.enabled = Boolean(enabledToggle.checked);
        await sendBgMessage({
          type: 'AIRGAP_UPDATE_SETTINGS',
          settings: { enabled: popupState.settings.enabled },
        });
      });
    }

    // APAC toggle (Pro-gated)
    const apacToggle = byId('toggle-apac');
    if (apacToggle) {
      apacToggle.addEventListener('change', async () => {
        if (!popupState.isPro) {
          apacToggle.checked = false;
          setStatus(
            byId('dict-status'),
            'Polar Pro license required to enable APAC Taiwan ID & UBN rules.',
            'warn',
          );
          return;
        }
        popupState.settings.enableApac = Boolean(apacToggle.checked);
        await sendBgMessage({
          type: 'AIRGAP_UPDATE_SETTINGS',
          settings: { enableApac: popupState.settings.enableApac },
        });
        setStatus(
          byId('dict-status'),
          popupState.settings.enableApac ? 'APAC rules enabled.' : 'APAC rules paused.',
          'ok',
        );
      });
    }

    // Custom Org Dictionary save (Pro-gated)
    const saveDictBtn = byId('btn-save-dict');
    if (saveDictBtn) {
      saveDictBtn.addEventListener('click', async () => {
        if (!popupState.isPro) {
          setStatus(
            byId('dict-status'),
            'Polar Pro license required to save Custom Organization Dictionary terms.',
            'warn',
          );
          return;
        }
        const termsInput = byId('custom-terms-input');
        const terms = parseTermsInput(termsInput ? termsInput.value : '');
        popupState.settings.customTerms = terms;
        const resp = await sendBgMessage({
          type: 'AIRGAP_UPDATE_SETTINGS',
          settings: { customTerms: terms },
        });
        if (resp && resp.ok && !resp.proGatedIgnored) {
          setStatus(
            byId('dict-status'),
            `Saved ${terms.length} custom term${terms.length === 1 ? '' : 's'}.`,
            'ok',
          );
        } else {
          setStatus(byId('dict-status'), 'Failed to save dictionary.', 'err');
        }
      });
    }

    // Clear RAM Vault (broadcasts incremented vaultEpoch via background.js)
    const clearBtn = byId('btn-clear-vault');
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        const resp = await sendBgMessage({ type: 'AIRGAP_CLEAR_VAULT' });
        if (resp && resp.ok) {
          renderStats(resp.stats);
        }
      });
    }

    // Open Offline File Workbench tab
    const wbBtn = byId('btn-open-workbench');
    if (wbBtn) {
      wbBtn.addEventListener('click', async () => {
        const resp = await sendBgMessage({ type: 'AIRGAP_OPEN_WORKBENCH' });
        if (!resp || !resp.opened) {
          const fallbackUrl =
            api && api.runtime && typeof api.runtime.getURL === 'function'
              ? api.runtime.getURL('workbench.html')
              : 'workbench.html';
          if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(fallbackUrl, '_blank', 'noopener');
          }
        }
      });
    }

    // Explicit opt-in Polar Activate
    const activateBtn = byId('btn-activate-license');
    if (activateBtn) {
      activateBtn.addEventListener('click', async () => {
        const keyInput = byId('license-key-input');
        const orgInput = byId('license-org-input');
        const msgEl = byId('license-message');
        const key = keyInput ? keyInput.value.trim() : '';
        const organizationId = (orgInput && orgInput.value.trim()) || DEFAULT_POLAR_ORG_ID;
        if (!key) {
          setStatus(msgEl, 'Enter your Polar license key first.', 'warn');
          return;
        }
        activateBtn.disabled = true;
        setStatus(msgEl, 'Contacting api.polar.sh to activate...', '');
        const resp = await sendBgMessage({
          type: 'AIRGAP_ACTIVATE_LICENSE',
          key,
          organizationId,
          label: 'AirgapPaste Browser Extension',
        });
        activateBtn.disabled = false;
        if (resp && resp.ok && resp.license) {
          renderLicense(resp.license);
          if (!resp.license.active) {
            setStatus(msgEl, `Activation failed (${resp.license.status}).`, 'err');
          }
        } else {
          setStatus(
            msgEl,
            resp && resp.error ? resp.error : 'Activation request failed.',
            'err',
          );
        }
      });
    }

    // Explicit opt-in Polar Re-verify
    const recheckBtn = byId('btn-recheck-license');
    if (recheckBtn) {
      recheckBtn.addEventListener('click', async () => {
        const keyInput = byId('license-key-input');
        const orgInput = byId('license-org-input');
        const msgEl = byId('license-message');
        const key = keyInput ? keyInput.value.trim() : '';
        const organizationId = (orgInput && orgInput.value.trim()) || DEFAULT_POLAR_ORG_ID;
        if (!key) {
          setStatus(msgEl, 'No license key to verify.', 'warn');
          return;
        }
        recheckBtn.disabled = true;
        setStatus(msgEl, 'Re-verifying with api.polar.sh...', '');
        const resp = await sendBgMessage({
          type: 'AIRGAP_VALIDATE_LICENSE',
          key,
          organizationId,
        });
        recheckBtn.disabled = false;
        if (resp && resp.ok && resp.license) {
          renderLicense(resp.license);
        } else {
          setStatus(
            msgEl,
            resp && resp.error ? resp.error : 'Validation request failed.',
            'err',
          );
        }
      });
    }

    // Remove license locally
    const removeBtn = byId('btn-remove-license');
    if (removeBtn) {
      removeBtn.addEventListener('click', async () => {
        const resp = await sendBgMessage({ type: 'AIRGAP_DEACTIVATE_LICENSE' });
        const keyInput = byId('license-key-input');
        if (keyInput) keyInput.value = '';
        if (resp && resp.ok) {
          renderLicense(resp.license);
          setStatus(byId('license-message'), 'License removed locally.', '');
        }
      });
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initPopup, { once: true });
    } else {
      initPopup();
    }
  }
})();
