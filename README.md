# Cadence — Local-First Writing & Script Studio (v1.1)

A calm, distraction-free desktop studio for prose, screenplays, and spoken AV scripts—inspired by **iA Writer** and plain-text screenwriting tools (**Highland / Fountain**), built with **Tauri 2 + React + TypeScript + Rust**.

---

## Features

- **Distraction-Free Writing Surface:** Auto-fading chrome while typing, **Focus Mode** (Sentence / Paragraph), **Typewriter Scroll**, four ultra-minimal monochrome themes (**Paper / Light / Graphite / Midnight**), a compact **`Aa` Appearance & Craft popover**, Mono / Serif / Sans typefaces, local **Syntax Highlighting**, and **Style Check** (filler, clichés, AI-tells, passive voice, overlong sentences).
- **Prose + Fountain + AV Scripts in One Plain-Text Library:**
  - **Markdown (`.md`)** with editorial typeset preview and heading outline.
  - **Fountain Screenplays (`.fountain`)** with live Courier screenplay preview, scene outline, ~1 page/min estimator, and PDF/Print export.
  - **Spoken AV Video Scripts (`.av.md`)** with `[VISUAL:]` / `[B-ROLL:]` / `[SFX:]` cues, two-column AV preview, spoken-only WPM runtime calculator, one-click **Teleprompter Copy**, and automatic **YouTube Chapters** generation.
- **Voice Profiles & BYOK AI Co-Editor:**
  - Bring your own API key for **Google Gemini** (including `gemini-helium`), **Anthropic Claude**, or **OpenAI** (sent directly from the native Rust backend—no proxy servers or lock-in).
  - **Voice Profiles** with one-click *"Extract from Current Doc"* (with local heuristic fallback when offline).
  - **Diff-First Editing:** Every AI pass (*Match Voice*, *Tighten*, *Punch Dialogue*, *Spoken Flow*, *Custom*) opens a word-level inline diff—never silently overwriting your draft.
  - **Authorship Gutter:** Subtle margin indicator distinguishing AI-assisted lines from 100% human prose.
- **OAuth Publishing & Smart Exports:**
  - **Google Docs / Drive** via native OAuth 2.0 Desktop PKCE (imports formatted Markdown, Courier Fountain, or 2-column AV tables directly into Google Docs).
  - **GitHub** via OAuth Device Flow (or Personal Access Token) with frontmatter, direct commit, or Pull Request creation.
  - **Ghost** via Admin API (HS256 JWT signed natively in Rust).
  - **WordPress** via REST API + Application Passwords.
  - **Substack / Medium Rich Copy** (`text/html` clipboard payload preserving headings, quotes, lists, italics, and bold).
  - Credentials and tokens are stored securely in your **OS Keychain** (macOS Keychain, Windows Credential Manager, or Linux Secret Service).
- **Local Snapshots, Cloud Backup & Draft History:**
  - Real plain-text folders on disk—tags, Voice Profiles, and metadata live in `.cadence/meta.json` without cluttering your files.
  - Automatic rolling **Local Snapshots** (`.cadence/snapshots/`) created before AI accepts, publishes, and restores, plus named **Milestones**.
  - **Draft History Drawer** with side-by-side word-level diffs, *Open as Copy*, and safe one-click restore.
  - Optional **GitHub Private Auto-Backup** (`cadence-vault`) and **Google Drive Cloud Mirror** (`Cadence Backups`).
  - Live **Disk Watcher** detects external edits cleanly when syncing folders through iCloud Drive, Dropbox, or Google Drive.
- **Remote Companion Server (Phone & Laptop Web Access):**
  - Opt-in embedded Rust `axum` HTTP/WebSocket server (`Settings → Remote Access`) serving Cadence as a responsive **mobile PWA** (`Add to Home Screen` on iOS/Android).
  - **QR Code & 6-Digit One-Time Pairing** exchanging for revocable `HttpOnly` device sessions—AI & OAuth secrets never leave your desktop OS Keychain.
  - **Conflict-Safe Saves (`baseRev` + HTTP 409)** that automatically preserve competing edits into Draft History, plus an **offline edit queue** for cellular drops.
  - Auto-detects **Wi-Fi LAN** and **Tailscale Serve HTTPS** (`tailscale serve --bg 4789`) for zero-port-forwarding access from anywhere.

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

- `⌘/Ctrl + K` — Quick document switcher
- `⌘/Ctrl + \` — Toggle Library sidebar
- `⌘/Ctrl + P` — Toggle formatted Preview (Markdown / Screenplay / AV)
- `⌘/Ctrl + J` — Run *Match Voice* editorial pass on selection (or draft)
- `⌘/Ctrl + ,` — Settings (Appearance, BYOK AI keys, Connections, Backup)
