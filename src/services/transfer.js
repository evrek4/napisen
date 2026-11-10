// napisen - Büyük dosya aktarımı (uçtan uca şifreli, kaldığı yerden devam eder)
//
// Yükleme: dosya diskten parça parça okunur, şifrelenir ve Cloud Storage'a yazılır. Tamamlanan parça
// sayısı kaydedilir; bağlantı koparsa aynı parçadan devam edilir.
// İndirme: parçalar sırayla indirilir, çözülür ve IndexedDB'ye (diske) yazılır. Kaç parçanın indiği
// depodaki kayıt sayısından bilinir; sayfa kapansa bile kalınan parçadan devam edilir.
// Dosyanın tamamı hiçbir zaman belleğe alınmaz.

import { importFileKey, encryptFileChunk, decryptFileChunk, FILE_CHUNK_OVERHEAD } from './crypto';
import { uploadFileChunk, downloadFileChunk } from './firebase';
import { putFileChunk, countFileChunks, getFileChunkBlobs } from './db';

const fatal = (message, code = 'transfer-fatal') => Object.assign(new Error(message), { code, fatal: true });

// Yeniden denemenin anlamsız olduğu hatalar
function classify(err) {
  if (err?.fatal) return err;
  switch (err?.code) {
    case 'storage/unauthorized':
    case 'storage/unauthenticated':
      return fatal('Sunucu erişimi reddetti (kişi sizi engellemiş veya hesap askıda olabilir).', err.code);
    case 'storage/object-not-found':
      return fatal('Dosya artık sunucuda yok (süresi dolmuş veya gönderen silmiş olabilir).', err.code);
    case 'storage/quota-exceeded':
      return fatal('Sunucu depolama kotası doldu.', err.code);
    case 'storage/bucket-not-found':
    case 'storage/project-not-found':
      return fatal('Dosya depolama bu projede etkin değil.', err.code);
    default:
      return null;
  }
}

const aborted = () => Object.assign(new Error('Aktarım durduruldu.'), { code: 'transfer-aborted' });

// Bekleme: çevrimdışıysak bağlantı gelince hemen, değilse süre dolunca devam eder
function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    const done = (fn, arg) => {
      clearTimeout(timer);
      globalThis.removeEventListener?.('online', onOnline);
      signal?.removeEventListener('abort', onAbort);
      fn(arg);
    };
    const onOnline = () => done(resolve);
    const onAbort = () => done(reject, aborted());
    const timer = setTimeout(() => done(resolve), ms);
    globalThis.addEventListener?.('online', onOnline);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Geçici hatalarda (bağlantı kopması vb.) süresiz olarak, artan aralıklarla yeniden dener
async function withRetry(fn, signal, onWaiting) {
  let delay = 1000;
  for (;;) {
    if (signal?.aborted) throw aborted();
    try {
      const result = await fn();
      onWaiting?.(false);
      return result;
    } catch (err) {
      if (signal?.aborted) throw aborted();
      const f = classify(err);
      if (f) throw f;
      onWaiting?.(true);
      await waitForRetry(delay, signal);
      delay = Math.min(delay * 2, 30000);
    }
  }
}

const plainChunkLength = (meta, index) =>
  index < meta.chunks - 1 ? meta.chunkSize : meta.size - meta.chunkSize * (meta.chunks - 1);

// file: File/Blob. startAt: daha önce tamamlanan parça sayısı.
// onProgress(tamamlanan parça, kesirli), onChunkDone(tamamlanan parça sayısı), onWaiting(bool)
export async function runUpload({ file, meta, from, to, startAt = 0, signal, onProgress, onChunkDone, onWaiting }) {
  if (file.size !== meta.size) throw fatal('Dosya değişmiş. Aktarımı iptal edip yeniden gönderin.');
  const key = await importFileKey(meta.key);
  for (let i = startAt; i < meta.chunks; i++) {
    if (signal?.aborted) throw aborted();
    let plain;
    try {
      plain = await file.slice(i * meta.chunkSize, (i + 1) * meta.chunkSize).arrayBuffer();
    } catch {
      throw fatal('Dosya okunamadı (taşınmış, silinmiş veya değişmiş olabilir).');
    }
    if (plain.byteLength !== plainChunkLength(meta, i)) throw fatal('Dosya değişmiş. Aktarımı iptal edip yeniden gönderin.');
    const sealed = await encryptFileChunk(key, meta.id, i, meta.chunks, plain);
    await withRetry(
      () => uploadFileChunk(meta.id, i, sealed, from, to, signal, (f) => onProgress?.((i + f) / meta.chunks)),
      signal,
      onWaiting
    );
    await onChunkDone?.(i + 1);
    onProgress?.((i + 1) / meta.chunks);
  }
}

// msgId: yerel depodaki parçaların anahtarı. Döndürür: tamamlanan parça sayısı.
export async function runDownload({ msgId, meta, signal, onProgress, onWaiting }) {
  const key = await importFileKey(meta.key);
  let i = Math.min(await countFileChunks(msgId), meta.chunks);
  onProgress?.(i / meta.chunks);
  for (; i < meta.chunks; i++) {
    if (signal?.aborted) throw aborted();
    const expected = plainChunkLength(meta, i);
    const sealed = await withRetry(
      () => downloadFileChunk(meta.id, i, expected + FILE_CHUNK_OVERHEAD + 1024),
      signal,
      onWaiting
    );
    let plain;
    try {
      plain = await decryptFileChunk(key, meta.id, i, meta.chunks, sealed);
    } catch {
      throw fatal('Dosya parçası doğrulanamadı (bozulmuş veya değiştirilmiş).');
    }
    if (plain.length !== expected) throw fatal('Dosya parçası beklenen boyutta değil.');
    if (signal?.aborted) throw aborted();
    try {
      await putFileChunk(msgId, i, new Blob([plain]));
    } catch (err) {
      if (err?.name === 'QuotaExceededError') throw fatal('Cihazda yeterli boş alan yok.');
      throw err;
    }
    onProgress?.((i + 1) / meta.chunks);
  }
  return i;
}

// İndirilen parçalardan tek bir Blob oluşturur. Parçalar diskte kaldığı için bellek kullanmaz.
// Tür bilerek "application/octet-stream": içerik tarayıcıda asla belge olarak açılmaz, yalnızca kaydedilir.
export async function assembleFile(msgId, meta) {
  const parts = await getFileChunkBlobs(msgId);
  const blob = new Blob(parts, { type: 'application/octet-stream' });
  if (parts.length !== meta.chunks || blob.size !== meta.size) {
    throw fatal('Dosya bu cihazda eksik. Yeniden indirin.');
  }
  return blob;
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}
