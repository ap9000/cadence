import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Sparkles, Trash2, X } from 'lucide-react';
import type { AIProviderSettings, VoiceProfile, WorkspaceDocument } from '../types';
import { extractVoiceFromSample, isAIProviderReady } from '../services/aiClient';

export interface VoiceProfilesModalProps {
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
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const selected = drafts.find((v) => v.id === selectedId) || drafts[0];

  const isDirty = useMemo(() => {
    try {
      return JSON.stringify(drafts) !== JSON.stringify(voices);
    } catch {
      return true;
    }
  }, [drafts, voices]);

  const requestClose = useCallback(() => {
    if (!isDirty) {
      onClose();
      return;
    }
    setConfirmDiscard(true);
  }, [isDirty, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmDiscard) {
          setConfirmDiscard(false);
        } else {
          requestClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDiscard, requestClose]);

  const updateSelected = (patch: Partial<VoiceProfile>) => {
    if (!selected) return;
    setConfirmDiscard(false);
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
    setConfirmDiscard(false);
    setDrafts((prev) => [...prev, created]);
    setSelectedId(id);
  };

  const handleExtractFromDoc = async () => {
    setExtracting(true);
    setStatusNote(null);
    setConfirmDiscard(false);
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
    setConfirmDiscard(false);
    const next = drafts.filter((v) => v.id !== id);
    setDrafts(next);
    if (selectedId === id) setSelectedId(next[0]?.id || '');
  };

  const handleSaveAndClose = () => {
    onSaveVoices(drafts, selected?.id);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={requestClose}>
      <div
        className="modal-panel"
        style={{ maxWidth: 780 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Voice Profiles Studio"
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h2 className="modal-title">Voice Profiles Studio</h2>
            {isDirty && (
              <span className="diff-badge" style={{ fontSize: 10.5 }}>
                Unsaved
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              id="btn-extract-voice-from-doc"
              type="button"
              className="secondary-btn"
              disabled={extracting}
              onClick={() => void handleExtractFromDoc()}
            >
              <Sparkles size={13} />
              <span>
                {extracting
                  ? 'Analyzing…'
                  : `Extract from “${activeDoc.name.replace(/\.[^.]+$/, '')}”`}
              </span>
            </button>
            <button
              type="button"
              className="icon-btn icon-only"
              onClick={requestClose}
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {confirmDiscard && (
          <div
            className="ai-notice"
            style={{
              borderRadius: 0,
              borderLeft: 'none',
              borderRight: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              flexWrap: 'wrap',
              padding: '9px 20px',
            }}
          >
            <span style={{ fontSize: 12.5 }}>
              You have unsaved voice profile changes. Save before closing?
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="secondary-btn"
                style={{ height: 28, fontSize: 12 }}
                onClick={() => setConfirmDiscard(false)}
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="secondary-btn"
                style={{ height: 28, fontSize: 12 }}
                onClick={onClose}
              >
                Discard Changes
              </button>
              <button
                type="button"
                className="primary-btn"
                style={{ height: 28, fontSize: 12 }}
                onClick={handleSaveAndClose}
              >
                Save &amp; Close
              </button>
            </div>
          </div>
        )}

        <div className="modal-body modal-split-grid" style={{ gap: 18, alignItems: 'start' }}>
          {/* Voice list column */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {drafts.map((v) => (
              <div
                key={v.id}
                className={`doc-row root-level ${v.id === selected?.id ? 'is-selected' : ''}`}
                onClick={() => setSelectedId(v.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedId(v.id);
                  }
                }}
                role="button"
                tabIndex={0}
                aria-pressed={v.id === selected?.id}
              >
                <span className="doc-row-name">{v.name}</span>
                {drafts.length > 1 && (
                  <button
                    type="button"
                    className="mini-action"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(v.id);
                    }}
                    title="Delete voice"
                    aria-label={`Delete ${v.name}`}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              className="secondary-btn"
              onClick={handleAddBlank}
              style={{ marginTop: 6 }}
            >
              <Plus size={13} />
              <span>New Voice</span>
            </button>
          </div>

          {/* Voice editor column */}
          {selected && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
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
                <label className="field-label">Tone &amp; Attitude</label>
                <input
                  className="studio-input"
                  value={selected.tone}
                  onChange={(e) => updateSelected({ tone: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">Sentence Rhythm &amp; Pacing</label>
                <textarea
                  className="studio-textarea"
                  rows={2}
                  value={selected.rhythm}
                  onChange={(e) => updateSelected({ rhythm: e.target.value })}
                />
              </div>

              <div className="field-group">
                <label className="field-label">POV &amp; Diction Rules</label>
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
          <button type="button" className="secondary-btn" onClick={requestClose}>
            Cancel
          </button>
          <button
            id="btn-save-voices"
            type="button"
            className="primary-btn"
            onClick={handleSaveAndClose}
          >
            Save Voice Profiles
          </button>
        </div>
      </div>
    </div>
  );
}
