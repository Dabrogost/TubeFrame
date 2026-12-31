# TubeFrame

A lightweight, clean-room **Manifest V3** browser extension for YouTube's embedded player (`youtube.com/embed/*` and `youtube-nocookie.com/embed/*`).

## Goals

1. **Classic Embed Player UI:** Redirects `player_embed_es6(.vflset|_tcl.vflset)` to the same-hash `player_es6.vflset` bundle (which still contains the organic `ytp-embed` controls), suppresses lazy-loaded EMC3DS UI chunks (`/s/_/ytembeds/_/js/.*/exm=`) and `ytembeds` CSS while leaving `m=root,base` intact for `writeEmbed()`, `postMessage`, and BotGuard, and applies a minimal 2-flag `ytcfg` diff (`delhi_modern_web_player=false`, `delhi_modern_web_player_icons=false`) plus `embedsEnableEmc3ds=false` and `disableOrganicUi=false`.
2. **Top-Frame Embed Playback:** Injects a `Referer: https://www.youtube-nocookie.com/` header on `main_frame` navigations to `/embed/*` via `declarativeNetRequest` so WebFE does not bake **Error 153** (missing `Referer`) or **Error code: 152 - 15** (`Referer: https://www.youtube.com/`) into the initial HTML.
3. **Embed-Restricted Videos:** Clears `UNPLAYABLE`/`ERROR` `previewPlayabilityStatus` in `ytcfg.PLAYER_VARS.embedded_player_response` (synthesizing a minimal thumbnail preview when missing, skipping `/embed/videoseries` playlist routes) and wraps `window.fetch` for `/youtubei/v1/player` (with native `DecompressionStream('gzip')`) to retry/send with watch-compatible `WEB` client `1` context (`contentCheckOk: true`, `racyCheckOk: true`) while preserving the live BotGuard `serviceIntegrityDimensions.poToken` and `signatureTimestamp`.
4. **Ad-Blocker Compatibility:** Does not require disabling ad-blockers on `youtube.com/embed/` or `youtube-nocookie.com/embed/`.

## Clean-Room Constraints

- Built solely from live collector captures and standard browser APIs.
- No synchronous main-thread XHR and no remote code loaders (fully local MV3 package).
- No blanket `trustedTypes.createPolicy('default', ...)` override (uses `CSSStyleSheet` + `document.adoptedStyleSheets` for overlay suppression).
- No hardcoded `serializedExperimentFlags` snapshots (only mutates the 2 verified Delhi flags).

## Project Structure

```text
TubeFrame/
├── .github/workflows/test.yml   # CI test workflow (Node 22)
├── .gitignore
├── README.md
├── package.json                 # Zero-dependency Node test scripts
├── assets/
│   └── icon.svg                 # Transparent Embed Brackets vector master
├── extension/
│   ├── manifest.json            # MV3 manifest (minimum_chrome_version: 111)
│   ├── icons/                   # Generated PNG icons (16, 48, 128)
│   ├── rules/embed-rules.json   # Static DNR ruleset (bundle swap, exm= & CSS block, Referer)
│   └── src/embed-hook.js        # MAIN-world document_start ytcfg & gzip-aware fetch hook
├── ubo/
│   ├── tubeframe.txt            # uBlock Origin (MV2) filter list (noopjs, exm=, CSS, +js)
│   └── tubeframe-scriptlet.js   # uBO custom scriptlet (tubeframe.js / alias tf-embed.js)
└── tests/
    ├── dnr-rules.test.js        # Manifest & DNR rule regex tests against real capture URLs
    ├── embed-hook.test.js       # Mock-DOM/fetch unit tests for ytcfg, videoseries, & retries
    └── ubo.test.js              # uBO filter matching, /watch no-op guard, & scriptlet tests
```

## Load Unpacked (Chrome / Edge)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `TubeFrame/extension`.

## uBlock Origin (MV2) Setup

1. In uBlock Origin **Settings**, check **I am an advanced user**, click the gear icon, and set `userResourcesLocation` to:

   ```text
   https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/ubo/tubeframe-scriptlet.js
   ```

2. Open **Filter lists** → **Import...** and add:

   ```text
   https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/ubo/tubeframe.txt
   ```

   *(Alternatively, paste the contents of [ubo/tubeframe.txt](ubo/tubeframe.txt) into **My filters** and click **Apply changes**.)*

3. The `player_embed_es6*.vflset/*/base.js$script,redirect=noopjs` rule lets `m=root,base.js` natively load the rewritten `player_es6.vflset` URL using YouTube's own Trusted Types policy and CSP nonce — zero wasted `player_embed_es6` download.

**Caveats vs. the MV3 extension:**
- Requires **uBlock Origin (MV2)** — **uBlock Origin Lite (MV3)** does not support custom `userResourcesLocation` scriptlets.
- uBO cannot inject an arbitrary `Referer` request header on top-frame `/embed/*` loads, so **Error 153** recovers cleanly on Play via the scriptlet's `WEB` client `1` fallback (showing the `hqdefault.jpg` thumbnail before Play instead of the pre-play title).

## Running Tests

```powershell
npm.cmd test
# or individually:
npm.cmd run test:rules
npm.cmd run test:hook
npm.cmd run test:ubo
```

## Ad-Blocker Compatibility & Required Dependencies

In collector captures with ad-blocking enabled, ad/tracking endpoints (`googlesyndication.com`, `doubleclick.net`, `googletagmanager.com`, `/youtubei/v1/log_event`, `/ptracking`) were blocked harmlessly (`ERR_BLOCKED_BY_CLIENT`). The following endpoints must remain allowed for integrity token generation and playback:

| Dependency | Purpose | Status with Ad-Blocker ON |
|---|---|---|
| `https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT` | BotGuard integrity token (`poToken`) | Allowed (`200 OK`) |
| `https://www.google.com/js/th/*.js` | BotGuard interpreter referenced by `ytAtN.R.bgChallenge` | Allowed |
| `https://www.youtube.com/youtubei/v1/player` | Player metadata & SABR manifest | Allowed (`200 OK`) |
| `https://*.googlevideo.com/videoplayback` | SABR/UMP media streaming | Allowed (`200 OK`) |

## Live Probe Findings (Verified)

- `player_es6.vflset/en_US/base.js` (`2,826,265` B) and `captions.js` (`77,943` B) return `200 OK` on `www.youtube-nocookie.com` (same hash `e03ac44d` as `www.youtube.com`).
- `m=root,base.js` `cBa()` (`writeEmbed()`) completes player creation and BotGuard init (`P_()`) before calling `O_(a)` → `_.Ih("r78Drb")`, so blocking lazy `/exm=` chunks does not stall `writeEmbed()`.
- `Referer` matrix on both `www.youtube-nocookie.com/embed/*` and `www.youtube.com/embed/*`: missing `Referer` → **Error 153**; `https://www.youtube.com/` → **Error code: 152 - 15**; `https://www.youtube-nocookie.com/` and `https://example.com/` → `previewPlayabilityStatus: OK` with `embedPreview` and `streamingData` (`formats: 1`, `adaptiveFormats: 14`).
- `POST www.youtube-nocookie.com/youtubei/v1/player` accepts `clientName: "WEB"` (`X-YouTube-Client-Name: 1`) directly with `signatureTimestamp: 20802` (`HTYEDki1He0` → `200 OK`, `playabilityStatus: OK`, `adaptiveFormats: 34`) — no background fetch bridge to `www.youtube.com` is needed.

## Hardening Notes

- **Future-proof EMC3DS blocking:** Rule 2 blocks `/s/_/ytembeds/_/js/.*/exm=` instead of hardcoding `m=r78Drb`, blocking lazy-loaded UI chunks (`r78Drb`, `Nuilue`, `n7eo2`, and future renamed IDs) while preserving the core `excm=base,root/.../m=root,base` bootstrapper.
- **Playlist route guard:** `embed-hook.js` skips adding `videoseries` to `restrictedVideoIds` and avoids synthesizing `/vi/videoseries/hqdefault.jpg`.
- **Content-check bypass flags:** Recovered `WEB` client `1` requests include `contentCheckOk: true` and `racyCheckOk: true`.

## Live Verification Checklist

- [x] **Standard iframe embed (`jNQXAC9IVRw`):** Classic `ytp-embed` controls render instead of the EMC3DS overlay; playback works normally.
- [x] **Direct top-frame load (`youtube-nocookie.com/embed/jNQXAC9IVRw` & `youtube.com/embed/jNQXAC9IVRw`):** No **Error 153** or **Error code: 152 - 15**; classic controls render and playback succeeds.
- [x] **Embed-restricted video (`HTYEDki1He0`):** Initial `UNPLAYABLE` preview is bypassed and `/youtubei/v1/player` recovers with `WEB` client `1` + live `poToken` (verified on both `youtube-nocookie.com` and iframe embeds).
- [x] **Ad-blocker ON:** Re-tested all scenarios above with ad-blocking enabled — zero regressions (`jnn-pa` `200 OK`, classic `ytp-embed` controls, SABR playback `200 OK`).
