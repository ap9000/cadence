import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './storage';

export interface LinkedRepo {
  slug: string;
  name: string;
  githubSlug?: string | null;
  localPath?: string | null;
  branch?: string | null;
  description?: string | null;
  lastSyncedAt?: string | null;
  indexedDocs: number;
  memoryFolder: string;
}

export interface MemoryHubStatus {
  initialized: boolean;
  memoryDocCount: number;
  coreDocCount: number;
  handoffCount: number;
  indexedDocCount: number;
  indexedChunkCount?: number;
  graphEdgeCount?: number;
  schemaVersion?: number;
  linkedRepoCount: number;
  indexSizeBytes: number;
  repos: LinkedRepo[];
}

export interface MemorySearchHit {
  path: string;
  title: string;
  section?: string | null;
  sourceKind: string;
  repo?: string | null;
  tier: string;
  status: string;
  trust?: string;
  visibility?: string;
  confirmCount?: number;
  validFrom?: string | null;
  validUntil?: string | null;
  supersededFrom?: string | null;
  tags: string[];
  snippet: string;
  relatedLinks: string[];
  matchedBy?: string[];
  confidence?: 'high' | 'medium' | 'low' | string;
  score: number;
}

export async function getMemoryHubStatus(rootPath: string): Promise<MemoryHubStatus | null> {
  if (!isTauriRuntime() || !rootPath) return null;
  return invoke<MemoryHubStatus>('memory_hub_status', { rootPath });
}

export async function initMemorySpace(rootPath: string): Promise<MemoryHubStatus> {
  return invoke<MemoryHubStatus>('memory_hub_init', { rootPath });
}

export async function rebuildMemoryIndex(rootPath: string): Promise<MemoryHubStatus> {
  return invoke<MemoryHubStatus>('memory_hub_rebuild_index', { rootPath });
}

export async function searchMemoryHub(
  rootPath: string,
  query: string,
  options?: {
    repo?: string;
    scope?: 'all' | 'memory' | 'human' | 'repos';
    asOf?: string;
    includeSuperseded?: boolean;
    includePrivate?: boolean;
    limit?: number;
  }
): Promise<MemorySearchHit[]> {
  if (!isTauriRuntime() || !rootPath || !query.trim()) return [];
  return invoke<MemorySearchHit[]>('memory_hub_search', {
    rootPath,
    query: {
      query: query.trim(),
      repo: options?.repo || null,
      tier: null,
      scope: options?.scope || 'all',
      includeSuperseded: options?.includeSuperseded ?? false,
      includePrivate: options?.includePrivate ?? false,
      asOf: options?.asOf || null,
      since: null,
      until: null,
      limit: options?.limit ?? 8,
    },
  });
}

export async function linkLocalRepo(rootPath: string, localPath: string): Promise<LinkedRepo> {
  return invoke<LinkedRepo>('memory_hub_link_local_repo', { rootPath, localPath });
}

export async function linkGithubRepo(rootPath: string, githubSlug: string): Promise<LinkedRepo> {
  return invoke<LinkedRepo>('memory_hub_link_github_repo', { rootPath, githubSlug });
}

export async function syncLinkedRepo(rootPath: string, slug: string): Promise<LinkedRepo> {
  return invoke<LinkedRepo>('memory_hub_sync_repo', { rootPath, slug });
}

export async function unlinkRepo(rootPath: string, slug: string): Promise<LinkedRepo[]> {
  return invoke<LinkedRepo[]>('memory_hub_unlink_repo', { rootPath, slug });
}

export function buildAgentMemoryProtocolSnippet(): string {
  return `## Persistent Memory (Cadence MCP — Rust SQLite v2 RRF)
- At the start of every session, call \`memory_get_core\` to load core preferences, active focus, and linked repositories.
- Before making assumptions across projects, call \`memory_search\` (runs 4-strategy RRF: section BM25 + alias resolution + 2-hop graph + bi-temporal/trust ranking, with automatic supersession follow) or \`repo_context\`.
- For historical questions ("what was true in March?"), pass \`as_of: "YYYY-MM-DD"\` to \`memory_search\` or inspect provenance/lineage via \`memory_trace\`.
- When saving durable decisions, call \`memory_write\` (pass \`aliases\` if renamed, \`supersedes\` if replacing an old note, or \`visibility: "private"\` for sensitive notes). Re-writing an existing fact automatically deduplicates and boosts its confirmation count; evolving beliefs archive prior summaries under \`## Timeline\`.
- At the end of a non-trivial session, call \`memory_handoff\` with a concise summary, next steps, and files touched.`;
}
