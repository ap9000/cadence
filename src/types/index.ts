export type DocKind = 'markdown' | 'fountain' | 'av';

export type ThemeMode = 'paper' | 'light' | 'graphite' | 'midnight';

export type EditorFont = 'mono' | 'serif' | 'sans';

export type FocusMode = 'off' | 'sentence' | 'paragraph';

export type AIProviderId =
  | 'agy-cli'
  | 'claude-cli'
  | 'codex-cli'
  | 'gemini-cli'
  | 'ollama'
  | 'lmstudio'
  | 'openrouter'
  | 'gemini'
  | 'anthropic'
  | 'openai';

export type PublishProviderId = 'google' | 'github' | 'ghost' | 'wordpress';

export interface LocalToolStatus {
  id: string;
  kind: 'ai-cli' | 'ai-server' | 'integration-cli';
  label: string;
  installed: boolean;
  ready: boolean;
  path?: string | null;
  version?: string | null;
  accountLabel?: string | null;
  models: string[];
  hint: string;
}

export interface LocalToolsReport {
  tools: LocalToolStatus[];
  openrouterConnected: boolean;
  openrouterLabel?: string | null;
  scannedAt: string;
}

export interface WorkspaceDocument {
  path: string; // Relative path inside workspace, e.g. "Essays/On Quiet Software.md"
  name: string;
  folder: string; // "" for root, or "Essays"
  kind: DocKind;
  content: string;
  updatedAt: string;
}

export interface AuthorshipSpan {
  startLine: number;
  endLine: number;
  source: 'ai-assisted';
  provider?: AIProviderId;
  timestamp: string;
}

export interface PublicationRecord {
  provider: PublishProviderId;
  remoteId: string;
  remoteUrl: string;
  publishedAt: string;
  status: 'draft' | 'published';
}

export interface DocMeta {
  favorite?: boolean;
  tags?: string[];
  pinnedContext?: boolean;
  voiceProfileId?: string;
  authorship?: AuthorshipSpan[];
  publications?: Partial<Record<PublishProviderId, PublicationRecord>>;
}

export interface VoiceProfile {
  id: string;
  name: string;
  tagline: string;
  tone: string;
  rhythm: string;
  povAndDiction: string;
  bannedPatterns: string[];
  sampleExcerpt: string;
  isCharacterVoice?: boolean;
}

export interface SidecarMetadata {
  version: 1;
  docs: Record<string, DocMeta>;
  voices: VoiceProfile[];
}

export interface AIProviderSettings {
  activeProvider: AIProviderId;
  keys: Partial<Record<AIProviderId, string>>;
  models: Record<AIProviderId, string>;
  temperature: number;
  cliPaths?: Partial<Record<AIProviderId, string>>;
  localEndpoints?: {
    ollama?: string;
    lmstudio?: string;
  };
  openrouterConnected?: boolean;
  openrouterLabel?: string;
}

export interface AppPreferences {
  theme: ThemeMode;
  font: EditorFont;
  fontSize: number; // px, default 16
  focusMode: FocusMode;
  typewriterScroll: boolean;
  syntaxHighlight: boolean;
  styleCheck: boolean;
  showAuthorship: boolean;
  showMarkdownSyntax: boolean; // false = Bear/Obsidian Live Preview; true = iA Writer dimmed syntax
  speakingWpm: number; // default 145
  autoFadeChrome: boolean;
}

export interface ConnectedAccount {
  provider: PublishProviderId;
  connected: boolean;
  accountLabel?: string;
  clientId?: string;
  siteUrl?: string;
  username?: string;
  repo?: string;
  branch?: string;
  targetPath?: string;
  driveFolder?: string;
  connectedAt?: string;
}

export type ConnectionsState = Record<PublishProviderId, ConnectedAccount>;

export interface SnapshotEntry {
  id: string;
  docPath: string;
  label: string;
  source: 'local' | 'github' | 'drive';
  createdAt: string;
  wordCount: number;
  content: string;
}

export interface BackupConfig {
  localAutoSnapshot: boolean;
  githubAutoBackup: boolean;
  githubBackupRepo: string;
  driveAutoBackup: boolean;
  driveBackupFolder: string;
  intervalMinutes: number;
  lastLocalSnapshotAt?: string;
  lastGithubBackupAt?: string;
  lastDriveBackupAt?: string;
}

export interface OutlineItem {
  id: string;
  label: string;
  detail?: string;
  line: number; // 1-indexed
  level: number;
  kind: 'heading' | 'scene' | 'beat';
}

export type StyleIssueCategory = 'filler' | 'cliche' | 'adverb' | 'passive' | 'long-sentence' | 'repetition';

export interface StyleIssue {
  id: string;
  category: StyleIssueCategory;
  match: string;
  message: string;
  suggestion?: string;
  line: number;
  startOffset: number;
  endOffset: number;
}

export interface CadenceStats {
  words: number;
  spokenWords: number; // excludes visual cues in AV scripts
  characters: number;
  sentences: number;
  paragraphs: number;
  avgSentenceLength: number;
  readingMinutes: number;
  spokenDurationSec: number;
  scriptPages: number;
  sceneCount: number;
  sentenceLengthVariance: 'punchy' | 'balanced' | 'monotone' | 'flowing';
}

export type EditorialActionId =
  | 'match-voice'
  | 'tighten'
  | 'punch-dialogue'
  | 'spoken-flow'
  | 'critique'
  | 'custom';

export interface DiffProposal {
  id: string;
  action: EditorialActionId;
  label: string;
  originalText: string;
  proposedText: string;
  startOffset: number;
  endOffset: number;
  rationale?: string;
  provider: AIProviderId;
  model: string;
}

export interface MarginNote {
  id: string;
  quote: string;
  note: string;
  severity: 'voice' | 'pacing' | 'clarity' | 'subtext';
}

export interface PairedDevice {
  id: string;
  label: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface RemoteServerStatus {
  running: boolean;
  bindMode: 'loopback' | 'lan';
  port: number;
  localUrl: string;
  lanUrl: string | null;
  tailscaleUrl: string | null;
  tailscaleCommand: string;
  pairingCode: string | null;
  pairingToken: string | null;
  pairingExpiresAt: string | null;
  connectedClients: number;
  devices: PairedDevice[];
}

export interface RemoteServerConfig {
  enabled: boolean;
  bindMode: 'loopback' | 'lan';
  port: number;
}

