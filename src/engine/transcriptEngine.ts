import type { ScoredCue, TimeRange, TranscriptCue } from '../types/editor';
import { createId, formatSrtTime } from '../utils/time';

/**
 * Rule-based Transcript Scoring Engine — ZERO LLM / ZERO AI.
 * Implements:
 *  - SRT / VTT / plain timestamped transcript parser
 *  - TF-IDF information density scoring across transcript cues
 *  - Static lexical Hook & Action trigger dictionaries (French & English)
 *  - Punctuation & interrogative/exclamatory emphasis detection
 *  - WPM (Words Per Minute) pacing & dramatic micro-pause detection
 */

const STOPWORDS = new Set([
  // French
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'l', 'au', 'aux',
  'et', 'ou', 'mais', 'donc', 'or', 'ni', 'car', 'que', 'qui', 'quoi', 'dont',
  'ce', 'cet', 'cette', 'ces', 'se', 'sa', 'son', 'ses', 'mon', 'ma', 'mes',
  'ton', 'ta', 'tes', 'notre', 'nos', 'votre', 'vos', 'leur', 'leurs',
  'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'y', 'en',
  'est', 'sont', 'suis', 'es', 'être', 'avoir', 'ai', 'as', 'a', 'ont', 'été',
  'fait', 'faire', 'plus', 'moins', 'très', 'trop', 'tout', 'tous', 'toute',
  'dans', 'sur', 'sous', 'pour', 'par', 'avec', 'sans', 'chez', 'vers',
  'pas', 'ne', 'si', 'bien', 'comme', 'quand', 'comment', 'là', 'ici', 'c',
  'j', 'n', 'm', 't', 's', 'qu', 'ça', 'cela', 'euh', 'ben', 'bah', 'voilà',
  // English
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this',
  'that', 'you', 'we', 'they', 'i', 'me', 'my', 'your', 'just', 'like', 'so',
]);

const HOOK_PATTERNS: Array<{ label: string; regex: RegExp; weight: number }> = [
  { label: 'Impératif d\'accroche', regex: /\b(arrêtez|arrête|attendez|attends|écoutez|regardez|regarde|stop|wait|listen|look)\b/i, weight: 0.45 },
  { label: 'Curiosité / secret', regex: /\b(secret|vérité|vrai|personne ne|pourquoi|voici comment|astuce|hack|truth|nobody tells|here is how)\b/i, weight: 0.45 },
  { label: 'Erreur / alerte', regex: /\b(erreur|piège|jamais|attention|problème|danger|faux|mistake|never|wrong)\b/i, weight: 0.4 },
  { label: 'Moment d\'action', regex: /\b(boom|go|maintenant|impact|incroyable|dingue|énorme|record|victoire|gagné|explosion|insane|crazy|watch this)\b/i, weight: 0.48 },
  { label: 'Chiffre / liste', regex: /\b\d+\s*(secondes|minutes|heures|étapes|choses|astuces|erreurs|fois|%|x|seconds|steps|tips|things)?\b/i, weight: 0.25 },
  { label: 'Révélation / pivot', regex: /\b(en fait|finalement|résultat|la clé|le moment|et là|soudain|suddenly|finally|result)\b/i, weight: 0.35 },
];

function parseTimestamp(str: string): number {
  const cleaned = str.trim().replace(',', '.');
  const parts = cleaned.split(':').map(Number);
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return Number.isFinite(parts[0]) ? parts[0] : 0;
}

export function parseTranscriptText(
  rawText: string,
  totalDuration: number,
  speechSegments?: TimeRange[]
): TranscriptCue[] {
  const text = rawText.replace(/\r\n/g, '\n').trim();
  if (!text) return [];

  // Format 1: SRT / VTT cue blocks
  const cueBlockRegex =
    /(?:^|\n)(?:\d+\n)?(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})[^\n]*\n([\s\S]*?)(?=\n\n|\n(?:\d+\n)?\d{1,2}:\d{2}|$)/g;
  const srtCues: TranscriptCue[] = [];
  let match: RegExpExecArray | null;
  while ((match = cueBlockRegex.exec(text)) !== null) {
    const start = parseTimestamp(match[1]);
    const end = parseTimestamp(match[2]);
    const body = match[3]
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (body && end > start) {
      srtCues.push({
        id: createId('cue'),
        start: Math.min(totalDuration, start),
        end: Math.min(totalDuration, end),
        text: body,
      });
    }
  }
  if (srtCues.length > 0) return srtCues;

  // Format 2: Simple [00:12] or 00:12 lines
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const inlineRegex = /^\[?(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\]?\s*[-–—]?\s*(.+)$/;
  const inlineMatches = lines
    .map((line) => line.match(inlineRegex))
    .filter((m): m is RegExpMatchArray => m !== null);

  if (inlineMatches.length >= 2) {
    return inlineMatches.map((m, idx) => {
      const start = parseTimestamp(m[1]);
      const nextStart =
        idx < inlineMatches.length - 1
          ? parseTimestamp(inlineMatches[idx + 1][1])
          : totalDuration;
      return {
        id: createId('cue'),
        start: Math.min(totalDuration, start),
        end: Math.max(start + 0.8, Math.min(totalDuration, nextStart)),
        text: m[2].trim(),
      };
    });
  }

  // Format 3: Plain prose -> deterministically split by sentences and align onto
  // DSP-detected speech segments (or evenly across the video duration)
  const sentences = text
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length === 0) return [];

  if (speechSegments && speechSegments.length > 0) {
    const totalSpeech = speechSegments.reduce((s, r) => s + (r.end - r.start), 0);
    const totalChars = sentences.reduce((s, l) => s + l.length, 0);
    let speechCursor = 0;
    const mapSpeechTime = (tSpeech: number): number => {
      let acc = 0;
      for (const seg of speechSegments) {
        const len = seg.end - seg.start;
        if (tSpeech <= acc + len) {
          return seg.start + (tSpeech - acc);
        }
        acc += len;
      }
      return speechSegments[speechSegments.length - 1].end;
    };

    return sentences.map((sentence) => {
      const span = (sentence.length / Math.max(1, totalChars)) * totalSpeech;
      const start = mapSpeechTime(speechCursor);
      speechCursor += span;
      const end = Math.max(start + 0.5, mapSpeechTime(speechCursor));
      return {
        id: createId('cue'),
        start,
        end,
        text: sentence,
      };
    });
  }

  const slot = totalDuration / sentences.length;
  return sentences.map((s, idx) => ({
    id: createId('cue'),
    start: idx * slot,
    end: (idx + 1) * slot,
    text: s,
  }));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3 && !STOPWORDS.has(tok));
}

export function scoreTranscriptCues(cues: TranscriptCue[]): ScoredCue[] {
  if (cues.length === 0) return [];

  const tokenizedDocs = cues.map((c) => tokenize(c.text));
  const docCount = cues.length;

  // Document frequency (DF) for TF-IDF
  const df = new Map<string, number>();
  for (const tokens of tokenizedDocs) {
    const unique = new Set(tokens);
    for (const tok of unique) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }

  // Raw TF-IDF density per cue
  const rawTfidf: number[] = [];
  const topKeywordsList: string[][] = [];

  for (const tokens of tokenizedDocs) {
    if (tokens.length === 0) {
      rawTfidf.push(0);
      topKeywordsList.push([]);
      continue;
    }
    const tf = new Map<string, number>();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    const weighted: Array<[string, number]> = [];
    let sumScore = 0;
    for (const [tok, count] of tf.entries()) {
      const idf = Math.log((docCount + 1) / ((df.get(tok) ?? 1) + 1)) + 1;
      const w = (count / tokens.length) * idf;
      weighted.push([tok, w]);
      sumScore += w;
    }
    weighted.sort((a, b) => b[1] - a[1]);
    rawTfidf.push(sumScore);
    topKeywordsList.push(weighted.slice(0, 3).map((x) => x[0]));
  }

  const maxTfidf = Math.max(0.01, ...rawTfidf);

  return cues.map((cue, idx) => {
    const dur = Math.max(0.3, cue.end - cue.start);
    const words = cue.text.split(/\s+/).filter(Boolean);
    const wpm = Math.round((words.length / dur) * 60);
    const hasQuestion = cue.text.includes('?');
    const hasExclamation = cue.text.includes('!');
    const nextCue = cues[idx + 1];
    const pauseAfter = nextCue ? Math.max(0, nextCue.start - cue.end) : 0;

    let hookScore = 0;
    const matchedHooks: string[] = [];
    for (const p of HOOK_PATTERNS) {
      if (p.regex.test(cue.text)) {
        hookScore += p.weight;
        matchedHooks.push(p.label);
      }
    }
    if (hasQuestion) {
      hookScore += 0.28;
      matchedHooks.push('Question');
    }
    if (hasExclamation) {
      hookScore += 0.24;
      matchedHooks.push('Exclamation');
    }
    if (pauseAfter >= 0.55) {
      hookScore += 0.16;
      matchedHooks.push('Pause dramatique');
    }

    return {
      ...cue,
      tfidfScore: Math.min(1, rawTfidf[idx] / maxTfidf),
      hookScore: Math.min(1, hookScore),
      pacingWpm: wpm,
      hasQuestion,
      hasExclamation,
      matchedHooks,
      topKeywords: topKeywordsList[idx],
      pauseAfter: Math.round(pauseAfter * 100) / 100,
    };
  });
}

export function exportCuesToSrt(cues: TranscriptCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}\n`
    )
    .join('\n');
}
