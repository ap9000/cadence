import { useState } from 'react';
import { Plus, Sparkles, Trash2, X } from 'lucide-react';
import type { AIProviderSettings, VoiceProfile, WorkspaceDocument } from '../types';
import { extractVoiceFromSample, isAIProviderReady } from '../services/aiClient';

interface VoiceProfilesModalProps {
  voices: VoiceProfile[];
  activeDoc: WorkspaceDocument;
  aiSettings: AIProviderSettings;
  onSaveVoices: (voices: VoiceProfile[], selectVoiceId?: string) => void;
  onClose: () => void;
}

export function VoiceProfilesModal({
  voices,
  activeDoc,
  aiSettings,
  onSaveVoices,
  onClose,
}: VoiceProfilesModalProps) {
  const [drafts, setDrafts] = useState<VoiceProfile[]>(voices);
  const [selectedId, setSelectedId] = useState<string>(voices[0]?.id || '');
  const [extracting, setExtracting] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const selected = drafts.find((v) => v.id === selectedId) || drafts[0];

  const updateSelected = (patch: Partial<VoiceProfile>) => {
    if (!selected) return;
    setDrafts((prev) => prev.map((v) => (v.id === selected.id ? { ...v, ...patch } : v)));
  };

  const handleAddBlank = () => {
    const id = `voice-${Date.now()}`;
    const created: VoiceProfile = {
      id,
      name: 'New Voice Profile',
      tagline: 'Short description of tone and perspective',
      tone: 'Direct, human, specific.',
      rhythm: 'Vary short punchy lines with medium sentences.',
      povAndDiction: 'Concrete nouns, active verbs, zero buzzwords.',
      bannedPatterns: ['delve into', 'game-changer', 'tapestry'],
      sampleExcerpt: '',
    };
    setDrafts((prev) => [...prev, created]);
    setSelectedId(id);
  };

  const handleExtractFromDoc = async () => {
    setExtracting(true);
    setStatusNote(null);
    try {
      const extracted = await extractVoiceFromSample(
        aiSettings,
        activeDoc.name,
        activeDoc.content,
        activeDoc.kind
      );
      const id = `voice-${Date.now()}`;
      const created: VoiceProfile = { id, ...extracted };
      setDrafts((prev) => [...prev, created]);
      setSelectedId(id);
      const ready = isAIProviderReady(aiSettings);
      setStatusNote(
        ready
          ? `Extracted voice from "${activeDoc.name}" using ${aiSettings.models[aiSettings.activeProvider] || aiSettings.activeProvider}.`
          : `Analyzed "${activeDoc.name}" locally (connect a local CLI, OpenRouter, or API key in Settings for deep AI stylistics).`
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Failed to extract voice.');
    } finally {
      setExtracting(false);
    }
  };

  const handleDelete = (id: string) => {
    if (drafts.length <= 1) return;
    const next = drafts.filter((v) => v.id !== id);
    setDrafts(next);
    if (selectedId === id) setSelectedId(next[0]?.id || '');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 780 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Voice Profiles Studio"
      >
        <div className="modal-header">
          <h2 className="modal-title">Voice Profiles Studio</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              id="btn-extract-voice-from-doc"
              className="secondary-btn"
              disabled={extracting}
              onClick={handleExtractFromDoc}
            >
              <Sparkles size={13} />
              <span>{extracting ? 'Analyzing…' : `Extract from “${activeDoc.name.replace(/\.[^.]+$/, '')}”`}</span>
            </button>
            <button className="icon-btn icon-only" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          className="modal-body"
          style={{ display: 'grid', gridTemplateColumns: '210px 1fr', gap: 18, alignItems: 'start' }}
        >
          {/* Voice list column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {drafts.map((v) => (
              <div
                key={v.id}
                className={`doc-row root-level ${v.id === selected?.id ? 'is-selected' : ''}`}
                onClick={() => setSelectedId(v.id)}
                role="button"
                tabIndex={0}
              >
                <span className="doc-row-name">{v.name}</span>
                {drafts.length > 1 && (
                  <button
                    className="mini-action"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(v.id);
                    }}
                    title="Delete voice"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
            <button className="secondary-btn" onClick={handleAddBlank} style={{ marginTop: 6 }}>
              <Plus size={13} />
              <span>New Voice</span>
            </button>
          </div>

          {/* Voice editor column */}
          {selected && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {statusNote && <div className="ai-notice">{statusNote}</div>}

              <div className="field-group">
                <label className="field-label">Profile Name</label>
                <input
                  className="studio-input"
                  value={selected.name}
                  onChange={(e) => updateSelected({ name: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">One-Line Summary</label>
                <input
                  className="studio-input"
                  value={selected.tagline}
                  onChange={(e) => updateSelected({ tagline: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">Tone & Attitude</label>
                <input
                  className="studio-input"
                  value={selected.tone}
                  onChange={(e) => updateSelected({ tone: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">Sentence Rhythm & Pacing</label>
                <textarea
                  className="studio-textarea"
                  rows={2}
                  value={selected.rhythm}
                  onChange={(e) => updateSelected({ rhythm: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">POV & Diction Rules</label>
                <textarea
                  className="studio-textarea"
                  rows={2}
                  value={selected.povAndDiction}
                  onChange={(e) => updateSelected({ povAndDiction: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">Banned Clichés / AI Tells (comma-separated)</label>
                <input
                  className="studio-input"
                  value={selected.bannedPatterns.join(', ')}
                  onChange={(e) =>
                    updateSelected({
                      bannedPatterns: e.target.value
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                />
              </div>

              <div className="field-group">
                <label className="field-label">Reference Sample Excerpt</label>
                <textarea
                  className="studio-textarea"
                  rows={3}
                  placeholder="Paste 2–4 sentences that sound unmistakably like this voice…"
                  value={selected.sampleExcerpt}
                  onChange={(e) => updateSelected({ sampleExcerpt: e.target.value })}
                />
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button className="secondary-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            id="btn-save-voices"
            className="primary-btn"
            onClick={() => {
              onSaveVoices(drafts, selected?.id);
              onClose();
            }}
          >
            Save Voice Profiles
          </button>
        </div>
      </div>
    </div>
  );
}
