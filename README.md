# AirgapPaste

**100% local, zero-telemetry reversible PII, secret, and structured-file sanitizer** for ChatGPT, Claude, Gemini, Perplexity, DeepSeek, and Microsoft Copilot.

AirgapPaste runs entirely inside your browser's volatile RAM with **zero external runtime dependencies**, **zero analytics**, and **zero cloud processing**. It ships from one shared deterministic core across two surfaces:

1. **Offline Companion Web Workbench (`dist/web/`)** — zero-install browser app (works in Airplane Mode via local Service Worker cache) for sanitizing and re-hydrating text and 9 structured file formats (`CSV`, `TSV`, `JSON`, `YAML`, `.env`, `.log`, `.sql`, `.docx`, `.xlsx`).
2. **Manifest V3 Browser Extensions (`dist/edge/`, `dist/firefox/`)** — live capture-phase `paste` and fail-closed `drop` interception on explicit AI chat domains, with non-destructive unmasking rendered strictly inside a closed Shadow DOM drawer.

---

## Local-Only Architecture

| Layer | File(s) | Responsibility |
| :--- | :--- | :--- |
| Deterministic Detectors | `packages/core/detectors.js` | Emails, US/TW phones, Luhn payment cards, US SSN, mod-97 IBAN, IPv4, API keys/JWT/PEM/DB URIs, Taiwan National ID (mod-10), Taiwan UBN (2023 MOF mod-5 + 7th-digit-7 rule), custom CJK/English org dictionaries, and overlap resolution |
| Pure-JS ZIP / OOXML Engine | `packages/core/zip_ooxml.js` | Zero-dependency ZIP/DEFLATE parser and writer for `.docx` (split `<w:r><w:t>` runs + `docProps/core.xml` + XML escaping) and `.xlsx` (`sharedStrings`, `inlineStr`, header-aware numeric UBN cells) |
| Structured File Sanitizer | `packages/core/file_sanitizer.js` | Reversible sanitization and SHA-256 compliance audit receipts (hashes and category counts only — zero raw secrets) across `csv`, `tsv`, `json`, `yaml`, `env`, `log`, `sql`, `docx`, and `xlsx` |
| Ephemeral RAM Vault | `packages/core/vault.js` | Deterministic token maps (`[EMAIL_01]`, `[TW_ID_01]`, `[TW_UBN_01]`, `[SECRET_01]`, `[ORG_01]`) held in memory (or MV3 RAM-only `storage.session`, cleared on browser close) |
| Opt-In Polar License Client | `packages/core/license.js` | Unauthenticated Polar.sh Customer Portal `/activate` + `/validate` lifecycle with `activation_id` persistence and 14-day offline grace |
| DOM Interception Engine | `packages/extension/dom_engine.js` | Synchronous capture-phase paste/drop interception, `parentElement.isContentEditable` traversal, streamed split-token detection, and non-destructive overlay extraction (host page DOM is never mutated with raw secrets) |

### Security & Privacy Boundaries

- **Zero external runtime dependencies**: `package.json` has `"dependencies": {}`. Zero third-party CDNs, web fonts, analytics SDKs, or remote scripts.
- **Strict MV3 permissions**: Requests only `"storage"` and explicit AI chat host patterns (never `<all_urls>`, `cookies`, `history`, `tabs`, or `webRequest`).
- **Firefox 140+ `data_collection_permissions`**: Declares `required: ["none"]` for the core sanitizer and `optional: ["authenticationInfo"]` solely for user-initiated Polar.sh Pro license key activation.
- **Non-destructive unmasking**: Restored originals appear inside a closed Shadow DOM drawer and 1-click Copy Re-Hydrated action so raw secrets are never written back into host AI page scripts or DOM telemetry.

---

## DevTools Zero-Network Verification (Airplane Mode Proof)

You can audit the zero-network claim in under 30 seconds without trusting any marketing copy:

1. Open the Offline Companion Web Workbench (`dist/web/index.html` served locally or deployed on Cloudflare Pages with **Cloudflare Web Analytics disabled**) or install the Edge/Firefox extension.
2. Open **Browser DevTools -> Network** (check **Preserve log**).
3. Turn off Wi-Fi or toggle **Offline** in DevTools Network.
4. Reload the Web Workbench (served from `sw.js` local cache), paste sensitive text or drop a `.csv` / `.xlsx` / `.docx` file, sanitize it, and re-hydrate a sample AI reply.
5. Inspect the Network tab: **0 outbound requests and 0 bytes transmitted**.

The only outbound network requests AirgapPaste can ever issue are explicit, user-triggered HTTPS `POST` calls to `https://api.polar.sh/v1/customer-portal/license-keys/activate` and `https://api.polar.sh/v1/customer-portal/license-keys/validate` when you click **Activate License** or **Re-Validate** for AirgapPaste Pro.

---

## Reproducible Build (Firefox AMO Source Verification)

### Prerequisites

- **Node.js `>= 20.0.0`** (tested on Node `26.x`; zero `npm install` step required).

### Build Command

```bash
cd airgappaste
node scripts/build.js
```

### Generated Targets

- `dist/edge/` — Unpacked Chromium / Microsoft Edge MV3 extension (`manifest.json`, `background.js`, `content.js`, `popup.{html,js,css}`, `workbench.{html,js}`, `icons/icon{16,32,48,128}.png`)
- `dist/firefox/` — Unpacked Firefox 140+ MV3 extension (same runtime files + Firefox `browser_specific_settings.gecko` manifest)
- `dist/web/` — Static Offline Companion Web Workbench (`index.html`, `app.js`, `styles.css`, `privacy.html`, `sw.js`, `icons/icon128.png`)
- `dist/airgappaste-edge.zip` — Deterministic upload archive for Microsoft Edge Add-ons (and Chrome Web Store)
- `dist/airgappaste-firefox.zip` — Deterministic upload archive for Firefox Add-ons (AMO)

### Why Builds Are Byte-for-Byte Reproducible

`scripts/build.js` performs simple, readable concatenation of `packages/core/*`, `packages/extension/dom_engine.js`, and each entrypoint inside a classic IIFE (no minification, no obfuscation, no third-party bundler), normalizes line endings to LF, sorts ZIP entries lexicographically using forward-slash POSIX paths, and stamps a fixed DOS timestamp in ZIP headers. Running `node scripts/build.js` on Linux, macOS, or Windows reproduces identical `.zip` SHA-256 digests for AMO reviewers.

---

## Polar.sh Pro Configuration

AirgapPaste uses Polar.sh as Merchant of Record with Polar's **unauthenticated Customer Portal endpoints** — no secret Polar API tokens are ever bundled into client code.

Before deploying a live production release, replace the default placeholders in one of two ways:

1. **Build-time environment variables** (recommended for reproducible releases without editing tracked files):
   - `POLAR_ORG_ID` (alias `POLAR_ORGANIZATION_ID` is also supported) — replaces every default `'airgappaste'` org fallback across `dist/web/`, `dist/edge/`, and `dist/firefox/`.
   - `POLAR_CHECKOUT_LIFETIME_URL` — checkout URL for the `$19` Early-Bird Lifetime plan (default `https://buy.polar.sh/airgappaste-lifetime`; falls back to `POLAR_CHECKOUT_URL` if unset).
   - `POLAR_CHECKOUT_MONTHLY_URL` — checkout URL for the `$9/mo` Monthly plan (default `https://buy.polar.sh/airgappaste-monthly`; falls back to `POLAR_CHECKOUT_URL` if unset).
   ```bash
   POLAR_ORG_ID="<your-polar-organization-uuid>" \
   POLAR_CHECKOUT_LIFETIME_URL="https://buy.polar.sh/<your-lifetime-checkout>" \
   POLAR_CHECKOUT_MONTHLY_URL="https://buy.polar.sh/<your-monthly-checkout>" \
   node scripts/build.js
   ```
   On Windows PowerShell (`$env:POLAR_ORGANIZATION_ID` is also accepted as an alias for `$env:POLAR_ORG_ID`):
   ```powershell
   $env:POLAR_ORG_ID="<your-polar-organization-uuid>"
   $env:POLAR_CHECKOUT_LIFETIME_URL="https://buy.polar.sh/<your-lifetime-checkout>"
   $env:POLAR_CHECKOUT_MONTHLY_URL="https://buy.polar.sh/<your-monthly-checkout>"
   node scripts/build.js
   ```

2. **Direct source constants** (if hardcoding into a tagged release):
   - Organization ID default (`'airgappaste'` placeholder):
     - `packages/extension/background.js` (`BG_DEFAULT_POLAR_ORG_ID`)
     - `packages/extension/popup.js` (org fallback expressions)
     - `packages/extension/popup.html` (`#license-org-input` default value)
     - `packages/web/app.js` (`DEFAULT_POLAR_ORG`)
     - `packages/web/index.html` (`#license-org-input` default value)
   - Dual checkout URL placeholders (`https://buy.polar.sh/airgappaste-lifetime`, `https://buy.polar.sh/airgappaste-monthly`, and extension legacy `https://buy.polar.sh/airgappaste-pro`):
     - `packages/web/index.html` (`#link-checkout-lifetime`, `#link-checkout-monthly`, footer checkout links)
     - `packages/web/app.js` (`POLAR_CHECKOUT_LIFETIME_URL`, `POLAR_CHECKOUT_MONTHLY_URL`)
     - `packages/extension/content.js` (`CONTENT_PRO_UPGRADE_URL`)
     - `packages/extension/popup.html` & `packages/extension/workbench.html`

See `store_assets/POLAR_SETUP_CHECKLIST.md` for full Polar.sh product configuration (`limit_activations`, `/activate` + `activation_id` + `/validate`, 14-day offline grace) and Cloudflare Pages deployment steps.

---

## Repository Structure

```text
airgappaste/
├── package.json
├── README.md
├── packages/
│   ├── core/          # Deterministic detectors, ZIP/OOXML engine, file sanitizer, vault, Polar client
│   ├── extension/     # MV3 manifests, background worker, content script, DOM engine, popup, workbench
│   └── web/           # Offline Companion Web Workbench HTML/CSS/JS, privacy policy, Service Worker
├── scripts/
│   ├── build.js       # Zero-dependency deterministic bundler & ZIP packager
│   └── generate_assets.py
└── store_assets/      # Edge & Firefox store copy, icons, 300x300 logo, 1280x800 screenshots, launch docs
```
