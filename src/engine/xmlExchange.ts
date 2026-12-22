import type { MediaAsset, TimelineClip } from '../types/editor';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_VIDEO_EFFECTS,
} from '../types/editor';
import { clipDuration, createId } from '../utils/time';

/**
 * Final Cut Pro 7 XML (xmeml v4) Serializer & Parser
 * Compatible with Premiere Pro, DaVinci Resolve, and FCP7 timeline interchange.
 */

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportTimelineToFcpXml(
  clips: TimelineClip[],
  assets: Map<string, MediaAsset>,
  fps = 30
): string {
  const totalSec = clips.reduce(
    (m, c) =>
      Math.max(m, c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)),
    0
  );
  const totalFrames = Math.max(1, Math.round(totalSec * fps));

  const renderTrackClips = (trackClips: TimelineClip[], kind: 'video' | 'audio') =>
    trackClips
      .sort((a, b) => a.startTime - b.startTime)
      .map((clip, idx) => {
        const asset = assets.get(clip.assetId);
        const startFrame = Math.round(clip.startTime * fps);
        const durFrames = Math.max(
          1,
          Math.round(clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed) * fps)
        );
        const inFrame = Math.round(clip.sourceStart * fps);
        const outFrame = Math.round(clip.sourceEnd * fps);
        const fileDurFrames = Math.max(outFrame, Math.round((asset?.duration ?? clip.sourceEnd) * fps));
        const safeName = escapeXml(clip.name);
        return `          <clipitem id="${kind}-clip-${idx + 1}">
            <name>${safeName}</name>
            <duration>${fileDurFrames}</duration>
            <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>
            <start>${startFrame}</start>
            <end>${startFrame + durFrames}</end>
            <in>${inFrame}</in>
            <out>${outFrame}</out>
            <file id="file-${escapeXml(clip.assetId)}">
              <name>${escapeXml(asset?.name ?? clip.name)}</name>
              <pathurl>file://localhost/${encodeURIComponent(asset?.name ?? clip.name)}</pathurl>
              <duration>${fileDurFrames}</duration>
              <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>
            </file>
          </clipitem>`;
      })
      .join('\n');

  const v1 = clips.filter((c) => c.track === 'video');
  const v2 = clips.filter((c) => c.track === 'video2');
  const a1 = clips.filter((c) => c.track === 'audio');
  const a2 = clips.filter((c) => c.track === 'audio2');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="cadence-seq-1">
    <name>Cadence Montage</name>
    <duration>${totalFrames}</duration>
    <rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>
    <media>
      <video>
        <format><samplecharacteristics><width>1280</width><height>720</height></samplecharacteristics></format>
        <track>
${renderTrackClips(v1, 'video')}
        </track>
        <track>
${renderTrackClips(v2, 'video')}
        </track>
      </video>
      <audio>
        <track>
${renderTrackClips(a1, 'audio')}
        </track>
        <track>
${renderTrackClips(a2, 'audio')}
        </track>
      </audio>
    </media>
  </sequence>
</xmeml>`;
}

export function importClipsFromFcpXml(
  xmlText: string,
  assets: MediaAsset[]
): { clips: TimelineClip[]; warnings: string[] } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseError = doc.querySelector('parsererror');
  if (parseError) {
    return { clips: [], warnings: ['Fichier XML invalide.'] };
  }

  const seqRate = Number(doc.querySelector('sequence > rate > timebase')?.textContent) || 30;
  const imported: TimelineClip[] = [];
  const warnings: string[] = [];

  const videoTracks = Array.from(doc.querySelectorAll('media > video > track'));
  const audioTracks = Array.from(doc.querySelectorAll('media > audio > track'));

  const processTrack = (
    trackEl: Element,
    trackName: 'video' | 'video2' | 'audio' | 'audio2'
  ) => {
    const items = Array.from(trackEl.querySelectorAll('clipitem'));
    items.forEach((item) => {
      const name = item.querySelector('name')?.textContent?.trim() || 'Clip XML';
      const fps = Number(item.querySelector('rate > timebase')?.textContent) || seqRate;
      const start = Number(item.querySelector('start')?.textContent ?? 0) / fps;
      const inSec = Number(item.querySelector('in')?.textContent ?? 0) / fps;
      const outSec = Number(item.querySelector('out')?.textContent ?? 0) / fps;

      // Match by filename against loaded assets, otherwise fallback to first usable asset
      const matchedAsset =
        assets.find((a) => a.name.toLowerCase() === name.toLowerCase()) ??
        assets[0];

      if (!matchedAsset) {
        warnings.push(`Média manquant pour « ${name} ».`);
        return;
      }

      const clampedEnd = Math.min(
        matchedAsset.duration,
        outSec > inSec ? outSec : inSec + 3
      );

      imported.push({
        id: createId('clip_xml'),
        assetId: matchedAsset.id,
        name,
        track: trackName,
        startTime: Math.max(0, start),
        sourceStart: Math.max(0, Math.min(inSec, matchedAsset.duration - 0.1)),
        sourceEnd: Math.max(0.2, clampedEnd),
        speed: 1,
        reversed: false,
        effects: {
          ...DEFAULT_VIDEO_EFFECTS,
          mask: { ...DEFAULT_VIDEO_EFFECTS.mask },
          vr360: { ...DEFAULT_VIDEO_EFFECTS.vr360 },
          grade: { ...DEFAULT_VIDEO_EFFECTS.grade },
        },
        audio: { ...DEFAULT_AUDIO_SETTINGS },
        transitionIn: { type: 'none', duration: 0 },
        keyframes: [],
        tag: 'Import XML',
      });
    });
  };

  videoTracks.slice(0, 2).forEach((tr, i) => processTrack(tr, i === 0 ? 'video' : 'video2'));
  audioTracks.slice(0, 2).forEach((tr, i) => processTrack(tr, i === 0 ? 'audio' : 'audio2'));

  return { clips: imported, warnings };
}
