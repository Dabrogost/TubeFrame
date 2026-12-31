# TubeFrame

Restores YouTube's classic embedded player UI, fixes direct top-frame `/embed/*` playback, and recovers embed-restricted videos on `youtube.com/embed/*` and `youtube-nocookie.com/embed/*`. Available as a **Manifest V3 extension**, a **uBlock Origin (MV2) filter list + scriptlet**, and a **standalone Userscript**.

## Features

* **Classic player:** Brings back the old embed controls in place of the new overlay.
* **Direct links:** Opening `/embed/<id>` in a tab plays the video instead of showing Error 153.
* **Embed-disabled videos:** Plays many videos that would normally send you to YouTube.
* **Small and self-contained:** One script, no hidden iframes, no third-party servers.
* **Safe fallback:** If YouTube renames its embed player, TubeFrame leaves the new UI alone.
* **Ad-blocker friendly:** Tested with uBlock Origin, AdGuard, and Chroma.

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
