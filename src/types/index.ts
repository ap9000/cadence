export type DocKind = 'markdown' | 'fountain' | 'av';
export type DocumentKind = DocKind;

export type ThemeMode =
  | 'paper'
  | 'light'
  | 'sepia'
  | 'sage'
  | 'rose-dawn'
  | 'graphite'
  | 'midnight'
  | 'nord'
  | 'forest'
  | 'espresso';

export type PageWidthMode = 'narrow' | 'standard' | 'wide';
export type LineSpacingMode = 'tight' | 'calm' | 'airy';

export interface CustomThemeOverrides {
  canvas?: string;
  ink?: string;
  accent?: string;
}

export type EditorFont = 'mono' | 'serif' | 'sans' | 'quattro';
export type FontFamily = EditorFont;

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
  | 'openai'
  | 'openai-compat';
export type AIProvider = AIProviderId;

export type PublishProviderId = 'google' | 'github' | 'ghost' | 'wordpress';

export type ExportFormat =
  | 'pdf'
  | 'docx'
  | 'fdx'
  | 'epub'
  | 'html'
  | 'fountain'
  | 'markdown'
  | 'srt';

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
  source?: 'ai-assisted' | 'ai' | 'paste';
  provider?: AIProviderId;
  timestamp: string;
  lineHash?: string;
  snippet?: string;
}

export interface PublicationRecord {
  provider: PublishProviderId;
  remoteId: string;
  remoteUrl: string;
  publishedAt: string;
  status: 'draft' | 'published';
}

export interface ShelfItem {
  id: string;
  title: string;
  text: string;
  createdAt: number;
  sourceHeading?: string;
}

export interface MarginCommentReply {
  author: 'ai' | 'user';
  body: string;
  createdAt: number;
}

export interface MarginComment {
  id: string;
  quote: string;
  lineHint?: number;
  body: string;
  author: 'ai' | 'user';
  resolved?: boolean;
  createdAt: number;
  replies?: MarginCommentReply[];
  checkName?: string;
}

export interface CustomCheck {
  id: string;
  name: string;
  instruction: string;
  builtIn?: boolean;
}

export interface SmartFilter {
  id: string;
  name: string;
  query: string;
  tag?: string;
  kind?: DocumentKind;
  favoritesOnly?: boolean;
  materialOnly?: boolean;
}

export interface DocMeta {
  favorite?: boolean;
  tags?: string[];
  pinnedContext?: boolean;
  voiceProfileId?: string;
  authorship?: AuthorshipSpan[];
  publications?: Partial<Record<PublishProviderId, PublicationRecord>>;
  material?: boolean;
  shelf?: ShelfItem[];
  goalWords?: number;
  targetRuntimeSec?: number;
  characterGenders?: Record<string, 'F' | 'M' | 'NB' | 'U'>;
  checkedAssets?: string[];
  marginComments?: MarginComment[];
  revisionBaselineId?: string;
  lastOpenedAt?: number;
}
export type DocumentMeta = DocMeta;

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
  customChecks?: CustomCheck[];
  smartFilters?: SmartFilter[];
  sessionWordBaseline?: Record<string, number>;
  recentWorkspaces?: string[];
}
export type SidecarMeta = SidecarMetadata;

export interface AIProviderSettings {
  activeProvider: AIProviderId;
  keys: Partial<Record<AIProviderId, string>>;
  models: Partial<Record<AIProviderId, string>>;
  temperature: number;
  cliPaths?: Partial<Record<AIProviderId, string>>;
  localEndpoints?: {
    ollama?: string;
    lmstudio?: string;
  };
  openrouterConnected?: boolean;
  openrouterLabel?: string;
  customBaseUrl?: string;
  customModel?: string;
  keychainStatus?: Partial<Record<AIProviderId, boolean>>;
}
export type AISettings = AIProviderSettings;

export interface PosToggles {
  noun: boolean;
  verb: boolean;
  adj: boolean;
  adv: boolean;
  conj: boolean;
  prep: boolean;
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
  liveFountainLayout?: boolean;
  includeNonPrintingFountain?: boolean;
  smartTypography?: boolean;
  autocorrectSuggestions?: boolean;
  posToggles?: PosToggles;
  writingGoalWords?: number;
  targetRuntimeSec?: number;
  inlineAiTrigger?: boolean;
  showFrontmatterBar?: boolean;
  wikilinkHoverPreview?: boolean;
  dailyTaskCarryover?: boolean;
  showMenubarTray?: boolean;
  globalQuickCaptureHotkey?: boolean;
  pageWidth?: PageWidthMode;
  lineSpacing?: LineSpacingMode;
  customTheme?: CustomThemeOverrides;
  keybindings?: Record<string, string>;
}
export type EditorPrefs = AppPreferences;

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

export type StyleIssueCategory =
  | 'filler'
  | 'cliche'
  | 'adverb'
  | 'passive'
  | 'long-sentence'
  | 'repetition'
  | 'breath'
  | 'visual-drought'
  | 'hook-length';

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

export interface AvAssetItem {
  id: string;
  cueType: string;
  description: string;
  beatLabel: string;
  timestampSec: number;
  line: number;
  checked?: boolean;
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

export interface AiUsage {
  inputTokens?: number;
  outputTokens?: number;
  finishReason?: string;
}

export interface DiffHunk {
  id: string;
  startLine: number;
  endLine: number;
  originalText: string;
  proposedText: string;
  status: 'pending' | 'accepted' | 'rejected';
}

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
  docPath?: string;
  baseContentHash?: string;
  hunks?: DiffHunk[];
  usage?: AiUsage;
}
export type PendingDiff = DiffProposal;

export interface MarginNote {
  id: string;
  quote: string;
  note: string;
  severity: 'voice' | 'pacing' | 'clarity' | 'subtext';
}

export interface TeleprompterState {
  docPath: string;
  playing: boolean;
  wpm: number;
  scrollRatio: number;
  mirrorX: boolean;
  mirrorY: boolean;
  columnWidthPct: number;
  fontSizePx: number;
  cueMode: 'pills' | 'hidden' | 'full';
  activeBeatIndex: number;
  eyeLinePct: number;
  updatedAt: number;
}

export interface GitRepoStatus {
  isRepo: boolean;
  branch?: string;
  dirtyCount: number;
  ahead?: number;
  behind?: number;
  changedFiles?: string[];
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

export type McpSafetyMode = 'propose_only' | 'direct_with_snapshots';

export interface McpServerStatus {
  running: boolean;
  port: number;
  url: string;
  token: string;
  safetyMode: McpSafetyMode | string;
  workspaceRoot: string;
  binaryPath: string;
  requestCount: number;
  lastActivityAt: string | null;
}

export interface LatestReleaseInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  notes: string;
  publishedAt: string;
}
