/**
 * AirgapPaste Extension Offline File Workbench Controller
 * Uses core deterministic sanitizer & OOXML engine 100% locally in RAM.
 * Syncs tokens with background.js storage.session vault using monotonic vaultEpoch.
 * Enforces real Free vs Pro gating across file exports, file re-hydration, APAC/Custom rules, and Audit Receipts.
 */

import {
  AIRGAP_VERSION,
  SUPPORTED_FILE_FORMATS,
  createVault,
  detectFileFormat,
} from '../core/index.js';

const wbApi = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;

const WB_DEFAULT_POLAR_ORG_ID = 'airgappaste';
const WB_DEFAULT_POLAR_CHECKOUT_LIFETIME_URL = 'https://buy.polar.sh/airgappaste-pro';
const WB_DEFAULT_POLAR_CHECKOUT_MONTHLY_URL = 'https://buy.polar.sh/airgappaste-monthly';
const WB_FREE_PREVIEW_LIMIT = 25;

const WB_VAULT_SESSION_KEY = 'airgap_vault_session_v1';
const WB_VAULT_META_LOCAL_KEY = 'airgap_vault_meta_v1';
const WB_SETTINGS_LOCAL_KEY = 'airgap_settings_v1';
const WB_LICENSE_LOCAL_KEY = 'airgap_license_v1';

function wbBuildSampleCsv() {
  const rows = ['Row,Employee,Email,TW_ID,UBN,Notes'];
  const people = [
    ['"Lin, Alice"', 'alice.chen@acmecorp.tw', 'A123456789', '22099136', '"Project Titan Q4 review"'],
    ['"Wu, Bob"', 'bob.wu@acmecorp.tw', 'F234567898', '10458574', '"Key: ' + 'sk_' + 'live_51NxYzAbCdEfGhIjKlMnOpQrStUvWx"'],
    ['"Chen, Carol"', 'carol.chen@acmecorp.tw', 'A123456789', '22099131', '"Client Acme & Co NDA milestone"'],
    ['"Tsai, David"', 'david.tsai@acmecorp.tw', 'F234567898', '22099136', '"AWS ref AKIAIOSFODNN7EXAMPLE"'],
    ['"Huang, Eva"', 'eva.huang@acmecorp.tw', 'A123456789', '10458574', '"Phone +1 (415) 890-4421 | batch 20261220"'],
  ];
  for (let i = 1; i <= 29; i++) {
    const p = people[(i - 1) % people.length];
    rows.push(`${i},${p[0]},${p[1]},${p[2]},${p[3]},${p[4]}`);
  }
  rows.push('');
  return rows.join('\n');
}

const WB_SAMPLE_CSV = wbBuildSampleCsv();

const WB_MIME_BY_FORMAT = Object.freeze({
  csv: 'text/csv;charset=utf-8',
  tsv: 'text/tab-separated-values;charset=utf-8',
  json: 'application/json;charset=utf-8',
  yaml: 'application/yaml;charset=utf-8',
  env: 'text/plain;charset=utf-8',
  log: 'text/plain;charset=utf-8',
  sql: 'application/sql;charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain;charset=utf-8',
});

function wbIsProLicense(license) {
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

function wbSendBg(payload) {
  if (!wbApi || !wbApi.runtime || typeof wbApi.runtime.sendMessage !== 'function') {
    return Promise.resolve({ ok: false });
  }
  try {
    const res = wbApi.runtime.sendMessage(payload);
    if (res && typeof res.then === 'function') {
      return res.catch(() => ({ ok: false }));
    }
    return new Promise((resolve) => {
      wbApi.runtime.sendMessage(payload, (resp) => resolve(resp || { ok: false }));
    });
  } catch (_err) {
    return Promise.resolve({ ok: false });
  }
}

function wbById(id) {
  return typeof document !== 'undefined' ? document.getElementById(id) : null;
}

function wbParseTerms(raw) {
  return String(raw || '')
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function wbSetStatus(el, text, tone) {
  if (!el) return;
  el.textContent = text || '';
  el.className = tone ? `status-msg ${tone}` : 'status-msg';
}

function wbTriggerDownload(blob, fileName) {
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof document === 'undefined'
  ) {
    return;
  }
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  if (a.parentNode) a.parentNode.removeChild(a);
  if (typeof setTimeout === 'function') {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
}

function wbMaskSecretPreview(raw) {
  const s = String(raw || '');
  if (s.length <= 4) return '••••';
  return `${s.slice(0, 2)}${'•'.repeat(Math.min(12, s.length - 4))}${s.slice(-2)}`;
}

function wbBuildPreview(fullText, isPro) {
  const raw = String(fullText || '');
  if (!raw) {
    return { text: '(Binary archive sanitized)', totalLines: 0, shownLines: 0, truncated: false };
  }
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const split = normalized.split('\n');
  const lines = split.length > 0 && split[split.length - 1] === '' ? split.slice(0, -1) : split;
  if (isPro || lines.length <= WB_FREE_PREVIEW_LIMIT) {
    return {
      text: raw,
      totalLines: lines.length,
      shownLines: lines.length,
      truncated: false,
    };
  }
  const head = lines.slice(0, WB_FREE_PREVIEW_LIMIT).join('\n');
  const hiddenCount = lines.length - WB_FREE_PREVIEW_LIMIT;
  return {
    text: `${head}\n\n... (${hiddenCount} more row${hiddenCount === 1 ? '' : 's'}/paragraph${hiddenCount === 1 ? '' : 's'} hidden in Free preview — activate Pro to view & download the full sanitized file)`,
    totalLines: lines.length,
    shownLines: WB_FREE_PREVIEW_LIMIT,
    truncated: true,
  };
}

function wbInit() {
  if (typeof document === 'undefined') return;

  // Initialize fail-closed for Free tier until background confirms a valid Polar Pro license
  const vault = createVault({
    enableApac: false,
    customTerms: [],
    customPatterns: [],
    disabledCategories: ['IBAN'],
  });

  const wbState = {
    isPro: false,
    license: { active: false, tier: 'free', status: 'free' },
    settingsEnableApac: true,
    settingsCustomTerms: [],
    settingsCustomPatterns: [],
    organizationId: WB_DEFAULT_POLAR_ORG_ID,
    vaultEpoch: 0,
    revealSecrets: false,
    lastSanitizedFile: null,
    lastRestoredFile: null,
    lastTextOutput: '',
  };

  function applyEffectiveVaultConfig() {
    wbState.isPro = wbIsProLicense(wbState.license);
    vault.updateConfig({
      enableApac: wbState.isPro ? wbState.settingsEnableApac : false,
      customTerms: wbState.isPro ? wbState.settingsCustomTerms : [],
      customPatterns: wbState.isPro ? wbState.settingsCustomPatterns : [],
      disabledCategories: wbState.isPro ? [] : ['IBAN'],
    });
  }

  function applyVaultCleared(nextEpoch) {
    if (
      typeof nextEpoch === 'number' &&
      Number.isFinite(nextEpoch) &&
      nextEpoch > wbState.vaultEpoch
    ) {
      wbState.vaultEpoch = nextEpoch;
    }
    vault.clear();
    wbState.lastSanitizedFile = null;
    wbState.lastRestoredFile = null;
    renderVaultTable();
  }

  function applySyncedVaultState(vaultState, incomingEpoch) {
    const resolvedEpoch =
      typeof incomingEpoch === 'number' && Number.isFinite(incomingEpoch)
        ? incomingEpoch
        : vaultState &&
            typeof vaultState.vaultEpoch === 'number' &&
            Number.isFinite(vaultState.vaultEpoch)
          ? vaultState.vaultEpoch
          : wbState.vaultEpoch;

    if (resolvedEpoch < wbState.vaultEpoch) return;

    const epochAdvanced = resolvedEpoch > wbState.vaultEpoch;
    if (epochAdvanced) wbState.vaultEpoch = resolvedEpoch;

    const entries = vaultState && Array.isArray(vaultState.entries) ? vaultState.entries : [];
    if (!vaultState || entries.length === 0) {
      if (epochAdvanced || vaultState === null || (vaultState && vaultState.lastClearedAt)) {
        applyVaultCleared(resolvedEpoch);
      }
      return;
    }

    vault.clear();
    vault.importState(vaultState);
    renderVaultTable();
  }

  function syncVaultToBg() {
    return wbSendBg({
      type: 'AIRGAP_SYNC_VAULT',
      vaultEpoch: wbState.vaultEpoch,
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

  function renderProGateUi() {
    const isPro = wbState.isPro;

    const tierEl = wbById('wb-tier-badge');
    if (tierEl) {
      tierEl.textContent = isPro ? `Pro · v${AIRGAP_VERSION}` : `Free · v${AIRGAP_VERSION}`;
      tierEl.className = isPro ? 'badge badge-emerald' : 'badge';
    }

    // APAC & Custom Org Dictionary controls
    const rulesBadge = wbById('wb-rules-pro-badge');
    const apacBadge = wbById('wb-apac-pro-badge');
    const dictBadge = wbById('wb-dict-pro-badge');
    for (const badge of [rulesBadge, apacBadge, dictBadge]) {
      if (badge) {
        badge.textContent = isPro ? 'PRO UNLOCKED' : 'PRO';
        badge.className = isPro ? 'badge badge-emerald' : 'badge badge-amber';
      }
    }

    const apacEl = wbById('wb-toggle-apac');
    const termsEl = wbById('wb-custom-terms');
    const applyRulesBtn = wbById('wb-apply-rules');
    const rulesStatus = wbById('wb-rules-status');

    if (apacEl) {
      apacEl.disabled = !isPro;
      apacEl.checked = isPro ? wbState.settingsEnableApac !== false : false;
    }
    if (termsEl) {
      termsEl.disabled = !isPro;
      termsEl.value = wbState.settingsCustomTerms.join(', ');
    }
    if (applyRulesBtn) {
      applyRulesBtn.disabled = !isPro;
      applyRulesBtn.textContent = isPro ? 'Apply Rules' : 'Apply Rules (Pro)';
    }
    if (rulesStatus) {
      if (!isPro) {
        wbSetStatus(
          rulesStatus,
          'Pro feature — activate a Polar Pro license below to unlock APAC ID/UBN & Custom Org Dictionary.',
          'warn',
        );
      } else {
        wbSetStatus(
          rulesStatus,
          `Pro unlocked — APAC ${wbState.settingsEnableApac ? 'ON' : 'OFF'} · ${wbState.settingsCustomTerms.length} custom term${wbState.settingsCustomTerms.length === 1 ? '' : 's'}.`,
          'ok',
        );
      }
    }

    // File download & Audit Receipt controls
    const dlSanBtn = wbById('wb-download-sanitized');
    const copySanBtn = wbById('wb-copy-sanitized');
    const dlReceiptBtn = wbById('wb-download-receipt');
    if (dlSanBtn) {
      dlSanBtn.disabled = !isPro;
      dlSanBtn.textContent = isPro ? 'Download Sanitized File' : 'Download Sanitized File (Pro)';
    }
    if (copySanBtn) {
      copySanBtn.textContent = isPro ? 'Copy Sanitized Output' : 'Copy Free Preview';
    }
    if (dlReceiptBtn) {
      dlReceiptBtn.disabled = !isPro;
      dlReceiptBtn.textContent = isPro
        ? 'Download Audit Receipt (.json)'
        : 'Download Audit Receipt (.json) (Pro)';
    }

    // Re-Hydrate AI Output File controls
    const rehBadge = wbById('wb-rehydrate-pro-badge');
    const rehFileBtn = wbById('wb-btn-rehydrate-file');
    const dlRestoredBtn = wbById('wb-btn-download-restored');
    const rehStatus = wbById('wb-rehydrate-file-status');
    if (rehBadge) {
      rehBadge.textContent = isPro ? 'PRO UNLOCKED' : 'PRO';
      rehBadge.className = isPro ? 'badge badge-emerald' : 'badge badge-amber';
    }
    if (rehFileBtn) {
      rehFileBtn.disabled = !isPro;
      rehFileBtn.textContent = isPro
        ? 'Select Sanitized File to Restore'
        : 'Select Sanitized File to Restore (Pro)';
    }
    if (dlRestoredBtn) {
      dlRestoredBtn.disabled = !isPro;
      if (!isPro) dlRestoredBtn.classList.add('hidden');
    }
    if (rehStatus) {
      if (!isPro) {
        wbSetStatus(
          rehStatus,
          'Pro feature — activate Pro below to re-hydrate full AI output files.',
          'warn',
        );
      } else if (rehStatus.textContent && rehStatus.textContent.indexOf('Pro feature') !== -1) {
        wbSetStatus(rehStatus, 'Pro unlocked — select any sanitized file to restore locally.', 'ok');
      }
    }

    // Inline preview banner & re-render preview if a file was already scanned
    renderPreviewArea();
  }

  function renderPreviewArea() {
    const item = wbState.lastSanitizedFile;
    if (!item) return;

    const preview = wbBuildPreview(item.sanitizedText, wbState.isPro);
    const previewEl = wbById('wb-file-preview');
    const labelEl = wbById('wb-preview-label');
    const bannerEl = wbById('wb-preview-pro-banner');
    const bannerTextEl = wbById('wb-preview-pro-text');
    const jumpProBtn = wbById('wb-jump-pro');
    const bannerUpgradeLink = wbById('wb-banner-upgrade-link');

    if (previewEl) {
      previewEl.textContent = preview.text;
    }
    if (labelEl) {
      if (wbState.isPro) {
        labelEl.textContent = `Full Sanitized Preview (${preview.totalLines} rows/paragraphs — Pro Unlocked)`;
      } else {
        labelEl.textContent = `Sanitized Preview (Showing ${preview.shownLines} of ${preview.totalLines} Rows/Paragraphs — Free)`;
      }
    }
    if (bannerEl && bannerTextEl) {
      if (wbState.isPro) {
        bannerEl.className = 'pro-banner unlocked';
        bannerTextEl.textContent =
          'Pro Active: Full sanitized file download, AI output file re-hydration, and SHA-256 Audit Receipt JSON are unlocked.';
        if (jumpProBtn) jumpProBtn.classList.add('hidden');
        if (bannerUpgradeLink) bannerUpgradeLink.classList.add('hidden');
      } else {
        bannerEl.className = 'pro-banner';
        bannerTextEl.textContent = preview.truncated
          ? `Showing Free preview (first ${preview.shownLines} of ${preview.totalLines} rows/paragraphs). Activate Pro to download the full sanitized file & Audit Receipt JSON.`
          : 'Full local scan complete. Activate Pro to download the sanitized file, re-hydrate AI output files, and export Audit Receipt JSON.';
        if (jumpProBtn) jumpProBtn.classList.remove('hidden');
        if (bannerUpgradeLink) bannerUpgradeLink.classList.remove('hidden');
      }
    }
  }

  function renderLicensePanel(license) {
    const lic =
      license && typeof license === 'object'
        ? license
        : { active: false, tier: 'free', status: 'free' };
    wbState.license = lic;
    applyEffectiveVaultConfig();

    const statusBadge = wbById('wb-license-status-badge');
    const keyInput = wbById('wb-license-key');
    const orgInput = wbById('wb-license-org');
    const removeBtn = wbById('wb-btn-remove-license');
    const msgEl = wbById('wb-license-message');

    if (keyInput && lic.key && !keyInput.value) {
      keyInput.value = lic.key;
    }
    if (orgInput) {
      orgInput.value = lic.organizationId || wbState.organizationId || WB_DEFAULT_POLAR_ORG_ID;
    }

    if (wbState.isPro) {
      if (statusBadge) {
        statusBadge.textContent = lic.offlineGrace ? 'Offline Grace' : 'Pro Active';
        statusBadge.className = lic.offlineGrace ? 'badge badge-amber' : 'badge badge-emerald';
      }
      if (removeBtn) removeBtn.classList.remove('hidden');
      if (lic.cachedUntil) {
        const daysLeft = Math.max(0, Math.ceil((lic.cachedUntil - Date.now()) / (86400 * 1000)));
        wbSetStatus(
          msgEl,
          lic.offlineGrace
            ? `Offline grace active (${daysLeft}d remaining before online re-check).`
            : `Polar Pro license active (${daysLeft}d offline grace cached).`,
          'ok',
        );
      } else {
        wbSetStatus(msgEl, 'Polar Pro license active.', 'ok');
      }
    } else {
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
        wbSetStatus(
          msgEl,
          lic.error ? `${statusLabel}: ${lic.error}` : `License status: ${statusLabel}`,
          'warn',
        );
      }
    }

    renderProGateUi();
  }

  function applySettingsPayload(settings) {
    if (!settings || typeof settings !== 'object') return;
    wbState.settingsEnableApac = settings.enableApac !== false;
    wbState.settingsCustomTerms = Array.isArray(settings.customTerms) ? settings.customTerms : [];
    wbState.settingsCustomPatterns = Array.isArray(settings.customPatterns)
      ? settings.customPatterns
      : [];
    if (typeof settings.organizationId === 'string' && settings.organizationId.trim()) {
      wbState.organizationId = settings.organizationId.trim();
    }
    applyEffectiveVaultConfig();
    renderProGateUi();
  }

  function renderVaultTable() {
    const stats = vault.getStats();
    const summaryEl = wbById('wb-vault-summary');
    if (summaryEl) {
      summaryEl.textContent = `${stats.uniqueSecrets} unique key${stats.uniqueSecrets === 1 ? '' : 's'} · ${stats.totalRedacted} redacted`;
    }

    const tokenMap = vault.getTokenMap();
    const entries = Object.entries(tokenMap);
    const emptyEl = wbById('wb-vault-empty');
    const tableEl = wbById('wb-vault-table');
    const tbody = wbById('wb-vault-tbody');
    if (!tbody || !tableEl || !emptyEl) return;

    while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

    if (entries.length === 0) {
      emptyEl.classList.remove('hidden');
      tableEl.classList.add('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    tableEl.classList.remove('hidden');

    for (const [token, rawVal] of entries) {
      const tr = document.createElement('tr');
      const tdTok = document.createElement('td');
      tdTok.className = 'vault-token';
      tdTok.textContent = token;
      tr.appendChild(tdTok);

      const tdVal = document.createElement('td');
      tdVal.textContent = wbState.revealSecrets ? rawVal : wbMaskSecretPreview(rawVal);
      tr.appendChild(tdVal);
      tbody.appendChild(tr);
    }
  }

  function renderFileResult(fileName, result) {
    wbState.lastSanitizedFile = {
      name: fileName,
      format: result.format,
      sanitizedBytes: result.sanitizedBytes,
      sanitizedText: result.sanitizedText,
      auditReceipt: result.auditReceipt,
    };

    const resBox = wbById('wb-file-results');
    if (resBox) resBox.classList.remove('hidden');

    const countEl = wbById('wb-file-redacted');
    if (countEl) countEl.textContent = String(result.matches ? result.matches.length : 0);

    const fmtEl = wbById('wb-file-format');
    if (fmtEl) fmtEl.textContent = String(result.format || 'txt').toUpperCase();

    const chipsEl = wbById('wb-file-chips');
    if (chipsEl) {
      while (chipsEl.firstChild) chipsEl.removeChild(chipsEl.firstChild);
      const countEntries = Object.entries(result.counts || {}).filter(([, c]) => c > 0);
      if (countEntries.length === 0) {
        const span = document.createElement('span');
        span.className = 'muted';
        span.textContent = 'No sensitive patterns detected in this file.';
        chipsEl.appendChild(span);
      } else {
        for (const [cat, count] of countEntries) {
          const chip = document.createElement('span');
          chip.className = 'chip';
          chip.textContent = `${cat}: ${count}`;
          chipsEl.appendChild(chip);
        }
      }
    }

    const rawHashEl = wbById('wb-hash-raw');
    const sanHashEl = wbById('wb-hash-san');
    if (rawHashEl && result.auditReceipt) {
      rawHashEl.textContent = `Input SHA-256: ${result.auditReceipt.rawSha256.slice(0, 20)}...`;
      rawHashEl.title = result.auditReceipt.rawSha256;
    }
    if (sanHashEl && result.auditReceipt) {
      sanHashEl.textContent = `Output SHA-256: ${result.auditReceipt.sanitizedSha256.slice(0, 20)}...`;
      sanHashEl.title = result.auditReceipt.sanitizedSha256;
    }

    renderPreviewArea();

    wbSetStatus(
      wbById('wb-file-status'),
      `Scanned "${fileName}" locally (${result.matches.length} redaction${result.matches.length === 1 ? '' : 's'}).`,
      'ok',
    );
    renderVaultTable();
  }

  async function processFileForSanitization(file) {
    if (!file) return;
    const statusEl = wbById('wb-file-status');
    const fmt = detectFileFormat(file.name);
    wbSetStatus(statusEl, `Scanning ${file.name} (${fmt.toUpperCase()}) in local RAM...`, '');
    try {
      let result;
      if (fmt === 'docx' || fmt === 'xlsx') {
        const buf = await file.arrayBuffer();
        result = await vault.sanitizeFile({
          name: file.name,
          bytes: new Uint8Array(buf),
          format: fmt,
        });
      } else {
        const text = await file.text();
        result = await vault.sanitizeFile({ name: file.name, text, format: fmt });
      }
      renderFileResult(file.name, result);
      await syncVaultToBg();
    } catch (err) {
      wbSetStatus(
        statusEl,
        `Could not process ${file.name}: ${err instanceof Error ? err.message : String(err)}`,
        'err',
      );
    }
  }

  async function processFileForRehydration(file) {
    const statusEl = wbById('wb-rehydrate-file-status');
    if (!wbState.isPro) {
      wbSetStatus(
        statusEl,
        'Polar Pro license required to re-hydrate full AI output files.',
        'warn',
      );
      return;
    }
    if (!file) return;
    const dlBtn = wbById('wb-btn-download-restored');
    const fmt = detectFileFormat(file.name);
    wbSetStatus(statusEl, `Re-hydrating ${file.name} locally...`, '');
    try {
      let result;
      if (fmt === 'docx' || fmt === 'xlsx') {
        const buf = await file.arrayBuffer();
        result = await vault.rehydrateFile({
          name: file.name,
          bytes: new Uint8Array(buf),
          format: fmt,
        });
      } else {
        const text = await file.text();
        result = await vault.rehydrateFile({ name: file.name, text, format: fmt });
      }
      wbState.lastRestoredFile = {
        name: file.name.replace(/^sanitized_/, ''),
        format: fmt,
        restoredBytes: result.restoredBytes,
        restoredText: result.restoredText,
      };
      if (dlBtn) {
        dlBtn.disabled = false;
        dlBtn.classList.remove('hidden');
      }
      const outEl = wbById('wb-text-output');
      if (outEl) outEl.textContent = result.restoredText || '(Binary archive restored)';
      wbState.lastTextOutput = result.restoredText || '';
      wbSetStatus(
        statusEl,
        `Restored ${result.replacedCount} token${result.replacedCount === 1 ? '' : 's'} in ${file.name}.`,
        'ok',
      );
    } catch (err) {
      wbSetStatus(
        statusEl,
        `Restore failed: ${err instanceof Error ? err.message : String(err)}`,
        'err',
      );
    }
  }

  // Wire Polar checkout URLs from top-level constants
  const lifetimeLink = wbById('wb-link-upgrade-lifetime');
  if (lifetimeLink) lifetimeLink.href = WB_DEFAULT_POLAR_CHECKOUT_LIFETIME_URL;
  const bannerUpgradeLink = wbById('wb-banner-upgrade-link');
  if (bannerUpgradeLink) bannerUpgradeLink.href = WB_DEFAULT_POLAR_CHECKOUT_LIFETIME_URL;
  const monthlyLink = wbById('wb-link-upgrade-monthly');
  if (monthlyLink) monthlyLink.href = WB_DEFAULT_POLAR_CHECKOUT_MONTHLY_URL;

  // Hydrate settings, license & session vault from background.js
  wbSendBg({ type: 'AIRGAP_GET_STATE' }).then((resp) => {
    if (!resp || !resp.ok) {
      renderProGateUi();
      renderVaultTable();
      return;
    }
    if (
      typeof resp.vaultEpoch === 'number' &&
      Number.isFinite(resp.vaultEpoch) &&
      resp.vaultEpoch > wbState.vaultEpoch
    ) {
      wbState.vaultEpoch = resp.vaultEpoch;
    }
    if (resp.settings) {
      applySettingsPayload(resp.settings);
    }
    renderLicensePanel(resp.license);
    if (resp.vaultState) {
      applySyncedVaultState(resp.vaultState, resp.vaultEpoch);
    } else {
      renderVaultTable();
    }
  });

  // Live sync via storage.onChanged (settings, license, vaultEpoch clears, session vault)
  if (
    wbApi &&
    wbApi.storage &&
    wbApi.storage.onChanged &&
    typeof wbApi.storage.onChanged.addListener === 'function'
  ) {
    wbApi.storage.onChanged.addListener((changes, areaName) => {
      if (!changes || typeof changes !== 'object') return;
      if (areaName === 'local' || !areaName) {
        if (Object.prototype.hasOwnProperty.call(changes, WB_SETTINGS_LOCAL_KEY)) {
          applySettingsPayload(changes[WB_SETTINGS_LOCAL_KEY].newValue || {});
        }
        if (Object.prototype.hasOwnProperty.call(changes, WB_LICENSE_LOCAL_KEY)) {
          renderLicensePanel(changes[WB_LICENSE_LOCAL_KEY].newValue || null);
        }
        if (Object.prototype.hasOwnProperty.call(changes, WB_VAULT_META_LOCAL_KEY)) {
          const meta = changes[WB_VAULT_META_LOCAL_KEY].newValue;
          if (meta && typeof meta.vaultEpoch === 'number' && meta.vaultEpoch > wbState.vaultEpoch) {
            applyVaultCleared(meta.vaultEpoch);
          }
        }
      }
      if (areaName === 'session' || !areaName) {
        if (Object.prototype.hasOwnProperty.call(changes, WB_VAULT_SESSION_KEY)) {
          const nextVault = changes[WB_VAULT_SESSION_KEY].newValue;
          if (!nextVault) {
            applyVaultCleared(wbState.vaultEpoch + 1);
          } else {
            applySyncedVaultState(nextVault, nextVault.vaultEpoch);
          }
        }
      }
    });
  }

  // Rules controls (Pro-gated)
  const applyRulesBtn = wbById('wb-apply-rules');
  const apacToggle = wbById('wb-toggle-apac');
  const syncRules = async () => {
    if (!wbState.isPro) {
      if (apacToggle) apacToggle.checked = false;
      wbSetStatus(
        wbById('wb-rules-status'),
        'Polar Pro license required to configure APAC & Custom Organization Dictionary.',
        'warn',
      );
      return;
    }
    const enableApac = apacToggle ? Boolean(apacToggle.checked) : true;
    const termsEl = wbById('wb-custom-terms');
    const customTerms = wbParseTerms(termsEl ? termsEl.value : '');
    wbState.settingsEnableApac = enableApac;
    wbState.settingsCustomTerms = customTerms;
    applyEffectiveVaultConfig();
    await wbSendBg({ type: 'AIRGAP_UPDATE_SETTINGS', settings: { enableApac, customTerms } });
    wbSetStatus(
      wbById('wb-rules-status'),
      `Applied Pro rules (${customTerms.length} custom term${customTerms.length === 1 ? '' : 's'}, ${SUPPORTED_FILE_FORMATS.length} formats ready).`,
      'ok',
    );
  };
  if (applyRulesBtn) applyRulesBtn.addEventListener('click', syncRules);
  if (apacToggle) apacToggle.addEventListener('change', syncRules);

  // Dropzone events (Scanning all 9 formats is 100% Free!)
  const dropzone = wbById('wb-dropzone');
  const fileInput = wbById('wb-file-input');
  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('dragover');
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      const dropped = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (dropped) processFileForSanitization(dropped);
    });
    fileInput.addEventListener('change', () => {
      const selected = fileInput.files && fileInput.files[0];
      if (selected) processFileForSanitization(selected);
      fileInput.value = '';
    });
  }

  // Load 30-Row Sample CSV (Free scan + 25-row preview)
  const sampleBtn = wbById('wb-load-sample');
  if (sampleBtn) {
    sampleBtn.addEventListener('click', async () => {
      const result = await vault.sanitizeFile({
        name: 'sample_payroll.csv',
        text: WB_SAMPLE_CSV,
        format: 'csv',
      });
      renderFileResult('sample_payroll.csv', result);
      await syncVaultToBg();
    });
  }

  // Jump to inline Pro Activation panel
  const jumpProBtn = wbById('wb-jump-pro');
  if (jumpProBtn) {
    jumpProBtn.addEventListener('click', () => {
      const proPanel = wbById('wb-pro-panel');
      if (proPanel && typeof proPanel.scrollIntoView === 'function') {
        proPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const keyInput = wbById('wb-license-key');
      if (keyInput && typeof keyInput.focus === 'function') {
        keyInput.focus();
      }
    });
  }

  // Download sanitized file (Pro-gated)
  const dlSanBtn = wbById('wb-download-sanitized');
  if (dlSanBtn) {
    dlSanBtn.addEventListener('click', () => {
      if (!wbState.isPro) {
        wbSetStatus(
          wbById('wb-file-status'),
          'Polar Pro license required to download full sanitized files.',
          'warn',
        );
        return;
      }
      const item = wbState.lastSanitizedFile;
      if (!item) return;
      const mime = WB_MIME_BY_FORMAT[item.format] || 'application/octet-stream';
      const blob = new Blob([item.sanitizedBytes], { type: mime });
      wbTriggerDownload(blob, `sanitized_${item.name}`);
    });
  }

  // Copy sanitized preview (Respects Free 25-row cap!)
  const copySanBtn = wbById('wb-copy-sanitized');
  if (copySanBtn) {
    copySanBtn.addEventListener('click', () => {
      const item = wbState.lastSanitizedFile;
      if (!item || !item.sanitizedText) return;
      const preview = wbBuildPreview(item.sanitizedText, wbState.isPro);
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(preview.text).then(() => {
          wbSetStatus(
            wbById('wb-file-status'),
            wbState.isPro
              ? 'Copied full sanitized output to clipboard.'
              : 'Copied Free 25-row preview to clipboard.',
            'ok',
          );
        });
      }
    });
  }

  // Download signed Audit Receipt JSON (Pro-gated, zero raw secrets)
  const dlReceiptBtn = wbById('wb-download-receipt');
  if (dlReceiptBtn) {
    dlReceiptBtn.addEventListener('click', () => {
      if (!wbState.isPro) {
        wbSetStatus(
          wbById('wb-file-status'),
          'Polar Pro license required to download Compliance Audit Receipt JSON.',
          'warn',
        );
        return;
      }
      const item = wbState.lastSanitizedFile;
      if (!item || !item.auditReceipt) return;
      const receiptJson = JSON.stringify(item.auditReceipt, null, 2);
      const blob = new Blob([receiptJson], { type: 'application/json;charset=utf-8' });
      wbTriggerDownload(blob, `audit_receipt_${item.name}.json`);
    });
  }

  // Plain-text sanitize & re-hydrate (Free Forever)
  const textIn = wbById('wb-text-input');
  const textOut = wbById('wb-text-output');
  const textStatus = wbById('wb-text-status');

  const btnSanText = wbById('wb-btn-sanitize-text');
  if (btnSanText) {
    btnSanText.addEventListener('click', async () => {
      const raw = textIn ? textIn.value : '';
      const res = vault.sanitizeText(raw);
      wbState.lastTextOutput = res.sanitized;
      if (textOut) textOut.textContent = res.sanitized || '(Empty input)';
      wbSetStatus(
        textStatus,
        `Redacted ${res.totalRedacted} item${res.totalRedacted === 1 ? '' : 's'} locally.`,
        'ok',
      );
      renderVaultTable();
      await syncVaultToBg();
    });
  }

  const btnRehText = wbById('wb-btn-rehydrate-text');
  if (btnRehText) {
    btnRehText.addEventListener('click', () => {
      const masked = textIn ? textIn.value : '';
      const res = vault.rehydrateText(masked);
      wbState.lastTextOutput = res.restored;
      if (textOut) textOut.textContent = res.restored || '(Empty input)';
      wbSetStatus(
        textStatus,
        `Restored ${res.replacedCount} token${res.replacedCount === 1 ? '' : 's'} from local RAM vault.`,
        res.replacedCount > 0 ? 'ok' : 'warn',
      );
    });
  }

  const btnCopyText = wbById('wb-btn-copy-text-out');
  if (btnCopyText) {
    btnCopyText.addEventListener('click', () => {
      if (!wbState.lastTextOutput) return;
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(wbState.lastTextOutput).then(() => {
          wbSetStatus(textStatus, 'Copied output to clipboard.', 'ok');
        });
      }
    });
  }

  // Re-hydrate AI output file controls (Pro-gated)
  const rehFileBtn = wbById('wb-btn-rehydrate-file');
  const rehFileInput = wbById('wb-rehydrate-file-input');
  if (rehFileBtn && rehFileInput) {
    rehFileBtn.addEventListener('click', () => {
      if (!wbState.isPro) {
        wbSetStatus(
          wbById('wb-rehydrate-file-status'),
          'Polar Pro license required to re-hydrate full AI output files.',
          'warn',
        );
        return;
      }
      rehFileInput.click();
    });
    rehFileInput.addEventListener('change', () => {
      const selected = rehFileInput.files && rehFileInput.files[0];
      if (selected) processFileForRehydration(selected);
      rehFileInput.value = '';
    });
  }

  const dlRestoredBtn = wbById('wb-btn-download-restored');
  if (dlRestoredBtn) {
    dlRestoredBtn.addEventListener('click', () => {
      if (!wbState.isPro) return;
      const item = wbState.lastRestoredFile;
      if (!item) return;
      const mime = WB_MIME_BY_FORMAT[item.format] || 'application/octet-stream';
      const blob = new Blob([item.restoredBytes], { type: mime });
      wbTriggerDownload(blob, `restored_${item.name}`);
    });
  }

  // Inline Polar Pro activation, re-verification & removal (instant unlock without reload)
  const btnActivate = wbById('wb-btn-activate-license');
  if (btnActivate) {
    btnActivate.addEventListener('click', async () => {
      const keyInput = wbById('wb-license-key');
      const orgInput = wbById('wb-license-org');
      const msgEl = wbById('wb-license-message');
      const key = keyInput ? keyInput.value.trim() : '';
      const organizationId = (orgInput && orgInput.value.trim()) || WB_DEFAULT_POLAR_ORG_ID;
      if (!key) {
        wbSetStatus(msgEl, 'Enter your Polar license key first.', 'warn');
        return;
      }
      btnActivate.disabled = true;
      wbSetStatus(msgEl, 'Contacting api.polar.sh to activate...', '');
      const resp = await wbSendBg({
        type: 'AIRGAP_ACTIVATE_LICENSE',
        key,
        organizationId,
        label: 'AirgapPaste Extension Workbench',
      });
      btnActivate.disabled = false;
      if (resp && resp.ok && resp.license) {
        renderLicensePanel(resp.license);
        if (!resp.license.active) {
          wbSetStatus(msgEl, `Activation failed (${resp.license.status}).`, 'err');
        }
      } else {
        wbSetStatus(
          msgEl,
          resp && resp.error ? resp.error : 'Activation request failed.',
          'err',
        );
      }
    });
  }

  const btnRecheck = wbById('wb-btn-recheck-license');
  if (btnRecheck) {
    btnRecheck.addEventListener('click', async () => {
      const keyInput = wbById('wb-license-key');
      const orgInput = wbById('wb-license-org');
      const msgEl = wbById('wb-license-message');
      const key = keyInput ? keyInput.value.trim() : '';
      const organizationId = (orgInput && orgInput.value.trim()) || WB_DEFAULT_POLAR_ORG_ID;
      if (!key) {
        wbSetStatus(msgEl, 'No license key to verify.', 'warn');
        return;
      }
      btnRecheck.disabled = true;
      wbSetStatus(msgEl, 'Re-verifying with api.polar.sh...', '');
      const resp = await wbSendBg({
        type: 'AIRGAP_VALIDATE_LICENSE',
        key,
        organizationId,
      });
      btnRecheck.disabled = false;
      if (resp && resp.ok && resp.license) {
        renderLicensePanel(resp.license);
      } else {
        wbSetStatus(
          msgEl,
          resp && resp.error ? resp.error : 'Validation request failed.',
          'err',
        );
      }
    });
  }

  const btnRemoveLic = wbById('wb-btn-remove-license');
  if (btnRemoveLic) {
    btnRemoveLic.addEventListener('click', async () => {
      const resp = await wbSendBg({ type: 'AIRGAP_DEACTIVATE_LICENSE' });
      const keyInput = wbById('wb-license-key');
      if (keyInput) keyInput.value = '';
      if (resp && resp.ok) {
        renderLicensePanel(resp.license);
        wbSetStatus(wbById('wb-license-message'), 'License removed locally.', '');
      }
    });
  }

  // Vault reveal toggle & clear
  const revealBtn = wbById('wb-toggle-reveal');
  if (revealBtn) {
    revealBtn.addEventListener('click', () => {
      wbState.revealSecrets = !wbState.revealSecrets;
      revealBtn.textContent = wbState.revealSecrets
        ? 'Mask Original Values'
        : 'Reveal Original Values';
      renderVaultTable();
    });
  }

  const clearVaultBtn = wbById('wb-clear-vault');
  if (clearVaultBtn) {
    clearVaultBtn.addEventListener('click', async () => {
      vault.clear();
      wbState.lastSanitizedFile = null;
      wbState.lastRestoredFile = null;
      const resp = await wbSendBg({ type: 'AIRGAP_CLEAR_VAULT' });
      if (resp && typeof resp.vaultEpoch === 'number' && resp.vaultEpoch > wbState.vaultEpoch) {
        wbState.vaultEpoch = resp.vaultEpoch;
      }
      renderVaultTable();
      wbSetStatus(wbById('wb-file-status'), 'Session RAM vault cleared across all tabs.', '');
    });
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wbInit, { once: true });
  } else {
    wbInit();
  }
}
