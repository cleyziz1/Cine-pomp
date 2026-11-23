/**
 * Mocks locais para rotas ainda não implementadas pelo Codex (registradas em docs/FRONTEND_REQUESTS.md).
 * O front-end sempre tenta a API real primeiro e faz fallback transparente para o mock em 404/501.
 */

const mockUploads = new Map();

export async function apiInitMultipartUpload(payload) {
  try {
    const res = await fetch('/api/uploads/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) return { ...(await res.json()), mocked: false };
    if (res.status !== 404 && res.status !== 405 && res.status !== 501) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erro HTTP ${res.status} ao iniciar upload.`);
    }
  } catch (err) {
    if (err.message && err.message.startsWith('Erro HTTP')) throw err;
  }

  const uploadId = `mock_up_${Date.now().toString(36)}`;
  mockUploads.set(uploadId, {
    uploadId,
    fileName: payload.fileName,
    totalParts: payload.totalParts,
    parts: new Map()
  });
  return {
    ok: true,
    mocked: true,
    uploadId,
    chunkSize: payload.chunkSize,
    expiresAt: new Date(Date.now() + 3600_000).toISOString()
  };
}

export async function apiUploadPart(uploadId, partNumber, blob, signal) {
  if (!String(uploadId).startsWith('mock_up_')) {
    const res = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/part/${partNumber}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Chunk-Index': String(partNumber)
      },
      body: blob,
      signal
    });
    if (!res.ok) throw new Error(`Falha ao enviar parte ${partNumber} (HTTP ${res.status}).`);
    return { ...(await res.json()), mocked: false };
  }

  await new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, 180 + Math.random() * 140);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new DOMException('Upload pausado pelo usuário', 'AbortError'));
      });
    }
  });
  const etag = `etag_${partNumber}_${blob.size}`;
  const rec = mockUploads.get(uploadId);
  if (rec) rec.parts.set(partNumber, etag);
  return { ok: true, mocked: true, uploadId, partNumber, etag, receivedBytes: blob.size };
}

export async function apiCompleteMultipartUpload(uploadId, parts) {
  if (!String(uploadId).startsWith('mock_up_')) {
    const res = await fetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts })
    });
    if (!res.ok) throw new Error(`Falha ao finalizar upload (HTTP ${res.status}).`);
    return { ...(await res.json()), mocked: false };
  }

  const rec = mockUploads.get(uploadId);
  return {
    ok: true,
    mocked: true,
    movieId: `local_${uploadId}`,
    catalogEntry: {
      id: `local_${uploadId}`,
      title: rec ? rec.fileName.replace(/\.[^.]+$/, '') : 'Novo Filme',
      partsCount: parts.length
    }
  };
}

export function buildFallbackAudioTracks(movie) {
  if (Array.isArray(movie?.audioTracks) && movie.audioTracks.length > 0) {
    return movie.audioTracks;
  }
  const title = String(movie?.title || movie?.name || '');
  const hasDubHint = /\b(dub|dublado|dual|pt-br)\b/i.test(title);
  if (hasDubHint) {
    return [
      { index: 0, language: 'pt-BR', label: 'Português (Brasil)', codec: 'AAC', compatible: true, isDefault: true },
      { index: 1, language: 'en', label: 'Inglês (Original)', codec: 'AAC', compatible: true, isDefault: false }
    ];
  }
  return [
    { index: 0, language: 'en', label: 'Inglês (Original)', codec: 'AAC', compatible: true, isDefault: true }
  ];
}
