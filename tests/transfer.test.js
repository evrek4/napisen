// Büyük dosya aktarımı: parça şifreleme ve kopmalarda kaldığı yerden devam
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Sahte sunucu (Cloud Storage) ve sahte cihaz deposu (IndexedDB)
const server = new Map();
const local = new Map();
const net = { failUploads: 0, failDownloads: 0, uploads: [], downloads: [], onUpload: null };

vi.mock('../src/services/firebase.js', () => ({
  uploadFileChunk: async (fileId, index, bytes, from, to, signal, onProgress) => {
    net.onUpload?.(index);
    if (signal?.aborted) throw Object.assign(new Error('canceled'), { code: 'storage/canceled' });
    if (net.failUploads > 0) {
      net.failUploads--;
      throw Object.assign(new Error('network'), { code: 'storage/retry-limit-exceeded' });
    }
    net.uploads.push(index);
    onProgress?.(1);
    server.set(`${fileId}/${index}`, bytes.slice());
  },
  downloadFileChunk: async (fileId, index) => {
    if (net.failDownloads > 0) {
      net.failDownloads--;
      throw Object.assign(new Error('network'), { code: 'storage/retry-limit-exceeded' });
    }
    const v = server.get(`${fileId}/${index}`);
    if (!v) throw Object.assign(new Error('missing'), { code: 'storage/object-not-found' });
    net.downloads.push(index);
    return v.slice();
  },
}));

vi.mock('../src/services/db.js', () => ({
  putFileChunk: async (msgId, index, blob) => void local.set(`${msgId}|${index}`, blob),
  countFileChunks: async (msgId) => [...local.keys()].filter((k) => k.startsWith(`${msgId}|`)).length,
  getFileChunkBlobs: async (msgId) =>
    [...local.entries()]
      .filter(([k]) => k.startsWith(`${msgId}|`))
      .sort((a, b) => Number(a[0].split('|')[1]) - Number(b[0].split('|')[1]))
      .map(([, v]) => v),
}));

const { runUpload, runDownload, assembleFile } = await import('../src/services/transfer.js');
const {
  newFileId,
  generateFileKey,
  importFileKey,
  encryptFileChunk,
  decryptFileChunk,
  parseFileMeta,
} = await import('../src/services/crypto.js');

const CHUNK = 64 * 1024;
function makeFile(size) {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 31 + (i >> 8)) & 0xff;
  const meta = {
    id: newFileId(),
    key: generateFileKey(),
    chunkSize: CHUNK,
    chunks: Math.max(1, Math.ceil(size / CHUNK)),
    size,
    name: 'veri.bin',
  };
  return { data, file: new Blob([data]), meta };
}
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

beforeEach(() => {
  server.clear();
  local.clear();
  Object.assign(net, { failUploads: 0, failDownloads: 0, uploads: [], downloads: [], onUpload: null });
});

describe('dosya parçası şifreleme', () => {
  it('parça yalnızca kendi dosyası, sırası ve toplam sayısıyla çözülür', async () => {
    const key = await importFileKey(generateFileKey());
    const id = newFileId();
    const sealed = await encryptFileChunk(key, id, 3, 10, new Uint8Array([1, 2, 3]));
    expect(await decryptFileChunk(key, id, 3, 10, sealed)).toEqual(new Uint8Array([1, 2, 3]));
    await expect(decryptFileChunk(key, id, 4, 10, sealed)).rejects.toThrow(); // yer değiştirme
    await expect(decryptFileChunk(key, id, 3, 4, sealed)).rejects.toThrow(); // kırpma
    await expect(decryptFileChunk(key, newFileId(), 3, 10, sealed)).rejects.toThrow(); // başka dosya
    const other = await importFileKey(generateFileKey());
    await expect(decryptFileChunk(other, id, 3, 10, sealed)).rejects.toThrow();
    sealed[20] ^= 1;
    await expect(decryptFileChunk(key, id, 3, 10, sealed)).rejects.toThrow(); // bozulma
  });

  it('karşıdan gelen dosya bilgisini doğrular ve adı temizler', () => {
    const ok = { id: newFileId(), key: generateFileKey(), chunkSize: CHUNK, chunks: 2, size: CHUNK + 1, name: 'a.pdf' };
    expect(parseFileMeta(ok)).toMatchObject({ name: 'a.pdf', chunks: 2 });
    expect(parseFileMeta({ ...ok, name: '../../etc/pass\u0000wd<x>' }).name).toBe('__.._etc_pass_wd_x_');
    expect(parseFileMeta({ ...ok, name: '' }).name).toBe('dosya');
    expect(parseFileMeta({ ...ok, chunks: 3 })).toBeNull();
    expect(parseFileMeta({ ...ok, id: '../x' })).toBeNull();
    expect(parseFileMeta({ ...ok, size: -1 })).toBeNull();
    expect(parseFileMeta({ ...ok, chunkSize: 1 })).toBeNull();
    expect(parseFileMeta({ ...ok, key: 'kisa' })).toBeNull();
    expect(parseFileMeta(null)).toBeNull();
  });
});

describe('sürdürülebilir aktarım', () => {
  it('uçtan uca: yükle, indir, aynı içerik (sunucuda düz veri yok)', async () => {
    const { data, file, meta } = makeFile(CHUNK * 3 + 777);
    await runUpload({ file, meta, from: 'a@x.com', to: 'b@x.com' });
    expect(server.size).toBe(4);
    for (const v of server.values()) expect(v.length).toBeLessThanOrEqual(CHUNK + 28);
    await runDownload({ msgId: 'm1', meta });
    expect(await bytesOf(await assembleFile('m1', meta))).toEqual(data);
  });

  it('boş dosya ve tam parça sınırındaki dosya', async () => {
    for (const size of [0, CHUNK, CHUNK * 2]) {
      const { data, file, meta } = makeFile(size);
      await runUpload({ file, meta, from: 'a', to: 'b' });
      await runDownload({ msgId: `m${size}`, meta });
      expect(await bytesOf(await assembleFile(`m${size}`, meta))).toEqual(data);
    }
  });

  it('yükleme koparsa başa sarmaz: kalınan parçadan devam eder', async () => {
    const { data, file, meta } = makeFile(CHUNK * 10);
    const ctrl = new AbortController();
    let done = 0;
    net.onUpload = (i) => i === 9 && ctrl.abort(); // 10 parçanın 9'u bitti, sonuncuda koptu
    await expect(
      runUpload({ file, meta, from: 'a', to: 'b', signal: ctrl.signal, onChunkDone: (n) => void (done = n) })
    ).rejects.toMatchObject({ code: 'transfer-aborted' });
    expect(done).toBe(9);

    net.onUpload = null;
    net.uploads = [];
    await runUpload({ file, meta, from: 'a', to: 'b', startAt: done });
    expect(net.uploads).toEqual([9]); // yalnızca eksik parça yüklendi

    await runDownload({ msgId: 'm', meta });
    expect(await bytesOf(await assembleFile('m', meta))).toEqual(data);
  });

  it('indirme koparsa kalınan parçadan devam eder', async () => {
    const { data, file, meta } = makeFile(CHUNK * 10 + 5);
    await runUpload({ file, meta, from: 'a', to: 'b' });
    const ctrl = new AbortController();
    await expect(
      runDownload({ msgId: 'm', meta, signal: ctrl.signal, onProgress: (f) => f >= 0.8 && ctrl.abort() })
    ).rejects.toMatchObject({ code: 'transfer-aborted' });
    const had = net.downloads.length;
    expect(had).toBeGreaterThanOrEqual(8);
    expect(had).toBeLessThan(11);

    net.downloads = [];
    await runDownload({ msgId: 'm', meta });
    expect(net.downloads).toEqual(Array.from({ length: 11 - had }, (_, i) => had + i));
    expect(await bytesOf(await assembleFile('m', meta))).toEqual(data);
  });

  it('geçici ağ hatalarında kendiliğinden yeniden dener', async () => {
    const { data, file, meta } = makeFile(CHUNK * 2);
    const waits = [];
    net.failUploads = 1;
    await runUpload({ file, meta, from: 'a', to: 'b', onWaiting: (w) => waits.push(w) });
    expect(waits).toContain(true);
    expect(waits.at(-1)).toBe(false);
    expect(net.uploads).toEqual([0, 1]);

    net.failDownloads = 1;
    await runDownload({ msgId: 'm', meta });
    expect(await bytesOf(await assembleFile('m', meta))).toEqual(data);
  });

  it('kalıcı hatalarda durur: değişen dosya, bozulan parça, silinmiş dosya', async () => {
    const { file, meta } = makeFile(CHUNK * 2);
    await expect(runUpload({ file: new Blob([new Uint8Array(5)]), meta, from: 'a', to: 'b' })).rejects.toMatchObject({
      fatal: true,
    });

    await runUpload({ file, meta, from: 'a', to: 'b' });
    // Sunucu iki parçanın yerini değiştirirse
    const [k0, k1] = [`${meta.id}/0`, `${meta.id}/1`];
    const [v0, v1] = [server.get(k0), server.get(k1)];
    server.set(k0, v1);
    server.set(k1, v0);
    await expect(runDownload({ msgId: 'swap', meta })).rejects.toMatchObject({ fatal: true });

    server.set(k0, v0);
    server.delete(k1);
    await expect(runDownload({ msgId: 'gone', meta })).rejects.toMatchObject({ code: 'storage/object-not-found' });
    await expect(assembleFile('gone', meta)).rejects.toMatchObject({ fatal: true });
  });
});
