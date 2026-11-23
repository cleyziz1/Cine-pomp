import { AwsClient } from 'aws4fetch';
import { XMLParser } from 'fast-xml-parser';

const xml = new XMLParser({ parseTagValue: false, isArray: tag => tag === 'Part' });

export class StorageError extends Error {
  constructor(status) {
    super('R2 operation failed');
    this.status = status;
  }
}

export function createMediaStorage(env) {
  if (!/^[0-9a-f]{32}$/i.test(env.MEDIA_R2_ACCOUNT_ID || '') ||
      !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(env.MEDIA_R2_BUCKET || '') ||
      !env.MEDIA_R2_ACCESS_KEY_ID || !env.MEDIA_R2_SECRET_ACCESS_KEY) return null;
  const client = new AwsClient({
    accessKeyId: env.MEDIA_R2_ACCESS_KEY_ID, secretAccessKey: env.MEDIA_R2_SECRET_ACCESS_KEY,
    region: 'auto', service: 's3', retries: 1
  });
  const base = 'https://' + env.MEDIA_R2_ACCOUNT_ID + '.r2.cloudflarestorage.com/' + env.MEDIA_R2_BUCKET + '/';
  const urlFor = (key, query) => {
    const url = new URL(base + key);
    for (const [name, value] of Object.entries(query || {})) url.searchParams.set(name, value);
    return url;
  };
  async function request(key, query, init, expected = []) {
    const response = await client.fetch(urlFor(key, query), { redirect: 'error', ...init });
    if (!response.ok && !expected.includes(response.status)) {
      await response.body?.cancel();
      throw new StorageError(response.status);
    }
    return response;
  }
  async function readXml(response) {
    const value = await response.text();
    if (value.includes('<!DOCTYPE')) throw new StorageError(502);
    const parsed = xml.parse(value);
    if (parsed.Error) throw new StorageError(502);
    return parsed;
  }
  return {
    async readJson(key) {
      const r = await request(key, null, {}, [404]);
      if (r.status === 404) { await r.body?.cancel(); return null; }
      return r.json();
    },
    async writeJson(key, value, createOnly = false) {
      const headers = { 'content-type': 'application/json' };
      if (createOnly) headers['if-none-match'] = '*';
      const r = await request(key, null, {
        method: 'PUT', headers, body: JSON.stringify(value)
      }, createOnly ? [412] : []);
      await r.body?.cancel();
      return r.ok;
    },
    async start(key, id) {
      const r = await request(key, { uploads: '' }, { method: 'POST', headers: { 'content-type': 'video/mp4', 'x-amz-meta-media-upload': id } });
      const a = await readXml(r);
      if (!a.InitiateMultipartUploadResult?.UploadId) throw new StorageError(502);
      return a.InitiateMultipartUploadResult.UploadId;
    },
    async partUrl(key, uploadId, number, expiresIn) {
      const url = urlFor(key, { uploadId, partNumber: number, 'X-Amz-Expires': expiresIn });
      return (await client.sign(url, { method: 'PUT', aws: { signQuery: true } })).url;
    },
    async parts(key, uploadId) {
      const result = [];
      let marker = '';
      do {
        const q = { uploadId };
        if (marker) q['part-number-marker'] = marker;
        const r = await request(key, q, {});
        const a = (await readXml(r)).ListPartsResult;
        if (!a) throw new StorageError(502);
        for (const part of a.Part || []) result.push({ number: Number(part.PartNumber), size: Number(part.Size), etag: part.ETag });
        const next = a.IsTruncated === 'true' ? a.NextPartNumberMarker : '';
        if (a.IsTruncated === 'true' && (!next || next === marker || result.length >= 10000)) throw new StorageError(502);
        marker = next;
      } while (marker);
      return result;
    },
    async complete(key, uploadId, parts) {
      const entries = parts.map(part => '<Part><PartNumber>' + part.number + '</PartNumber><ETag>' + part.etag + '</ETag></Part>').join('');
      const r = await request(key, { uploadId }, { method: 'POST',
        headers: { 'content-type': 'application/xml', 'if-none-match': '*' },
        body: '<CompleteMultipartUpload>' + entries + '</CompleteMultipartUpload>' });
      const etag = (await readXml(r)).CompleteMultipartUploadResult?.ETag;
      if (!etag) throw new StorageError(502);
      return etag;
    },
    async head(key) {
      const r = await request(key, null, { method: 'HEAD' }, [404]);
      if (r.status === 404) return null;
      return { size: Number(r.headers.get('content-length')), etag: r.headers.get('etag'), uploadId: r.headers.get('x-amz-meta-media-upload') };
    },
    get(key, range) {
      return request(key, null, { headers: range ? { Range: range } : {} }, [416]);
    }
  };
}
