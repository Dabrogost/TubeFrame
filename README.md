# TubeFrame

Restores YouTube's classic embedded player UI, fixes direct top-frame `/embed/*` playback, and recovers embed-restricted videos on `youtube.com/embed/*` and `youtube-nocookie.com/embed/*`. Available as a **Manifest V3 extension**, a **uBlock Origin (MV2) filter list + scriptlet**, and a **standalone Userscript**.

## Features

- **Classic Embed Player UI:** Swaps the stripped embed bundle to the matching `player_es6.vflset` build, suppresses the EMC3DS overlay, and keeps Delhi redesign flags off.
- **Direct Top-Frame Playback:** Fixes **Error 153** when opening `/embed/<id>` directly in a browser tab.
- **Embed-Restricted Recovery:** Detects `UNPLAYABLE` / embedding-disabled videos and recovers playback with watch-compatible `WEB` context while keeping live BotGuard tokens intact.
- **Lightweight & Ad-Blocker Friendly:** No remote code loaders, no synchronous XHR, no default Trusted Types override, and no need to disable your ad-blocker.

## Install — Chrome / Edge (MV3 Extension)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `TubeFrame/extension`.

Scoped strictly to `www.youtube.com` and `www.youtube-nocookie.com` with no background service worker.

## Install — uBlock Origin (MV2)

1. In uBlock Origin **Settings**, check **I am an advanced user**, click the gear icon, and set `userResourcesLocation` to:

   ```text
   https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/ubo/tubeframe-scriptlet.js
   ```

2. Open **My filters**, paste the rules below, and click **Apply changes**:

   ```text
   ||youtube.com/s/player/*/player_embed_es6*.vflset/*/base.js$script,redirect=noopjs
   ||youtube-nocookie.com/s/player/*/player_embed_es6*.vflset/*/base.js$script,redirect=noopjs
   ||youtube.com/s/_/ytembeds/_/js/*/exm=$script
   ||youtube-nocookie.com/s/_/ytembeds/_/js/*/exm=$script
   ||youtube.com/s/_/ytembeds/_/ss/$stylesheet
   ||youtube-nocookie.com/s/_/ytembeds/_/ss/$stylesheet
   youtube.com,youtube-nocookie.com###player-controls.ytPlayerControlsContainerHost
   youtube.com,youtube-nocookie.com##+js(tubeframe)
   ```

   *(Or import `https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/ubo/tubeframe.txt` under **Filter lists** with **Allow custom filters requiring trust** enabled.)*

> **Note:** Custom `userResourcesLocation` scriptlets require **uBlock Origin (MV2)** (not uBO Lite). Because uBO cannot inject a custom `Referer` header on top-frame `/embed/*` navigations, **Error 153** recovers on Play instead of pre-loading the video title.

## Install — Userscript (Tampermonkey / Violentmonkey)

Install directly from the raw URL:

```text
https://raw.githubusercontent.com/Dabrogost/TubeFrame/main/userscript/tubeframe.user.js
```

Self-contained (`@grant none`), zero external rules required. On Chrome 138+ / Edge, make sure **Allow User Scripts** is enabled on your userscript manager's extension details page.

## Ad-Blocker Notes

Standard ad-blockers work out of the box. If you use aggressive custom lists, keep `jnn-pa.googleapis.com` and `www.google.com/js/th/*.js` allowed so YouTube's BotGuard integrity tokens continue to work.

## Structure & Tests

```text
TubeFrame/
├── assets/icon.svg              # Vector logo master
├── extension/                   # MV3 extension (manifest, icons, DNR rules, embed-hook)
├── ubo/                         # uBlock Origin filter list & custom scriptlet
├── userscript/                  # Standalone Userscript (Tampermonkey / Violentmonkey)
└── tests/                       # Zero-dependency Node test suites
```

```bash
npm test
npm run package   # builds release/tubeframe-v<version>.zip + SHA256SUMS.txt
```

## License

Copyright (C) 2026 Dabrogost. Licensed under [GPL-3.0-or-later](LICENSE).
