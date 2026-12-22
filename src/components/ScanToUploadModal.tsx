import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Smartphone, X } from 'lucide-react';

interface ScanToUploadModalProps {
  open: boolean;
  onClose: () => void;
}

export function ScanToUploadModal({ open, onClose }: ScanToUploadModalProps) {
  const [qrUrl, setQrUrl] = useState<string>('');
  const [code] = useState(() =>
    Math.random().toString(36).slice(2, 6).toUpperCase()
  );

  useEffect(() => {
    if (!open) return;
    const targetUrl = `${window.location.origin}${window.location.pathname}?pair=${code}`;
    QRCode.toDataURL(targetUrl, {
      width: 200,
      margin: 1,
      color: { dark: '#111317', light: '#eef0f4' },
    })
      .then(setQrUrl)
      .catch(() => setQrUrl(''));
  }, [open, code]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[400px] rounded-md bg-[#141820] border border-[#2c3342] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 flex items-center justify-between border-b border-[#232833]">
          <h2 className="font-display text-[16px] font-bold text-[#eef0f4]">
            Scan to Upload
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 flex flex-col items-center text-center space-y-4">
          <div className="p-3 rounded-md bg-[#eef0f4]">
            {qrUrl ? (
              <img src={qrUrl} alt="QR code de transfert mobile" className="w-[180px] h-[180px] block" />
            ) : (
              <div className="w-[180px] h-[180px] flex items-center justify-center text-[#111317]">
                <Smartphone className="w-8 h-8" />
              </div>
            )}
          </div>
          <div className="space-y-1">
            <div className="font-mono text-[14px] font-semibold text-[#e5a030]">
              Session : {code}
            </div>
            <p className="text-[12.5px] text-[#9aa4b6] leading-relaxed">
              Scannez ce QR code avec votre téléphone pour ouvrir l’application et importer vos vidéos locales directement. Aucun fichier n’est envoyé vers un serveur IA.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
