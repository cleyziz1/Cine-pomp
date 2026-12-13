// CINE POMPEIA — leitor das prévias da barra de tempo (pacote "CPTP" gerado pelo robô de prévias).
// O pacote chega em streaming do mais espaçado para o mais denso: cada quadro já fica disponível
// assim que seus bytes chegam, então o hover mostra uma cena próxima quase na hora e a exata logo depois.
// Formato documentado em src/shared/trickplay.mjs.
(function (root) {
  'use strict';

  const MAGIC = [0x43, 0x50, 0x54, 0x50]; // "CPTP"

  function createTrickplayReader() {
    let buf = new Uint8Array(0);
    let header = null;
    let pos = 0;

    function append(chunk) {
      if (!chunk || !chunk.length) return;
      const rest = buf.length - pos;
      const next = new Uint8Array(rest + chunk.length);
      next.set(buf.subarray(pos), 0);
      next.set(chunk, rest);
      buf = next;
      pos = 0;
    }

    function u32(at) {
      return (buf[at] | (buf[at + 1] << 8) | (buf[at + 2] << 16) | (buf[at + 3] << 24)) >>> 0;
    }

    /** Recebe mais bytes; devolve { header (na 1ª vez), tiles: [{ index, bytes }] } do que ficou completo. */
    function push(chunk) {
      append(chunk);
      const out = { header: null, tiles: [] };
      if (!header) {
        if (buf.length - pos < 12) return out;
        for (let i = 0; i < 4; i += 1) {
          if (buf[pos + i] !== MAGIC[i]) throw new Error('Pacote de prévias inválido.');
        }
        const jsonLen = u32(pos + 8);
        if (buf.length - pos < 12 + jsonLen) return out;
        const text = new TextDecoder().decode(buf.subarray(pos + 12, pos + 12 + jsonLen));
        header = JSON.parse(text);
        out.header = header;
        pos += 12 + jsonLen;
      }
      while (buf.length - pos >= 8) {
        const index = u32(pos);
        const len = u32(pos + 4);
        if (buf.length - pos < 8 + len) break;
        out.tiles.push({ index, bytes: buf.slice(pos + 8, pos + 8 + len) });
        pos += 8 + len;
      }
      return out;
    }

    return { push, getHeader: () => header };
  }

  /**
   * Prévias de um filme: guarda os quadros como Blob (leve; o JPEG só é decodificado quando aparece)
   * e cria a URL de cada um sob demanda.
   */
  function createTrickplayStore(header) {
    const blobs = new Map();
    const urls = new Map();
    const count = Math.max(0, Number(header && header.count) || 0);
    const interval = Math.max(1, Number(header && header.interval) || 10);

    function add(index, bytes) {
      if (!(index >= 0 && index < count) || blobs.has(index)) return;
      blobs.set(index, new Blob([bytes], { type: 'image/jpeg' }));
    }

    function urlFor(index) {
      let url = urls.get(index);
      if (!url) {
        const blob = blobs.get(index);
        if (!blob) return '';
        url = URL.createObjectURL(blob);
        urls.set(index, url);
      }
      return url;
    }

    /** Quadro do tempo pedido; se ainda não chegou, o mais próximo já baixado. */
    function lookup(seconds) {
      if (!count) return null;
      const target = Math.min(count - 1, Math.max(0, Math.floor((Number(seconds) || 0) / interval)));
      for (let d = 0; d < count; d += 1) {
        if (target - d >= 0 && blobs.has(target - d)) return { index: target - d, exact: d === 0, url: urlFor(target - d), time: (target - d) * interval };
        if (d && target + d < count && blobs.has(target + d)) return { index: target + d, exact: false, url: urlFor(target + d), time: (target + d) * interval };
      }
      return null;
    }

    function dispose() {
      for (const url of urls.values()) {
        try { URL.revokeObjectURL(url); } catch (_) {}
      }
      urls.clear();
      blobs.clear();
    }

    return { header, add, lookup, dispose, size: () => blobs.size, count, interval, complete: () => blobs.size >= count };
  }

  /**
   * Baixa o pacote em streaming. Resolve com a store (mesmo antes de terminar) ou null se o filme
   * ainda não tem prévias. onProgress(store) é chamado a cada lote de quadros novos.
   */
  async function loadTrickplay(url, { signal, onProgress, fetchImpl } = {}) {
    const doFetch = fetchImpl || root.fetch.bind(root);
    const res = await doFetch(url, { signal, credentials: 'same-origin' });
    if (!res || !res.ok || !res.body) {
      try { await res?.body?.cancel(); } catch (_) {}
      return null;
    }
    const reader = createTrickplayReader();
    const streamReader = res.body.getReader();
    let store = null;
    let resolveFirst;
    const first = new Promise((resolve) => { resolveFirst = resolve; });
    const done = (async () => {
      try {
        for (;;) {
          const { value, done: finished } = await streamReader.read();
          if (finished) break;
          const parsed = reader.push(value);
          if (parsed.header && !store) store = createTrickplayStore(parsed.header);
          if (store && parsed.tiles.length) {
            for (const t of parsed.tiles) store.add(t.index, t.bytes);
            if (typeof onProgress === 'function') onProgress(store);
            resolveFirst(store);
          }
        }
      } finally {
        resolveFirst(store);
      }
      return store;
    })();
    done.catch(() => resolveFirst(store));
    const firstStore = await first;
    return { store: firstStore, done };
  }

  const api = { createTrickplayReader, createTrickplayStore, loadTrickplay };
  root.CineTrickplay = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
