// napisen - Medya hazırlama (görsel sıkıştırma, boyut sınırları)

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024; // şifreleme öncesi en fazla 20 MB
export const MAX_AUDIO_SECONDS = 5 * 60;
const MAX_IMAGE_DIMENSION = 1920;

// Tarayıcının belge olarak ÇALIŞTIRMAYACAĞI görsel türleri. SVG ve HTML bilerek yoktur:
// blob: adresi yeni sekmede açılırsa uygulamanın kökeninde betik çalıştırabilirler.
const SAFE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const SAFE_AUDIO_RE = /^audio\/[a-z0-9.+-]+(;\s*codecs=[a-z0-9.,"' -]+)?$/i;

// Karşı taraftan gelen (ya da eskiden kaydedilmiş) medyanın türü gönderenin beyanıdır; güvenilmez.
// İzinli listede değilse tür "application/octet-stream" yapılır: <img>/<audio> yine de gösterebilir,
// ama tarayıcı içeriği hiçbir zaman HTML/SVG belgesi olarak yorumlamaz.
export function safeMediaType(kind, mimeType) {
  const t = String(mimeType || '').trim().toLowerCase();
  if (kind === 'image' && SAFE_IMAGE_TYPES.includes(t)) return t;
  if (kind === 'audio' && SAFE_AUDIO_RE.test(t)) return t;
  return 'application/octet-stream';
}

export function safeMediaBlob(kind, data, mimeType) {
  const type = safeMediaType(kind, mimeType ?? data?.type);
  if (data instanceof Blob && data.type === type) return data;
  return new Blob([data], { type });
}

function loadViaImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(Object.assign(img, { width: img.naturalWidth, height: img.naturalHeight }));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode'));
    };
    img.src = url;
  });
}

// Büyük fotoğrafları gönderimden önce küçültür (EXIF/konum bilgisi de böylece temizlenir)
export async function prepareImage(file) {
  if (file.type === 'image/gif') {
    if (file.size > MAX_MEDIA_BYTES) throw new Error('Dosya çok büyük (en fazla 20 MB).');
    return file;
  }

  // SVG betik içerebilir: asla olduğu gibi gönderilmez, her zaman JPEG'e çevrilir
  let bitmap;
  try {
    bitmap =
      file.type === 'image/svg+xml'
        ? await loadViaImageElement(file)
        : await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Bu görsel biçimi açılamadı.');
  }
  if (!bitmap.width || !bitmap.height) throw new Error('Bu görsel biçimi açılamadı.');

  const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('Görsel işlenemedi.');
  if (blob.size > MAX_MEDIA_BYTES) throw new Error('Görsel çok büyük.');
  return blob;
}
