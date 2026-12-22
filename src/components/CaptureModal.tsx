import { useEffect, useRef, useState } from 'react';
import { Camera, Mic, Monitor, Square, X } from 'lucide-react';

interface CaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCaptureComplete: (files: Array<{ file: File; trackHint: 'video' | 'video2' | 'audio' | 'audio2' }>) => void;
}

export function CaptureModal({
  open,
  onClose,
  onCaptureComplete,
}: CaptureModalProps) {
  const [useScreen, setUseScreen] = useState(true);
  const [useWebcam, setUseWebcam] = useState(false);
  const [useMic, setUseMic] = useState(true);
  const [separateTracks, setSeparateTracks] = useState(true);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recordersRef = useRef<MediaRecorder[]>([]);
  const streamsRef = useRef<MediaStream[]>([]);
  const timerRef = useRef<number | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);

  const stopAllStreams = () => {
    streamsRef.current.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    streamsRef.current = [];
    recordersRef.current = [];
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopAllStreams();
      setRecording(false);
      setElapsed(0);
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const startCapture = async () => {
    setError(null);
    try {
      const results: Array<{ file: File; trackHint: 'video' | 'video2' | 'audio' | 'audio2' }> = [];
      const activeRecorders: Array<Promise<void>> = [];
      const nowStamp = new Date().toISOString().slice(11, 19).replace(/:/g, '-');

      const attachRecorder = (
        stream: MediaStream,
        filename: string,
        mime: string,
        trackHint: 'video' | 'video2' | 'audio' | 'audio2'
      ) => {
        streamsRef.current.push(stream);
        const preferred = MediaRecorder.isTypeSupported(mime)
          ? mime
          : stream.getVideoTracks().length > 0
            ? 'video/webm'
            : 'audio/webm';
        const rec = new MediaRecorder(stream, { mimeType: preferred });
        const chunks: BlobPart[] = [];
        rec.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        const done = new Promise<void>((resolve) => {
          rec.onstop = () => {
            const blob = new Blob(chunks, { type: preferred });
            if (blob.size > 0) {
              results.push({
                file: new File([blob], filename, { type: preferred }),
                trackHint,
              });
            }
            resolve();
          };
        });
        rec.start(250);
        recordersRef.current.push(rec);
        activeRecorders.push(done);
      };

      if (useScreen) {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
        if (previewVideoRef.current) {
          previewVideoRef.current.srcObject = screenStream;
          await previewVideoRef.current.play().catch(() => undefined);
        }
        attachRecorder(
          screenStream,
          `Capture_ecran_${nowStamp}.webm`,
          'video/webm;codecs=vp9,opus',
          'video'
        );
      }

      if (useWebcam) {
        const camStream = await navigator.mediaDevices.getUserMedia({
          video: { width: 1280, height: 720 },
          audio: false,
        });
        if (!useScreen && previewVideoRef.current) {
          previewVideoRef.current.srcObject = camStream;
          await previewVideoRef.current.play().catch(() => undefined);
        }
        attachRecorder(
          camStream,
          `Webcam_${nowStamp}.webm`,
          'video/webm;codecs=vp9',
          separateTracks && useScreen ? 'video2' : 'video'
        );
      }

      if (useMic) {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: false },
          video: false,
        });
        attachRecorder(
          micStream,
          `Micro_${nowStamp}.webm`,
          'audio/webm;codecs=opus',
          'audio2'
        );
      }

      if (recordersRef.current.length === 0) {
        setError('Activez au moins une source (écran, webcam ou micro).');
        return;
      }

      setRecording(true);
      setElapsed(0);
      timerRef.current = window.setInterval(() => {
        setElapsed((s) => s + 1);
      }, 1000);

      // Handle completion once stopCapture stops all recorders
      Promise.all(activeRecorders).then(() => {
        stopAllStreams();
        setRecording(false);
        if (results.length > 0) {
          onCaptureComplete(results);
          onClose();
        }
      });
    } catch (err) {
      stopAllStreams();
      setError(
        err instanceof Error
          ? `Capture refusée ou indisponible : ${err.message}`
          : 'Impossible de démarrer la capture.'
      );
    }
  };

  const stopCapture = () => {
    recordersRef.current.forEach((r) => {
      if (r.state !== 'inactive') r.stop();
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={() => !recording && onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] rounded-md bg-[#141820] border border-[#2c3342] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 flex items-center justify-between border-b border-[#232833]">
          <h2 className="font-display text-[16px] font-bold text-[#eef0f4]">
            Capture multi-sources
          </h2>
          <button
            type="button"
            disabled={recording}
            onClick={onClose}
            aria-label="Fermer"
            className="text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="aspect-video rounded-md bg-[#0b0d11] border border-[#252b37] overflow-hidden flex items-center justify-center">
            <video
              ref={previewVideoRef}
              muted
              playsInline
              className="w-full h-full object-contain"
            />
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            {[
              { key: 'screen', label: 'Écran / jeu', icon: Monitor, active: useScreen, toggle: () => setUseScreen((v) => !v) },
              { key: 'cam', label: 'Webcam', icon: Camera, active: useWebcam, toggle: () => setUseWebcam((v) => !v) },
              { key: 'mic', label: 'Microphone', icon: Mic, active: useMic, toggle: () => setUseMic((v) => !v) },
            ].map((src) => {
              const Icon = src.icon;
              return (
                <button
                  key={src.key}
                  type="button"
                  disabled={recording}
                  onClick={src.toggle}
                  className={`py-2.5 px-2 rounded-md border flex flex-col items-center gap-1.5 text-[12px] cursor-pointer disabled:opacity-50 ${
                    src.active
                      ? 'bg-[#e5a030]/14 border-[#e5a030] text-[#f2be63]'
                      : 'bg-[#191d26] border-[#2c3342] text-[#8e98aa]'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {src.label}
                </button>
              );
            })}
          </div>

          <label className="flex items-center justify-between text-[12px] text-[#cfd5e0] cursor-pointer">
            <span>Enregistrer sur des pistes séparées (V1, V2, A2)</span>
            <input
              type="checkbox"
              disabled={recording}
              checked={separateTracks}
              onChange={(e) => setSeparateTracks(e.target.checked)}
              className="accent-[#e5a030]"
            />
          </label>

          <p className="text-[11px] text-[#7f899d] leading-snug">
            L’option « Écran / jeu » inclut le son système lorsque vous cochez « Partager l’audio » dans la fenêtre du navigateur.
          </p>

          {error && <p className="text-[12px] text-[#e06c6c]">{error}</p>}

          <div className="flex items-center justify-between pt-2 border-t border-[#232833]">
            <span className="font-mono text-[13px] text-[#e4e7ee]">
              {recording ? `Enregistrement · ${String(Math.floor(elapsed / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}` : 'Prêt'}
            </span>
            {recording ? (
              <button
                type="button"
                onClick={stopCapture}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#d15454] hover:bg-[#e06464] text-white text-[13px] font-semibold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Arrêter &amp; importer
              </button>
            ) : (
              <button
                type="button"
                onClick={startCapture}
                className="px-4 py-2 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[13px] font-semibold cursor-pointer"
              >
                Démarrer la capture
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
