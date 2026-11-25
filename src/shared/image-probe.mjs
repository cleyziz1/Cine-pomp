const text = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));

export function probeImage(bytes) {
  if (bytes.length < 24) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = (type, width, height) => width > 0 && height > 0 && width <= 12000 && height <= 12000
    ? { type, width, height } : null;
  if (data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a &&
      data.getUint32(8) === 13 && text(bytes, 12, 16) === 'IHDR') {
    return result('image/png', data.getUint32(16), data.getUint32(20));
  }
  if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 12) === 'WEBP') {
    const kind = text(bytes, 12, 16);
    if (kind === 'VP8X' && bytes.length >= 30 && !(bytes[20] & 2)) {
      const size = position => 1 + (data.getUint16(position, true) | (bytes[position + 2] << 16));
      return result('image/webp', size(24), size(27));
    }
    if (kind === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const dimensions = data.getUint32(21, true);
      return result('image/webp', 1 + (dimensions & 0x3fff), 1 + ((dimensions >>> 14) & 0x3fff));
    }
    if (kind === 'VP8 ' && bytes.length >= 30 && text(bytes, 23, 26) === '\x9d\x01\x2a') {
      return result('image/webp', data.getUint16(26, true) & 0x3fff, data.getUint16(28, true) & 0x3fff);
    }
  }
  if (data.getUint16(0) !== 0xffd8) return null;
  for (let position = 2; position + 4 <= bytes.length;) {
    if (bytes[position++] !== 0xff) return null;
    while (bytes[position] === 0xff) position++;
    const marker = bytes[position++];
    if (marker === 0xda || marker === 0xd9 || position + 2 > bytes.length) return null;
    const length = data.getUint16(position);
    if (length < 2 || position + length > bytes.length) return null;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return length >= 8 ? result('image/jpeg', data.getUint16(position + 5), data.getUint16(position + 3)) : null;
    }
    position += length;
  }
  return null;
}

export async function readImageBytes(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('size_limit');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('size_limit');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
