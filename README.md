# Cadence — Local-First Writing & Script Studio (v2.2.0)

A calm, distraction-free open-source studio for **Markdown prose**, **Fountain screenplays**, and **Spoken AV video scripts**—inspired by **Bear**, **iA Writer**, and **Highland**, built with **Tauri 2 + React 19 + TypeScript + CodeMirror 6 + Rust**.

---

## What Sets Cadence Apart

- **Calm Bear-Style Live Preview & True Full-Screen Focus:**
  - Clean Bear-style live preview by default (`⌘/` toggles Raw Source), true circular list bullets, tactile SVG checkboxes (`⌘L`), out-of-flow SVG fold gutters with hidden line/word counts, symmetric centered canvas measure, zero dead traffic-light void in native macOS full-screen, and true disappearing chrome while typing.
  - **Tactile Editing Microinteractions:** Jump-clamped liquid gliding caret, Smart Backspace (atomic pair delete, typography revert, prefix unwrap), `⌘0` body reset, Fountain `Tab` element cycling, Universal Smart Paste (clipboard screenshots → local `assets/`, spreadsheet TSV → GFM pipe tables, rich HTML → Markdown, URLs → links), and keyboard-navigable pipe tables (`Tab` / `Enter` / `Shift+Enter`).
- **Prose, Fountain Screenplays & Spoken AV Scripts in One Plain-Text Library:**
  - **Markdown (`.md`, `.mdx`, `.markdown`)** with Obsidian/Astro/Hugo YAML frontmatter `tags:` & `aliases:` interop, `/file.md` Content Blocks transclusion, `[[WikiLinks]]` backlinks, drag-to-reorder outline, and **The Shelf** scratchpad.
  - **Fountain Screenplays (`.fountain`)** with live Courier margins, SmartType autocomplete, Character Spotlight, cast analytics, and lossless **Final Draft (`.fdx`) import & export**.
  - **Spoken AV Video Scripts (`.av.md`)** with color-coded cue chips (`[VISUAL:]`, `[B-ROLL:]`, `[SFX:]`, `[GFX:]`, `[MUSIC:]`, `[PAUSE:]`), two-column AV preview, spoken WPM runtime & Hook Clock, **Voice-Tracked Teleprompter**, YouTube Chapters, `.srt` subtitles, and 1-click **NLE Timeline Marker Exports** (**DaVinci Resolve `.edl`**, **Final Cut Pro `.fcpxml`**, **Premiere Pro `.csv`**).
- **Voice-Matched AI Co-Editor & Actionable Per-Note Revisions:**
  - Connect **OpenRouter** (1-click OAuth PKCE with live model search), **BYOK keys** (Gemini, Claude, OpenAI, OpenAI-compatible), **Ollama / LM Studio**, or local CLIs (`agy`, `claude`, `codex`, `gemini`) — secrets stored exclusively in your **OS Keychain**.
  - **Resizable Co-Editor Rail** with **Actionable Margin Notes**: click any critique note to jump to that line, choose **`Phrase` / `Sentence` / `Paragraph`** scope, optionally steer the tone, preview a word-level inline diff, and **Apply** with 1 click (auto-snapshotted + authorship tracked).
  - **Shareable Voice Packs (`.cadence-voice.json`)**: extract, edit, export, and import open Voice Profiles.
- **Native Dual-Transport MCP Server for External AI Agents:**
  - Built-in Rust **Model Context Protocol** server (`Settings → AI & Agents → MCP Agents`) supporting both live Streamable HTTP (`127.0.0.1:18422/mcp`) and headless stdio (`cadence --mcp --workspace <dir>`) for **Claude Code**, **Cursor**, **Claude Desktop**, **Codex CLI**, and **Windsurf**.
  - Safe-by-default **Propose-Only** mode sends live per-hunk Accept/Reject diffs directly into the Cadence canvas, alongside `get_voice_profiles`, `run_style_check`, `add_margin_comment`, and `stash_to_shelf`.
- **Publishing, Native Exports, Local Snapshots, Git & Mobile Companion:**
  - Native offline exports to **PDF** (headless Chrome/Typst/Pandoc), **`.docx`**, **`.epub`**, **`.fdx`**, **`.srt`**, **`.edl`**, **`.fcpxml`**, **`.csv`**, and **`.html`**, plus 1-click copy for **Substack/Medium**, **X Thread**, **Bluesky Thread**, and **LinkedIn**.
  - Direct OAuth publishing to **Google Docs**, **GitHub**, **Ghost**, and **WordPress**; local snapshots & Rewind Scrubber; local Git status/commit/pull/push; and an opt-in LAN / Tailscale **Mobile Companion PWA & Phone-as-Prompter**.

See [`docs/CADENCE_FORMAT.md`](docs/CADENCE_FORMAT.md) for the open plain-text workspace specification and [`CONTRIBUTING.md`](CONTRIBUTING.md) to get involved.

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
