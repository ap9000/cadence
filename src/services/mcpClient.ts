import type { LatestReleaseInfo, McpSafetyMode, McpServerStatus, MarginComment, ShelfItem } from '../types';
import { isTauriRuntime } from './storage';

const MCP_PREFS_KEY = 'cadence_mcp_prefs_v1';

export interface McpPreferences {
  enabled: boolean;
  port: number;
  safetyMode: McpSafetyMode;
}

export const DEFAULT_MCP_PREFS: McpPreferences = {
  enabled: false,
  port: 18422,
  safetyMode: 'propose_only',
};

export function loadMcpPreferences(): McpPreferences {
  try {
    const raw = localStorage.getItem(MCP_PREFS_KEY);
    if (!raw) return { ...DEFAULT_MCP_PREFS };
    const parsed = JSON.parse(raw) as Partial<McpPreferences>;
    return {
      enabled: Boolean(parsed.enabled),
      port: typeof parsed.port === 'number' && parsed.port > 1024 ? parsed.port : 18422,
      safetyMode:
        parsed.safetyMode === 'direct_with_snapshots' ? 'direct_with_snapshots' : 'propose_only',
    };
  } catch {
    return { ...DEFAULT_MCP_PREFS };
  }
}

export function saveMcpPreferences(prefs: McpPreferences): void {
  try {
    localStorage.setItem(MCP_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error(typeof err === 'string' ? err : JSON.stringify(err));
  }
}

export async function getMcpStatus(): Promise<McpServerStatus | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<McpServerStatus>('mcp_get_status');
}

export async function startMcpServer(
  root: string,
  port?: number,
  safetyMode?: McpSafetyMode
): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('mcp_start_server', {
    root,
    port: port ?? 18422,
    safetyMode: safetyMode ?? 'propose_only',
  });
}

export async function stopMcpServer(): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('mcp_stop_server');
}

export async function setMcpSafetyMode(safetyMode: McpSafetyMode): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('mcp_set_safety_mode', { safetyMode });
}

export async function regenerateMcpToken(): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('mcp_regenerate_token');
}

export async function syncMcpActiveContext(
  workspaceRoot: string,
  activePath: string,
  selectedText: string,
  cursorLine: number
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await tauriInvoke<void>('mcp_sync_active_context', {
      workspaceRoot,
      activePath,
      selectedText,
      cursorLine,
    });
  } catch {
    // non-fatal background sync
  }
}

export async function checkLatestRelease(): Promise<LatestReleaseInfo> {
  if (isTauriRuntime()) {
    return tauriInvoke<LatestReleaseInfo>('check_latest_release');
  }
  const resp = await fetch('https://api.github.com/repos/ap9000/cadence/releases/latest', {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!resp.ok) {
    throw new Error(`GitHub Releases returned HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    tag_name?: string;
    html_url?: string;
    body?: string;
    published_at?: string;
  };
  const current = '2.4.8';
  const latest = (data.tag_name || current).replace(/^v/i, '');
  const toTuple = (v: string) =>
    v
      .split('-')[0]
      .split('.')
      .map((n) => parseInt(n, 10) || 0);
  const a = toTuple(latest);
  const b = toTuple(current);
  const hasUpdate =
    a[0] > b[0] ||
    (a[0] === b[0] && a[1] > b[1]) ||
    (a[0] === b[0] && a[1] === b[1] && a[2] > b[2]);
  return {
    currentVersion: current,
    latestVersion: latest,
    hasUpdate,
    releaseUrl: data.html_url || 'https://github.com/ap9000/cadence/releases',
    notes: data.body || '',
    publishedAt: data.published_at || '',
  };
}

export interface SignedUpdateStatus {
  supported: boolean;
  currentVersion: string;
  available: boolean;
  version?: string | null;
  notes?: string | null;
  pubDate?: string | null;
  releaseUrl: string;
  signedReady: boolean;
  authRequired: boolean;
  message?: string | null;
}

export interface UpdateProgressEvent {
  phase: 'downloading' | 'installing' | string;
  downloaded: number;
  total?: number | null;
  percent?: number | null;
}

export async function checkSignedUpdate(): Promise<SignedUpdateStatus> {
  if (!isTauriRuntime()) {
    const info = await checkLatestRelease();
    return {
      supported: false,
      currentVersion: info.currentVersion,
      available: info.hasUpdate,
      version: info.latestVersion,
      notes: info.notes,
      pubDate: info.publishedAt,
      releaseUrl: info.releaseUrl,
      signedReady: false,
      authRequired: false,
      message: null,
    };
  }
  return tauriInvoke<SignedUpdateStatus>('updater_check');
}

export async function installSignedUpdateAndRestart(
  onProgress?: (event: UpdateProgressEvent) => void
): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('In-app signed updates are only available in the desktop app.');
  }
  let unlisten: (() => void) | null = null;
  if (onProgress) {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      unlisten = await listen<UpdateProgressEvent>('cadence-update-progress', (ev) => {
        onProgress(ev.payload);
      });
    } catch {
      // Progress events are best-effort; install proceeds regardless
    }
  }
  try {
    await tauriInvoke<void>('updater_install_and_restart');
  } finally {
    if (unlisten) {
      unlisten();
    }
  }
}

export interface McpProposeEditEvent {
  path: string;
  original: string;
  proposed: string;
  summary: string;
  agentName: string;
  timestamp: string;
}

export interface McpMarginCommentEvent {
  path: string;
  comment: MarginComment;
}

export interface McpStashShelfEvent {
  path: string;
  item: ShelfItem;
}

export interface McpWorkspaceChangedEvent {
  tool: string;
  result: unknown;
}

export async function subscribeMcpEvents(handlers: {
  onProposeEdit?: (payload: McpProposeEditEvent) => void;
  onMarginComment?: (payload: McpMarginCommentEvent) => void;
  onStashShelf?: (payload: McpStashShelfEvent) => void;
  onWorkspaceChanged?: (payload: McpWorkspaceChangedEvent) => void;
}): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisteners: Array<() => void> = [];

  if (handlers.onProposeEdit) {
    const fn = handlers.onProposeEdit;
    unlisteners.push(
      await listen<McpProposeEditEvent>('cadence://mcp-propose-edit', (e) => fn(e.payload))
    );
  }
  if (handlers.onMarginComment) {
    const fn = handlers.onMarginComment;
    unlisteners.push(
      await listen<McpMarginCommentEvent>('cadence://mcp-margin-comment', (e) => fn(e.payload))
    );
  }
  if (handlers.onStashShelf) {
    const fn = handlers.onStashShelf;
    unlisteners.push(
      await listen<McpStashShelfEvent>('cadence://mcp-stash-shelf', (e) => fn(e.payload))
    );
  }
  if (handlers.onWorkspaceChanged) {
    const fn = handlers.onWorkspaceChanged;
    unlisteners.push(
      await listen<McpWorkspaceChangedEvent>('cadence://mcp-workspace-changed', (e) =>
        fn(e.payload)
      )
    );
  }

  return () => {
    for (const u of unlisteners) {
      try {
        u();
      } catch {
        // ignore
      }
    }
  };
}

export type McpClientId =
  | 'claude-desktop'
  | 'claude-code'
  | 'cursor'
  | 'codex-cli'
  | 'windsurf';

export function buildMcpClientConfig(
  client: McpClientId,
  status: McpServerStatus
): string {
  const bin = status.binaryPath || '/Applications/Cadence.app/Contents/MacOS/cadence';
  const ws = status.workspaceRoot || '~/Documents/Cadence';

  if (client === 'claude-code') {
    return [
      `# Option 1: Live HTTP MCP (connects directly to running Cadence editor)`,
      `claude mcp add --transport http cadence ${status.url} --header "Authorization: Bearer ${status.token}"`,
      ``,
      `# Option 2: Stdio MCP (works even when Cadence window is closed)`,
      `claude mcp add cadence -- "${bin}" --mcp --workspace "${ws}"`,
    ].join('\n');
  }

  if (client === 'codex-cli') {
    return [
      `# Add to ~/.codex/config.toml (stdio works anytime, even headless)`,
      `[mcp_servers.cadence]`,
      `command = ${JSON.stringify(bin)}`,
      `args = ["--mcp", "--workspace", ${JSON.stringify(ws)}]`,
    ].join('\n');
  }

  if (client === 'cursor' || client === 'windsurf') {
    return JSON.stringify(
      {
        mcpServers: {
          cadence: {
            url: status.url,
            headers: {
              Authorization: `Bearer ${status.token}`,
            },
          },
        },
      },
      null,
      2
    );
  }

  // Claude Desktop uses stdio config in claude_desktop_config.json
  return JSON.stringify(
    {
      mcpServers: {
        cadence: {
          command: bin,
          args: ['--mcp', '--workspace', ws],
        },
      },
    },
    null,
    2
  );
}
