// napisen - Dosya eki (büyük dosya aktarımı: ilerleme, duraklatma, kaldığı yerden devam)
import React, { useRef, useState } from 'react';
import { File as FileIcon, Download, Pause, Play, X, Save, Trash2, WifiOff } from 'lucide-react';
import { formatBytes } from '../services/transfer';

const btn =
  'flex items-center gap-1 rounded-lg bg-black/25 px-2.5 py-1.5 text-[11px] font-semibold text-[#e9edef] hover:bg-black/40 transition cursor-pointer disabled:opacity-50';

// transfer: çalışan aktarımın anlık durumu { fraction, waiting } (yoksa aktarım çalışmıyor)
export default function FileAttachment({ message, transfer, actions, onError }) {
  const file = message.file || {};
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const active = Boolean(transfer);
  const outgoing = message.isOutgoing;

  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      if (err?.code === 'need-file') inputRef.current?.click();
      else onError?.(err?.message || 'İşlem yapılamadı.');
    } finally {
      setBusy(false);
    }
  };

  const stored = file.chunks ? (file.done || 0) / file.chunks : 0;
  const fraction = Math.min(1, active ? (transfer.fraction ?? stored) : stored);
  const percent = Math.floor(fraction * 100);

  const uploading = outgoing && message.status === 'sending';
  const uploadStalled = outgoing && !active && (message.status === 'sending' || message.status === 'failed');
  const state = outgoing ? null : file.state || 'idle';
  const showBar = active || uploadStalled || state === 'paused' || (state === 'error' && fraction > 0);

  let line = formatBytes(file.size);
  if (active && transfer.waiting) line = 'Bağlantı bekleniyor; kaldığı yerden devam edecek';
  else if (active) line = `${outgoing ? 'Yükleniyor' : 'İndiriliyor'} · ${formatBytes(file.size * fraction)} / ${formatBytes(file.size)}`;
  else if (uploadStalled) line = `Yarıda kaldı (%${percent}) · ${formatBytes(file.size)}`;
  else if (state === 'paused') line = `Duraklatıldı (%${percent}) · ${formatBytes(file.size)}`;
  else if (state === 'error') line = file.error || 'İndirilemedi.';
  else if (state === 'done') line = `İndirildi · ${formatBytes(file.size)}`;

  return (
    <div className="min-w-[230px] max-w-full py-1 pr-5">
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = '';
          if (picked) run(() => actions.resumeUpload(message, picked));
        }}
      />
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-black/25 text-[#00a884]">
          {active && transfer.waiting ? <WifiOff className="h-5 w-5 text-amber-300" /> : <FileIcon className="h-5 w-5" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={file.name}>
            {file.name}
          </p>
          <p className={`text-[11px] ${state === 'error' ? 'text-red-200' : 'text-[#8696a0]'}`}>{line}</p>
        </div>
      </div>

      {showBar && (
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/20">
          <div
            className={`h-full transition-all duration-300 ${active && transfer.waiting ? 'bg-amber-300' : 'bg-[#00a884]'}`}
            style={{ width: `${fraction * 100}%` }}
          />
        </div>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        {/* Giden dosya */}
        {uploadStalled && (
          <button className={btn} disabled={busy} onClick={() => run(() => actions.resumeUpload(message))}>
            <Play className="h-3.5 w-3.5" /> Devam et
          </button>
        )}
        {(uploading || uploadStalled) && (
          <button
            className={btn}
            disabled={busy}
            onClick={() => window.confirm('Gönderim iptal edilsin mi?') && run(() => actions.cancelUpload(message))}
          >
            <X className="h-3.5 w-3.5" /> İptal
          </button>
        )}

        {/* Gelen dosya */}
        {!outgoing && active && (
          <button className={btn} onClick={() => actions.pauseDownload(message)}>
            <Pause className="h-3.5 w-3.5" /> Duraklat
          </button>
        )}
        {!outgoing && !active && state === 'idle' && (
          <button className={btn} disabled={busy} onClick={() => actions.downloadFile(message)}>
            <Download className="h-3.5 w-3.5" /> İndir
          </button>
        )}
        {!outgoing && !active && (state === 'paused' || state === 'error' || state === 'downloading') && (
          <button className={btn} disabled={busy} onClick={() => actions.downloadFile(message)}>
            <Play className="h-3.5 w-3.5" /> {state === 'error' ? 'Tekrar dene' : 'Devam et'}
          </button>
        )}
        {!outgoing && !active && state === 'done' && (
          <>
            <button className={btn} disabled={busy} onClick={() => run(() => actions.saveFile(message))}>
              <Save className="h-3.5 w-3.5" /> Kaydet
            </button>
            <button
              className={btn}
              disabled={busy}
              title="Uygulamadaki kopyayı siler; kaydettiğiniz dosyaya dokunmaz"
              onClick={() =>
                window.confirm(
                  'Uygulamadaki kopya silinsin mi? Kaydettiğiniz dosya etkilenmez; ancak dosya sunucudan silinmişse yeniden indirilemez.'
                ) && run(() => actions.removeLocalFile(message))
              }
            >
              <Trash2 className="h-3.5 w-3.5" /> Cihazdan sil
            </button>
          </>
        )}
      </div>
    </div>
  );
}
