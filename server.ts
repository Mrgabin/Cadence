import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

// Audio transcription (gemini-3.5-transcribe) requires v1beta (SDK 3.0+ defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ALLOWED_AUDIO_MIME = new Set([
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/m4a',
]);

async function callTranscribeWithRetry(
  audioBase64: string,
  mimeType: string,
  durationSec: number,
  languageHint?: string
): Promise<string> {
  const langClause = languageHint
    ? `La langue principale attendue est : ${languageHint}.`
    : 'Détecte automatiquement la langue parlée.';
  const durLabel = Number.isFinite(durationSec) && durationSec > 0
    ? `Cet extrait audio dure exactement ${durationSec.toFixed(2)} secondes.`
    : '';

  const prompt = [
    'Transcris fidèlement toutes les paroles audibles dans cet audio, sans rien inventer ni commenter.',
    langClause,
    durLabel,
    'Formate la réponse uniquement en sous-titres SRT valides (numéro, ligne HH:MM:SS,mmm --> HH:MM:SS,mmm, puis texte court de 2 à 6 mots maximum par bloc).',
    'Aligne chaque horodatage précisément sur le moment réel où chaque mot est prononcé.',
    'Si aucune parole intelligible n’est présente, réponds exactement : [SILENCE]',
  ]
    .filter(Boolean)
    .join(' ');

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const interaction = await audioAi.interactions.create({
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: audioBase64,
            mime_type: mimeType,
          },
          {
            type: 'text',
            text: prompt,
          },
        ],
        store: false,
      });
      return interaction.output_text?.trim() ?? '';
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = /429|503|500|timeout|network/i.test(msg);
      if (!retryable || attempt === 1) throw err;
      await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '35mb' }));

  app.post('/api/transcribe', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error:
            "Le service de transcription n'est pas encore configuré (clé API absente dans Settings > Secrets).",
        });
        return;
      }

      const { audioBase64, mimeType, durationSec, languageHint } = req.body ?? {};
      if (typeof audioBase64 !== 'string' || audioBase64.length < 100) {
        res.status(400).json({ error: 'Données audio manquantes ou invalides.' });
        return;
      }

      const normalizedMime =
        typeof mimeType === 'string' && ALLOWED_AUDIO_MIME.has(mimeType.toLowerCase())
          ? mimeType.toLowerCase()
          : 'audio/wav';

      const durationNum =
        typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
          ? Math.min(3600, durationSec)
          : 0;

      const langStr =
        typeof languageHint === 'string' && languageHint.trim().length > 0
          ? languageHint.trim().slice(0, 32)
          : undefined;

      const rawText = await callTranscribeWithRetry(
        audioBase64,
        normalizedMime,
        durationNum,
        langStr
      );

      if (!rawText || rawText === '[SILENCE]') {
        res.json({ transcript: '', empty: true });
        return;
      }

      // Strip accidental markdown code fences if the model wrapped SRT output
      const cleaned = rawText
        .replace(/^```(?:srt|vtt|text)?\s*\n?/i, '')
        .replace(/\n?```\s*$/i, '')
        .trim();

      res.json({ transcript: cleaned, empty: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[/api/transcribe] Error:', msg);

      if (/403|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
        res.status(403).json({
          error:
            'Clé API invalide ou refusée. Vérifiez la clé configurée dans Settings > Secrets.',
        });
        return;
      }
      if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        res.status(429).json({
          error:
            'Quota de transcription temporairement atteint. Patientez quelques instants ou vérifiez votre forfait dans Settings > Secrets.',
        });
        return;
      }
      res.status(500).json({
        error: `Échec de la détection des paroles : ${msg}`,
      });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Cadence server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
