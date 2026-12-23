import { useState } from 'react';
import {
  Activity,
  ListTree,
  MessageSquareText,
  Pin,
  Scissors,
  Send,
  SlidersHorizontal,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type {
  AIProviderSettings,
  CadenceStats,
  DocKind,
  EditorialActionId,
  MarginNote,
  OutlineItem,
  StyleIssue,
  VoiceProfile,
  WorkspaceDocument,
} from '../types';
import { PROVIDER_CATALOG } from '../services/aiClient';
import { formatDuration } from '../services/avScript';

type InspectorTab = 'ai' | 'outline' | 'craft';

interface RightInspectorProps {
  docKind: DocKind;
  outline: OutlineItem[];
  stats: CadenceStats;
  styleIssues: StyleIssue[];
  voices: VoiceProfile[];
  activeVoiceId?: string;
  pinnedContextDocs: WorkspaceDocument[];
  aiSettings: AIProviderSettings;
  hasSelection: boolean;
  aiBusy: boolean;
  aiError: string | null;
  marginNotes: MarginNote[];
  onSelectVoice: (voiceId: string) => void;
  onOpenVoiceStudio: () => void;
  onOpenSettings: () => void;
  onRunEditorial: (action: EditorialActionId, customPrompt?: string) => void;
  onJumpToLine: (line: number) => void;
  onUnpinContext: (path: string) => void;
}

export function RightInspector({
  docKind,
  outline,
  stats,
  styleIssues,
  voices,
  activeVoiceId,
  pinnedContextDocs,
  aiSettings,
  hasSelection,
  aiBusy,
  aiError,
  marginNotes,
  onSelectVoice,
  onOpenVoiceStudio,
  onOpenSettings,
  onRunEditorial,
  onJumpToLine,
  onUnpinContext,
}: RightInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('ai');
  const [customInstruction, setCustomInstruction] = useState('');

  const activeVoice = voices.find((v) => v.id === activeVoiceId) || voices[0];
  const provider = aiSettings.activeProvider;
  const hasApiKey = Boolean((aiSettings.keys[provider] || '').trim());

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customInstruction.trim() || aiBusy) return;
    onRunEditorial('custom', customInstruction.trim());
    setCustomInstruction('');
  };

  return (
    <aside className="inspector" aria-label="Studio Inspector">
      <div className="inspector-tabs">
        <button
          id="tab-inspector-ai"
          className={`inspector-tab ${tab === 'ai' ? 'is-active' : ''}`}
          onClick={() => setTab('ai')}
        >
          <Sparkles size={13} />
          <span>Co-Editor</span>
        </button>
        <button
          id="tab-inspector-outline"
          className={`inspector-tab ${tab === 'outline' ? 'is-active' : ''}`}
          onClick={() => setTab('outline')}
        >
          <ListTree size={13} />
          <span>Outline</span>
        </button>
        <button
          id="tab-inspector-craft"
          className={`inspector-tab ${tab === 'craft' ? 'is-active' : ''}`}
          onClick={() => setTab('craft')}
        >
          <Activity size={13} />
          <span>Craft ({styleIssues.length})</span>
        </button>
      </div>

      <div className="inspector-scroll">
        {/* ================= AI CO-EDITOR TAB ================= */}
        {tab === 'ai' && (
          <>
            {!hasApiKey && (
              <div className="ai-notice">
                <strong>BYOK AI ready.</strong> Add a Gemini, Anthropic, or OpenAI key in{' '}
                <button className="text-link-btn" onClick={onOpenSettings}>
                  Settings
                </button>{' '}
                to run voice-calibrated passes & margin critiques. Local craft checks work offline.
              </div>
            )}

            <div className="panel-block">
              <div className="panel-label-row">
                <span className="panel-label">Voice Profile</span>
                <button
                  id="btn-manage-voices"
                  className="text-link-btn"
                  onClick={onOpenVoiceStudio}
                >
                  Edit / Extract
                </button>
              </div>

              <select
                id="select-voice-profile"
                className="studio-select"
                value={activeVoice?.id || ''}
                onChange={(e) => onSelectVoice(e.target.value)}
              >
                {voices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>

              {activeVoice && (
                <div className="voice-summary-card">
                  <div>
                    <strong>{activeVoice.tagline}</strong>
                  </div>
                  <div style={{ marginTop: 4 }}>{activeVoice.rhythm}</div>
                  {activeVoice.bannedPatterns.length > 0 && (
                    <div style={{ marginTop: 6, fontSize: 11, color: 'var(--ink-muted)' }}>
                      Avoids: {activeVoice.bannedPatterns.slice(0, 4).join(' · ')}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="panel-block">
              <div className="panel-label-row">
                <span className="panel-label">
                  Pinned Context ({pinnedContextDocs.length})
                </span>
              </div>
              {pinnedContextDocs.length === 0 ? (
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                  Click the pin icon on any Character Bible, outline, or note in the Library to
                  ground AI edits.
                </div>
              ) : (
                <div className="context-chips">
                  {pinnedContextDocs.map((doc) => (
                    <span key={doc.path} className="context-chip">
                      <Pin size={10} />
                      <span>{doc.name.replace(/\.[^.]+$/, '')}</span>
                      <button
                        onClick={() => onUnpinContext(doc.path)}
                        title="Unpin context"
                        style={{ color: 'var(--ink-muted)', padding: 0 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="panel-block">
              <div className="panel-label-row">
                <span className="panel-label">
                  Editorial Passes ({hasSelection ? 'Selection' : 'Whole Draft'})
                </span>
                <span style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>
                  {PROVIDER_CATALOG[provider].label.split(' ')[0]}
                </span>
              </div>

              <div className="action-grid">
                <button
                  id="btn-ai-match-voice"
                  className="editorial-btn"
                  disabled={aiBusy}
                  onClick={() => onRunEditorial('match-voice')}
                >
                  <span className="editorial-btn-title">
                    <Sparkles size={12} /> Match Voice
                  </span>
                  <span className="editorial-btn-desc">Align cadence & diction</span>
                </button>

                <button
                  id="btn-ai-tighten"
                  className="editorial-btn"
                  disabled={aiBusy}
                  onClick={() => onRunEditorial('tighten')}
                >
                  <span className="editorial-btn-title">
                    <Scissors size={12} /> Tighten
                  </span>
                  <span className="editorial-btn-desc">Cut 20% clutter cleanly</span>
                </button>

                <button
                  id="btn-ai-dialogue"
                  className="editorial-btn"
                  disabled={aiBusy}
                  onClick={() =>
                    onRunEditorial(docKind === 'av' ? 'spoken-flow' : 'punch-dialogue')
                  }
                >
                  <span className="editorial-btn-title">
                    <Volume2 size={12} />{' '}
                    {docKind === 'av' ? 'Spoken Flow' : 'Punch Dialogue'}
                  </span>
                  <span className="editorial-btn-desc">
                    {docKind === 'av' ? 'Natural breath & ear test' : 'Subtext & crisp beats'}
                  </span>
                </button>

                <button
                  id="btn-ai-critique"
                  className="editorial-btn"
                  disabled={aiBusy}
                  onClick={() => onRunEditorial('critique')}
                >
                  <span className="editorial-btn-title">
                    <MessageSquareText size={12} /> Margin Notes
                  </span>
                  <span className="editorial-btn-desc">Critique without rewriting</span>
                </button>
              </div>

              <form onSubmit={handleCustomSubmit} style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <input
                  id="input-custom-editorial"
                  className="studio-input"
                  placeholder="Custom editorial note… (e.g. 'make Mara colder')"
                  value={customInstruction}
                  onChange={(e) => setCustomInstruction(e.target.value)}
                  disabled={aiBusy}
                />
                <button
                  className="primary-btn"
                  type="submit"
                  disabled={aiBusy || !customInstruction.trim()}
                  title="Run custom editorial pass"
                  style={{ padding: '0 10px' }}
                >
                  <Send size={13} />
                </button>
              </form>

              {aiBusy && (
                <div style={{ fontSize: 12, color: 'var(--accent)', fontFamily: 'var(--font-mono)' }}>
                  Reviewing draft with {aiSettings.models[provider]}…
                </div>
              )}

              {aiError && <div className="ai-error">{aiError}</div>}
            </div>

            {marginNotes.length > 0 && (
              <div className="panel-block">
                <div className="panel-label">Editor’s Margin Notes</div>
                {marginNotes.map((note) => (
                  <div key={note.id} className="margin-note-card">
                    <div className="panel-label-row">
                      <span className="diff-badge">{note.severity}</span>
                    </div>
                    {note.quote && <div className="margin-note-quote">“{note.quote}”</div>}
                    <div className="margin-note-body">{note.note}</div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* ================= OUTLINE TAB ================= */}
        {tab === 'outline' && (
          <div className="panel-block">
            <div className="panel-label">
              {docKind === 'fountain'
                ? `Scenes & Beats (${outline.length})`
                : docKind === 'av'
                  ? `Script Beats & Timing (${outline.length})`
                  : `Document Headings (${outline.length})`}
            </div>

            {outline.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                {docKind === 'fountain'
                  ? 'Add scene headings starting with INT. or EXT. to populate your scene list.'
                  : 'Add Markdown headings (# or ##) to navigate your draft structure.'}
              </div>
            ) : (
              <div>
                {outline.map((item) => (
                  <button
                    key={item.id}
                    className="outline-item"
                    style={{ paddingLeft: 8 + (item.level - 1) * 12 }}
                    onClick={() => onJumpToLine(item.line)}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.label}
                    </span>
                    <span className="outline-detail">{item.detail || `L${item.line}`}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ================= CRAFT & STYLE TAB ================= */}
        {tab === 'craft' && (
          <>
            <div className="panel-block">
              <div className="panel-label">Cadence Telemetry</div>
              <div className="metrics-grid">
                <div className="metric-box">
                  <div className="metric-val">{stats.words}</div>
                  <div className="metric-key">
                    {docKind === 'av' ? `Total (${stats.spokenWords} spoken)` : 'Words'}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-val">
                    {docKind === 'fountain'
                      ? `${stats.scriptPages}p`
                      : docKind === 'av'
                        ? formatDuration(stats.spokenDurationSec)
                        : `${stats.readingMinutes} min`}
                  </div>
                  <div className="metric-key">
                    {docKind === 'fountain'
                      ? 'Est. script pages'
                      : docKind === 'av'
                        ? 'Spoken runtime'
                        : 'Reading time'}
                  </div>
                </div>
                <div className="metric-box">
                  <div className="metric-val">{stats.avgSentenceLength}</div>
                  <div className="metric-key">Avg words / sentence</div>
                </div>
                <div className="metric-box">
                  <div className="metric-val" style={{ textTransform: 'capitalize' }}>
                    {stats.sentenceLengthVariance}
                  </div>
                  <div className="metric-key">Sentence rhythm</div>
                </div>
              </div>
            </div>

            <div className="panel-block">
              <div className="panel-label">Syntax Legend (Local)</div>
              <div className="syntax-legend">
                <span className="syn-verb">Verbs</span>
                <span className="syn-adj">Adjectives</span>
                <span className="syn-adv">Adverbs</span>
                <span className="syn-conj">Conjunctions</span>
              </div>
            </div>

            <div className="panel-block">
              <div className="panel-label-row">
                <span className="panel-label">Style Check Flags ({styleIssues.length})</span>
                <SlidersHorizontal size={12} color="var(--ink-muted)" />
              </div>

              {styleIssues.length === 0 ? (
                <div className="voice-summary-card">
                  Clean draft — no clichés, filler words, or overlong sentences detected.
                </div>
              ) : (
                styleIssues.slice(0, 30).map((iss) => (
                  <button
                    key={iss.id}
                    className="style-issue-row"
                    onClick={() => onJumpToLine(iss.line)}
                  >
                    <div className="style-issue-top">
                      <span>“{iss.match}”</span>
                      <span className="outline-detail">L{iss.line}</span>
                    </div>
                    <div className="style-issue-sub">
                      {iss.message}
                      {iss.suggestion ? ` — ${iss.suggestion}` : ''}
                    </div>
                  </button>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
