import type { CadenceStats, DocKind, StyleIssue } from '../types';
import { parseFountain } from './fountain';
import { parseAvScript } from './avScript';

const FILLER_PHRASES: { pattern: RegExp; message: string; suggestion: string }[] = [
  { pattern: /\b(very|really|actually|basically|literally|totally|simply|just)\b/gi, message: 'Filler / intensifier', suggestion: 'Cut or replace with a sharper verb or noun' },
  { pattern: /\b(kind of|sort of|a bit of|in order to|due to the fact that)\b/gi, message: 'Wordy hedge', suggestion: 'Tighten to direct phrasing' },
  { pattern: /\b(it is important to note that|it's worth noting that|needless to say|that being said)\b/gi, message: 'Throat-clearing phrase', suggestion: 'Start directly with the claim' },
];

const CLICHE_PHRASES: { pattern: RegExp; message: string; suggestion: string }[] = [
  { pattern: /\b(at the end of the day|think outside the box|game[- ]changer|move the needle|double[- ]edged sword|low[- ]hanging fruit)\b/gi, message: 'Overused cliché', suggestion: 'Use a concrete image from your own voice' },
  { pattern: /\b(delve into|rich tapestry|in today's fast-paced world|testament to|unlock the power of|ever-evolving landscape)\b/gi, message: 'AI-ish cliché phrase', suggestion: 'Rewrite in plain, specific language' },
];

const PASSIVE_RE = /\b(is|are|was|were|be|been|being)\s+([a-z]{3,}(?:ed|en|wn|lt|nt))\b/gi;

// Lightweight lexicons for iA-style Syntax Highlighting
const CONJUNCTIONS = new Set([
  'and', 'but', 'or', 'nor', 'for', 'yet', 'so', 'although', 'because', 'since',
  'unless', 'while', 'whereas', 'however', 'therefore', 'though', 'until', 'if',
]);

const COMMON_VERBS = new Set([
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'say', 'says', 'said', 'go', 'goes', 'went', 'make', 'makes', 'made', 'know', 'knows', 'knew',
  'think', 'thinks', 'thought', 'take', 'takes', 'took', 'see', 'sees', 'saw', 'come', 'comes', 'came',
  'want', 'wants', 'look', 'looks', 'looked', 'use', 'uses', 'used', 'find', 'finds', 'found',
  'give', 'gives', 'gave', 'tell', 'tells', 'told', 'work', 'works', 'worked', 'call', 'calls', 'called',
  'try', 'tries', 'tried', 'ask', 'asks', 'asked', 'need', 'needs', 'feel', 'feels', 'felt',
  'write', 'writes', 'wrote', 'written', 'read', 'reads', 'keep', 'keeps', 'kept', 'hold', 'holds', 'held',
  'turn', 'turns', 'turned', 'watch', 'watches', 'watched', 'step', 'steps', 'stepped', 'drop', 'drops', 'dropped',
  'stop', 'stops', 'stopped', 'cross', 'crosses', 'crossed', 'lean', 'leans', 'leaned', 'fold', 'folds', 'folded',
  'slip', 'slips', 'slipped', 'sweep', 'sweeps', 'swept', 'climb', 'climbs', 'climbed', 'tap', 'taps', 'tapped',
  'chug', 'chugs', 'feed', 'feeds', 'glance', 'glances', 'tear', 'tears', 'wipe', 'log', 'unplug', 'cut', 'edit',
  'draft', 'build', 'speak', 'speaks', 'spoke', 'hear', 'hears', 'heard', 'show', 'shows', 'leave', 'leaves', 'left',
]);

const COMMON_ADJECTIVES = new Set([
  'good', 'bad', 'new', 'old', 'great', 'high', 'small', 'large', 'big', 'quiet', 'clean', 'sharp',
  'dark', 'pale', 'cold', 'heavy', 'soggy', 'battered', 'wet', 'silver', 'soaked', 'crisp', 'deliberate',
  'impossible', 'plain', 'raw', 'shiny', 'bloated', 'soft', 'flat', 'jagged', 'specific', 'polite',
  'earnest', 'local', 'real', 'simple', 'hard', 'hardest', 'calm', 'minimal', 'true', 'clear', 'short',
  'long', 'dry', 'wry', 'cautious', 'loyal', 'deadpan', 'bright', 'silent', 'slow', 'quick', 'fast',
  'tight', 'empty', 'full', 'deep', 'warm', 'thin', 'wide', 'narrow', 'single', 'entire', 'whole',
]);

const NON_ADVERB_LY = new Set([
  'only', 'early', 'family', 'reply', 'supply', 'apply', 'fly', 'rely', 'ally', 'ugly', 'friendly', 'lonely', 'daily', 'weekly', 'monthly', 'holy', 'silly', 'belly', 'jelly',
]);

export type WordClass = 'plain' | 'verb' | 'adj' | 'adv' | 'conj';

export function classifyWord(rawWord: string): WordClass {
  const w = rawWord.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!w || w.length < 2) return 'plain';
  if (CONJUNCTIONS.has(w)) return 'conj';
  if (w.endsWith('ly') && w.length > 4 && !NON_ADVERB_LY.has(w)) return 'adv';
  if (COMMON_ADJECTIVES.has(w) || /(ous|ful|less|able|ible|ish|ive)$/.test(w)) return 'adj';
  if (COMMON_VERBS.has(w) || (w.length > 4 && /(ing|ize|ise)$/.test(w))) return 'verb';
  return 'plain';
}

function offsetToLine(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

export function analyzeStyle(content: string, kind: DocKind): StyleIssue[] {
  const issues: StyleIssue[] = [];
  let seq = 0;

  // Mask AV cue lines and Fountain title metadata so we don't nag technical tags
  const lines = content.split('\n');
  const skipLines = new Set<number>();
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (kind === 'av' && /^\[[A-Z\-\s]+:?.*\]$/i.test(trimmed)) {
      skipLines.add(idx + 1);
    }
    if (kind === 'fountain' && /^(INT\.|EXT\.|EST\.|Title:|Author:|Credit:|Draft date:|Contact:)/i.test(trimmed)) {
      skipLines.add(idx + 1);
    }
  });

  // 1. Filler phrases
  for (const rule of FILLER_PHRASES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(content)) !== null) {
      const line = offsetToLine(content, m.index);
      if (skipLines.has(line)) continue;
      issues.push({
        id: `iss-${++seq}`,
        category: 'filler',
        match: m[0],
        message: rule.message,
        suggestion: rule.suggestion,
        line,
        startOffset: m.index,
        endOffset: m.index + m[0].length,
      });
    }
  }

  // 2. Clichés & AI-tells
  for (const rule of CLICHE_PHRASES) {
    rule.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.pattern.exec(content)) !== null) {
      const line = offsetToLine(content, m.index);
      if (skipLines.has(line)) continue;
      issues.push({
        id: `iss-${++seq}`,
        category: 'cliche',
        match: m[0],
        message: rule.message,
        suggestion: rule.suggestion,
        line,
        startOffset: m.index,
        endOffset: m.index + m[0].length,
      });
    }
  }

  // 3. Passive voice
  PASSIVE_RE.lastIndex = 0;
  let pm: RegExpExecArray | null;
  while ((pm = PASSIVE_RE.exec(content)) !== null) {
    const line = offsetToLine(content, pm.index);
    if (skipLines.has(line)) continue;
    issues.push({
      id: `iss-${++seq}`,
      category: 'passive',
      match: pm[0],
      message: 'Possible passive voice',
      suggestion: 'Consider putting the actor first with an active verb',
      line,
      startOffset: pm.index,
      endOffset: pm.index + pm[0].length,
    });
  }

  // 4. Long sentences (> 34 words)
  const sentenceRe = /[^.!?\n]+[.!?]+/g;
  let sm: RegExpExecArray | null;
  while ((sm = sentenceRe.exec(content)) !== null) {
    const line = offsetToLine(content, sm.index);
    if (skipLines.has(line)) continue;
    const words = sm[0].trim().split(/\s+/).filter(Boolean);
    if (words.length > 34) {
      issues.push({
        id: `iss-${++seq}`,
        category: 'long-sentence',
        match: `${words.slice(0, 6).join(' ')}… (${words.length} words)`,
        message: `Long sentence (${words.length} words)`,
        suggestion: 'Split into two beats for stronger cadence',
        line,
        startOffset: sm.index,
        endOffset: sm.index + sm[0].length,
      });
    }
  }

  issues.sort((a, b) => a.startOffset - b.startOffset);
  return issues;
}

export function computeCadenceStats(content: string, kind: DocKind, speakingWpm = 145): CadenceStats {
  const cleanText = content.replace(/^#+\s+/gm, '').trim();
  const words = cleanText ? cleanText.split(/\s+/).filter(Boolean).length : 0;
  const characters = content.length;
  const paragraphs = content
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean).length;

  const sentenceMatches = cleanText.match(/[^.!?]+[.!?]+/g) || (cleanText ? [cleanText] : []);
  const sentenceLengths = sentenceMatches
    .map((s) => s.trim().split(/\s+/).filter(Boolean).length)
    .filter((n) => n > 0);

  const sentences = sentenceLengths.length;
  const avgSentenceLength =
    sentences > 0 ? Math.round((sentenceLengths.reduce((a, b) => a + b, 0) / sentences) * 10) / 10 : 0;

  // Rhythm variance heuristic
  let sentenceLengthVariance: CadenceStats['sentenceLengthVariance'] = 'balanced';
  if (sentences >= 3) {
    const variance =
      sentenceLengths.reduce((acc, n) => acc + Math.pow(n - avgSentenceLength, 2), 0) / sentences;
    const std = Math.sqrt(variance);
    if (avgSentenceLength < 11) sentenceLengthVariance = 'punchy';
    else if (std < 3.5) sentenceLengthVariance = 'monotone';
    else if (std > 8) sentenceLengthVariance = 'flowing';
    else sentenceLengthVariance = 'balanced';
  }

  let spokenWords = words;
  let spokenDurationSec = Math.round((words / Math.max(80, speakingWpm)) * 60);
  let scriptPages = 0;
  let sceneCount = 0;

  if (kind === 'av') {
    const av = parseAvScript(content, speakingWpm);
    spokenWords = av.totalSpokenWords;
    spokenDurationSec = av.totalDurationSec;
    sceneCount = av.beats.filter((b) => b.level === 2).length;
  } else if (kind === 'fountain') {
    const ft = parseFountain(content);
    scriptPages = ft.estimatedPages;
    sceneCount = ft.scenes.filter((s) => s.kind === 'scene').length;
    spokenDurationSec = Math.round(ft.estimatedPages * 60);
  }

  return {
    words,
    spokenWords,
    characters,
    sentences,
    paragraphs,
    avgSentenceLength,
    readingMinutes: Math.max(1, Math.round(words / 225)),
    spokenDurationSec,
    scriptPages,
    sceneCount,
    sentenceLengthVariance,
  };
}
