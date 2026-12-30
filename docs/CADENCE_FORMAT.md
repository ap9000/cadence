# Cadence Open Plain-Text Workspace & Format Specification

Cadence stores your entire library as standard plain-text files inside any folder on disk. You can open the exact same folder simultaneously in Obsidian, iA Writer, VS Code, Git, or any static site generator without lock-in.

## Supported Document Formats

| Extension | Mode | Purpose |
| --- | --- | --- |
| `.md`, `.mdx`, `.markdown` | **Markdown Prose** | Essays, articles, documentation, notes (GFM + YAML frontmatter + `[[WikiLinks]]` + `/file.md` Content Blocks) |
| `.fountain` | **Fountain Screenplay** | Industry-standard plain-text screenplays with live Courier margins and lossless `.fdx` round-trip |
| `.av.md` | **Spoken AV Video Script** | Spoken narration interleaved with production cues (`[VISUAL:]`, `[B-ROLL:]`, `[SFX:]`, `[GFX:]`, `[MUSIC:]`, `[PAUSE:]`) |
| `.txt` | **Plain Text** | Lightweight notes and transcripts |

## Spoken AV Script (`.av.md`) Syntax

`.av.md` is valid Markdown extended with bracketed production cues:

```markdown
# Video Title

## Hook (0:00)

[VISUAL: Tight medium shot, warm key light]
Most people think great writing tools need a hundred buttons.

[B-ROLL: 4s — hands typing on mechanical keyboard]
[SFX: subtle whoosh]
They don't. They need silence and speed.
```

- **Beats:** Markdown `##` / `###` headings become timeline beats, YouTube Chapters, and NLE markers.
- **Cues:** `[TAG: detail]` lines (and inline `[TAG: ...]` cues) are stripped from spoken word counts, WPM runtime calculations, `.srt` subtitles, and Teleprompter text, and exported as color-coded markers in DaVinci Resolve (`.edl`), Final Cut Pro (`.fcpxml`), and Premiere Pro (`.csv`).
- **Timed Silent Cues:** `[B-ROLL: 4s — description]` or `[PAUSE: 2s]` automatically add their duration to the script runtime clock.

## Sidecar Directory (`.cadence/`)

All non-document state lives cleanly inside `.cadence/` at your workspace root:

- `.cadence/meta.json` — Favorites, pinned context docs, Voice Profiles, Shelf cut-lines, custom checks, authorship spans, and margin comment threads.
- `.cadence/snapshots/` — Deduplicated automatic snapshots and protected named milestones.
- `.cadence/trash/` — Recoverable soft-deleted documents and folders.
- `.cadence/mcp-runtime.json` — Ephemeral discovery file written while the local MCP HTTP server is running.

Deleting `.cadence/` never affects a single word of your manuscripts.

## Shareable Voice Packs (`.cadence-voice.json`)

Voice Profiles can be exported and shared using the open `cadence-voice-pack/v1` JSON schema:

```json
{
  "schema": "cadence-voice-pack/v1",
  "voice": {
    "name": "Sharp Technical Essayist",
    "tagline": "Concrete, grounded, zero corporate fluff",
    "tone": "Direct, observant, intellectually honest.",
    "rhythm": "Alternate crisp 7-word punches with 18-word explanatory sentences.",
    "povAndDiction": "First-person plural sparingly; concrete nouns and active verbs.",
    "bannedPatterns": ["delve into", "game-changer", "tapestry", "in today's fast-paced world"],
    "sampleExcerpt": "Good software feels quiet. You notice the work, never the chrome."
  }
}
```
