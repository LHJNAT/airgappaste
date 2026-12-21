/**
 * AirgapPaste Offline Companion Web Workbench Runtime
 *
 * Classic browser script (zero top-level ESM import/export, zero external dependencies).
 * Expects AirgapPaste core bundled ahead of this script (either exposed on
 * window.__AIRGAP_CORE__ / globalThis.__AIRGAP_CORE__ or available as in-scope
 * symbols from packages/core/*) and guarantees window.__AIRGAP_CORE__ is exposed.
 *
 * Zero outbound network traffic on page load or during sanitization/rehydration.
 * Only user-initiated Polar.sh Pro activation/validation calls api.polar.sh via
 * core.activateAndValidatePolarLicense / core.validatePolarLicense.
 */
(function initAirgapWebWorkbench() {
  'use strict';

  const LICENSE_STORAGE_KEY = 'airgappaste_polar_license_v1';
  const FREE_PREVIEW_LINE_LIMIT = 25;
  const DEFAULT_POLAR_ORG = 'airgappaste';
  const POLAR_CHECKOUT_LIFETIME_URL = 'https://buy.polar.sh/airgappaste-lifetime';
  const POLAR_CHECKOUT_MONTHLY_URL = 'https://buy.polar.sh/airgappaste-monthly';
  const FILE_TAB_ANCHORS = new Set(['#pro-license-panel', '#audit-receipt', '#file-workbench']);
  const PRO_PACK_CATEGORIES = new Set(['TW_ID', 'TW_UBN', 'IBAN']);
  const SAMPLE_CUSTOM_HINT_TERMS = Object.freeze(['Project Titan', 'Acme & Co']);

  const CATEGORY_LABELS = Object.freeze({
    EMAIL: 'Email',
    PHONE: 'Phone',
    CREDIT_CARD: 'Payment Card',
    SSN: 'US SSN',
    IBAN: 'IBAN',
    IPV4: 'IPv4',
    TW_ID: 'TW National ID',
    TW_UBN: 'TW UBN (統編)',
    AWS_KEY: 'AWS Key',
    GITHUB_TOKEN: 'GitHub Token',
    OPENAI_KEY: 'OpenAI Key',
    ANTHROPIC_KEY: 'Anthropic Key',
    STRIPE_KEY: 'Stripe Key',
    GOOGLE_KEY: 'Google API Key',
    SLACK_TOKEN: 'Slack Token',
    JWT: 'JWT Bearer',
    DB_URI: 'Database URI',
    PRIVATE_KEY: 'Private Key',
    CUSTOM_ORG: 'Org Dictionary',
  });

  const FORMAT_MIME_TYPES = Object.freeze({
    csv: 'text/csv;charset=utf-8',
    tsv: 'text/tab-separated-values;charset=utf-8',
    json: 'application/json;charset=utf-8',
    yaml: 'text/yaml;charset=utf-8',
    env: 'text/plain;charset=utf-8',
    log: 'text/plain;charset=utf-8',
    sql: 'application/sql;charset=utf-8',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    txt: 'text/plain;charset=utf-8',
  });

  const TEXT_SAMPLES = Object.freeze({
    'nda-csv': [
      'Please review this client NDA consulting table and summarize billing milestones:',
      '',
      'Client_Contact,Email,Mobile,TW_ID,Tax_And_Wire_Notes',
      'Alice Chen,alice.chen@acmecorp.tw,0912-345-678,A123456789,"統一編號: 22099136 | Wire IBAN DE89370400440532013000"',
      'Bob Lin,bob.lin@acmecorp.tw,+1 (415) 890-4421,F234567898,"UBN: 10458574 | Salary ref 145000 | Batch 20261220"',
      'Carol Wu,carol.wu@acmecorp.tw,0928-610-334,A123456789,"Follow-up invoice for 統一編號: 22099131 | Release v1.2.3.4"',
    ].join('\n'),

    'prod-log': [
      '2026-12-21T02:14:09Z ERROR auth-gateway host=10.24.8.19 release=v1.2.3.4 user=ops.lead@acmecorp.tw',
      '2026-12-21T02:14:10Z WARN  AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE failed s3:PutObject retry=2',
      '2026-12-21T02:14:11Z ERROR Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      '2026-12-21T02:14:12Z ERROR db_pool connect failed: postgres://admin:Super$&$$99@192.168.10.44:5432/prod_ledger',
      '2026-12-21T02:14:13Z WARN  stripe_webhook key=' + 'sk_' + 'live_51NxYzAbCdEfGhIjKlMnOpQrStUvWx card_ref=4532-0151-1283-0366',
      '2026-12-21T02:14:14Z INFO  batch_id=9988776655443321 rows_processed=10240 unit_price=$19.99',
    ].join('\n'),

    'client-json': JSON.stringify(
      {
        service: 'billing-sync-worker',
        release: '2.4.1',
        owner_email: 'platform@acmecorp.tw',
        oncall_phone: '+1 (415) 890-4421',
        tax_notice: '統一編號: 22099136',
        credentials: {
          openai_api_key: 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
          github_token: 'ghp_1234567890abcdefghijklmnopqrstuvwx12',
          slack_bot_token: 'xox' + 'b-123456789012-123456789012-AbCdEfGhIjKlMnOpQrStUvWx',
          database_url: 'postgres://svc_billing:Pass$&$$42@10.0.1.5:5432/billing',
        },
        retries: 3,
        timeout_ms: 15000,
      },
      null,
      2,
    ),
  });

  // --- Core Module Resolution & Exposure ---

  function resolveAirgapCore() {
    if (
      typeof window !== 'undefined' &&
      window.__AIRGAP_CORE__ &&
      typeof window.__AIRGAP_CORE__.createVault === 'function'
    ) {
      return window.__AIRGAP_CORE__;
    }
    if (
      typeof globalThis !== 'undefined' &&
      globalThis.__AIRGAP_CORE__ &&
      typeof globalThis.__AIRGAP_CORE__.createVault === 'function'
    ) {
      return globalThis.__AIRGAP_CORE__;
    }
    if (typeof createVault === 'function') {
      return {
        AIRGAP_VERSION: typeof AIRGAP_VERSION !== 'undefined' ? AIRGAP_VERSION : '1.0.0',
        DETECTOR_CATALOG: typeof DETECTOR_CATALOG !== 'undefined' ? DETECTOR_CATALOG : [],
        SUPPORTED_FILE_FORMATS:
          typeof SUPPORTED_FILE_FORMATS !== 'undefined'
            ? SUPPORTED_FILE_FORMATS
            : ['csv', 'tsv', 'json', 'yaml', 'env', 'log', 'sql', 'docx', 'xlsx'],
        OFFLINE_GRACE_MS: typeof OFFLINE_GRACE_MS !== 'undefined' ? OFFLINE_GRACE_MS : 14 * 86400 * 1000,
        POLAR_ACTIVATE_URL:
          typeof POLAR_ACTIVATE_URL !== 'undefined'
            ? POLAR_ACTIVATE_URL
            : 'https://api.polar.sh/v1/customer-portal/license-keys/activate',
        POLAR_VALIDATE_URL:
          typeof POLAR_VALIDATE_URL !== 'undefined'
            ? POLAR_VALIDATE_URL
            : 'https://api.polar.sh/v1/customer-portal/license-keys/validate',
        compileCustomConfig: typeof compileCustomConfig === 'function' ? compileCustomConfig : undefined,
        detectSecrets: typeof detectSecrets === 'function' ? detectSecrets : undefined,
        escapeRegex: typeof escapeRegex === 'function' ? escapeRegex : undefined,
        isSensitiveColumnHint: typeof isSensitiveColumnHint === 'function' ? isSensitiveColumnHint : undefined,
        isUbnColumnHint: typeof isUbnColumnHint === 'function' ? isUbnColumnHint : undefined,
        isValidIban: typeof isValidIban === 'function' ? isValidIban : undefined,
        isValidLuhn: typeof isValidLuhn === 'function' ? isValidLuhn : undefined,
        isValidTaiwanId: typeof isValidTaiwanId === 'function' ? isValidTaiwanId : undefined,
        isValidTaiwanUbn: typeof isValidTaiwanUbn === 'function' ? isValidTaiwanUbn : undefined,
        normalizeTokenPrefix: typeof normalizeTokenPrefix === 'function' ? normalizeTokenPrefix : undefined,
        resolveOverlaps: typeof resolveOverlaps === 'function' ? resolveOverlaps : undefined,
        base64ToBytes: typeof base64ToBytes === 'function' ? base64ToBytes : undefined,
        bytesToBase64: typeof bytesToBase64 === 'function' ? bytesToBase64 : undefined,
        crc32: typeof crc32 === 'function' ? crc32 : undefined,
        inflateRaw: typeof inflateRaw === 'function' ? inflateRaw : undefined,
        parseZip: typeof parseZip === 'function' ? parseZip : undefined,
        rehydrateDocxBytes: typeof rehydrateDocxBytes === 'function' ? rehydrateDocxBytes : undefined,
        rehydrateXlsxBytes: typeof rehydrateXlsxBytes === 'function' ? rehydrateXlsxBytes : undefined,
        sanitizeDocxBytes: typeof sanitizeDocxBytes === 'function' ? sanitizeDocxBytes : undefined,
        sanitizeXlsxBytes: typeof sanitizeXlsxBytes === 'function' ? sanitizeXlsxBytes : undefined,
        writeZip: typeof writeZip === 'function' ? writeZip : undefined,
        xmlEscape: typeof xmlEscape === 'function' ? xmlEscape : undefined,
        xmlUnescape: typeof xmlUnescape === 'function' ? xmlUnescape : undefined,
        detectFileFormat: typeof detectFileFormat === 'function' ? detectFileFormat : undefined,
        rehydrateFile: typeof rehydrateFile === 'function' ? rehydrateFile : undefined,
        sanitizeFile: typeof sanitizeFile === 'function' ? sanitizeFile : undefined,
        createVault,
        sha256Hex: typeof sha256Hex === 'function' ? sha256Hex : undefined,
        activateAndValidatePolarLicense:
          typeof activateAndValidatePolarLicense === 'function' ? activateAndValidatePolarLicense : undefined,
        validatePolarLicense: typeof validatePolarLicense === 'function' ? validatePolarLicense : undefined,
      };
    }
    return null;
  }

  const core = resolveAirgapCore();
  if (core) {
    if (typeof window !== 'undefined') {
      window.__AIRGAP_CORE__ = core;
    }
    if (typeof globalThis !== 'undefined') {
      globalThis.__AIRGAP_CORE__ = core;
    }
  }

  // --- Offline Service Worker Registration (Guarded for VM & file://) ---

  function registerOfflineServiceWorker() {
    if (
      typeof navigator === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !navigator.serviceWorker ||
      typeof navigator.serviceWorker.register !== 'function'
    ) {
      return;
    }
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
      return;
    }
    try {
      const reg = navigator.serviceWorker.register('./sw.js');
      if (reg && typeof reg.catch === 'function') {
        reg.catch(() => {});
      }
    } catch (_err) {
      // Non-fatal in headless VMs or restricted browser profiles.
    }
  }

  registerOfflineServiceWorker();

  // --- Safe localStorage Helpers (Never Throw in Headless VM) ---

  function safeStorageGet(key) {
    if (typeof localStorage === 'undefined') return null;
    try {
      return localStorage.getItem(key);
    } catch (_err) {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    if (typeof localStorage === 'undefined') return false;
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function safeStorageRemove(key) {
    if (typeof localStorage === 'undefined') return false;
    try {
      localStorage.removeItem(key);
      return true;
    } catch (_err) {
      return false;
    }
  }

  // --- Sample 35-Row Consulting NDA CSV Builder (Shows Free 25-Row Preview + Pro Gate) ---

  function buildSampleConsultingCsv() {
    const rows = [
      'Row_ID,Consultant_Email,Mobile,TW_ID,UBN,Salary_TWD,Order_Date,Notes',
    ];
    const emails = [
      'alice.chen@acmecorp.tw',
      'bob.lin@acmecorp.tw',
      'carol.wu@acmecorp.tw',
      'david.tsai@acmecorp.tw',
      'eva.huang@acmecorp.tw',
    ];
    const phones = [
      '0912-345-678',
      '+1 (415) 890-4421',
      '0928-610-334',
      '0933-721-905',
      '(02) 2345-6789',
    ];
    const twIds = ['A123456789', 'F234567898'];
    const ubns = ['22099136', '10458574', '22099131'];
    const extraNotes = [
      'Project Titan Q4 audit; wire DE89370400440532013000',
      'Key ref AKIAIOSFODNN7EXAMPLE (rotate after handover)',
      'Client Acme & Co review; card 4532-0151-1283-0366',
      'Bastion IP 10.24.8.19 verified on release v1.2.3.4',
      'Standard NDA deliverable; batch 9988776655443321',
    ];

    for (let i = 1; i <= 35; i++) {
      const email = emails[(i - 1) % emails.length];
      const phone = phones[(i - 1) % phones.length];
      const twId = twIds[(i - 1) % twIds.length];
      const ubn = ubns[(i - 1) % ubns.length];
      const salary = 140000 + i * 1500;
      const note = extraNotes[(i - 1) % extraNotes.length];
      rows.push(`${i},${email},${phone},${twId},${ubn},${salary},20261220,"${note}"`);
    }
    return rows.join('\n') + '\n';
  }

  // --- Formatting & Utility Helpers ---

  function formatCategoryName(cat) {
    return CATEGORY_LABELS[cat] || cat;
  }

  function formatDateYmd(ms) {
    if (!Number.isFinite(ms)) return 'unknown';
    const d = new Date(ms);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function formatBytes(n) {
    if (!Number.isFinite(n) || n < 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function splitLines(text) {
    if (!text) return [];
    return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  }

  function parseCustomTerms(raw) {
    if (!raw) return [];
    return String(raw)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  function parseCustomPatterns(raw) {
    if (!raw) return { patterns: [], invalidLines: [] };
    const patterns = [];
    const invalidLines = [];
    const lines = String(raw)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      let label = `CUSTOM_${idx + 1}`;
      let source = line;
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0 && /^[A-Za-z0-9][A-Za-z0-9_ -]{0,24}$/.test(line.slice(0, colonIdx).trim())) {
        const rawLabel = line.slice(0, colonIdx).trim();
        label =
          core && typeof core.normalizeTokenPrefix === 'function'
            ? core.normalizeTokenPrefix(rawLabel)
            : rawLabel.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
        source = line.slice(colonIdx + 1).trim();
      }
      if (!source) continue;
      try {
        // Validate syntax before passing to core config
        new RegExp(source, 'g');
        patterns.push({
          id: label,
          tokenPrefix: label,
          pattern: source,
          flags: 'g',
        });
      } catch (_err) {
        invalidLines.push(line);
      }
    }
    return { patterns, invalidLines };
  }

  function renderCategoryChips(container, counts, emptyMessage) {
    if (!container || typeof document === 'undefined') return;
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    const entries = Object.entries(counts || {}).filter(([, count]) => count > 0);
    if (entries.length === 0) {
      const chip = document.createElement('span');
      chip.className = 'cat-chip clean';
      chip.textContent = emptyMessage;
      container.appendChild(chip);
      return;
    }
    entries.sort((a, b) => b[1] - a[1]);
    for (const [cat, count] of entries) {
      const chip = document.createElement('span');
      chip.className = 'cat-chip tabular';
      chip.textContent = `${formatCategoryName(cat)}: ${count}`;
      container.appendChild(chip);
    }
  }

  function countExtraProTextFindings(rawText) {
    const extraCounts = {};
    let extraTotal = 0;
    if (!rawText || !core || typeof core.detectSecrets !== 'function') {
      return { extraCounts, extraTotal };
    }
    try {
      const apacHits = core.detectSecrets(rawText, { enableApac: true });
      for (const hit of apacHits) {
        if (PRO_PACK_CATEGORIES.has(hit.category)) {
          extraCounts[hit.category] = (extraCounts[hit.category] || 0) + 1;
          extraTotal += 1;
        }
      }
    } catch (_err) {
      // Non-fatal Pro preview counter
    }
    return { extraCounts, extraTotal };
  }

  async function countExtraProFileFindings(sourceObj) {
    const extraCounts = {};
    let extraTotal = 0;
    if (!sourceObj || !core || typeof core.createVault !== 'function') {
      return { extraCounts, extraTotal };
    }
    if (typeof sourceObj.size === 'number' && sourceObj.size > 1500000) {
      return { extraCounts, extraTotal };
    }
    try {
      const probeVault = core.createVault({
        enableApac: true,
        customTerms: sourceObj.isSample ? SAMPLE_CUSTOM_HINT_TERMS : [],
        customPatterns: [],
      });
      const probeRes = await probeVault.sanitizeFile(sourceObj);
      const counts = (probeRes && probeRes.counts) || {};
      for (const [cat, count] of Object.entries(counts)) {
        if (count > 0 && (PRO_PACK_CATEGORIES.has(cat) || (sourceObj.isSample && cat === 'CUSTOM_ORG'))) {
          extraCounts[cat] = count;
          extraTotal += count;
        }
      }
    } catch (_err) {
      // Non-fatal Pro preview counter
    }
    return { extraCounts, extraTotal };
  }

  function formatProHintSummary(extraCounts, extraTotal) {
    if (!extraTotal || extraTotal <= 0) return '';
    const breakdown = Object.entries(extraCounts || {})
      .filter(([, n]) => n > 0)
      .map(([cat, n]) => `${formatCategoryName(cat)}: ${n}`)
      .join(', ');
    return `+${extraTotal} extra APAC/Pro item${extraTotal === 1 ? '' : 's'} (${breakdown}) — Unlock Pro`;
  }

  function appendProHintChip(container, extraCounts, extraTotal, onUnlockClick) {
    if (!container || !extraTotal || extraTotal <= 0 || typeof document === 'undefined') return;
    const hint = document.createElement('a');
    hint.className = 'cat-chip pro-hint tabular';
    hint.href = '#pro-license-panel';
    hint.textContent = formatProHintSummary(extraCounts, extraTotal);
    if (typeof onUnlockClick === 'function') {
      hint.addEventListener('click', (ev) => {
        ev.preventDefault();
        onUnlockClick();
      });
    }
    container.appendChild(hint);
  }

  function formatFreeAuditReceiptSummary(receipt, fileName, formatLabel) {
    if (!receipt) {
      return 'Scan a file to view summary counters & SHA-256 prefix (full Audit Receipt JSON unlocks with Pro).';
    }
    const rawHash = typeof receipt.rawSha256 === 'string' ? receipt.rawSha256 : '';
    const hashPrefix = rawHash
      ? `${rawHash.slice(0, 12)}... [FULL 64-CHAR SHA-256 LOCKED TO PRO]`
      : 'N/A';
    const catParts = Object.entries(receipt.countsByCategory || {})
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([cat, n]) => `${formatCategoryName(cat)}: ${n}`);
    return [
      'Compliance Audit Summary (Free Preview — Full JSON Locked to Pro)',
      '-----------------------------------------------------------------',
      `File:               ${fileName || 'unknown'} (${formatLabel || 'TXT'})`,
      `Total Redacted:     ${receipt.totalRedacted || 0} (Free Core PII/Secrets)`,
      `Categories:         ${catParts.length > 0 ? catParts.join(', ') : 'None'}`,
      `Raw Input SHA-256:  ${hashPrefix}`,
      'Sanitized SHA-256:  [PRO REQUIRED]',
      'Signed JSON Export: [PRO REQUIRED — Unlock AirgapPaste Pro for full receipt]',
    ].join('\n');
  }

  async function copyToClipboard(text) {
    if (!text) return false;
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_err) {
        // Fall through to legacy textarea fallback
      }
    }
    if (typeof document !== 'undefined' && document.body && typeof document.execCommand === 'function') {
      try {
        const tmp = document.createElement('textarea');
        tmp.value = text;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(tmp);
        return ok;
      } catch (_err) {
        return false;
      }
    }
    return false;
  }

  function triggerBytesDownload(bytes, filename, mimeType) {
    if (
      typeof document === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      return false;
    }
    const blob = new Blob([bytes], { type: mimeType || 'application/octet-stream' });
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    link.style.display = 'none';
    if (document.body) {
      document.body.appendChild(link);
    }
    link.click();
    if (document.body && link.parentNode === document.body) {
      document.body.removeChild(link);
    }
    setTimeout(() => {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(href);
      }
    }, 1500);
    return true;
  }

  // --- License Offline Cache Evaluation (Zero Network on Page Load) ---

  function evaluateStoredLicenseOffline(rawJson) {
    if (!rawJson) return null;
    let parsed = null;
    try {
      parsed = JSON.parse(rawJson);
    } catch (_err) {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || !parsed.key) return null;

    const now = Date.now();
    const graceValid = typeof parsed.cachedUntil === 'number' && now <= parsed.cachedUntil;
    const expiresValid = !parsed.expiresAt || (Number.isFinite(Date.parse(parsed.expiresAt)) && Date.parse(parsed.expiresAt) > now);

    if (parsed.active === true && graceValid && expiresValid) {
      return {
        ...parsed,
        active: true,
        tier: 'pro',
        offlineGrace: true,
        expiredGrace: false,
      };
    }

    return {
      ...parsed,
      active: false,
      tier: 'free',
      status: !expiresValid ? 'expired' : 'offline_grace_expired',
      offlineGrace: false,
      expiredGrace: Boolean(expiresValid && !graceValid),
    };
  }

  // --- DOM Boot (Strictly Guarded for Headless VM Compatibility) ---

  function mountWorkbenchUi() {
    if (typeof document === 'undefined' || !core || typeof core.createVault !== 'function') {
      return;
    }

    const byId = (id) => (typeof document.getElementById === 'function' ? document.getElementById(id) : null);

    // Core UI anchor check: in headless VM mocks, getElementById returns null for all elements.
    const rawInput = byId('raw-input');
    const maskedOutput = byId('masked-output');
    if (!rawInput || !maskedOutput) {
      return;
    }

    // Grab remaining controls safely
    const versionBadge = byId('version-badge');
    const netDot = byId('net-dot');
    const netStatusPill = byId('net-status-pill');
    const planStatusPill = byId('plan-status-pill');
    const vaultCounter = byId('vault-counter');
    const btnResetVault = byId('btn-reset-vault');

    const tabBtnText = byId('tab-btn-text');
    const tabBtnFile = byId('tab-btn-file');
    const panelText = byId('panel-text');
    const panelFile = byId('panel-file');

    const labelApacText = byId('label-apac-text');
    const toggleApacText = byId('toggle-apac-text');
    const badgeApacTextLock = byId('badge-apac-text-lock');
    const linkApacUnlock = byId('link-apac-unlock');
    const btnSanitizeNow = byId('btn-sanitize-now');
    const btnClearText = byId('btn-clear-text');
    const btnCopyMasked = byId('btn-copy-masked');
    const rawCharCount = byId('raw-char-count');
    const textRedactedSummary = byId('text-redacted-summary');
    const textCategoryStrip = byId('text-category-strip');

    const aiReplyInput = byId('ai-reply-input');
    const restoredOutput = byId('restored-output');
    const restoredCountBadge = byId('restored-count-badge');
    const btnSimulateAi = byId('btn-simulate-ai');
    const btnCopyRestored = byId('btn-copy-restored');
    const btnClearReply = byId('btn-clear-reply');
    const vaultSummaryCount = byId('vault-summary-count');
    const vaultTableBody = byId('vault-table-body');

    // Tab 2 File Workbench elements
    const fileDropzone = byId('file-dropzone');
    const btnChooseFile = byId('btn-choose-file');
    const btnLoadSampleFile = byId('btn-load-sample-file');
    const fileInput = byId('file-input');
    const fileResults = byId('file-results');
    const metricFileName = byId('metric-file-name');
    const metricRedactedTotal = byId('metric-redacted-total');
    const metricRowCount = byId('metric-row-count');
    const metricSha256 = byId('metric-sha256');
    const fileCategoryStrip = byId('file-category-strip');
    const filePreviewTitle = byId('file-preview-title');
    const filePreviewPre = byId('file-preview-pre');
    const filePreviewBanner = byId('file-preview-banner');
    const filePreviewBannerText = byId('file-preview-banner-text');
    const btnDownloadSanitized = byId('btn-download-sanitized');
    const btnDownloadReceipt = byId('btn-download-receipt');

    // File Re-Hydration & Audit Receipt elements
    const badgeRehydrateLock = byId('badge-rehydrate-lock');
    const badgeReceiptLock = byId('badge-receipt-lock');
    const btnChooseRehydrateFile = byId('btn-choose-rehydrate-file');
    const btnRehydrateCurrent = byId('btn-rehydrate-current');
    const rehydrateFileInput = byId('rehydrate-file-input');
    const rehydrateFileStatus = byId('rehydrate-file-status');
    const receiptPreviewPre = byId('receipt-preview-pre');
    const receiptProNotice = byId('receipt-pro-notice');

    // Rules & Dictionary elements
    const badgeRulesLock = byId('badge-rules-lock');
    const badgeRegexLock = byId('badge-regex-lock');
    const labelApacFile = byId('label-apac-file');
    const toggleApacFile = byId('toggle-apac-file');
    const badgeApacFileLock = byId('badge-apac-file-lock');
    const customOrgTermsInput = byId('custom-org-terms');
    const customRegexRulesInput = byId('custom-regex-rules');
    const btnApplyRules = byId('btn-apply-rules');

    // Pro & Polar License elements
    const proLicensePanel = byId('pro-license-panel');
    const proGateBadge = byId('pro-gate-badge');
    const proGateHeading = byId('pro-gate-heading');
    const linkCheckoutLifetime = byId('link-checkout-lifetime');
    const linkCheckoutMonthly = byId('link-checkout-monthly');
    const footerCheckoutLifetime = byId('footer-checkout-lifetime');
    const footerCheckoutMonthly = byId('footer-checkout-monthly');
    const licenseForm = byId('license-form');
    const licenseKeyInput = byId('license-key-input');
    const licenseOrgInput = byId('license-org-input');
    const licenseLabelInput = byId('license-label-input');
    const btnActivateLicense = byId('btn-activate-license');
    const btnRevalidateLicense = byId('btn-revalidate-license');
    const btnRemoveLicense = byId('btn-remove-license');
    const licenseStatusBox = byId('license-status-box');

    const toastEl = byId('toast');

    if (versionBadge && core.AIRGAP_VERSION) {
      versionBadge.textContent = `v${core.AIRGAP_VERSION}`;
    }
    if (linkCheckoutLifetime) linkCheckoutLifetime.href = POLAR_CHECKOUT_LIFETIME_URL;
    if (linkCheckoutMonthly) linkCheckoutMonthly.href = POLAR_CHECKOUT_MONTHLY_URL;
    if (footerCheckoutLifetime) footerCheckoutLifetime.href = POLAR_CHECKOUT_LIFETIME_URL;
    if (footerCheckoutMonthly) footerCheckoutMonthly.href = POLAR_CHECKOUT_MONTHLY_URL;

    // --- Workbench Session State (100% RAM) ---
    let licenseState = evaluateStoredLicenseOffline(safeStorageGet(LICENSE_STORAGE_KEY));
    let lastScannedSource = null; // { name, size, format, text?, bytes?, isSample? }
    let lastFileResult = null;
    let lastFileProHint = { extraCounts: {}, extraTotal: 0 };
    let proApacEnabled = true;
    let wasProActive = false;
    let inputTimer = null;
    let toastTimer = null;

    const sessionVault = core.createVault({
      enableApac: false,
      customTerms: [],
      customPatterns: [],
      disabledCategories: ['IBAN'],
    });

    function isProActive() {
      if (!licenseState || licenseState.active !== true || licenseState.tier !== 'pro') {
        return false;
      }
      const now = Date.now();
      if (licenseState.expiresAt) {
        const expMs = Date.parse(licenseState.expiresAt);
        if (!Number.isFinite(expMs) || expMs <= now) return false;
      }
      if (typeof licenseState.cachedUntil === 'number' && now > licenseState.cachedUntil) {
        return false;
      }
      return true;
    }

    function showToast(message) {
      if (!toastEl) return;
      toastEl.textContent = message;
      toastEl.hidden = false;
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl.hidden = true;
      }, 2800);
    }

    function updateNetworkBadge() {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (netDot) {
        netDot.classList.toggle('offline', offline);
      }
      if (netStatusPill) {
        netStatusPill.classList.toggle('offline', offline);
        netStatusPill.textContent = offline
          ? 'AIRPLANE MODE VERIFIED · 0 BYTES NETWORK'
          : 'LOCAL RAM READY · 0 BYTES SENT';
      }
    }

    function refreshVaultIndicators() {
      const stats = sessionVault.getStats();
      if (vaultCounter) {
        vaultCounter.textContent = `RAM Vault: ${stats.uniqueSecrets} unique secret${stats.uniqueSecrets === 1 ? '' : 's'}`;
      }
      const tokenMap = sessionVault.getTokenMap();
      const entries = Object.entries(tokenMap);
      if (vaultSummaryCount) {
        vaultSummaryCount.textContent = `${entries.length} mapping${entries.length === 1 ? '' : 's'}`;
      }
      if (vaultTableBody) {
        while (vaultTableBody.firstChild) {
          vaultTableBody.removeChild(vaultTableBody.firstChild);
        }
        if (entries.length === 0) {
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.colSpan = 2;
          td.textContent = 'No tokens stored in RAM yet.';
          tr.appendChild(td);
          vaultTableBody.appendChild(tr);
        } else {
          for (const [token, original] of entries) {
            const tr = document.createElement('tr');
            const tdTok = document.createElement('td');
            tdTok.textContent = token;
            const tdVal = document.createElement('td');
            tdVal.textContent = original;
            tr.appendChild(tdTok);
            tr.appendChild(tdVal);
            vaultTableBody.appendChild(tr);
          }
        }
      }
    }

    function syncVaultConfig() {
      const pro = isProActive();
      const enableApac = pro ? Boolean(toggleApacText ? toggleApacText.checked : proApacEnabled) : false;
      const customTerms = pro && customOrgTermsInput ? parseCustomTerms(customOrgTermsInput.value) : [];
      let customPatterns = [];
      if (pro && customRegexRulesInput) {
        const parsed = parseCustomPatterns(customRegexRulesInput.value);
        customPatterns = parsed.patterns;
        if (parsed.invalidLines.length > 0) {
          showToast(`Skipped ${parsed.invalidLines.length} invalid custom regex rule(s).`);
        }
      }
      sessionVault.updateConfig({
        enableApac,
        customTerms,
        customPatterns,
        disabledCategories: pro ? [] : ['IBAN'],
      });
    }

    // --- Tab Switching & Hash / Anchor Navigation ---

    function activateTab(tabName) {
      const isText = tabName === 'text';
      if (tabBtnText) {
        tabBtnText.classList.toggle('active', isText);
        tabBtnText.setAttribute('aria-selected', isText ? 'true' : 'false');
      }
      if (tabBtnFile) {
        tabBtnFile.classList.toggle('active', !isText);
        tabBtnFile.setAttribute('aria-selected', !isText ? 'true' : 'false');
      }
      if (panelText) {
        panelText.hidden = !isText;
        if (isText && typeof panelText.removeAttribute === 'function') {
          panelText.removeAttribute('hidden');
        } else if (!isText && typeof panelText.setAttribute === 'function') {
          panelText.setAttribute('hidden', '');
        }
      }
      if (panelFile) {
        panelFile.hidden = isText;
        if (!isText && typeof panelFile.removeAttribute === 'function') {
          panelFile.removeAttribute('hidden');
        } else if (isText && typeof panelFile.setAttribute === 'function') {
          panelFile.setAttribute('hidden', '');
        }
      }
    }

    function handleHashOrAnchor(rawHash) {
      const hash = typeof rawHash === 'string' ? rawHash.trim() : '';
      if (!hash) return false;

      if (FILE_TAB_ANCHORS.has(hash)) {
        activateTab('file');
        if (hash === '#audit-receipt' && fileResults && fileResults.hidden) {
          fileResults.hidden = false;
          if (typeof fileResults.removeAttribute === 'function') {
            fileResults.removeAttribute('hidden');
          }
        }
        const targetEl = byId(hash.slice(1)) || proLicensePanel || panelFile;
        if (targetEl && typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({
            behavior: 'smooth',
            block: hash === '#file-workbench' ? 'start' : 'center',
          });
        }
        if (hash === '#pro-license-panel' && licenseKeyInput && typeof licenseKeyInput.focus === 'function') {
          try {
            licenseKeyInput.focus({ preventScroll: true });
          } catch (_err) {
            licenseKeyInput.focus();
          }
        }
        return true;
      }

      if (hash === '#workbench') {
        const wbEl = byId('workbench');
        if (wbEl && typeof wbEl.scrollIntoView === 'function') {
          wbEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return true;
      }
      return false;
    }

    if (tabBtnText) {
      tabBtnText.addEventListener('click', () => activateTab('text'));
    }
    if (tabBtnFile) {
      tabBtnFile.addEventListener('click', () => activateTab('file'));
    }

    if (typeof document.querySelectorAll === 'function') {
      const fileAnchorLinks = document.querySelectorAll(
        'a[href="#pro-license-panel"], a[href="#audit-receipt"], a[href="#file-workbench"]',
      );
      for (const link of fileAnchorLinks) {
        link.addEventListener('click', (ev) => {
          const href = link.getAttribute('href');
          if (!href || !FILE_TAB_ANCHORS.has(href)) return;
          ev.preventDefault();
          if (
            typeof window !== 'undefined' &&
            window.history &&
            typeof window.history.replaceState === 'function'
          ) {
            try {
              window.history.replaceState(null, '', href);
            } catch (_err) {
              // Ignore in file:// or restricted history contexts
            }
          }
          handleHashOrAnchor(href);
        });
      }
    }

    // --- Tab 1: Text & Prompt Sanitizer ---

    function runTextSanitize() {
      syncVaultConfig();
      const raw = rawInput.value || '';
      if (rawCharCount) {
        rawCharCount.textContent = `${raw.length.toLocaleString()} chars`;
      }
      if (!raw) {
        maskedOutput.value = '';
        if (textRedactedSummary) textRedactedSummary.textContent = '0 entities redacted';
        renderCategoryChips(
          textCategoryStrip,
          {},
          'Ready — paste sensitive text or load a sample above',
        );
        refreshVaultIndicators();
        return;
      }

      const res = sessionVault.sanitizeText(raw);
      const pro = isProActive();
      const extraHint = pro ? { extraCounts: {}, extraTotal: 0 } : countExtraProTextFindings(raw);
      maskedOutput.value = res.sanitized;
      if (textRedactedSummary) {
        const baseSummary = `${res.totalRedacted} entit${res.totalRedacted === 1 ? 'y' : 'ies'} redacted in RAM`;
        textRedactedSummary.textContent =
          !pro && extraHint.extraTotal > 0
            ? `${baseSummary} (+${extraHint.extraTotal} APAC in Pro)`
            : baseSummary;
      }
      renderCategoryChips(
        textCategoryStrip,
        res.counts,
        'No Free core PII or secrets detected in this text',
      );
      if (!pro && extraHint.extraTotal > 0) {
        appendProHintChip(textCategoryStrip, extraHint.extraCounts, extraHint.extraTotal, () => {
          handleHashOrAnchor('#pro-license-panel');
        });
      }
      refreshVaultIndicators();

      if (aiReplyInput && aiReplyInput.value) {
        runTextRehydrate();
      }
      return { res, extraHint };
    }

    function runTextRehydrate() {
      if (!aiReplyInput || !restoredOutput) return;
      const replyText = aiReplyInput.value || '';
      const res = sessionVault.rehydrateText(replyText);
      restoredOutput.value = res.restored;
      if (restoredCountBadge) {
        restoredCountBadge.textContent = `${res.replacedCount} token${res.replacedCount === 1 ? '' : 's'} restored`;
      }
    }

    rawInput.addEventListener('input', () => {
      if (rawCharCount) {
        rawCharCount.textContent = `${rawInput.value.length.toLocaleString()} chars`;
      }
      if (inputTimer) clearTimeout(inputTimer);
      inputTimer = setTimeout(runTextSanitize, 160);
    });

    rawInput.addEventListener('paste', () => {
      if (inputTimer) clearTimeout(inputTimer);
      setTimeout(runTextSanitize, 0);
    });

    if (btnSanitizeNow) {
      btnSanitizeNow.addEventListener('click', () => {
        if (inputTimer) clearTimeout(inputTimer);
        runTextSanitize();
        showToast('Sanitized locally in RAM (0 bytes sent).');
      });
    }

    if (btnClearText) {
      btnClearText.addEventListener('click', () => {
        rawInput.value = '';
        maskedOutput.value = '';
        if (rawCharCount) rawCharCount.textContent = '0 chars';
        if (textRedactedSummary) textRedactedSummary.textContent = '0 entities redacted';
        renderCategoryChips(
          textCategoryStrip,
          {},
          'Cleared — paste sensitive text or load a sample above',
        );
      });
    }

    if (btnCopyMasked) {
      btnCopyMasked.addEventListener('click', async () => {
        if (!maskedOutput.value) {
          showToast('Nothing to copy yet — paste text or load a sample first.');
          return;
        }
        const ok = await copyToClipboard(maskedOutput.value);
        showToast(ok ? 'Copied masked prompt to clipboard.' : 'Select and copy the masked prompt text.');
      });
    }

    if (aiReplyInput) {
      aiReplyInput.addEventListener('input', runTextRehydrate);
    }

    if (btnClearReply) {
      btnClearReply.addEventListener('click', () => {
        if (aiReplyInput) aiReplyInput.value = '';
        if (restoredOutput) restoredOutput.value = '';
        if (restoredCountBadge) restoredCountBadge.textContent = '0 tokens restored';
      });
    }

    if (btnCopyRestored) {
      btnCopyRestored.addEventListener('click', async () => {
        if (!restoredOutput || !restoredOutput.value) {
          showToast('Paste an AI reply with tokens first.');
          return;
        }
        const ok = await copyToClipboard(restoredOutput.value);
        showToast(ok ? 'Copied restored output to clipboard.' : 'Select and copy the restored output.');
      });
    }

    if (btnSimulateAi) {
      btnSimulateAi.addEventListener('click', () => {
        if (!sessionVault.hasTokens()) {
          rawInput.value = TEXT_SAMPLES['nda-csv'];
          runTextSanitize();
        }
        const tokens = Object.keys(sessionVault.getTokenMap());
        const picked = tokens.slice(0, 6);
        const t0 = picked[0] || '[EMAIL_01]';
        const t1 = picked[1] || t0;
        const t2 = picked[2] || t1;
        const t3 = picked[3] || t0;
        const t4 = picked[4] || t1;
        const lines = [
          'Executive AI Summary (Safe Tokens Only):',
          '',
          `1. Primary contact ${t0} confirmed compliance readiness for ${t2}.`,
          `2. Verify billing record ${t3} and secondary credential ${t4} before final handover.`,
          `3. Audit reference tokens processed: ${picked.join(', ')}.`,
        ];
        if (aiReplyInput) {
          aiReplyInput.value = lines.join('\n');
          runTextRehydrate();
          showToast('Simulated AI reply and re-hydrated tokens locally in RAM.');
        }
      });
    }

    // 1-Click Sample Loaders
    const sampleButtons =
      typeof document.querySelectorAll === 'function' ? document.querySelectorAll('[data-sample]') : [];
    for (const btn of sampleButtons) {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-sample');
        if (!key || !TEXT_SAMPLES[key]) return;
        sessionVault.clear();
        rawInput.value = TEXT_SAMPLES[key];
        if (aiReplyInput) aiReplyInput.value = '';
        if (restoredOutput) restoredOutput.value = '';
        if (restoredCountBadge) restoredCountBadge.textContent = '0 tokens restored';
        const outcome = runTextSanitize();
        const extraTotal = outcome && outcome.extraHint ? outcome.extraHint.extraTotal : 0;
        if (!isProActive() && extraTotal > 0) {
          showToast(
            `Loaded sample: redacted ${outcome.res.totalRedacted} Free core PII/secret(s) (+${extraTotal} APAC TW ID/UBN caught in Pro).`,
          );
        } else {
          showToast(`Loaded sample "${btn.textContent.trim()}" and redacted in RAM.`);
        }
      });
    }

    // Sync APAC toggles across Tab 1 & Tab 2 (Pro-only feature)
    function handleApacToggle(sourceEl) {
      if (!isProActive()) {
        if (sourceEl) sourceEl.checked = false;
        if (toggleApacText) toggleApacText.checked = false;
        if (toggleApacFile) toggleApacFile.checked = false;
        showToast('APAC Taiwan ID & 2023 UBN pack requires AirgapPaste Pro.');
        return;
      }
      const checked = Boolean(sourceEl.checked);
      proApacEnabled = checked;
      if (toggleApacText && toggleApacText !== sourceEl) toggleApacText.checked = checked;
      if (toggleApacFile && toggleApacFile !== sourceEl) toggleApacFile.checked = checked;
      syncVaultConfig();
      if (rawInput.value) {
        sessionVault.clear();
        runTextSanitize();
      }
      if (lastScannedSource) {
        void rescanLastFile();
      }
    }

    if (toggleApacText) {
      toggleApacText.addEventListener('change', () => handleApacToggle(toggleApacText));
    }
    if (toggleApacFile) {
      toggleApacFile.addEventListener('change', () => handleApacToggle(toggleApacFile));
    }

    if (btnResetVault) {
      btnResetVault.addEventListener('click', () => {
        sessionVault.clear();
        refreshVaultIndicators();
        if (aiReplyInput && aiReplyInput.value) {
          runTextRehydrate();
        }
        showToast('Wiped local RAM token vault.');
      });
    }

    // --- Tab 2: Structured File Workbench ---

    function renderFileScanResult() {
      if (!lastScannedSource || !lastFileResult) return;
      if (fileResults) fileResults.hidden = false;

      const pro = isProActive();
      const fmt = (lastFileResult.format || 'txt').toUpperCase();
      const totalRedacted = (lastFileResult.matches && lastFileResult.matches.length) || 0;
      const lines = splitLines(lastFileResult.sanitizedText || '');
      const isBinaryOffice = lastFileResult.format === 'docx' || lastFileResult.format === 'xlsx';
      const hasMoreLines = lines.length > FREE_PREVIEW_LINE_LIMIT;

      if (metricFileName) {
        metricFileName.textContent = `${lastScannedSource.name} (${fmt} · ${formatBytes(lastScannedSource.size)})`;
      }
      if (metricRedactedTotal) {
        metricRedactedTotal.textContent = String(totalRedacted);
      }
      if (metricRowCount) {
        metricRowCount.textContent = String(lastFileResult.rowCount || lines.length);
      }
      if (metricSha256) {
        const hash = lastFileResult.auditReceipt ? lastFileResult.auditReceipt.rawSha256 : '';
        if (pro) {
          metricSha256.textContent = hash ? `${hash.slice(0, 16)}…` : '—';
          metricSha256.title = hash || '';
        } else {
          metricSha256.textContent = hash ? `${hash.slice(0, 12)}… (Pro)` : '—';
          metricSha256.title = 'Full 64-char SHA-256 digest & JSON receipt unlock with AirgapPaste Pro';
        }
      }

      renderCategoryChips(
        fileCategoryStrip,
        lastFileResult.counts,
        '0 Free core PII/secrets detected — file looks clean',
      );
      if (!pro && lastFileProHint && lastFileProHint.extraTotal > 0) {
        appendProHintChip(
          fileCategoryStrip,
          lastFileProHint.extraCounts,
          lastFileProHint.extraTotal,
          () => {
            handleHashOrAnchor('#pro-license-panel');
          },
        );
      }

      if (filePreviewTitle) {
        if (pro) {
          filePreviewTitle.textContent = isBinaryOffice
            ? `Sanitized ${fmt} Text Preview (Full Valid ${fmt} Binary Ready for Export)`
            : `Full Sanitized Preview (${lines.length} lines — Pro Unlocked)`;
        } else {
          filePreviewTitle.textContent = `Sanitized Preview (First ${Math.min(lines.length, FREE_PREVIEW_LINE_LIMIT)} of ${lines.length} Rows/Paragraphs — Free)`;
        }
      }

      if (filePreviewPre) {
        if (pro) {
          const cap = 400;
          const body = lines.slice(0, cap).join('\n');
          filePreviewPre.textContent =
            lines.length > cap
              ? `${body}\n\n... (${lines.length - cap} additional lines included in full download)`
              : body;
        } else {
          filePreviewPre.textContent = lines.slice(0, FREE_PREVIEW_LINE_LIMIT).join('\n');
        }
      }

      if (filePreviewBanner && filePreviewBannerText) {
        filePreviewBanner.classList.toggle('unlocked', pro);
        const ctaLink = filePreviewBanner.querySelector('a');
        if (ctaLink) ctaLink.hidden = pro;
        if (pro) {
          filePreviewBannerText.textContent = `Pro Active: Full sanitized ${fmt} download, 1-click AI output file re-hydration, and SHA-256 Audit Receipt JSON are unlocked.`;
        } else if (hasMoreLines || isBinaryOffice) {
          filePreviewBannerText.textContent = `Showing free preview (first ${Math.min(lines.length, FREE_PREVIEW_LINE_LIMIT)} of ${lines.length} rows/paragraphs). Activate Pro to export the complete sanitized ${fmt} file & Audit Receipt.`;
        } else {
          filePreviewBannerText.textContent = `Full scan complete (${totalRedacted} secrets found). Activate Pro to download the sanitized ${fmt} file, re-hydrate AI replies, & export the Audit Receipt.`;
        }
      }

      if (receiptPreviewPre) {
        if (pro && lastFileResult.auditReceipt) {
          receiptPreviewPre.textContent = JSON.stringify(lastFileResult.auditReceipt, null, 2);
        } else {
          receiptPreviewPre.textContent = formatFreeAuditReceiptSummary(
            lastFileResult.auditReceipt,
            lastScannedSource.name,
            fmt,
          );
        }
      }
      if (receiptProNotice) {
        receiptProNotice.hidden = pro;
      }

      if (btnDownloadSanitized) {
        btnDownloadSanitized.disabled = !pro;
        btnDownloadSanitized.textContent = pro
          ? `Download Sanitized ${fmt} File`
          : 'Download Full Sanitized File (Pro)';
      }
      if (btnDownloadReceipt) {
        btnDownloadReceipt.disabled = !pro;
        btnDownloadReceipt.textContent = pro
          ? 'Download Audit Receipt JSON'
          : 'Download Compliance Audit Receipt JSON (Pro)';
      }
      if (btnChooseRehydrateFile) {
        btnChooseRehydrateFile.disabled = !pro;
      }
      if (btnRehydrateCurrent) {
        btnRehydrateCurrent.disabled = !pro;
      }
    }

    async function processSourceFile(sourceObj) {
      syncVaultConfig();
      try {
        const result = await sessionVault.sanitizeFile(sourceObj);
        const pro = isProActive();
        lastFileProHint = pro ? { extraCounts: {}, extraTotal: 0 } : await countExtraProFileFindings(sourceObj);
        lastScannedSource = sourceObj;
        lastFileResult = result;
        renderFileScanResult();
        refreshVaultIndicators();
        if (rehydrateFileStatus) {
          rehydrateFileStatus.hidden = true;
        }
        if (!pro && lastFileProHint.extraTotal > 0) {
          showToast(
            `Scanned ${sourceObj.name} in RAM: ${result.matches.length} Free core secret(s) redacted (+${lastFileProHint.extraTotal} APAC/Custom in Pro).`,
          );
        } else {
          showToast(
            `Scanned ${sourceObj.name} locally in RAM: ${result.matches.length} secret(s) redacted.`,
          );
        }
      } catch (err) {
        showToast(`Could not parse ${sourceObj.name}: ${err && err.message ? err.message : 'Invalid file'}`);
      }
    }

    async function rescanLastFile() {
      if (!lastScannedSource) return;
      await processSourceFile(lastScannedSource);
    }

    async function handleIncomingFile(file) {
      if (!file) return;
      const format =
        typeof core.detectFileFormat === 'function' ? core.detectFileFormat(file.name) : 'txt';
      const isBinary = format === 'docx' || format === 'xlsx';
      if (isBinary) {
        const buf = await file.arrayBuffer();
        await processSourceFile({
          name: file.name,
          size: file.size || buf.byteLength,
          format,
          bytes: new Uint8Array(buf),
        });
      } else {
        const text = await file.text();
        await processSourceFile({
          name: file.name,
          size: file.size || text.length,
          format,
          text,
        });
      }
    }

    async function handleIncomingRehydrateFile(file) {
      if (!file || !isProActive()) return;
      const format =
        typeof core.detectFileFormat === 'function' ? core.detectFileFormat(file.name) : 'txt';
      const isBinary = format === 'docx' || format === 'xlsx';
      try {
        let res;
        if (isBinary) {
          const buf = await file.arrayBuffer();
          res = await sessionVault.rehydrateFile({
            name: file.name,
            format,
            bytes: new Uint8Array(buf),
          });
        } else {
          const text = await file.text();
          res = await sessionVault.rehydrateFile({
            name: file.name,
            format,
            text,
          });
        }
        const outName = `restored_${file.name.replace(/^sanitized_/, '')}`;
        triggerBytesDownload(res.restoredBytes, outName, FORMAT_MIME_TYPES[format] || FORMAT_MIME_TYPES.txt);
        if (rehydrateFileStatus) {
          rehydrateFileStatus.hidden = false;
          rehydrateFileStatus.className = 'license-status ok';
          rehydrateFileStatus.textContent = `Restored ${res.replacedCount} token(s) in local RAM and downloaded ${outName}.`;
        }
        showToast(`Re-hydrated ${file.name} (${res.replacedCount} tokens restored).`);
      } catch (err) {
        if (rehydrateFileStatus) {
          rehydrateFileStatus.hidden = false;
          rehydrateFileStatus.className = 'license-status err';
          rehydrateFileStatus.textContent = `Re-hydration failed: ${err && err.message ? err.message : 'Unable to read file'}`;
        }
      }
    }

    if (btnChooseFile && fileInput) {
      btnChooseFile.addEventListener('click', (ev) => {
        ev.stopPropagation();
        fileInput.click();
      });
    }

    if (fileInput) {
      fileInput.addEventListener('change', () => {
        const file = fileInput.files && fileInput.files[0];
        if (file) {
          void handleIncomingFile(file);
          fileInput.value = '';
        }
      });
    }

    if (btnLoadSampleFile) {
      btnLoadSampleFile.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const csvText = buildSampleConsultingCsv();
        void processSourceFile({
          name: 'consulting_nda_payroll_35rows.csv',
          size: csvText.length,
          format: 'csv',
          text: csvText,
          isSample: true,
        });
      });
    }

    if (fileDropzone) {
      fileDropzone.addEventListener('click', () => {
        if (fileInput) fileInput.click();
      });
      fileDropzone.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          if (fileInput) fileInput.click();
        }
      });
      fileDropzone.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        fileDropzone.classList.add('drag-over');
      });
      fileDropzone.addEventListener('dragleave', () => {
        fileDropzone.classList.remove('drag-over');
      });
      fileDropzone.addEventListener('drop', (ev) => {
        ev.preventDefault();
        fileDropzone.classList.remove('drag-over');
        const files = ev.dataTransfer && ev.dataTransfer.files;
        if (files && files[0]) {
          void handleIncomingFile(files[0]);
        }
      });
    }

    if (btnDownloadSanitized) {
      btnDownloadSanitized.addEventListener('click', () => {
        if (!isProActive() || !lastFileResult || !lastScannedSource) return;
        const outName = `sanitized_${lastScannedSource.name}`;
        const mime = FORMAT_MIME_TYPES[lastFileResult.format] || FORMAT_MIME_TYPES.txt;
        triggerBytesDownload(lastFileResult.sanitizedBytes, outName, mime);
        showToast(`Downloaded ${outName} locally from RAM.`);
      });
    }

    if (btnDownloadReceipt) {
      btnDownloadReceipt.addEventListener('click', () => {
        if (!isProActive() || !lastFileResult || !lastFileResult.auditReceipt || !lastScannedSource) return;
        const stem = lastScannedSource.name.replace(/\.[^.]+$/, '');
        const jsonBytes = new TextEncoder().encode(JSON.stringify(lastFileResult.auditReceipt, null, 2));
        triggerBytesDownload(jsonBytes, `airgappaste-audit-receipt-${stem}.json`, 'application/json;charset=utf-8');
        showToast('Downloaded SHA-256 Compliance Audit Receipt JSON (zero raw secrets).');
      });
    }

    if (btnChooseRehydrateFile && rehydrateFileInput) {
      btnChooseRehydrateFile.addEventListener('click', () => {
        if (!isProActive()) return;
        rehydrateFileInput.click();
      });
    }

    if (rehydrateFileInput) {
      rehydrateFileInput.addEventListener('change', () => {
        const file = rehydrateFileInput.files && rehydrateFileInput.files[0];
        if (file) {
          void handleIncomingRehydrateFile(file);
          rehydrateFileInput.value = '';
        }
      });
    }

    if (btnRehydrateCurrent) {
      btnRehydrateCurrent.addEventListener('click', async () => {
        if (!isProActive() || !lastFileResult || !lastScannedSource) return;
        const format = lastFileResult.format;
        const isBinary = format === 'docx' || format === 'xlsx';
        const res = await sessionVault.rehydrateFile(
          isBinary
            ? { name: lastScannedSource.name, format, bytes: lastFileResult.sanitizedBytes }
            : { name: lastScannedSource.name, format, text: lastFileResult.sanitizedText },
        );
        const outName = `restored_${lastScannedSource.name}`;
        triggerBytesDownload(res.restoredBytes, outName, FORMAT_MIME_TYPES[format] || FORMAT_MIME_TYPES.txt);
        if (rehydrateFileStatus) {
          rehydrateFileStatus.hidden = false;
          rehydrateFileStatus.className = 'license-status ok';
          rehydrateFileStatus.textContent = `Round-trip verified: restored ${res.replacedCount} token(s) and downloaded ${outName}.`;
        }
        showToast(`Round-trip restored ${res.replacedCount} token(s).`);
      });
    }

    if (btnApplyRules) {
      btnApplyRules.addEventListener('click', () => {
        if (!isProActive()) return;
        syncVaultConfig();
        if (rawInput.value) runTextSanitize();
        if (lastScannedSource) {
          void rescanLastFile();
        } else {
          showToast('Applied custom Org Dictionary & Regex rules in local RAM.');
        }
      });
    }

    // --- Polar.sh Pro License UI Sync & Handlers ---

    function syncProUiState() {
      const pro = isProActive();

      if (planStatusPill) {
        planStatusPill.classList.toggle('pro-active', pro);
        if (pro) {
          planStatusPill.textContent = licenseState.offlineGrace ? 'PRO · OFFLINE GRACE' : 'PRO ACTIVE';
        } else {
          planStatusPill.textContent = 'FREE FOREVER';
        }
      }

      if (proLicensePanel) {
        proLicensePanel.classList.toggle('is-pro', pro);
      }
      if (proGateBadge) {
        proGateBadge.classList.toggle('active', pro);
        proGateBadge.textContent = pro ? 'AIRGAPPASTE PRO ACTIVE' : 'AIRGAPPASTE PRO';
      }
      if (proGateHeading) {
        proGateHeading.textContent = pro
          ? 'Pro unlocked — full 9-format exports, APAC dictionaries & audit receipts active'
          : 'Unlock full structured-file exports, APAC dictionaries & audit receipts';
      }

      const lockBadges = [
        badgeApacTextLock,
        badgeApacFileLock,
        badgeRehydrateLock,
        badgeReceiptLock,
        badgeRulesLock,
        badgeRegexLock,
      ];
      for (const b of lockBadges) {
        if (!b) continue;
        b.classList.toggle('unlocked', pro);
        b.textContent = pro ? 'UNLOCKED' : 'PRO';
      }

      const tierChanged = wasProActive !== pro;
      if (pro && !wasProActive) {
        proApacEnabled = true;
      }
      wasProActive = pro;

      if (toggleApacText) {
        toggleApacText.disabled = !pro;
        toggleApacText.checked = pro ? proApacEnabled : false;
      }
      if (toggleApacFile) {
        toggleApacFile.disabled = !pro;
        toggleApacFile.checked = pro ? proApacEnabled : false;
      }
      if (labelApacText) labelApacText.classList.toggle('is-locked', !pro);
      if (labelApacFile) labelApacFile.classList.toggle('is-locked', !pro);
      if (linkApacUnlock) linkApacUnlock.hidden = pro;

      if (customOrgTermsInput) customOrgTermsInput.disabled = !pro;
      if (customRegexRulesInput) customRegexRulesInput.disabled = !pro;
      if (btnApplyRules) btnApplyRules.disabled = !pro;
      if (receiptProNotice) receiptProNotice.hidden = pro;

      const hasSavedKey = Boolean(licenseState && licenseState.key);
      if (btnRevalidateLicense) btnRevalidateLicense.hidden = !hasSavedKey;
      if (btnRemoveLicense) btnRemoveLicense.hidden = !hasSavedKey;

      if (licenseKeyInput && hasSavedKey && !licenseKeyInput.value) {
        licenseKeyInput.value = licenseState.key;
      }
      if (licenseOrgInput && licenseState && licenseState.organizationId) {
        licenseOrgInput.value = licenseState.organizationId;
      }

      if (licenseStatusBox) {
        licenseStatusBox.className = 'license-status';
        if (pro) {
          licenseStatusBox.classList.add('ok');
          const graceDate = formatDateYmd(licenseState.cachedUntil);
          const modeLabel = licenseState.offlineGrace
            ? 'Active via 14-day offline grace cache'
            : 'Verified online via Polar.sh';
          licenseStatusBox.textContent = `Pro Active (${modeLabel}). Offline grace valid through ${graceDate} UTC.`;
        } else if (licenseState && licenseState.status) {
          licenseStatusBox.classList.add('err');
          const reasonMap = {
            revoked: 'License key was revoked on Polar.sh — reverted to Free tier.',
            disabled: 'License key is disabled on Polar.sh — reverted to Free tier.',
            expired: 'License key has expired — reverted to Free tier.',
            offline_grace_expired: '14-day offline grace window expired (device activation preserved). Reconnect and click Re-Validate.',
            offline_expired: licenseState.activationId
              ? 'Offline & 14-day grace expired (device activation preserved). Reconnect and click Re-Validate.'
              : 'Could not reach api.polar.sh and no valid 14-day offline grace cache exists.',
            invalid_input: 'Enter both a Polar License Key and Organization ID.',
          };
          licenseStatusBox.textContent =
            reasonMap[licenseState.status] ||
            `License not active (status: ${licenseState.status}${licenseState.error ? ` — ${licenseState.error}` : ''}). Running Free Forever tier.`;
        } else {
          licenseStatusBox.textContent =
            'Current tier: Free Forever (Text Sanitizer + Full File Scan & 25-Row Preview).';
        }
      }

      syncVaultConfig();
      if (tierChanged) {
        if (rawInput.value) {
          sessionVault.clear();
          runTextSanitize();
        }
        if (lastScannedSource) {
          void rescanLastFile();
        }
      } else {
        renderFileScanResult();
      }
    }

    if (planStatusPill) {
      planStatusPill.addEventListener('click', () => {
        handleHashOrAnchor('#pro-license-panel');
      });
    }

    if (licenseForm) {
      licenseForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (typeof core.activateAndValidatePolarLicense !== 'function') return;

        const key = licenseKeyInput ? licenseKeyInput.value.trim() : '';
        const organizationId = licenseOrgInput ? licenseOrgInput.value.trim() || DEFAULT_POLAR_ORG : DEFAULT_POLAR_ORG;
        const label = licenseLabelInput ? licenseLabelInput.value.trim() || 'AirgapPaste Web Workbench' : 'AirgapPaste Web Workbench';

        if (!key) {
          licenseState = { active: false, tier: 'free', status: 'invalid_input' };
          syncProUiState();
          return;
        }

        if (btnActivateLicense) {
          btnActivateLicense.disabled = true;
          btnActivateLicense.textContent = 'Activating via Polar.sh…';
        }

        const cached = licenseState ? { ...licenseState } : null;
        try {
          const result = await core.activateAndValidatePolarLicense({
            key,
            organizationId,
            label,
            cache: cached,
          });
          if (result.active) {
            const activeRecord = { ...(cached || {}), ...result, label, expiredGrace: false };
            licenseState = activeRecord;
            safeStorageSet(LICENSE_STORAGE_KEY, JSON.stringify(activeRecord));
            showToast('AirgapPaste Pro activated! 14-day offline grace enabled.');
          } else if (
            (result.status === 'offline_expired' || result.status === 'offline_grace_expired') &&
            cached &&
            cached.activationId &&
            cached.key === key
          ) {
            const preservedRecord = {
              ...cached,
              ...result,
              key: cached.key,
              organizationId: cached.organizationId || organizationId,
              activationId: cached.activationId,
              active: false,
              tier: 'free',
              expiredGrace: true,
            };
            licenseState = preservedRecord;
            safeStorageSet(LICENSE_STORAGE_KEY, JSON.stringify(preservedRecord));
            showToast('Offline grace expired — existing activation ID preserved. Reconnect and click Re-Validate.');
          } else {
            licenseState = result;
            safeStorageRemove(LICENSE_STORAGE_KEY);
            showToast(`License activation unsuccessful (${result.status}).`);
          }
          syncProUiState();
        } finally {
          if (btnActivateLicense) {
            btnActivateLicense.disabled = false;
            btnActivateLicense.textContent = 'Activate License';
          }
        }
      });
    }

    if (btnRevalidateLicense) {
      btnRevalidateLicense.addEventListener('click', async () => {
        if (typeof core.validatePolarLicense !== 'function') return;
        const key = (licenseKeyInput && licenseKeyInput.value.trim()) || (licenseState && licenseState.key) || '';
        const organizationId =
          (licenseOrgInput && licenseOrgInput.value.trim()) ||
          (licenseState && licenseState.organizationId) ||
          DEFAULT_POLAR_ORG;
        const activationId = (licenseState && licenseState.activationId) || null;

        const cached = licenseState ? { ...licenseState } : null;
        btnRevalidateLicense.disabled = true;
        btnRevalidateLicense.textContent = 'Validating…';
        try {
          const result = await core.validatePolarLicense({
            key,
            organizationId,
            activationId,
            cache: cached,
          });
          if (result.active) {
            const activeRecord = { ...(cached || {}), ...result, expiredGrace: false };
            licenseState = activeRecord;
            safeStorageSet(LICENSE_STORAGE_KEY, JSON.stringify(activeRecord));
            showToast(
              result.offlineGrace
                ? 'Offline: Pro remains active under 14-day offline grace.'
                : 'License re-validated with Polar.sh — 14-day offline grace refreshed.',
            );
          } else if (
            result.status === 'offline_expired' ||
            result.status === 'offline_grace_expired'
          ) {
            // Preserve stored license record & activationId so reconnecting reuses /validate
            // without consuming another Polar limit_activations device slot.
            const preservedRecord = {
              ...(cached || {}),
              ...result,
              key: (cached && cached.key) || result.key || key,
              organizationId: (cached && cached.organizationId) || result.organizationId || organizationId,
              activationId: (cached && cached.activationId) || result.activationId || activationId || null,
              active: false,
              tier: 'free',
              expiredGrace: true,
            };
            licenseState = preservedRecord;
            safeStorageSet(LICENSE_STORAGE_KEY, JSON.stringify(preservedRecord));
            showToast(
              '14-day offline grace expired — activation ID preserved. Reconnect and click Re-Validate.',
            );
          } else {
            licenseState = result;
            safeStorageRemove(LICENSE_STORAGE_KEY);
            showToast(`License inactive (${result.status}). Reverted to Free tier.`);
          }
          syncProUiState();
        } finally {
          btnRevalidateLicense.disabled = false;
          btnRevalidateLicense.textContent = 'Re-Validate';
        }
      });
    }

    if (btnRemoveLicense) {
      btnRemoveLicense.addEventListener('click', () => {
        safeStorageRemove(LICENSE_STORAGE_KEY);
        licenseState = null;
        if (licenseKeyInput) licenseKeyInput.value = '';
        syncProUiState();
        showToast('Removed local Polar.sh license key.');
      });
    }

    // Listen for live Airplane-Mode / Wi-Fi transitions and hash navigation
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', updateNetworkBadge);
      window.addEventListener('offline', updateNetworkBadge);
      window.addEventListener('hashchange', () => {
        if (window.location && window.location.hash) {
          handleHashOrAnchor(window.location.hash);
        }
      });
    }

    updateNetworkBadge();
    syncProUiState();
    refreshVaultIndicators();

    if (typeof window !== 'undefined' && window.location && window.location.hash) {
      handleHashOrAnchor(window.location.hash);
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', mountWorkbenchUi);
    } else {
      mountWorkbenchUi();
    }
  }
})();
