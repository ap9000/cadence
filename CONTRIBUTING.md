# Contributing to Cadence

Thank you for your interest in Cadence! Cadence is an open-source, local-first writing studio for **Markdown prose**, **Fountain screenplays**, and **Spoken AV video scripts**.

## Design Principles

Before opening a PR or feature proposal, keep Cadence's core tenets in mind:

1. **Plain text first, zero lock-in.** Every draft lives as a clean `.md`, `.mdx`, `.fountain`, `.av.md`, or `.txt` file on disk. App metadata belongs strictly inside `.cadence/`.
2. **Calm over clever.** New capabilities should live inside existing surfaces (`Aa`, `Co-Editor`, `Publish & Export`, `⌘K`, or `MCP`) rather than adding persistent toolbar clutter.
3. **Human authorship first.** AI features and external MCP agents propose diffs or margin notes — they never silently overwrite prose without an explicit writer decision or automatic recovery snapshot.
4. **Native speed, tiny footprint.** Keep dependencies lean and avoid heavy runtimes or bundled multi-GB weights.

## Local Setup

```bash
npm install
npm run dev        # Browser preview on http://localhost:5173
npm run tauri:dev  # Full native desktop app (requires Rust stable toolchain)
```

## Verification Before Opening a PR

```bash
npm run lint
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

## High-Impact Areas for Contributors

- **Open Voice Packs:** Contribute `.cadence-voice.json` presets for essays, technical writing, screenplays, and video scripts.
- **Export Templates:** Improve `.docx`, `.epub`, `.pdf`, `.fdx`, and NLE marker (`.edl`, `.fcpxml`, `.csv`) fidelity.
- **MCP Workflows:** Build agent prompts and tools that connect Cadence's local MCP server to creative research and editing workflows.
- **Accessibility & Keyboard Craft:** Sharpen screen-reader semantics, focus traps, and keyboard-first navigation.
