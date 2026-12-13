import { CatalogError, catalogOnlyDrive, listTombstones, normalizeTombstones,
  removeDriveMovie, restoreDriveMovie } from './catalog-tombstones.mjs';
import { DriveWriteError, driveFolders } from './drive-write.mjs';

const DAY = 86_400_000;
const LEASE = 120_000;
const find = (catalog, id) => normalizeTombstones(catalog).tombstones.find(item => item.id === id || item.driveFileId === id);
const response = item => ({ success: true, removedId: item.id, drive: item.drive });
const queue = detail => ({ status: 'queued', detail });

function log(catalog, movie, action, status, stamp) {
  const event = { at: new Date(stamp).toISOString(), action, driveFileId: movie.driveFileId, title: movie.title, status };
  catalog.adminDriveActions = [event, ...(catalog.adminDriveActions || [])].slice(0, 200);
}

function limit(catalog, stamp) {
  const budget = (catalog.adminDriveActions || []).filter(event =>
    stamp - Date.parse(event.at) < 60_000 && ['delete', 'restore', 'edit'].includes(event.action)).length;
  if (budget >= 30) throw new CatalogError(429, 'drive_rate_limit', 'Muitas alterações. Aguarde antes de tentar novamente.');
}

function job(action, stamp, permanent = false) {
  return { action, permanent, startedAt: stamp, dueAt: stamp, attempts: 0 };
}

function failed(error) {
  const detail = error instanceof DriveWriteError ? error.message : 'Erro temporário ao comunicar com o Google Drive.';
  return { status: 'failed', detail };
}

export function driveCatalogOperations({ read, change, client, env, cleanup = async () => {}, now = Date.now }) {
  // Calculado a cada uso: a conta do Google pode ser conectada pelo painel com o servidor rodando.
  const isEnabled = () => client.mode !== 'none';

  async function run(id) {
    if (!isEnabled()) return null;
    const claimed = await change(catalog => {
      const item = find(catalog, id), plan = item?.operation;
      const stamp = now();
      if (!plan || plan.dueAt > stamp || plan.leaseUntil > stamp) return { value: null };
      const next = normalizeTombstones(catalog);
      const index = next.tombstones.findIndex(candidate => candidate.driveFileId === item.driveFileId);
      if (stamp - plan.startedAt >= DAY) {
        const drive = { status: 'failed', detail: 'Prazo de retentativa de 24 horas esgotado.' };
        next.tombstones[index] = { ...item, drive, operation: undefined };
        log(next, item, plan.action + '_result', drive.status, stamp);
        return { catalog: next, value: null };
      }
      const lease = crypto.randomUUID();
      const operation = { ...plan, lease, leaseUntil: stamp + LEASE, attempts: plan.attempts + 1 };
      next.tombstones[index] = { ...item, operation };
      return { catalog: next, value: { item, operation, folders: driveFolders(next, env) } };
    });
    if (!claimed) return null;

    const { item, operation, folders } = claimed;
    let remote, problem;
    try {
      remote = operation.action === 'restore'
        ? await client.restore(item.driveFileId, folders, item.driveResult)
        : await client.remove(item.driveFileId, folders, { permanent: operation.permanent, confirm: item.title, title: item.title,
          retry: operation.attempts > 1 });
    } catch (error) { problem = error; }

    const finished = await change(catalog => {
      const latest = find(catalog, item.driveFileId);
      if (latest?.operation?.lease !== operation.lease) return { value: null };
      const next = normalizeTombstones(catalog);
      const index = next.tombstones.findIndex(candidate => candidate.driveFileId === item.driveFileId);
      const stamp = now();
      if (remote) {
        const { status, detail } = remote;
        if (operation.action === 'restore') {
          const restored = restoreDriveMovie(next, latest.driveFileId);
          log(restored.catalog, item, 'restore_result', status, stamp);
          return { catalog: restored.catalog, value: { success: true, movie: restored.movie, drive: { status, detail } } };
        }
        const drive = { status, detail };
        next.tombstones[index] = { ...latest, drive, operation: undefined, driveResult: remote };
        log(next, item, 'delete_result', status, stamp);
        return { catalog: next, value: response(next.tombstones[index]) };
      }
      const retry = (problem instanceof DriveWriteError ? problem.retryable : true) && stamp - operation.startedAt < DAY;
      const drive = retry ? queue('Falha temporária no Google Drive. Nova tentativa agendada.') : failed(problem);
      next.tombstones[index] = { ...latest, drive, operation: retry ? { ...operation, lease: undefined, leaseUntil: 0,
        dueAt: Math.min(operation.startedAt + DAY, stamp + Math.min(900_000, 20_000 * 2 ** Math.min(operation.attempts - 1, 6))) } : undefined };
      log(next, item, operation.action + '_result', drive.status, stamp);
      return { catalog: next, value: { ...response(next.tombstones[index]), success: operation.action === 'delete' || retry,
        ...(problem instanceof DriveWriteError ? { status: problem.status, code: problem.code } : {}) } };
    });

    if (remote && finished && operation.action === 'delete') {
      await cleanup(item.driveFileId).catch(() => {});
    }
    return finished;
  }

  async function remove(id, body = {}) {
    const start = await change(catalog => {
      const result = removeDriveMovie(catalog, id);
      const item = result.tombstone;
      if (!result.changed) return { value: item };
      const stamp = now();
      limit(catalog, stamp);
      if (body?.permanent === true && (!isEnabled() || !item.title || body.confirm !== item.title)) {
        throw new CatalogError(400, 'drive_confirmation_required', 'Exclusão permanente exige credencial e confirmação do título exato.');
      }
      if (isEnabled()) {
        item.drive = queue('Operação aguardando o Google Drive.');
        item.operation = job('delete', stamp, body.permanent === true);
        const index = result.catalog.tombstones.findIndex(row => row.driveFileId === item.driveFileId);
        result.catalog.tombstones[index] = item;
      }
      log(result.catalog, item, 'delete', item.drive.status, stamp);
      return { catalog: result.catalog, value: item };
    });
    if (!start.operation || start.operation.action !== 'delete') return response(start);
    return await run(start.driveFileId) || response(find(await read(), start.driveFileId) || start);
  }

  async function restore(id) {
    const start = await change(catalog => {
      const item = find(catalog, id);
      const stamp = now();
      if (!item) {
        const already = restoreDriveMovie(catalog, id);
        return { value: { success: true, movie: already.movie, drive: catalogOnlyDrive() } };
      }
      if (item.drive.status === 'deleted_permanently') throw new CatalogError(409, 'drive_permanently_deleted', 'O vídeo foi excluído permanentemente.');
      if (item.operation?.leaseUntil > stamp) throw new CatalogError(409, 'drive_operation_in_progress', 'Outra operação ainda está em andamento.');
      if (!isEnabled() && (item.driveResult || item.operation || item.drive.status === 'failed')) {
        throw new CatalogError(409, 'drive_credentials_required', 'A restauração precisa verificar o vídeo no Google Drive.');
      }
      limit(catalog, stamp);
      if (!isEnabled() || (item.drive.status === 'skipped_no_credentials' && !item.operation)) {
        const restored = restoreDriveMovie(catalog, id);
        log(restored.catalog, item, 'restore', 'skipped_no_credentials', stamp);
        return { catalog: restored.catalog, value: { success: true, movie: restored.movie, drive: catalogOnlyDrive() } };
      }
      if (item.operation?.action === 'restore') return { value: { id: item.driveFileId, drive: item.drive } };
      const next = normalizeTombstones(catalog);
      const index = next.tombstones.findIndex(candidate => candidate.driveFileId === item.driveFileId);
      const drive = queue('Restauração aguardando o Google Drive.');
      next.tombstones[index] = { ...item, drive, operation: job('restore', stamp) };
      log(next, item, 'restore', drive.status, stamp);
      return { catalog: next, value: { id: item.driveFileId, drive } };
    });
    if (!start.id) return start;
    return await run(start.id) || { success: true, drive: start.drive };
  }

  async function reserveEdit(movie) {
    await change(catalog => {
      const stamp = now();
      limit(catalog, stamp);
      const next = normalizeTombstones(catalog);
      log(next, movie, 'edit', 'accepted', stamp);
      return { catalog: next, value: true };
    });
  }

  async function reflect(movie, options) {
    let result = catalogOnlyDrive();
    if (isEnabled()) {
      try {
        const folders = driveFolders(await read(), env);
        result = await client.reflect(movie.driveFileId, folders, movie, options);
      } catch (error) {
        result = { ...failed(error), ...(error.status === 403 ? { httpStatus: 403, code: error.code } : {}) };
      }
    }
    await change(catalog => {
      const next = normalizeTombstones(catalog);
      log(next, movie, 'edit_result', result.status, now());
      return { catalog: next, value: true };
    });
    return result;
  }

  async function bulk(body) {
    if (!Array.isArray(body?.ids) || body.ids.length < 1 || body.ids.length > 25 ||
        body.ids.some(id => typeof id !== 'string')) throw new CatalogError(400, 'invalid_movie_ids', 'Informe entre 1 e 25 IDs.');
    const results = [];
    for (const id of new Set(body.ids)) {
      try {
        const confirm = Object.hasOwn(body.confirmations || {}, id) ? body.confirmations[id] : undefined;
        results.push({ id, ...await remove(id, { permanent: body.permanent === true, confirm }) });
      } catch (error) {
        if (!(error instanceof CatalogError)) throw error;
        results.push({ id, success: false, status: error.status, code: error.code, error: error.message });
      }
    }
    return { success: true, results };
  }

  async function drain() {
    if (!isEnabled()) return;
    const catalog = await read();
    const stamp = now();
    for (const item of normalizeTombstones(catalog).tombstones.filter(row =>
      row.operation && row.operation.dueAt <= stamp && !(row.operation.leaseUntil > stamp)).slice(0, 4)) {
      await run(item.driveFileId);
    }
  }

  return { remove, restore, reserveEdit, reflect, bulk, drain };
}
