import { parseAvScript, type ParsedAvScript } from './avScript';

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * Format seconds as SMPTE non-drop timecode (HH:MM:SS:FF) at the given frame rate (default 24fps).
 */
export function secondsToTimecode(seconds: number, fps = 24, startHour = 1): string {
  const safeSec = Math.max(0, seconds);
  const totalFrames = Math.round(safeSec * fps);
  const frames = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const secs = totalSeconds % 60;
  const mins = Math.floor(totalSeconds / 60) % 60;
  const hrs = startHour + Math.floor(totalSeconds / 3600);
  return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}:${pad2(frames)}`;
}

function resolveColorForCue(tag: string): string {
  switch (tag.toUpperCase()) {
    case 'B-ROLL':
      return 'ResolveColorYellow';
    case 'GFX':
    case 'ON SCREEN':
      return 'ResolveColorPurple';
    case 'SFX':
      return 'ResolveColorGreen';
    case 'MUSIC':
      return 'ResolveColorCyan';
    case 'LOWER THIRD':
      return 'ResolveColorRose';
    case 'CUT':
    case 'SHOT':
      return 'ResolveColorSand';
    case 'BEAT':
      return 'ResolveColorRed';
    default:
      return 'ResolveColorBlue';
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCsv(str: string): string {
  const clean = str.replace(/\r?\n/g, ' ').trim();
  if (/[",]/.test(clean)) {
    return `"${clean.replace(/"/g, '""')}"`;
  }
  return clean;
}

export interface NleMarker {
  index: number;
  startSec: number;
  durationSec: number;
  tag: string;
  label: string;
  note: string;
  color: string;
}

export function extractNleMarkers(parsed: ParsedAvScript): NleMarker[] {
  const markers: NleMarker[] = [];
  let idx = 1;

  for (const row of parsed.rows) {
    if (row.cues.length === 0 && row.section) {
      markers.push({
        index: idx++,
        startSec: row.startSec,
        durationSec: Math.max(1, row.durationSec),
        tag: 'BEAT',
        label: row.section,
        note: row.spoken.join(' ').slice(0, 120),
        color: resolveColorForCue('BEAT'),
      });
      continue;
    }

    for (const cue of row.cues) {
      const tag = cue.tag.toUpperCase();
      markers.push({
        index: idx++,
        startSec: row.startSec,
        durationSec: Math.max(1, cue.durationSec ?? row.durationSec),
        tag,
        label: `${tag}: ${cue.detail || row.section}`,
        note: row.spoken.join(' ').slice(0, 120),
        color: resolveColorForCue(tag),
      });
    }
  }

  return markers;
}

/**
 * Generate a DaVinci Resolve compatible CMX 3600 EDL Timeline Marker file (.edl).
 * Import in Resolve via: File → Import → Timeline Markers from EDL...
 */
export function buildResolveEdl(content: string, title: string, speakingWpm = 145, fps = 24): string {
  const parsed = parseAvScript(content, speakingWpm);
  const markers = extractNleMarkers(parsed);
  const cleanTitle = (title || parsed.title || 'CADENCE_TIMELINE')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .slice(0, 64) || 'CADENCE_TIMELINE';

  const lines: string[] = [
    `TITLE: ${cleanTitle}`,
    'FCM: NON-DROP FRAME',
    '',
  ];

  markers.forEach((m, i) => {
    const num = String(i + 1).padStart(3, '0');
    const tcIn = secondsToTimecode(m.startSec, fps, 1);
    const tcOut = secondsToTimecode(m.startSec + Math.max(1 / fps, 1), fps, 1);
    const comment = m.note ? `${m.label} — ${m.note}` : m.label;
    lines.push(`${num}  001      V     C        ${tcIn} ${tcOut} ${tcIn} ${tcOut}`);
    lines.push(` |C:${m.color} |M:${m.label.replace(/\|/g, '/')} |D:${Math.max(1, Math.round(m.durationSec * fps))}`);
    if (comment && comment !== m.label) {
      lines.push(`* FROM CLIP NAME: ${comment.replace(/[\r\n]+/g, ' ').slice(0, 140)}`);
    }
    lines.push('');
  });

  return lines.join('\n');
}

/**
 * Generate a Final Cut Pro / DaVinci Resolve FCPXML 1.10 marker timeline (.fcpxml).
 */
export function buildFcpxml(content: string, title: string, speakingWpm = 145, fps = 24): string {
  const parsed = parseAvScript(content, speakingWpm);
  const markers = extractNleMarkers(parsed);
  const totalSec = Math.max(
    10,
    parsed.rows.reduce((max, r) => Math.max(max, r.startSec + r.durationSec), 0)
  );
  const totalFrames = Math.round(totalSec * fps);
  const safeTitle = escapeXml(title || parsed.title || 'Cadence Script');

  const markerXml = markers
    .map((m) => {
      const startFrames = Math.round(m.startSec * fps);
      const durFrames = Math.max(1, Math.round(m.durationSec * fps));
      const noteAttr = m.note ? ` note="${escapeXml(m.note)}"` : '';
      return `            <marker start="${startFrames}/${fps}s" duration="${durFrames}/${fps}s" value="${escapeXml(m.label)}"${noteAttr}/>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="FFVideoFormat1080p${fps}" frameDuration="1/${fps}s" width="1920" height="1080"/>
  </resources>
  <library>
    <event name="${safeTitle}">
      <project name="${safeTitle}">
        <sequence format="r1" duration="${totalFrames}/${fps}s" tcStart="0s" tcFormat="NDF">
          <spine>
            <gap name="Cadence Script Guide" offset="0s" duration="${totalFrames}/${fps}s">
${markerXml}
            </gap>
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

/**
 * Generate an Adobe Premiere Pro / spreadsheet compatible CSV marker sheet (.csv).
 */
export function buildPremiereMarkersCsv(content: string, speakingWpm = 145, fps = 24): string {
  const parsed = parseAvScript(content, speakingWpm);
  const markers = extractNleMarkers(parsed);
  const header = 'Marker Name,Description,In,Out,Duration,Marker Type';
  const rows = markers.map((m) => {
    const tcIn = secondsToTimecode(m.startSec, fps, 0);
    const tcOut = secondsToTimecode(m.startSec + m.durationSec, fps, 0);
    const tcDur = secondsToTimecode(m.durationSec, fps, 0);
    return [
      escapeCsv(m.label),
      escapeCsv(m.note),
      tcIn,
      tcOut,
      tcDur,
      'Comment',
    ].join(',');
  });
  return [header, ...rows].join('\n');
}

export type SocialThreadPlatform = 'x' | 'bluesky' | 'linkedin';

/**
 * Format a Markdown essay or script cleanly into a numbered X / Bluesky thread or LinkedIn post.
 */
export function formatSocialThread(
  content: string,
  platform: SocialThreadPlatform = 'x'
): string {
  // Strip YAML frontmatter and Markdown formatting softly for clean plain-text social copy
  const stripped = content
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .replace(/^#+\s+/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/[*_`~]/g, '')
    .replace(/^>\s?/gm, '')
    .trim();

  if (platform === 'linkedin') {
    const paras = stripped
      .split(/\n{2,}/)
      .map((p) => p.replace(/\n/g, ' ').trim())
      .filter(Boolean);
    return paras.join('\n\n').slice(0, 2950);
  }

  const maxLen = platform === 'bluesky' ? 285 : 265;
  const paragraphs = stripped
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= maxLen) {
      chunks.push(para);
      continue;
    }
    const sentences = para.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [para];
    let current = '';
    for (const s of sentences) {
      const clean = s.trim();
      if (!clean) continue;
      if (!current) {
        current = clean.slice(0, maxLen);
      } else if (current.length + 1 + clean.length <= maxLen) {
        current = `${current} ${clean}`;
      } else {
        chunks.push(current);
        current = clean.slice(0, maxLen);
      }
    }
    if (current) chunks.push(current);
  }

  if (chunks.length <= 1) return chunks[0] || '';
  return chunks.map((chunk, i) => `${i + 1}/${chunks.length}\n${chunk}`).join('\n\n---\n\n');
}

export function triggerTextDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
