/**
 * AirgapPaste MV3 Content Script (Edge + Firefox)
 * - Capture-phase synchronous paste & fail-closed file-drop interception (inline async File support)
 * - Live storage.onChanged sync for settings, Polar Pro tier, and monotonic vaultEpoch clears
 * - Non-destructive closed Shadow DOM Shield Pill & Pro-gated Unmask Side-Drawer
 * - Zero raw secrets ever written into host page DOM
 * - Zero telemetry, zero external network calls
 */

import {
  AIRGAP_VERSION,
  DETECTOR_CATALOG,
  SUPPORTED_FILE_FORMATS,
  activateAndValidatePolarLicense,
  base64ToBytes,
  bytesToBase64,
  createVault,
  detectFileFormat,
  detectSecrets,
  rehydrateFile,
  sanitizeFile,
  sha256Hex,
  validatePolarLicense,
} from '../core/index.js';
import {
  buildUnmaskOverlayData,
  handleFileDropSync,
  interceptPastePayload,
  isNodeEditable,
  isSupportedInlineDropFile,
} from './dom_engine.js';

const CONTENT_HOST_ID = 'airgappaste-shadow-host';
const CONTENT_PRO_UPGRADE_URL = 'https://buy.polar.sh/airgappaste-pro';
const CONTENT_VAULT_SESSION_KEY = 'airgap_vault_session_v1';
const CONTENT_VAULT_META_LOCAL_KEY = 'airgap_vault_meta_v1';
const CONTENT_SETTINGS_LOCAL_KEY = 'airgap_settings_v1';
const CONTENT_LICENSE_LOCAL_KEY = 'airgap_license_v1';

const CONTENT_CORE_API = Object.freeze({
  AIRGAP_VERSION,
  DETECTOR_CATALOG,
  SUPPORTED_FILE_FORMATS,
  createVault,
  detectSecrets,
  detectFileFormat,
  sanitizeFile,
  rehydrateFile,
  sha256Hex,
  base64ToBytes,
  bytesToBase64,
  activateAndValidatePolarLicense,
  validatePolarLicense,
  interceptPastePayload,
  isNodeEditable,
  buildUnmaskOverlayData,
  handleFileDropSync,
  isSupportedInlineDropFile,
});

if (typeof window !== 'undefined') {
  window.__AIRGAP_CORE__ = CONTENT_CORE_API;
}
if (typeof globalThis !== 'undefined') {
  globalThis.__AIRGAP_CORE__ = CONTENT_CORE_API;
}

function contentGetExtApi() {
  if (typeof browser !== 'undefined' && browser && browser.runtime) {
    return browser;
  }
  if (typeof chrome !== 'undefined' && chrome && chrome.runtime) {
    return chrome;
  }
  return null;
}

function contentSendMessage(payload) {
  const extApi = contentGetExtApi();
  if (!extApi || !extApi.runtime || typeof extApi.runtime.sendMessage !== 'function') {
    return Promise.resolve(null);
  }
  try {
    const maybePromise = extApi.runtime.sendMessage(payload);
    if (maybePromise && typeof maybePromise.then === 'function') {
      return maybePromise.catch(() => null);
    }
    return Promise.resolve(maybePromise || null);
  } catch (_err) {
    return Promise.resolve(null);
  }
}

function contentCopyText(text) {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  }
  return Promise.resolve(false);
}

function contentSafeLocalFlag(key) {
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch (_err) {
    return null;
  }
}

function contentFormatCountsSummary(counts) {
  if (!counts || typeof counts !== 'object') return '';
  const parts = [];
  for (const [cat, count] of Object.entries(counts)) {
    if (count > 0) parts.push(`${cat}: ${count}`);
  }
  return parts.join(', ');
}

function contentIsProLicense(license) {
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

function contentCreateShadowStyles() {
  return [
    ':host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #e2e8f0; }',
    '* { box-sizing: border-box; }',
    '.ag-wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }',
    '.ag-pill { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 999px; background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(16, 185, 129, 0.45); color: #f8fafc; font-size: 12px; font-weight: 600; cursor: pointer; box-shadow: 0 10px 25px rgba(2, 6, 23, 0.45); transition: border-color 0.15s ease, transform 0.15s ease; }',
    '.ag-pill:hover { border-color: #34d399; transform: translateY(-1px); }',
    '.ag-pill.ag-paused { border-color: rgba(148, 163, 184, 0.4); opacity: 0.82; }',
    '.ag-dot { width: 8px; height: 8px; border-radius: 50%; background: #10b981; box-shadow: 0 0 8px rgba(16, 185, 129, 0.85); flex-shrink: 0; }',
    '.ag-pill.ag-paused .ag-dot { background: #94a3b8; box-shadow: none; }',
    '.ag-badge { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.35); border-radius: 999px; padding: 1px 7px; font-size: 11px; font-weight: 700; }',
    '.ag-unmask-chip { background: #10b981; color: #022c22; border-radius: 999px; padding: 2px 8px; font-size: 11px; font-weight: 700; }',
    '.ag-toast { max-width: 340px; padding: 10px 12px; border-radius: 10px; background: rgba(15, 23, 42, 0.98); border: 1px solid rgba(16, 185, 129, 0.55); color: #e2e8f0; font-size: 12px; line-height: 1.45; box-shadow: 0 12px 28px rgba(2, 6, 23, 0.55); }',
    '.ag-toast.ag-warn { border-color: rgba(245, 158, 11, 0.7); }',
    '.ag-toast-title { font-weight: 700; color: #6ee7b7; margin-bottom: 3px; }',
    '.ag-toast.ag-warn .ag-toast-title { color: #fcd34d; }',
    '.ag-toast-actions { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }',
    '.ag-drawer { width: 390px; max-width: calc(100vw - 32px); max-height: 74vh; display: none; flex-direction: column; border-radius: 14px; background: #0f172a; border: 1px solid rgba(51, 65, 85, 0.95); box-shadow: 0 20px 50px rgba(2, 6, 23, 0.65); overflow: hidden; }',
    '.ag-drawer.ag-open { display: flex; }',
    '.ag-drawer-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; background: #020617; border-bottom: 1px solid #1e293b; }',
    '.ag-drawer-title { font-size: 13px; font-weight: 700; color: #f8fafc; display: flex; align-items: center; gap: 8px; }',
    '.ag-drawer-sub { font-size: 11px; color: #6ee7b7; padding: 7px 14px; background: rgba(16, 185, 129, 0.08); border-bottom: 1px solid #1e293b; display: flex; align-items: center; justify-content: space-between; gap: 8px; }',
    '.ag-drawer-body { padding: 12px 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; max-height: 46vh; }',
    '.ag-empty { color: #94a3b8; font-size: 12px; line-height: 1.5; padding: 14px 8px; text-align: center; }',
    '.ag-entry { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }',
    '.ag-entry-meta { display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: #94a3b8; }',
    '.ag-entry-text { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.45; color: #f1f5f9; max-height: 180px; overflow-y: auto; }',
    '.ag-pro-gate { background: linear-gradient(160deg, rgba(16, 185, 129, 0.14), rgba(15, 23, 42, 0.96)); border: 1px solid rgba(245, 158, 11, 0.55); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }',
    '.ag-pro-pill { align-self: flex-start; background: rgba(245, 158, 11, 0.2); border: 1px solid rgba(245, 158, 11, 0.55); color: #fcd34d; border-radius: 999px; padding: 2px 8px; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }',
    '.ag-pro-title { font-size: 13px; font-weight: 700; color: #f8fafc; }',
    '.ag-pro-desc { font-size: 12px; color: #cbd5e1; line-height: 1.45; }',
    '.ag-pro-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }',
    '.ag-drawer-foot { padding: 10px 14px; background: #020617; border-top: 1px solid #1e293b; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }',
    '.ag-btn { appearance: none; border: 1px solid #334155; background: #1e293b; color: #f8fafc; border-radius: 8px; padding: 6px 10px; font-size: 11px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; gap: 4px; }',
    '.ag-btn:hover { background: #334155; }',
    '.ag-btn:disabled { opacity: 0.45; cursor: not-allowed; }',
    '.ag-btn-primary { background: #10b981; border-color: #10b981; color: #022c22; }',
    '.ag-btn-primary:hover { background: #34d399; border-color: #34d399; }',
    '.ag-btn-danger { border-color: rgba(239, 68, 68, 0.5); color: #fca5a5; }',
    '.ag-btn-danger:hover { background: rgba(239, 68, 68, 0.16); }',
    '.ag-close { appearance: none; border: none; background: transparent; color: #94a3b8; font-size: 16px; line-height: 1; cursor: pointer; padding: 2px 6px; }',
    '.ag-close:hover { color: #f8fafc; }',
    '.ag-hidden { display: none !important; }',
  ].join('\n');
}

function contentInitRuntime() {
  if (typeof document === 'undefined') return;
  if (typeof window !== 'undefined' && window.__AIRGAP_CONTENT_INITIALIZED__) return;
  if (typeof window !== 'undefined') {
    window.__AIRGAP_CONTENT_INITIALIZED__ = true;
  }

  const dispatchedDropEvents = typeof WeakSet === 'function' ? new WeakSet() : null;

  const state = {
    enabled: true,
    settingsEnableApac: true,
    settingsCustomTerms: [],
    settingsCustomPatterns: [],
    license: { active: false, tier: 'free', status: 'free' },
    isPro: false,
    tier: 'free',
    vaultEpoch: 0,
    drawerOpen: false,
    lastOverlay: { entries: [], combinedRestored: '', totalRestored: 0 },
    isDispatchingSanitizedDrop: false,
    scanTimer: null,
    toastTimer: null,
  };

  // Start fail-closed in Free mode until a verified Polar Pro license is loaded
  const vault = createVault({
    enableApac: false,
    customTerms: [],
    customPatterns: [],
    disabledCategories: ['IBAN'],
  });

  // Guard optional localStorage check without throwing in sandboxed iframes/VMs
  const storedUiPref = contentSafeLocalFlag('airgappaste_ui_collapsed');
  if (storedUiPref === 'open') {
    state.drawerOpen = false;
  }

  const ui = {
    mounted: false,
    shadow: null,
    wrap: null,
    pill: null,
    pillCount: null,
    pillUnmask: null,
    drawer: null,
    drawerBody: null,
    drawerStatus: null,
    copyAllBtn: null,
    upgradeLink: null,
    toast: null,
  };

  function applyEffectiveVaultConfig() {
    state.isPro = contentIsProLicense(state.license);
    state.tier = state.isPro ? 'pro' : 'free';
    vault.updateConfig({
      enableApac: state.isPro ? state.settingsEnableApac : false,
      customTerms: state.isPro ? state.settingsCustomTerms : [],
      customPatterns: state.isPro ? state.settingsCustomPatterns : [],
      disabledCategories: state.isPro ? [] : ['IBAN'],
    });
  }

  function handleVaultCleared(nextEpoch) {
    if (
      typeof nextEpoch === 'number' &&
      Number.isFinite(nextEpoch) &&
      nextEpoch > state.vaultEpoch
    ) {
      state.vaultEpoch = nextEpoch;
    }
    vault.clear();
    state.lastOverlay = { entries: [], combinedRestored: '', totalRestored: 0 };
    renderDrawerEntries();
    updateUiStatus();
  }

  function applySettingsPayload(settings) {
    if (!settings || typeof settings !== 'object') return;
    state.enabled = settings.enabled !== false;
    state.settingsEnableApac = settings.enableApac !== false;
    state.settingsCustomTerms = Array.isArray(settings.customTerms) ? settings.customTerms : [];
    state.settingsCustomPatterns = Array.isArray(settings.customPatterns)
      ? settings.customPatterns
      : [];
    applyEffectiveVaultConfig();
    updateUiStatus();
  }

  function applyLicensePayload(license) {
    state.license =
      license && typeof license === 'object'
        ? license
        : { active: false, tier: 'free', status: 'free' };
    applyEffectiveVaultConfig();
    renderDrawerEntries();
    updateUiStatus();
  }

  function applySyncedVaultState(vaultState, incomingEpoch) {
    const resolvedEpoch =
      typeof incomingEpoch === 'number' && Number.isFinite(incomingEpoch)
        ? incomingEpoch
        : vaultState &&
            typeof vaultState.vaultEpoch === 'number' &&
            Number.isFinite(vaultState.vaultEpoch)
          ? vaultState.vaultEpoch
          : state.vaultEpoch;

    if (resolvedEpoch < state.vaultEpoch) {
      return;
    }

    const epochAdvanced = resolvedEpoch > state.vaultEpoch;
    if (epochAdvanced) {
      state.vaultEpoch = resolvedEpoch;
    }

    const entries = vaultState && Array.isArray(vaultState.entries) ? vaultState.entries : [];
    if (!vaultState || entries.length === 0) {
      if (epochAdvanced || vaultState === null || (vaultState && vaultState.lastClearedAt)) {
        handleVaultCleared(resolvedEpoch);
      }
      return;
    }

    vault.clear();
    vault.importState(vaultState);
    updateUiStatus();
    if (vault.hasTokens()) {
      scheduleOverlayScan();
    } else {
      state.lastOverlay = { entries: [], combinedRestored: '', totalRestored: 0 };
      renderDrawerEntries();
    }
  }

  function syncVaultToBackground() {
    const epochSent = state.vaultEpoch;
    return contentSendMessage({
      type: 'AIRGAP_SYNC_VAULT',
      vaultEpoch: epochSent,
      vaultState: vault.exportState(),
    }).then((resp) => {
      if (!resp || typeof resp !== 'object') return resp;
      if (resp.stale) {
        applySyncedVaultState(resp.vaultState || null, resp.vaultEpoch);
        return resp;
      }
      if (resp.ok && resp.vaultState) {
        applySyncedVaultState(resp.vaultState, resp.vaultEpoch);
      }
      return resp;
    });
  }

  function hydrateFromBackground() {
    return contentSendMessage({ type: 'AIRGAP_GET_STATE' }).then((resp) => {
      if (!resp || !resp.ok) return;
      if (
        typeof resp.vaultEpoch === 'number' &&
        Number.isFinite(resp.vaultEpoch) &&
        resp.vaultEpoch > state.vaultEpoch
      ) {
        state.vaultEpoch = resp.vaultEpoch;
      }
      if (resp.license && typeof resp.license === 'object') {
        state.license = resp.license;
      }
      if (resp.settings && typeof resp.settings === 'object') {
        applySettingsPayload(resp.settings);
      } else {
        applyEffectiveVaultConfig();
      }
      if (resp.vaultState && typeof resp.vaultState === 'object') {
        applySyncedVaultState(resp.vaultState, resp.vaultEpoch);
      } else {
        renderDrawerEntries();
        updateUiStatus();
      }
    });
  }

  function clearToast() {
    if (state.toastTimer && typeof clearTimeout === 'function') {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    if (ui.toast && ui.toast.parentNode && typeof ui.toast.parentNode.removeChild === 'function') {
      ui.toast.parentNode.removeChild(ui.toast);
    }
    ui.toast = null;
  }

  function showToast(title, detail, options = {}) {
    if (!ui.mounted || !ui.wrap || typeof document.createElement !== 'function') return;
    clearToast();

    const toast = document.createElement('div');
    toast.className = options.warn ? 'ag-toast ag-warn' : 'ag-toast';

    const titleEl = document.createElement('div');
    titleEl.className = 'ag-toast-title';
    titleEl.textContent = title;
    toast.appendChild(titleEl);

    const msgEl = document.createElement('div');
    msgEl.textContent = detail;
    toast.appendChild(msgEl);

    if (options.showWorkbenchAction) {
      const actions = document.createElement('div');
      actions.className = 'ag-toast-actions';

      const wbBtn = document.createElement('button');
      wbBtn.type = 'button';
      wbBtn.className = 'ag-btn ag-btn-primary';
      wbBtn.textContent = 'Open in AirgapPaste Workbench';
      if (typeof wbBtn.addEventListener === 'function') {
        wbBtn.addEventListener('click', () => {
          openWorkbenchTab();
          clearToast();
        });
      }
      actions.appendChild(wbBtn);

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'ag-btn';
      dismissBtn.textContent = 'Dismiss';
      if (typeof dismissBtn.addEventListener === 'function') {
        dismissBtn.addEventListener('click', clearToast);
      }
      actions.appendChild(dismissBtn);

      toast.appendChild(actions);
    }

    if (typeof ui.wrap.insertBefore === 'function' && ui.pill) {
      ui.wrap.insertBefore(toast, ui.pill);
    } else {
      ui.wrap.appendChild(toast);
    }
    ui.toast = toast;

    if (!options.sticky && typeof setTimeout === 'function') {
      state.toastTimer = setTimeout(clearToast, options.durationMs || 4500);
    }
  }

  function openWorkbenchTab() {
    contentSendMessage({ type: 'AIRGAP_OPEN_WORKBENCH' }).then((resp) => {
      if (resp && resp.ok && resp.opened) return;
      const extApi = contentGetExtApi();
      if (
        extApi &&
        extApi.runtime &&
        typeof extApi.runtime.getURL === 'function' &&
        typeof window !== 'undefined' &&
        typeof window.open === 'function'
      ) {
        window.open(extApi.runtime.getURL('workbench.html'), '_blank', 'noopener');
      }
    });
  }

  function collectReadOnlyTextNodes() {
    const root = document.body;
    if (!root) return [];
    const nodes = [];

    if (typeof document.createTreeWalker === 'function') {
      const filterShowText = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
      const walker = document.createTreeWalker(root, filterShowText, null);
      let current = walker.nextNode();
      while (current) {
        const parent = current.parentElement;
        const tag = parent && typeof parent.tagName === 'string' ? parent.tagName.toUpperCase() : '';
        if (
          tag !== 'SCRIPT' &&
          tag !== 'STYLE' &&
          tag !== 'NOSCRIPT' &&
          tag !== 'TEMPLATE' &&
          (!parent || parent.id !== CONTENT_HOST_ID) &&
          !isNodeEditable(current)
        ) {
          nodes.push(current);
        }
        current = walker.nextNode();
      }
      return nodes;
    }

    // Minimal recursive fallback if createTreeWalker is unavailable
    const walk = (el) => {
      if (!el || el.id === CONTENT_HOST_ID) return;
      if (el.nodeType === 3) {
        if (!isNodeEditable(el)) nodes.push(el);
        return;
      }
      const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return;
      const children = el.childNodes;
      if (children && children.length) {
        for (let i = 0; i < children.length; i++) {
          walk(children[i]);
        }
      }
    };
    walk(root);
    return nodes;
  }

  function refreshOverlayData() {
    if (!vault.hasTokens()) {
      state.lastOverlay = { entries: [], combinedRestored: '', totalRestored: 0 };
      renderDrawerEntries();
      updateUiStatus();
      return;
    }
    const textNodes = collectReadOnlyTextNodes();
    state.lastOverlay = buildUnmaskOverlayData(textNodes, vault);
    renderDrawerEntries();
    updateUiStatus();
  }

  function scheduleOverlayScan() {
    if (typeof setTimeout !== 'function') {
      refreshOverlayData();
      return;
    }
    if (state.scanTimer && typeof clearTimeout === 'function') {
      clearTimeout(state.scanTimer);
    }
    state.scanTimer = setTimeout(() => {
      state.scanTimer = null;
      refreshOverlayData();
    }, 380);
  }

  function renderDrawerEntries() {
    if (!ui.mounted || !ui.drawerBody) return;
    while (ui.drawerBody.firstChild) {
      ui.drawerBody.removeChild(ui.drawerBody.firstChild);
    }

    const entries = state.lastOverlay.entries || [];
    const totalDetected = state.lastOverlay.totalRestored || 0;

    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ag-empty';
      empty.textContent = vault.hasTokens()
        ? 'No redacted tokens detected in AI responses yet. When the AI replies with tokens like [EMAIL_01], they will be detected privately here without touching the page DOM.'
        : 'Paste sensitive text or code into this AI chat. AirgapPaste replaces secrets locally before submission without leaking raw values into the page DOM.';
      ui.drawerBody.appendChild(empty);
      return;
    }

    // Free Tier: show detected token count + clean Pro Upgrade banner (NEVER reveal unmasked secrets!)
    if (!state.isPro) {
      const gate = document.createElement('div');
      gate.className = 'ag-pro-gate';

      const pill = document.createElement('span');
      pill.className = 'ag-pro-pill';
      pill.textContent = 'PRO FEATURE';
      gate.appendChild(pill);

      const countLine = document.createElement('div');
      countLine.className = 'ag-pro-title';
      countLine.textContent = `${totalDetected} protected token${totalDetected === 1 ? '' : 's'} detected in ${entries.length} AI reply block${entries.length === 1 ? '' : 's'}`;
      gate.appendChild(countLine);

      const desc = document.createElement('div');
      desc.className = 'ag-pro-desc';
      desc.textContent =
        'Unlock Local Unmask Drawer & 1-Click Copy Re-Hydrated — $19 Lifetime. Restored values stay 100% isolated inside this closed Shadow DOM drawer so host page scripts never see raw secrets.';
      gate.appendChild(desc);

      const actions = document.createElement('div');
      actions.className = 'ag-pro-actions';

      const cta = document.createElement('a');
      cta.className = 'ag-btn ag-btn-primary';
      cta.href = CONTENT_PRO_UPGRADE_URL;
      cta.target = '_blank';
      cta.rel = 'noopener noreferrer';
      cta.textContent = 'Unlock Local Unmask Drawer & 1-Click Copy Re-Hydrated — $19 Lifetime';
      actions.appendChild(cta);

      const wbAction = document.createElement('button');
      wbAction.type = 'button';
      wbAction.className = 'ag-btn';
      wbAction.textContent = 'Activate License / Workbench';
      if (typeof wbAction.addEventListener === 'function') {
        wbAction.addEventListener('click', openWorkbenchTab);
      }
      actions.appendChild(wbAction);

      gate.appendChild(actions);
      ui.drawerBody.appendChild(gate);

      entries.forEach((entry, idx) => {
        const card = document.createElement('div');
        card.className = 'ag-entry';
        const meta = document.createElement('div');
        meta.className = 'ag-entry-meta';
        const label = document.createElement('span');
        label.textContent = `Block #${idx + 1} · ${entry.replacedCount} token${entry.replacedCount === 1 ? '' : 's'} detected (Pro to unmask)`;
        meta.appendChild(label);
        card.appendChild(meta);
        ui.drawerBody.appendChild(card);
      });
      return;
    }

    // Pro Tier: full local restored text & 1-Click Copy Re-Hydrated inside Closed Shadow DOM
    entries.forEach((entry, idx) => {
      const card = document.createElement('div');
      card.className = 'ag-entry';

      const meta = document.createElement('div');
      meta.className = 'ag-entry-meta';

      const label = document.createElement('span');
      label.textContent = `Block #${idx + 1} · ${entry.replacedCount} token${entry.replacedCount === 1 ? '' : 's'} restored`;
      meta.appendChild(label);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ag-btn ag-btn-primary';
      copyBtn.textContent = 'Copy Re-Hydrated';
      if (typeof copyBtn.addEventListener === 'function') {
        copyBtn.addEventListener('click', () => {
          if (!state.isPro) return;
          contentCopyText(entry.restoredText).then((ok) => {
            copyBtn.textContent = ok ? 'Copied!' : 'Copy Failed';
            if (typeof setTimeout === 'function') {
              setTimeout(() => {
                copyBtn.textContent = 'Copy Re-Hydrated';
              }, 1600);
            }
          });
        });
      }
      meta.appendChild(copyBtn);
      card.appendChild(meta);

      const pre = document.createElement('pre');
      pre.className = 'ag-entry-text';
      pre.textContent = entry.restoredText;
      card.appendChild(pre);

      ui.drawerBody.appendChild(card);
    });
  }

  function updateUiStatus() {
    if (!ui.mounted) return;
    const stats = vault.getStats();
    if (ui.pill) {
      if (state.enabled) {
        ui.pill.classList.remove('ag-paused');
      } else {
        ui.pill.classList.add('ag-paused');
      }
    }
    if (ui.pillCount) {
      ui.pillCount.textContent = `${stats.totalRedacted} redacted`;
    }
    if (ui.pillUnmask) {
      const n = state.lastOverlay.totalRestored || 0;
      ui.pillUnmask.textContent = n > 0 ? (state.isPro ? `Unmask (${n})` : `Tokens (${n})`) : 'Drawer';
    }
    if (ui.drawerStatus) {
      const tierTag = state.isPro ? 'Pro' : 'Free';
      ui.drawerStatus.textContent = `${tierTag} · 0 raw secrets in host DOM · ${stats.uniqueSecrets} vault key${stats.uniqueSecrets === 1 ? '' : 's'}`;
    }
    if (ui.copyAllBtn) {
      ui.copyAllBtn.disabled = !state.isPro || !state.lastOverlay.combinedRestored;
      ui.copyAllBtn.textContent = state.isPro ? 'Copy All Re-Hydrated' : 'Copy Re-Hydrated (Pro)';
    }
    if (ui.upgradeLink) {
      if (state.isPro) {
        ui.upgradeLink.classList.add('ag-hidden');
      } else {
        ui.upgradeLink.classList.remove('ag-hidden');
      }
    }
    if (ui.drawer) {
      if (state.drawerOpen) {
        ui.drawer.classList.add('ag-open');
      } else {
        ui.drawer.classList.remove('ag-open');
      }
    }
  }

  function mountShieldUi() {
    if (ui.mounted || !document.body || typeof document.createElement !== 'function') return;
    if (typeof document.getElementById === 'function' && document.getElementById(CONTENT_HOST_ID)) return;

    const host = document.createElement('div');
    host.id = CONTENT_HOST_ID;
    host.setAttribute('data-airgappaste', 'shadow-root');

    const shadow = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'closed' }) : null;
    if (!shadow) return;

    const styleEl = document.createElement('style');
    styleEl.textContent = contentCreateShadowStyles();
    shadow.appendChild(styleEl);

    const wrap = document.createElement('div');
    wrap.className = 'ag-wrap';

    // Closed Shadow DOM Unmask Side-Drawer
    const drawer = document.createElement('section');
    drawer.className = 'ag-drawer';
    drawer.setAttribute('aria-label', 'AirgapPaste Isolated Unmask Drawer');

    const head = document.createElement('div');
    head.className = 'ag-drawer-head';

    const title = document.createElement('div');
    title.className = 'ag-drawer-title';
    const titleDot = document.createElement('span');
    titleDot.className = 'ag-dot';
    title.appendChild(titleDot);
    const titleText = document.createElement('span');
    titleText.textContent = 'AirgapPaste Unmask Drawer';
    title.appendChild(titleText);
    head.appendChild(title);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-close';
    closeBtn.setAttribute('aria-label', 'Close drawer');
    closeBtn.textContent = '×';
    if (typeof closeBtn.addEventListener === 'function') {
      closeBtn.addEventListener('click', () => {
        state.drawerOpen = false;
        updateUiStatus();
      });
    }
    head.appendChild(closeBtn);
    drawer.appendChild(head);

    const sub = document.createElement('div');
    sub.className = 'ag-drawer-sub';
    const statusText = document.createElement('span');
    statusText.textContent = 'Free · 0 raw secrets in host DOM';
    sub.appendChild(statusText);

    const rescanBtn = document.createElement('button');
    rescanBtn.type = 'button';
    rescanBtn.className = 'ag-btn';
    rescanBtn.textContent = 'Rescan';
    if (typeof rescanBtn.addEventListener === 'function') {
      rescanBtn.addEventListener('click', refreshOverlayData);
    }
    sub.appendChild(rescanBtn);
    drawer.appendChild(sub);

    const body = document.createElement('div');
    body.className = 'ag-drawer-body';
    drawer.appendChild(body);

    const foot = document.createElement('div');
    foot.className = 'ag-drawer-foot';

    const copyAllBtn = document.createElement('button');
    copyAllBtn.type = 'button';
    copyAllBtn.className = 'ag-btn ag-btn-primary';
    copyAllBtn.textContent = 'Copy Re-Hydrated (Pro)';
    copyAllBtn.disabled = true;
    if (typeof copyAllBtn.addEventListener === 'function') {
      copyAllBtn.addEventListener('click', () => {
        if (!state.isPro || !state.lastOverlay.combinedRestored) return;
        contentCopyText(state.lastOverlay.combinedRestored).then((ok) => {
          copyAllBtn.textContent = ok ? 'Copied All!' : 'Copy Failed';
          if (typeof setTimeout === 'function') {
            setTimeout(() => {
              copyAllBtn.textContent = state.isPro
                ? 'Copy All Re-Hydrated'
                : 'Copy Re-Hydrated (Pro)';
            }, 1600);
          }
        });
      });
    }
    foot.appendChild(copyAllBtn);

    const wbBtn = document.createElement('button');
    wbBtn.type = 'button';
    wbBtn.className = 'ag-btn';
    wbBtn.textContent = 'File Workbench';
    if (typeof wbBtn.addEventListener === 'function') {
      wbBtn.addEventListener('click', openWorkbenchTab);
    }
    foot.appendChild(wbBtn);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ag-btn ag-btn-danger';
    clearBtn.textContent = 'Clear Vault';
    if (typeof clearBtn.addEventListener === 'function') {
      clearBtn.addEventListener('click', () => {
        vault.clear();
        state.lastOverlay = { entries: [], combinedRestored: '', totalRestored: 0 };
        contentSendMessage({ type: 'AIRGAP_CLEAR_VAULT' }).then((resp) => {
          if (resp && typeof resp.vaultEpoch === 'number' && resp.vaultEpoch > state.vaultEpoch) {
            state.vaultEpoch = resp.vaultEpoch;
          }
        });
        renderDrawerEntries();
        updateUiStatus();
      });
    }
    foot.appendChild(clearBtn);

    const upgradeLink = document.createElement('a');
    upgradeLink.className = 'ag-btn';
    upgradeLink.href = CONTENT_PRO_UPGRADE_URL;
    upgradeLink.target = '_blank';
    upgradeLink.rel = 'noopener noreferrer';
    upgradeLink.textContent = 'Upgrade Pro';
    foot.appendChild(upgradeLink);

    drawer.appendChild(foot);
    wrap.appendChild(drawer);

    // Floating Minimal Shield Status Pill
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'ag-pill';
    pill.setAttribute('aria-label', 'Toggle AirgapPaste Unmask Drawer');

    const pillDot = document.createElement('span');
    pillDot.className = 'ag-dot';
    pill.appendChild(pillDot);

    const pillName = document.createElement('span');
    pillName.textContent = 'AirgapPaste';
    pill.appendChild(pillName);

    const pillCount = document.createElement('span');
    pillCount.className = 'ag-badge';
    pillCount.textContent = '0 redacted';
    pill.appendChild(pillCount);

    const pillUnmask = document.createElement('span');
    pillUnmask.className = 'ag-unmask-chip';
    pillUnmask.textContent = 'Drawer';
    pill.appendChild(pillUnmask);

    if (typeof pill.addEventListener === 'function') {
      pill.addEventListener('click', () => {
        state.drawerOpen = !state.drawerOpen;
        if (state.drawerOpen) {
          refreshOverlayData();
        } else {
          updateUiStatus();
        }
      });
    }
    wrap.appendChild(pill);

    shadow.appendChild(wrap);
    document.body.appendChild(host);

    ui.mounted = true;
    ui.shadow = shadow;
    ui.wrap = wrap;
    ui.pill = pill;
    ui.pillCount = pillCount;
    ui.pillUnmask = pillUnmask;
    ui.drawer = drawer;
    ui.drawerBody = body;
    ui.drawerStatus = statusText;
    ui.copyAllBtn = copyAllBtn;
    ui.upgradeLink = upgradeLink;

    renderDrawerEntries();
    updateUiStatus();

    // Observe streamed AI responses non-destructively once document.body is ready
    if (typeof MutationObserver === 'function' && document.body) {
      const observer = new MutationObserver(() => {
        if (vault.hasTokens()) {
          scheduleOverlayScan();
        }
      });
      try {
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      } catch (_err) {
        // Ignored in minimal mock DOM environments
      }
    }
  }

  function setNativeControlValue(element, nextValue, tag) {
    let nativeSetter = null;
    try {
      if (
        tag === 'TEXTAREA' &&
        typeof HTMLTextAreaElement !== 'undefined' &&
        HTMLTextAreaElement.prototype
      ) {
        nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set || null;
      } else if (
        tag === 'INPUT' &&
        typeof HTMLInputElement !== 'undefined' &&
        HTMLInputElement.prototype
      ) {
        nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set || null;
      }
    } catch (_err) {
      nativeSetter = null;
    }

    if (typeof nativeSetter === 'function') {
      try {
        nativeSetter.call(element, nextValue);
        return;
      } catch (_err) {
        // Safe fallback when prototype setter rejects non-native mock elements
      }
    }
    element.value = nextValue;
  }

  function insertSanitizedTextIntoTarget(target, sanitizedText) {
    const active = target || (typeof document !== 'undefined' ? document.activeElement : null);
    if (!active) return;

    const tag = typeof active.tagName === 'string' ? active.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const currentVal = typeof active.value === 'string' ? active.value : '';
      const start =
        typeof active.selectionStart === 'number' ? active.selectionStart : currentVal.length;
      const end = typeof active.selectionEnd === 'number' ? active.selectionEnd : start;
      const nextVal = currentVal.slice(0, start) + sanitizedText + currentVal.slice(end);
      setNativeControlValue(active, nextVal, tag);
      const nextPos = start + sanitizedText.length;
      if (typeof active.setSelectionRange === 'function') {
        active.setSelectionRange(nextPos, nextPos);
      }
      if (typeof Event === 'function' && typeof active.dispatchEvent === 'function') {
        active.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }

    // ContentEditable editors (ProseMirror, Quill, Lexical, React)
    if (typeof document.execCommand === 'function') {
      try {
        if (document.execCommand('insertText', false, sanitizedText)) {
          return;
        }
      } catch (_err) {
        // Fall through to Selection API
      }
    }

    if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const textNode =
          typeof document.createTextNode === 'function'
            ? document.createTextNode(sanitizedText)
            : null;
        if (textNode) {
          range.insertNode(textNode);
          range.setStartAfter(textNode);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    }
    if (typeof Event === 'function' && typeof active.dispatchEvent === 'function') {
      active.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function dispatchSanitizedDropEvent(dropTarget, sanitizedFiles) {
    if (
      typeof DataTransfer !== 'function' ||
      typeof File !== 'function' ||
      typeof DragEvent !== 'function' ||
      !dropTarget ||
      typeof dropTarget.dispatchEvent !== 'function'
    ) {
      return false;
    }
    const dt = new DataTransfer();
    for (const sf of sanitizedFiles) {
      dt.items.add(new File([sf.text], sf.name, { type: sf.type || 'text/plain' }));
    }
    const cleanDrop = new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
    });
    if (dispatchedDropEvents) {
      dispatchedDropEvents.add(cleanDrop);
    }
    state.isDispatchingSanitizedDrop = true;
    try {
      dropTarget.dispatchEvent(cleanDrop);
      return true;
    } finally {
      state.isDispatchingSanitizedDrop = false;
    }
  }

  function contentHandlePaste(event) {
    if (!state.enabled) return;
    if (!event || !event.clipboardData || typeof event.clipboardData.getData !== 'function') return;

    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const target =
      event.target && isNodeEditable(event.target)
        ? event.target
        : activeEl && isNodeEditable(activeEl)
          ? activeEl
          : null;
    if (!target) return;

    const rawText = event.clipboardData.getData('text/plain');
    if (!rawText) return;

    const result = interceptPastePayload(rawText, vault);
    if (!result.intercepted) return;

    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();

    insertSanitizedTextIntoTarget(target, result.sanitizedText);
    syncVaultToBackground();
    updateUiStatus();
    scheduleOverlayScan();

    const summary = contentFormatCountsSummary(result.counts);
    showToast(
      `Shielded ${result.matches.length} item${result.matches.length === 1 ? '' : 's'} locally`,
      summary
        ? `Redacted before paste (${summary}). Zero raw secrets left your browser.`
        : 'Redacted locally before paste.',
    );
  }

  function contentHandleDrop(event) {
    if (!state.enabled) return;
    if (state.isDispatchingSanitizedDrop) return;
    if (dispatchedDropEvents && event && typeof event === 'object' && dispatchedDropEvents.has(event)) {
      return;
    }
    if (
      !event ||
      !event.dataTransfer ||
      !event.dataTransfer.files ||
      event.dataTransfer.files.length === 0
    ) {
      return;
    }

    // Fail-closed: synchronously cancel the user's raw drop immediately (zero race!)
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();

    const files = Array.from(event.dataTransfer.files);
    const dropTarget = event.target || (typeof document !== 'undefined' ? document.activeElement || document.body : null);

    const unsupportedNames = [];
    let hasAsyncInlineFile = false;
    for (const file of files) {
      const safeName = file && typeof file.name === 'string' && file.name ? file.name : 'unnamed-file';
      if (!isSupportedInlineDropFile(file)) {
        unsupportedNames.push(safeName);
      } else if (typeof file.text === 'function') {
        hasAsyncInlineFile = true;
      }
    }

    // Binary or unsupported formats (DOCX, XLSX, PDF, etc.) -> fail-closed block + Workbench toast
    if (unsupportedNames.length > 0) {
      const names = unsupportedNames.slice(0, 3).join(', ');
      const extra =
        unsupportedNames.length > 3 ? ` (+${unsupportedNames.length - 3} more)` : '';
      showToast(
        'Fail-Closed File Intercept',
        `Blocked raw upload of ${names}${extra} so zero unredacted bytes leak. Sanitize locally in the Offline Workbench first.`,
        { warn: true, sticky: true, showWorkbenchAction: true },
      );
      return;
    }

    // Real browser File objects with async file.text() -> sanitize with full core quote-aware vault.sanitizeFile
    if (hasAsyncInlineFile) {
      const epochAtStart = state.vaultEpoch;
      (async () => {
        try {
          const sanitizedFiles = [];
          let totalRedacted = 0;
          const aggregateCounts = {};

          for (const file of files) {
            const safeName =
              file && typeof file.name === 'string' && file.name ? file.name : 'sanitized.txt';
            const rawText =
              typeof file.text === 'function' ? await file.text() : String(file.text || '');

            // Abort fail-closed if vault was cleared or shield disabled mid-read
            if (!state.enabled || state.vaultEpoch !== epochAtStart) {
              return;
            }

            const res = await vault.sanitizeFile({ name: safeName, text: rawText });
            totalRedacted += res.matches ? res.matches.length : 0;
            for (const [cat, count] of Object.entries(res.counts || {})) {
              aggregateCounts[cat] = (aggregateCounts[cat] || 0) + count;
            }
            sanitizedFiles.push({
              name: safeName,
              type: typeof file.type === 'string' && file.type ? file.type : 'text/plain',
              text: res.sanitizedText,
            });
          }

          if (!state.enabled || state.vaultEpoch !== epochAtStart) {
            return;
          }

          await syncVaultToBackground();
          updateUiStatus();
          scheduleOverlayScan();
          dispatchSanitizedDropEvent(dropTarget, sanitizedFiles);

          const summary = contentFormatCountsSummary(aggregateCounts);
          showToast(
            'Sanitized & Attached',
            totalRedacted > 0
              ? `Redacted ${totalRedacted} item${totalRedacted === 1 ? '' : 's'} across ${sanitizedFiles.length} file${sanitizedFiles.length === 1 ? '' : 's'}${summary ? ` (${summary})` : ''} before attachment.`
              : `Verified ${sanitizedFiles.length} file${sanitizedFiles.length === 1 ? '' : 's'} locally (0 secrets found) and attached.`,
          );
        } catch (_err) {
          showToast(
            'Fail-Closed File Intercept',
            'Could not sanitize dropped file inline. Open in AirgapPaste Workbench to inspect safely.',
            { warn: true, sticky: true, showWorkbenchAction: true },
          );
        }
      })();
      return;
    }

    // Synchronous inline text objects (test/mock environments carrying string `.text`)
    const dropResult = handleFileDropSync(files, vault);
    if (dropResult.sanitizedInlineFiles.length > 0 && dropResult.workbenchRequiredFiles.length === 0) {
      syncVaultToBackground();
      updateUiStatus();
      scheduleOverlayScan();
      dispatchSanitizedDropEvent(dropTarget, dropResult.sanitizedInlineFiles);
      const totalRedacted = dropResult.sanitizedInlineFiles.reduce(
        (acc, f) => acc + (f.totalRedacted || 0),
        0,
      );
      showToast(
        'Sanitized & Attached',
        totalRedacted > 0
          ? `Redacted ${totalRedacted} item${totalRedacted === 1 ? '' : 's'} across ${dropResult.sanitizedInlineFiles.length} inline file${dropResult.sanitizedInlineFiles.length === 1 ? '' : 's'} before attachment.`
          : `Verified ${dropResult.sanitizedInlineFiles.length} inline file${dropResult.sanitizedInlineFiles.length === 1 ? '' : 's'} locally and attached.`,
      );
    }
  }

  // Register synchronous capture-phase listeners immediately
  document.addEventListener('paste', contentHandlePaste, { capture: true });
  document.addEventListener('drop', contentHandleDrop, { capture: true });

  // Mount closed Shadow DOM shield UI & MutationObserver safely
  if (document.body) {
    mountShieldUi();
  } else {
    document.addEventListener('DOMContentLoaded', mountShieldUi, { once: true });
  }

  // Live propagation via storage.onChanged (works across ALL open tabs with ZERO `tabs` permission!)
  const extApi = contentGetExtApi();
  if (
    extApi &&
    extApi.storage &&
    extApi.storage.onChanged &&
    typeof extApi.storage.onChanged.addListener === 'function'
  ) {
    extApi.storage.onChanged.addListener((changes, areaName) => {
      if (!changes || typeof changes !== 'object') return;

      if (areaName === 'local' || !areaName) {
        if (Object.prototype.hasOwnProperty.call(changes, CONTENT_SETTINGS_LOCAL_KEY)) {
          applySettingsPayload(changes[CONTENT_SETTINGS_LOCAL_KEY].newValue || {});
        }
        if (Object.prototype.hasOwnProperty.call(changes, CONTENT_LICENSE_LOCAL_KEY)) {
          applyLicensePayload(changes[CONTENT_LICENSE_LOCAL_KEY].newValue || null);
        }
        if (Object.prototype.hasOwnProperty.call(changes, CONTENT_VAULT_META_LOCAL_KEY)) {
          const meta = changes[CONTENT_VAULT_META_LOCAL_KEY].newValue;
          if (
            meta &&
            typeof meta.vaultEpoch === 'number' &&
            Number.isFinite(meta.vaultEpoch) &&
            meta.vaultEpoch > state.vaultEpoch
          ) {
            handleVaultCleared(meta.vaultEpoch);
          }
        }
      }

      if (areaName === 'session' || !areaName) {
        if (Object.prototype.hasOwnProperty.call(changes, CONTENT_VAULT_SESSION_KEY)) {
          const nextVault = changes[CONTENT_VAULT_SESSION_KEY].newValue;
          if (!nextVault) {
            handleVaultCleared(state.vaultEpoch + 1);
          } else {
            applySyncedVaultState(nextVault, nextVault.vaultEpoch);
          }
        }
      }
    });
  }

  // Also listen for optional direct runtime messages if background broadcasts via tabs API
  if (
    extApi &&
    extApi.runtime &&
    extApi.runtime.onMessage &&
    typeof extApi.runtime.onMessage.addListener === 'function'
  ) {
    extApi.runtime.onMessage.addListener((message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'AIRGAP_SETTINGS_UPDATED' && message.settings) {
        applySettingsPayload(message.settings);
      } else if (message.type === 'AIRGAP_LICENSE_UPDATED') {
        applyLicensePayload(message.license || null);
      } else if (message.type === 'AIRGAP_VAULT_CLEARED') {
        const nextEpoch =
          typeof message.vaultEpoch === 'number' && Number.isFinite(message.vaultEpoch)
            ? message.vaultEpoch
            : state.vaultEpoch + 1;
        handleVaultCleared(nextEpoch);
      } else if (message.type === 'AIRGAP_VAULT_SYNCED' && message.vaultState) {
        applySyncedVaultState(message.vaultState, message.vaultEpoch);
      }
    });
  }

  hydrateFromBackground();
}

contentInitRuntime();
