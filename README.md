# مبدع · Mobdi — Phase 3

A desktop download manager in the spirit of Internet Download Manager, built around a byte-accurate segmented HTTP engine and a cyber-futuristic glassmorphism UI (Arabic + English, RTL/LTR).

**Phase 1:** the unified visual design system, the core download engine, the main window, the download file info dialog, the download progress window, the complete/properties dialogs, a floating drop target and the local bridge.

**Phase 2:** the nine-tab Options window (General, File Types, Save To, Downloads, Connection, Proxy/Socks, Site Logins, Dial Up/VPN, Sounds) persisted in the engine state, the Scheduler & Queue Manager window (schedule + files tabs, per-queue concurrency and priority), the batch-download dialog (wildcards, zero-padded numeric and alphabetic ranges, auth, queue), and the four-step Site Grabber with filtered results and checkbox downloads.

**Phase 3 (this repository):** a Manifest V3 browser extension for Chromium and Firefox with native messaging + authenticated loopback fallback, an in-page media panel, download interception, HLS `.m3u8` / DASH `.mpd` parsing and segment downloading muxed through a bundled FFmpeg, and command-line arguments for URL, folder, name, queue, start and shutdown actions.

## Screenshots

| Main window | Download properties |
| --- | --- |
| ![Mobdi main window](docs/screenshots/main.png) | ![Download properties](docs/screenshots/properties.png) |

![The silent update prompt](docs/screenshots/update-dialog.png)

The check runs quietly on every launch; when a newer release exists it asks first, and only after **Download** does it show a visible progress window. The downloaded installer then opens **publicly** (no silent `/S` switch), installs, and starts Mobdi again when it finishes.

![The grid context menu](docs/screenshots/context-menu.png)

---

## Stack

| Layer | Technology |
| --- | --- |
| Shell | Electron 33 (frameless window, tray, native dialogs) |
| UI | React 18 + TypeScript + hand-written CSS design system |
| Engine | TypeScript on Node 22+ (streams, `fetch`, per-range `AbortController`) |
| Transport | Loopback HTTP + Server-Sent Events on `127.0.0.1` |
| Tests | Vitest (unit + real ranged-download integration) |

The specification allowed Rust or C#/.NET for the engine. At the time Phase 1 was written neither toolchain was installed, so the engine is TypeScript running in the Electron main process. All engine logic lives in `src/core` behind a small, framework-free API (`DownloadEngine`), so it can be replaced by a Rust/C# sidecar later without touching the UI: only `src/server/bridge.ts` talks to the engine.

The native toolchains are now installed on this machine and ready for that migration:

| Toolchain | Version | Location |
| --- | --- | --- |
| .NET SDK (C# / WPF) | 9.0.321 | `C:\Program Files\dotnet` |
| Rust (MSVC toolchain) | rustc / cargo 1.100.0 | `D:\rust` (`CARGO_HOME`, `RUSTUP_HOME` set per user) |
| MSVC compiler | Visual Studio Build Tools 2022 | `D:\BuildTools` |
| Tauri CLI | `@tauri-apps/cli` (global) | `%APPDATA%\npm` |
| WebView2 runtime | 158.x | system |
| Python | 3.15.2 | `%LOCALAPPDATA%\Programs\Python\Python315` |

So a Rust/Tauri or C#/WPF rewrite (or a native sidecar engine) can be built directly; `dotnet build` and `cargo build` both work here.

---

## Setup

```bash
npm install          # dependencies
npm run icons        # optional: regenerate public/icons/*.png + app.ico (committed)
```

Requirements: Node 20+ (tested on Node 26) and, for the desktop shell, Windows 10/11 with WebView/Electron support.

## Run

### Desktop app

```bash
npm run app          # typecheck + build renderer + bundle electron + launch
```

### Installer (recommended for daily use)

```bash
npm run dist         # build + package release/Mobdi-Setup-1.0.0.exe
```

The NSIS installer installs per-user to `%LOCALAPPDATA%\Programs\Mobdi`, creates a desktop and Start-menu shortcut (`Mobdi`) and registers an uninstaller. Silent install: `release\Mobdi-Setup-1.0.0.exe /S`. The packaged app contains the built UI and the bundled engine inside `app.asar`; download state still lives in `%APPDATA%\Mobdi\engine`.

### UI in a browser tab (same engine, same bridge)

```bash
npm run build:renderer
npm run dev:bridge   # prints http://127.0.0.1:6390
```

Open the printed URL. The bridge serves the built UI, so downloads started here run in the same engine that the desktop app uses.

### Hot-reload UI development

```bash
npm run dev          # Vite on 127.0.0.1:5173
npm run dev:bridge   # engine + bridge on 127.0.0.1:6390
```

Then open `http://127.0.0.1:5173/?bridge=http://127.0.0.1:6390`.

## Updates

Mobdi ships with a built-in update checker wired to this repository's **latest GitHub release** (`https://api.github.com/repos/medosheta1985/mobdi/releases/latest`). It runs from **Help → Check for updates…**, from **Options → General → Check now**, or automatically on every launch.

The updater also accepts a plain manifest you host instead:

```json
{ "version": "1.0.1", "url": "https://example.com/Mobdi-Setup-1.0.1.exe", "notes": "…", "sha256": "optional" }
```

When a newer version is announced, the prompt asks whether to download it. On **Download**, a visible progress window shows the percentage, downloaded size and speed; the file is verified against the SHA-256 published on GitHub, then the **installer is launched visibly** (not with `/S`). Mobdi closes, the installer runs its normal public installation, and it starts Mobdi automatically when it finishes. Code signing is still required to avoid the Windows SmartScreen warning on other machines.

## Publishing an update

One command bumps the version, builds the renderer/Electron bundles and the NSIS installer locally, commits the version, and uploads the installer to a GitHub release with the generated release notes. **Nothing is uploaded until you run it yourself**: the tool now also lives **inside the project folder** as `Mobdi-Publish.exe` (with its `publish-tool.ps1`), and desktop copies named **`Mobdi-Publish.exe` / «أداة رفع مبدع»** do the same. It shows every build stage, a live upload percentage and a final success message. You can also run `npm run publish:update` from a terminal.

```bash
npm run publish:update                 # 1.0.0 -> 1.0.1
npm run publish:update -- --minor      # 1.0.0 -> 1.1.0
npm run publish:update -- --major      # 1.0.0 -> 2.0.0
npm run publish:update -- --dry-run    # show the plan only
```

The release notes are generated from the commits since the previous tag, and they are exactly what the in-app update dialog shows as "what's new". Every launch runs a silent check, so a fresh release reaches every installation on its next start. `.github/workflows/release.yml` remains a manual CI fallback; the local publisher is the default because the installer needs the fetched `ffmpeg`, `yt-dlp` and `aria2` binaries.

## Browser extension (Phase 3)

```bash
npm run build:extension     # writes extension/dist (Chromium) and extension/firefox
```

1. Start Mobdi once. On Windows it registers the Native Messaging host for Chrome, Edge, Brave, Chromium, Opera and Firefox and copies the built extension to `%APPDATA%\Mobdi\browser-extension`. **Options → General → Install the browser extension** opens that folder and the extensions page of a detected browser for you.
2. Chromium browsers: open `chrome://extensions` / `edge://extensions` / `brave://extensions`, enable **Developer mode**, choose **Load unpacked** and select `extension/dist` (or `%APPDATA%\Mobdi\browser-extension`). The pinned key gives the extension a stable ID so the registered host accepts it. Brave, unlike Edge, does not fall back to Chrome's registry key, so Mobdi writes Brave's own key at every launch.
3. Firefox: open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** and pick `extension/firefox/manifest.json` (the host is registered under `mobdi@mobdi.app`).
4. Optional HTTP fallback: copy the token from **Options → General → Browser extension token** into the extension’s options page (the native host does not need it).

Open a page with a video or an `.m3u8`/`.mpd` manifest: a floating Mobdi panel appears with the discovered items, qualities and sizes. Matching browser downloads are handed to Mobdi automatically.

## Site videos (YouTube, Facebook, TikTok, …)

Paste a watch page into **Add URL** (or click the extension button, or drop the link on the window) and the dialog switches to the video panel: it lists every resolution the site offers with its size, an **Audio only (MP3)** entry, and the subtitle tracks the page publishes. Pick a resolution and the subtitles, then **Start download**.

The desktop app resolves the page through the `yt-dlp` binary bundled in the installer (or one on `PATH`, or `MOBDI_YTDLP`), and FFmpeg muxes the video with its audio track and embeds the chosen subtitles into the MP4/MKV. Nothing is scraped by hand: any site yt-dlp supports works the same way, and a link that needs a login shows yt-dlp's message in the dialog.

```bash
npm run fetch:ytdlp   # refresh build/bin/yt-dlp.exe (the installer ships it)
```

## YouTube playlists

The toolbar button **YouTube playlists** (بلايليست يوتيوب) opens a window of its own, dedicated to playlist downloads:

1. Paste a playlist link — `/playlist?list=…`, a watch link that carries `list=…`, a `youtu.be/…?list=…` share link, or a bare playlist id — and press **Fetch playlist**.
2. Tick the videos you want (Select all / Deselect all); private, deleted and members-only items are skipped and listed with the reason.
3. Choose the format (MP4, MKV, MP3, M4A, OPUS), the quality (2160p, 1440p, 1080p, 720p, 480p or best), whether available Arabic/English subtitles are embedded, whether the files go into a folder named after the playlist, and the destination folder.
4. **Start playlist download.** The queue lists every item with its index, thumbnail, progress, speed, ETA and status (`Queued`, `Downloading`, `Merging`, `Completed`, `Paused`, `Error`), plus one overall playlist bar. Each row has pause/resume, retry, open folder and remove; the header has pause all, resume all and cancel.

The playlist engine (`src/core/playlist-runner.ts`) is separate from the main download queue: its own workers (1–6 items at once), its own retry backoff (1s, 2s, 4s … up to 30s, configurable 0–6 retries) and its own state file, `%APPDATA%\Mobdi\engine\playlists.json`. An item that was downloading when the app closed is restored as queued, so the queue resumes exactly where it stopped. The **Completed** tab keeps the finished files with open file/folder actions, and **Settings** holds the default folder, format, quality, parallel downloads, retries and the dark/light theme of that window.

The window is frameless with minimize and close only (no maximize), and its own tab bar.

```bash
npm run build      # typecheck + renderer + electron main + extension
npm test           # includes tests/playlist.test.ts (links, selection, workers, retries)
npm run dev:bridge # then open http://127.0.0.1:6390/?view=playlist to work on the window
```

Bridge routes used by the window: `GET /api/playlist/state`, `POST /api/playlist/fetch`, `POST /api/playlist/start`, `POST /api/playlist/action`, `POST /api/playlist/prefs`, `POST /api/playlist/history/clear`, plus the `playlist` Server-Sent Event.

## HLS / DASH streams and the CLI

Adaptive streams are downloaded by parsing the manifest, fetching every segment (6 at a time) and remuxing with the FFmpeg binary bundled in the installer (`node_modules/ffmpeg-static` in development). Separate video and audio renditions are muxed into one MP4 or MKV without re-encoding. Use **Tasks → Add URL** with an `.m3u8`/`.mpd` link, the extension panel, or the CLI.

```bash
Mobdi.exe https://cdn.example.com/master.m3u8 --save="D:\Media" --filename=clip.mp4 --now
Mobdi.exe --url=https://cdn.example.com/stream.mpd --format=mkv --queue=sync --start
Mobdi.exe https://example.com/file.zip --shutdown
```

A second launch forwards the arguments to the already-running instance. `--stream` forces adaptive handling, `--now` starts immediately, `--start` starts the queue, and `--shutdown`/`--exit` become the job’s completion action (with the same native confirmation as the UI). `--help` shows the full list in a dialog.

## Tests

```bash
npm test             # vitest run
npm run typecheck    # tsc --noEmit
```

The integration tests start a local HTTP fixture that supports `Range`, a fixture that ignores ranges while advertising them, and a 404 route. They verify:

- multi-connection download + byte-exact assembly (SHA-256 compared),
- pause/resume continuing at the exact byte offset,
- persistence across engine restarts (state rehydrated as paused, then finished),
- permanent HTTP errors (`404`) surfacing as `Failed - HTTP 404`,
- graceful fallback to one connection when ranges are ignored,
- single-stream downloads with no range support,
- temp chunk cleanup after completion.

Phase 2 adds 11 unit tests (44 total): batch expansion (zero padding, alphabetic and inline ranges, caps and invalid patterns), grabber link extraction / extension + wildcard + size filters / depth normalization, scheduler recurrence (once, daily, weekdays), stop-time firing and post-action normalization, and queue config limits (1–10) with automatic custom-queue registration.

Phase 3 adds 16 more (60 total): HLS master/media playlists (resolutions, frame rates, audio groups, init segments, ENDLIST, AES-128 rejection), DASH SegmentTemplate segment URLs + timeline/timescale handling + ISO durations, CLI flag parsing (quoted paths, positional URLs, internal flags), Native Messaging framing and extension→engine message mapping, and browser-extension interception/protocol helpers (extension, Content-Disposition, MIME, header context, best rendition).

---

## What is implemented

### Engine (`src/core`)

- **Dynamic segmentation:** 1–32 concurrent HTTP `Range` connections per download (default 8, configurable), contiguous inclusive ranges, minimum segment size 256 KB.
- **Byte-accurate assembly:** every connection writes to its own `parts/<job>/seg-N.part`; on completion the parts are concatenated in order, the final size is verified against the advertised `Content-Length`, then the temp directory is removed.
- **Dynamic re-splitting:** when a connection finishes while others still have >1 MB pending, the largest remaining range is halved and the idle connection is restarted on the new tail (the in-flight request is aborted and resumed at its stored offset).
- **Persistent resume:** per-segment byte counters and headers are saved to `state.json`; on restart in-flight jobs become paused, chunk files are re-synced/truncated to the recorded offsets, and downloads continue from there.
- **Smart retries:** transient statuses (408/425/429/5xx/52x) and network failures retry with exponential backoff (max 4 attempts per connection); permanent 4xx fail the job immediately with `Failed - HTTP 403: Forbidden`-style text.
- **Refresh Download Address:** re-probe the new URL without discarding progress; if the size matches, ranges resume at the existing offsets, otherwise the job restarts cleanly. The waiting window opens the download's page and captures the next link the browser hands back; copying the new address is enough — the window reads the clipboard itself — and then stores the link and shows a one-button confirmation, with no download started until the user resumes the job from the list. A link whose size or name differs is never stored silently: the window asks whether it is the right link, and «ليس هذا الرابط» returns it to waiting.
- **Per-item headers:** `Cookie`, `User-Agent`, `Referer`, `Authorization` and any custom header are sent on every range request and persisted.
- **Filenames:** Windows-safe sanitizing, RFC 5987 / base64-ish `Content-Disposition` decoding, percent-encoded UTF-8 URL names, latin-1 mojibake repair, `name (1).ext` de-duplication.
- **Rate limiting:** global limiter plus per-file `KB/s` memory, implemented as a shared token bucket.
- **Queue:** a stopped/running main queue with a configurable number of simultaneous downloads; manual Start always works.

### Interface

- **Design system:** cosmic navy background with circuit grid, frosted-glass panels, neon cyan/violet/magenta/emerald/amber accents, glowing segmented progress bars, custom scrollbars, full Arabic/English strings with automatic `dir="rtl"` switching (View → اللغة).
- **Window chrome:** frameless custom title bar (`مبدع Mobdi`, download badge, minimize + close only, no maximize), semi-transparent menu bar (`Tasks`, `File`, `Downloads`, `View`, `Help`, `Registration`). Navigation is the menu bar plus the category sidebar, matching the reference screenshots rather than a separate tab strip.
- **Capsule toolbar:** Add URL, Start, Stop, Stop All, Remove, Remove Completed, Options, Scheduler, Start/Stop queue, Video downloader, Torrents.
- **Main window:** categories sidebar (`All Downloads`, `Unfinished`, `Finished`, `Music`, `Video`, `Programs`, `Documents`, `Compressed`, `Other`, custom categories, and the main/synchronization queues **plus user-created queues**) with counts, search bar with `مسح` clear, toggleable columns (Name/Size/Status/Progress/Speed), status bar with counters, bridge address and live transfer rate. Adding and deleting queues lives in the **Scheduler** window (its side list has `＋ قائمة جديدة` and `مسح القائمة`), not in the main window. The **View** menu lists the themes under **الثيمات** and keeps the languages under **اللغة**, and **About** reads the running version from the app itself.
- **Queues:** the file-info dialog picks the queue for a new download (including `＋ New queue…`), and the context menu moves an existing download to another existing queue (the submenu lists the queue names only). A new download — and one moved to another queue — always takes the **last** place in its queue instead of jumping to the top.
- **Download File Info dialog:** URL with live probing, category select + add-category, detected size badge, save-as + folder pickers, remember-path checkbox, description, queue selector, Download later / Start download / Cancel (and the same dialog in refresh-address mode).
- **Download Progress window:** a real second frameless `BrowserWindow` (780×640, `?view=progress&job=<id>`, one window per download, reused if already open), with three tabs (Download status, Speed Limiter, Options on completion), URL pill, status/file size/downloaded/transfer rate/time left/resume capability rows, segmented block progress, animated target track, Hide/Show details, Resume/Cancel, a per-connection table with a segmented connection bar, and a **minimize-to-tray** control (the host hides that window and the tray tooltip reports live percentage and active count). The per-download notification icon belongs to that window alone: it appears for queue/background runs and after "minimize to tray" — whether the transfer is running or paused — and disappears as soon as the window is on screen. In a plain browser tab the same URL renders the identical window, and double-clicking a row falls back to the in-page modal there.
- **Other dialogs:** Download complete (Open / Open with — the real Windows “Open with” picker — / Open folder / Don't show again, plus a drag handle that moves the finished file to the desktop or any folder with a native Windows drag), Download properties (metadata + custom headers, copy the address, and a **Browse/Move** button that opens the Windows Save-as dialog: a finished file is moved to the chosen path, while an unfinished download only remembers the new target), **Help / About / Registration** pages. The address can also be copied from the file-info dialog and the progress window.
- **Options window** (real `BrowserWindow`, `?view=options`): nine persisted tabs — General (launch on startup, start minimized, browser integration, clipboard monitoring, monitored browsers, suppress/force modifier keys), File Types (editable auto-capture extensions + excluded addresses), Save To (one folder per category, custom categories with extensions and folders, temporary directory, and **Change the folder for all categories**), Downloads (start/complete dialogs, background start, antivirus command, duplicate-name handling), Connection (speed preset, 1–32 connections, per-host limits), Proxy/Socks (system or custom HTTP/HTTPS/FTP/SOCKS4/SOCKS5 host/port/user/password), Site Logins, Dial Up/VPN (auto-connect, reconnect, attempts) and Sounds (.wav for start/complete/fail/queue).
- **Per-category folders:** the default root is `C:\Users\<user>\Downloads`; each category gets its own folder (`Programs`, `Video`, `Music`, `Documents`, `Compressed`, `Other`) under it. Missing folders are created automatically at startup when the root already exists — the root itself is never created — and again whenever the Save To path changes. An older flat configuration (every category in the same folder) is split once into the per-category layout.
- **Temporary folder:** the temporary work folder defaults to `%LOCALAPPDATA%\mobdi` (`C:\Users\<user>\AppData\Local\mobdi`), and an old `%TEMP%\mobdi` value is migrated automatically.
- **Scheduler & Queue Manager** (own window, `?view=queues`): Schedule tab with queue, start date/time, once/daily/chosen weekdays, optional stop time and post-stop actions (retry failed, disconnect, exit, shut down/sleep/hibernate with native confirmation); Files tab with the per-queue concurrency limit (1–10), priority up/down, add/remove items.
- **Batch download** (Tasks → Add batch download): `part*.zip` wildcards, zero-padded numeric ranges (`001`–`100`), alphabetic ranges (`a`–`z`), inline `{01-03}` ranges, first/last URL preview, Basic-auth user/password and queue selection; capped at 5000 links.
- **Site Grabber wizard** (Tasks → Site grabber): four steps — start URL and project, presets (images / offline mirror / media / custom) with flat or mirrored saves and offline link rewriting, crawl depth (internal/external), same-domain and popup rules, extension/wildcard/min-max size filters — then a results tree grouped by page with checkboxes and “Download selected”. Crawling is bounded (60 pages / 600 files) and runs inside the desktop host.
- **Queue engine:** every queue now carries its own concurrency limit (defaults: main 4, sync 2, custom 4) applied by the queue runner alongside the global simultaneous-downloads limit; batch and grabber jobs can target any queue.
- **Adaptive streams:** a `.m3u8` or `.mpd` URL (typed, pasted, sent by the extension or passed on the CLI) switches the file-info dialog to a stream panel with quality selection and an MP4/MKV choice. The engine parses master/media playlists and DASH SegmentTemplate/SegmentList manifests, downloads video and audio segments concurrently, and muxes them into one file with FFmpeg. The container default lives in Options → Downloads.
- **Proxy & update checker:** the engine sends downloads, probes and stream segments through the configured HTTP/HTTPS proxy, and Help → Check for updates (or the Options button) reads this repository's latest GitHub release (or a `latest.json` feed you host). A newer version is downloaded — SHA-256 verified when GitHub publishes a digest — and the installer is started only after confirmation.
- **Browser extension & native messaging:** `extension/` builds a Chromium MV3 extension and a Firefox MV3 variant. It intercepts matching downloads (extension list, `Content-Disposition: attachment`, or media MIME), cancels the browser copy, and forwards URL, cookies, referrer, user agent and filename to Mobdi. It also injects a floating glass panel over detected `<video>`/`<audio>` players and HLS/DASH manifests, lists available qualities and sizes, and offers one-click and “Download all”. The primary transport is a standalone `mobdi-host.exe` Native Messaging host registered automatically under Chrome/Edge/Brave/Chromium/Opera/Firefox; when it is unavailable the extension falls back to the loopback bridge using the token shown in Options → General.
- **CLI:** `Mobdi.exe [url] --save=<dir> --filename=<name> --queue=<name> --format=mp4|mkv --stream --start --now --shutdown --exit --help`. A second launch forwards the arguments to the running instance; `--shutdown`/`--exit` set the job’s completion action.
- **Completion actions:** per-download “options on completion” (show dialog, disconnect network/VPN, exit app, shut down, sleep, hibernate, force) are saved on the download and carried out by the Electron host — with a native confirmation before anything destructive runs.
- **Keyboard:** Ctrl+N / F3 new download, Ctrl+A select all, Delete remove selected, Escape close menus, Ctrl+F… search focus is not bound (the field is always visible).
- **Floating drop target:** draggable orb that accepts dropped links and opens the file-info dialog prefilled.
- **Context menu:** Open, Open with…, Open folder, Move or rename the file (native Save-as), Download again, Resume, Refresh address, Move to queue (a side submenu listing every queue name), Remove from queue, Remove, Properties, and a Double-click submenu that switches between opening the file and opening its properties. Finished and unfinished rows disable exactly the actions that cannot apply to them.

### Local bridge

Binds to `127.0.0.1` only, no Node integration in the renderer. CORS is granted to loopback origins and `file://` only.

| Method & route | Purpose |
| --- | --- |
| `GET /api/health` | liveness probe |
| `GET /api/state` | full snapshot: jobs, stats, settings |
| `GET /api/events` | SSE stream: `update` + `completed` events |
| `POST /api/downloads` | add a download (`JobInit`) |
| `POST /api/handoff` | browser-integration handoff (adds as queued) |
| `POST /api/probe` | read size/name/type/resumability without downloading |
| `POST /api/downloads/:id/{start,pause,restart,remove,refresh,options,open,folder}` | per-download actions |
| `POST /api/actions` | `startAll`, `stopAll`, `removeCompleted` |
| `POST /api/queue` | start/stop the main queue |
| `GET|POST /api/settings` | read/update settings |
| `GET|POST /api/options` | read/deep-merge the nine option groups |
| `GET|POST /api/queues` | read queues / set a queue's concurrency limit |
| `GET|POST /api/streams` | probe a manifest (`probe` is `POST /api/streams/probe`) / add an HLS/DASH stream job |
| `POST /api/handoff` | browser handoff (token: `X-Mobdi-Token` or body `token`) |
| `POST /api/handoff/stream` | browser handoff for HLS/DASH (same token) |
| `POST /api/batch` | expand a URL pattern and add every link as a job |
| `POST /api/grabber/crawl` | bounded site crawl, returns file/page items |
| `POST /api/downloads/:id/move` | move a job up/down inside its queue |
| `POST /api/pick` | native save/folder picker (desktop host only) |

---

## Project layout

```
src/
  core/            engine + pure helpers (no Electron, no React)
    engine.ts      DownloadEngine: ranges, retries, re-splitting, persistence
    segments.ts    pure range math (plan / split / remaining)
    filename.ts    sanitizing + Content-Disposition decoding
    http.ts        headers, errors, retry classification
    storage.ts     atomic debounced state.json
    categories.ts  extension/content-type categories
    options.ts     nine option groups: defaults, normalization, capture rules
    streams.ts     HLS/DASH manifest parsing (video/audio renditions, segments)
    stream-job.ts  segment downloader + FFmpeg mux (probe, selection, progress)
    cli.ts         command-line argument parser
    batch.ts       wildcard / numeric / alphabetic batch URL expansion
    grabber.ts     link extraction, filters and the bounded crawler
    scheduler.ts   completion options + timed queue tasks
    queues.ts      queue names, configs and limits
  server/bridge.ts loopback HTTP + SSE + static renderer
  electron/        main process + preload + native-messaging host
  host/runner.ts   standalone Native Messaging executable entry (Node SEA)
  extension/       browser extension sources, manifests and build output
  build/           generated mobdi-host.exe / SEA blob (git-ignored build output)
  renderer/        React UI, i18n, design tokens and CSS
scripts/           icon generator, electron bundler, headless bridge host
tests/             Vitest unit + integration suites
```

State lives in the Electron user-data folder (`%APPDATA%/Mobdi/engine/state.json`, chunk files under `parts/`). The browser preview host uses `.mobdi-dev/` in the project folder (git-ignored).

---

## Deliberate limits in this phase

- **HLS/DASH limits:** only VOD playlists are supported — live manifests and DRM/AES-128 encrypted HLS (`EXT-X-KEY`) are rejected with a clear error. DASH support covers `SegmentTemplate` (duration or `SegmentTimeline`), `SegmentList` and single-file `BaseURL` representations; xlink, DRM and multi-period trick modes are not implemented. FFmpeg remuxes with `-c copy`, so unsupported codecs/containers fail instead of being transcoded.
- **Browser extension** ships unpacked (load it through Developer mode / Temporary Add-on); it is not published to the Chrome Web Store or AMO. Native-messaging registration is Windows-only (registry keys under HKCU); Linux/macOS users would install the manifest manually with the paths documented above. The extension token is a shared secret stored in extension storage; rotate it by regenerating the token in Options.
- **Proxy / SOCKS, site logins and dial-up**: HTTP and HTTPS proxies are routed by the engine (undici `ProxyAgent`, CONNECT) using Options → Proxy, and system mode resolves the OS proxy through Electron. SOCKS entries, site-login auto-injection, `rasdial` scripting and the modifier-key hooks are persisted but not wired.
- **Browser integration** is implemented for this build as clipboard monitoring plus command-line handoff (launching Mobdi with a URL queues it, also through the single-instance handler). A browser extension/native-messaging host is not included.
- **Site Grabber** genuinely crawls the start site and filters discovered links, then downloads the selected files. Mirrored saves record the project name and chosen mode but the engine still writes each file with its normal filename instead of recreating the remote folder tree or rewriting links for offline browsing.
- **Antivirus integration** runs the configured executable with the finished file path as its only argument (so a scanner such as `C:\\Program Files\\...\\scan.exe` works; complex command lines are not parsed).
- **Sounds** are played by the main renderer with an HTML5 `Audio` element using the configured `.wav` paths; a browser-tab preview without the desktop host still shows the settings but cannot open native file pickers.

- **System actions on completion** (disconnect, exit app, shutdown/sleep/hibernate) are stored per download and executed by the desktop host when that download finishes. Destructive actions always open a native confirmation dialog first (shutdown uses a 20 second delay, `/f` only when “force close other programs” is checked). A plain browser tab, which has no host, can only store the choices.
- **Torrents** are still a toolbar placeholder that reports a later phase: they need a torrent stack that is not part of this build.
- **Site videos** use the bundled `yt-dlp` binary, which resolves each site itself; a site that now demands cookies/login (Vimeo, private Facebook posts) reports yt-dlp's own message instead of a silent failure. Playlists are not expanded — one link downloads one video.
- **Open / Open with / Open folder** use the Electron shell; in a plain browser tab they show a “desktop app only” toast.
- **Installer packaging** is configured with `electron-builder` (`npm run dist` → `release/Mobdi-Setup-<version>.exe`, NSIS, per-user, desktop + Start-menu shortcuts). The build is unsigned, so Windows SmartScreen may warn on first run of the installer on another machine. The icon set (`public/icons`, 16→512 px + `app.ico`) is used for both the window/tray and the installer.
- Magic-number re-splitting and progress updates are tuned for LAN/WAN HTTP servers; HTTP/2 multiplexing is not used (each range is a separate HTTP/1.1 connection).

## Troubleshooting

If `npm run app` reports “Electron failed to install correctly”, newer npm versions may have skipped Electron's postinstall script. Approve it or run it directly:

```bash
node node_modules/electron/install.js
```

`npm run dev:bridge` keeps its state in `.mobdi-dev/` (git-ignored); delete that folder to start from an empty download list.
