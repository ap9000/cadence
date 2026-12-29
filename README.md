# Cadence — Local-First Writing & Script Studio (v2.0.0)

A calm, distraction-free desktop studio for prose, screenplays, and spoken AV scripts—inspired by **iA Writer** and plain-text screenwriting tools (**Highland / Fountain**), built with **Tauri 2 + React 19 + TypeScript + CodeMirror 6 + Rust**.

---

## Features

- **Distraction-Free CodeMirror 6 Writing Surface:**
  - Auto-fading chrome while typing, **Focus Mode** (Sentence / Paragraph), **Typewriter Scroll**, four monochrome themes (**Paper / Light / Graphite / Midnight**), four bundled typefaces (**Mono / Serif / Sans / iA Writer Quattro**), and a compact **`Aa` Appearance & Craft popover** (`13–22px`, opt-in **Smart Typography** for `—`/`…`, and **Raw Source** toggle).
  - **2-Pane Side-by-Side Split Editor** (`Alt/⌥ + Click` any document in the Library), per-document undo/scroll state caching, bidirectional **Preview Sync-Scroll**, in-editor **Find & Replace**, and section/scene **Folding**.
  - **Live Preview & Writing Craft:** Renders GFM pipe tables, interactive task checkboxes, GitHub-style callouts (`[!NOTE]`/`[!TIP]`/`[!WARNING]`), footnotes, inline image previews (with drag-and-drop asset saving under `assets/`), and clickable `[[WikiLinks]]`. Includes 6-part contextual **Syntax Highlighting** (Nouns, Verbs, Adjectives, Adverbs, Conjunctions, Prepositions), **Style Check** (filler, clichés, AI-tells, passive voice, overlong sentences), and a quiet writing-goal progress ring with daily word delta.
- **Prose, Fountain Screenplays & Spoken AV Scripts in One Plain-Text Library:**
  - **Markdown (`.md`)** with GFM editorial typeset preview, drag-to-reorder heading outline, proportional timeline ribbon, **The Shelf** snippet scratchpad, and workspace `[[WikiLink]]` backlinks.
  - **Fountain Screenplays (`.fountain`)** with toggleable **Live Courier Screenplay Margins**, **SmartType** autocomplete (scene headings, times of day, characters, extensions, transitions), paginated `.ft-page` preview with watermarks and color-tagged notes, **Character Spotlight**, dialogue/action & cast analytics, global character rename, and **Final Draft (`.fdx`) import & export**.
  - **Spoken AV Video Scripts (`.av.md`)** with color-coded cue chips (`[VISUAL:]`, `[B-ROLL:]`, `[SFX:]`, `[GFX:]`, `[MUSIC:]`, `[PAUSE:]`, and more) plus `/` cue autocomplete, timed silent cues, two-column AV preview, spoken-only WPM runtime calculator, **Hook Clock**, target runtime budget, visual drought alerts, interactive shot/asset checklist (Copy Markdown / CSV), automatic **YouTube Chapters**, and **`.srt` subtitle export**.
  - **Live Interactive Teleprompter:** Works across AV, Fountain, and Markdown with calibrated WPM smooth auto-scroll, camera eye-line reticle, **Mirror X / Mirror Y** beam-splitter flips, non-spoken cue shielding, beat/section jump bar, 3-2-1 countdown, quick retake rewind, screen-share-hidden floating mode on desktop, and bidirectional **Phone-as-Prompter / Desktop-as-Remote** WebSocket sync.
- **Voice Profiles & BYOK / Local AI Co-Editor:**
  - Connect **BYOK API keys** (**Google Gemini**, **Anthropic Claude**, **OpenAI**, or any **OpenAI-Compatible** custom base URL & model), **OpenRouter** (1-click OAuth PKCE), **local model servers** (**Ollama**, **LM Studio**), or **local CLI tools** (`agy`, `claude`, `codex`, `gemini`) — routed directly from the native Rust backend with API keys stored in your **OS Keychain**.
  - **Voice Profiles** with one-click *"Extract from Current Doc"* (with local heuristic fallback when offline).
  - **Streaming Diff-First Editing & Custom Checks:** Every editorial pass (*Match Voice*, *Tighten*, *Punch Dialogue*, *Spoken Flow*, *Custom*) streams live with instant cancel and opens a viewport-docked **per-hunk inline diff** (`Keep`/`Skip` per hunk with token usage) — never silently overwriting your draft. Run **Margin Critique** or reusable **Custom Checks** (*Clichés & Filler*, *Brevity & Rhythm*, *Logical Gaps*, *Spoken Flow*, or your own) for line-anchored margin comment threads with inline replies.
  - **Drift-Proof Authorship Gutter & Revision Stars:** Tracks AI-assisted and externally pasted lines in sidecar metadata across edits, and optionally marks lines changed since any chosen Draft History baseline with `*` margin revision stars.
- **OAuth Publishing & Native Multi-Format Exports:**
  - **Native Exports** to **PDF** (via local `typst`/`pandoc` or crisp Print-to-PDF), **Word (`.docx`)**, **EPUB (`.epub`)**, **Final Draft (`.fdx`)**, **Subtitles (`.srt`)**, **Standalone HTML**, **Fountain**, and **Markdown**.
  - **Google Docs / Drive** via native OAuth 2.0 Desktop PKCE (imports formatted Markdown, Courier Fountain, or 2-column AV tables directly into Google Docs).
  - **GitHub** via OAuth Device Flow (or Personal Access Token) with frontmatter preservation, direct commit, or Pull Request creation/update.
  - **Ghost** via Admin API (HS256 JWT signed natively in Rust) and **WordPress** via REST API + Application Passwords (with tag resolution).
  - **Substack / Medium Rich Copy** (`text/html` clipboard payload preserving headings, quotes, lists, italics, and bold).
  - Credentials, OAuth tokens, and BYOK AI keys are stored securely in your **OS Keychain** (macOS Keychain, Windows Credential Manager, or Linux Secret Service).
- **Plain-Text Library, Snapshots, Trash, Local Git & Cloud Backup:**
  - Real plain-text folders on disk—tags, Voice Profiles, Shelf items, custom checks, and metadata live in `.cadence/meta.json` without cluttering your files. Includes nested folders, full-text search, collapsible Smart Views, nested `#tags`, **Material** (research) exclusion from word counts, **Quick Capture** to `Notes/Inbox.md`, and recoverable **Trash** (`.cadence/trash/` with undo toast).
  - **Zero-Data-Loss Architecture:** Atomic file writes, per-document save queues flushed on document switch and window close, symlink-safe path guards, and a live **Disk Watcher** for external edits from iCloud Drive, Dropbox, or Google Drive.
  - **Draft History, Rewind Scrubber & Local Git:** Deduplicated rolling **Local Snapshots** (`.cadence/snapshots/`) plus protected named **Milestones**, timeline Rewind scrubber, side-by-side word diffs, *Open as Copy*, one-click restore, and built-in **Local Git** status, quick commit, and file-history browsing when your folder is a Git repository.
  - **Cloud Backup & Restore:** Incremental **GitHub Private Auto-Backup** (`cadence-vault`) and **Google Drive Cloud Mirror** (`Cadence Backups`) with in-app browsing and single-document or workspace restore.
- **Remote Companion Server (Phone & Laptop Web Access):**
  - Opt-in embedded Rust `axum` HTTP/WebSocket server (`Settings → Remote Access`) serving Cadence as a responsive **mobile PWA** (`Add to Home Screen` on iOS/Android), with companion QR launch modes for **Studio**, **Phone Teleprompter** (`?mode=teleprompter`), and **Quick Capture** (`?mode=capture`).
  - **QR Code & 6-Digit One-Time Pairing** (rate-limited with expiring codes) exchanging for revocable `HttpOnly` device sessions—AI & OAuth secrets never leave your desktop OS Keychain.
  - **Conflict-Safe Saves (`baseRev` + HTTP 409)** with inline Conflict Recovery (Review Diff / Use Desktop / Keep Local), **offline edit queue**, remote publishing, and live WebSocket sync.
  - Auto-detects **Wi-Fi LAN** and verified **Tailscale Serve HTTPS** (`tailscale serve --bg 4789`) for zero-port-forwarding access from anywhere.

---

## Download Prebuilt Installers

Prebuilt desktop installers for **macOS**, **Windows**, and **Linux** are published on the [**GitHub Releases**](../../releases) page:

| Platform | Installer |
| --- | --- |
| **macOS (Apple Silicon / M1–M4)** | `Cadence_*_aarch64.dmg` |
| **macOS (Intel)** | `Cadence_*_x64.dmg` |
| **Windows (x64)** | `Cadence_*_x64-setup.exe` or `Cadence_*_x64_en-US.msi` |
| **Linux (x64)** | `Cadence_*_amd64.AppImage` or `Cadence_*_amd64.deb` |

> **macOS note:** Because community builds are not Apple-notarized, macOS may prompt on first launch. Open **System Settings → Privacy & Security → Open Anyway**, or run `xattr -cr /Applications/Cadence.app`.

---

## Setting Up OAuth Client IDs

Cadence is local-first and BYOK—you can connect your own **Google** and **GitHub** OAuth apps directly inside **Settings → Connections** so tokens stay strictly between your machine and your accounts.

### Google OAuth (Desktop PKCE — Docs & Drive)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **APIs & Services → Library** and enable the **Google Drive API**.
3. Go to **APIs & Services → OAuth consent screen**:
   - Choose **External**, fill in an app name (e.g., `Cadence`), and add your email under **Test users** while in Testing mode.
   - Add scopes: `https://www.googleapis.com/auth/drive.file` and `https://www.googleapis.com/auth/userinfo.email`.
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Desktop app** (Cadence automatically binds an ephemeral `127.0.0.1` loopback redirect URI and uses PKCE S256).
5. Copy the **Client ID** (and **Client Secret**, if issued by Google for Desktop apps) and paste them into **Cadence → Settings → Connections → Google**, then click **Connect via System Browser**.

### GitHub OAuth (Device Flow — Publishing & Private Vault Backup)

1. Go to **GitHub → Settings → Developer settings → OAuth Apps → New OAuth App**.
2. Enter an application name (e.g., `Cadence`), any homepage URL (e.g., `http://localhost`), and any callback URL (e.g., `http://localhost/callback`).
3. Create the app, then open its settings page and check **Enable Device Flow** (click **Update application**).
4. Copy the **Client ID** (no Client Secret is required for Device Flow) and paste it into **Cadence → Settings → Connections → GitHub**.
5. Click **Connect GitHub**: Cadence requests `repo` and `read:user` scopes, opens GitHub's device activation page in your browser, and displays the one-time verification code.

*(Prefer not to create an OAuth app? You can also paste a GitHub Personal Access Token with `repo` scope directly in **Settings → Connections → GitHub**.)*

---

## Local Development

### Prerequisites

- **Node.js 22+** and **npm**
- **Rust** (`rustup.rs`, stable toolchain)
- **Tauri 2 platform dependencies:**
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Windows:** Microsoft C++ Build Tools & WebView2
  - **Linux (Ubuntu/Debian):**
    ```bash
    sudo apt-get update
    sudo apt-get install -y \
      libwebkit2gtk-4.1-dev \
      libappindicator3-dev \
      librsvg2-dev \
      patchelf \
      libsecret-1-dev
    ```

### Run the Desktop App (Tauri 2)

```bash
npm install
npm run tauri:dev
```

A ready-to-open example folder is included in `./sample-workspace/`.

### Build Native Desktop Installers

```bash
npm run tauri:build
```

Bundles are output to `src-tauri/target/release/bundle/`.

### Browser Dev Preview (Zero Native Dependencies)

```bash
npm install
npm run dev
```

Runs in the browser using a local storage fallback seeded with the sample workspace (native OS Keychain, OAuth loopback, and cloud backup commands require the Tauri desktop app).

---

## Keyboard Shortcuts

### Workspace & Navigation

| Shortcut | Action |
| --- | --- |
| `⌘/Ctrl + K` | Quick Switcher & Command Palette (prefix `>` for commands; wraps selection in a link when text is selected) |
| `⌘/Ctrl + \` | Toggle Library sidebar |
| `⌘/Ctrl + Shift + F` | Open Library & focus workspace full-text search |
| `⌘/Ctrl + E` | Toggle formatted Preview (Markdown / Screenplay / AV; inline code inside editor) |
| `⌘/Ctrl + P` | Print / Save as PDF |
| `⌘/Ctrl + Shift + P` | Open Publish & Export |
| `⌘/Ctrl + /` | Toggle Raw Source vs. Live Preview syntax |
| `⌘/Ctrl + Shift + D` | Cycle Focus Mode (Off → Sentence → Paragraph) |
| `⌘/Ctrl + J` | Open Co-Editor & run *Match Voice* on selection (or draft) |
| `⌘/Ctrl + Shift + T` | Open Live Interactive Teleprompter |
| `⌘/Ctrl + Shift + N` | Quick Capture to `Notes/Inbox.md` |
| `⌘/Ctrl + Shift + H` | Open Draft History & Rewind |
| `⌘/Ctrl + ,` | Open Studio Settings |
| `Alt/⌥ + Click` | Open a sidebar document in side-by-side Split View |

### Editor, Search & Formatting

| Shortcut | Action |
| --- | --- |
| `⌘/Ctrl + F` | Find in current document |
| `⌘/Ctrl + H` or `⌘/Ctrl + Alt + F` | Find & Replace in current document |
| `Alt/⌥ + ↑ / ↓` | Move current line(s) up or down |
| `⌘/Ctrl + B` / `I` / `U` | Bold / Italic / Underline |
| `⌘/Ctrl + Shift + X` | Strikethrough |
| `⌘/Ctrl + Shift + K` | Insert link (or `⌘/Ctrl + K` with text selected) |
| `⌘/Ctrl + 1` / `2` / `3` | Headings 1–3 (Markdown / AV) or Scene Heading / Character / Parenthetical (Fountain) |
| `⌘/Ctrl + Shift + 8` / `7` / `.` | Bullet list / Numbered list / Blockquote |
| `⌘/Ctrl + Enter` / `Esc` | Accept or discard AI Diff overlay (also submits/closes Quick Capture) |

### Live Teleprompter

| Shortcut | Action |
| --- | --- |
| `Space` | Play / Pause auto-scroll |
| `←` or `R` | Quick retake rewind (with 1.5s grace pause) |
| `↑` / `↓` or `+` / `-` | Adjust WPM speed live |
| `[` / `]` | Decrease / Increase reading text size |
| `M` | Toggle Mirror X (beam-splitter horizontal flip) |
| `Esc` | Close Teleprompter |
