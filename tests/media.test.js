import { describe, it, expect } from 'vitest';
import { safeMediaType, safeMediaBlob } from '../src/services/media.js';

describe('güvenli medya türü', () => {
  it('raster görsel türlerini korur', () => {
    for (const t of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
      expect(safeMediaType('image', t)).toBe(t);
    }
    expect(safeMediaType('image', ' IMAGE/PNG ')).toBe('image/png');
  });

  it('betik çalıştırabilen türleri etkisizleştirir', () => {
    for (const t of ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/xml', '', null, undefined, {}]) {
      expect(safeMediaType('image', t)).toBe('application/octet-stream');
      expect(safeMediaType('audio', t)).toBe('application/octet-stream');
    }
    expect(safeMediaType('image', 'image/png, text/html')).toBe('application/octet-stream');
    expect(safeMediaType('audio', 'audio/webm\ntext/html')).toBe('application/octet-stream');
  });

  it('ses türlerini (codec parametresiyle) korur, türler arası karışmaz', () => {
    expect(safeMediaType('audio', 'audio/webm;codecs=opus')).toBe('audio/webm;codecs=opus');
    expect(safeMediaType('audio', 'audio/mp4')).toBe('audio/mp4');
    expect(safeMediaType('audio', 'image/png')).toBe('application/octet-stream');
    expect(safeMediaType('image', 'audio/webm')).toBe('application/octet-stream');
    expect(safeMediaType('text', 'image/png')).toBe('application/octet-stream');
  });

  it('blob türünü zorlar; eski kayıtlı SVG blob da etkisizleşir', async () => {
    const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'], { type: 'image/svg+xml' });
    const fixed = safeMediaBlob('image', svg);
    expect(fixed.type).toBe('application/octet-stream');
    expect(fixed.size).toBe(svg.size);

    expect(safeMediaBlob('image', new Uint8Array([1, 2, 3]), 'text/html').type).toBe('application/octet-stream');
    const png = new Blob([new Uint8Array([1])], { type: 'image/png' });
    expect(safeMediaBlob('image', png)).toBe(png);
  });
});
