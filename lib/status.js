import { releaseChecker } from './releases.js';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';

import {
  WorkspaceError,
  createBridgeStatusInspector,
  validateRoot,
} from './workspace.js';

export const DEFAULT_STATUS_CACHE_TTL_MS = 2000;
export const MAX_STATUS_CONCURRENCY = 4;
const DEFAULT_TITLE = '未命名工作区';

function createLimiter(limit) {
  const max = Math.max(1, Number.isInteger(limit) ? limit : MAX_STATUS_CONCURRENCY);
  let active = 0;
  const queue = [];

  function next() {
    if (active >= max || queue.length === 0) return;
    const job = queue.shift();
    active += 1;
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => {
        active -= 1;
        next();
      });
  }

  return function run(task) {
    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      next();
    });
  };
}

function sanitizeTitle(workspace) {
  for (const value of [workspace.title, workspace.name]) {
    if (typeof value !== 'string') continue;
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned.length > 0) return cleaned.slice(0, 200);
  }
  return DEFAULT_TITLE;
}

function opaqueKey(workspace, root) {
  const source =
    typeof workspace.id === 'string' && workspace.id.length > 0
      ? `id:${workspace.id}`
      : `path:${root}`;
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}

function normalizeInspection(value) {
  if (!value || typeof value !== 'object') {
    return { registered: false, priority: null, archived: false };
  }
  const priority =
    typeof value.priority === 'string' && value.priority.length > 0 && value.priority.length <= 32
      ? value.priority
      : null;
  return {
    registered: value.registered === true,
    priority,
    archived: value.archived === true,
  };
}

function normalizeTimestamp(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

async function updateStatus(home) {
  try {
    const base = path.join(home, '.local/state/codex-workspace-bridge');
    const native = await readFile(path.join(base,'native.json'),'utf8').catch(() => null);
    if (native) {
      const plugin = process.platform === 'win32' ? 'dsh-bridge-windows' : 'dsh-bridge';
      const root = path.join(home,'.codex/plugins/cache/wyf-bridge',plugin);
      const versions = (await readdir(root).catch(() => []))
        .filter(name => /^\d+\.\d+\.\d+$/.test(name))
        .sort((a,b) => b.localeCompare(a,'en',{numeric:true}));
      for (const version of versions) {
        const file = path.join(root,version,'.codex-plugin/plugin.json');
        const info = await readFile(file,'utf8').then(JSON.parse).catch(() => null);
        if (info?.name === plugin && info.version === version) return {native:true,version};
      }
      return {native:true,version:null};
    }
    const data = JSON.parse(await readFile(path.join(base,'updates.json'), 'utf8'));
    const version = (v) => typeof v === 'string' && /^v?\d+\.\d+\.\d+$/.test(v) ? v : null;
    return {
      enabled: data.enabled === true,
      channel: data.channel === 'preview' ? 'Preview' : 'Stable',
      version: version(data.version),
      latest: version(data.latest) ?? (/^preview-[a-f0-9]{40}$/.test(data.latest) ? data.latest.slice(0, 15) : null),
      checked: normalizeTimestamp(data.checked),
      result: ['ok','held','failed','busy'].includes(data.result) ? data.result : null,
    };
  } catch {
    return null;
  }
}

function normalizeServiceState(value) {
  if (!value || typeof value !== 'object') {
    return { running: false, state: 'unknown' };
  }
  const allowed = new Set(['running', 'starting', 'stopped', 'error', 'unknown']);
  const state = allowed.has(value.state) ? value.state : value.running ? 'running' : 'unknown';
  return { running: value.running === true, state };
}

export function createStatusService({
  registry,
  inspect,
  homeDir = os.homedir(),
  execFileImpl,
  cacheTtlMs = DEFAULT_STATUS_CACHE_TTL_MS,
  maxConcurrency = MAX_STATUS_CONCURRENCY,
  now = () => Date.now(),
  getServiceState = () => ({ running: false, state: 'unknown' }),
  getLastRequestAt = () => null,
} = {}) {
  if (!registry || typeof registry.list !== 'function') {
    throw new TypeError('workspaceRegistry with list() is required');
  }
  const inspector =
    inspect ??
    createBridgeStatusInspector({
      homeDir,
      ...(execFileImpl ? { execFileImpl } : {}),
    });
  if (typeof inspector !== 'function') {
    throw new TypeError('inspect must be a function');
  }

  const ttl = Number.isFinite(cacheTtlMs) && cacheTtlMs > 0 ? Math.min(cacheTtlMs, 60000) : 0;
  const runLimited = createLimiter(maxConcurrency);
  const cache = new Map();
  const inflight = new Map();

  function cacheGet(root) {
    if (ttl <= 0) return null;
    const entry = cache.get(root);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      cache.delete(root);
      return null;
    }
    return { ...entry.value };
  }

  function cacheSet(root, value) {
    if (ttl <= 0) return;
    if (cache.size >= 256) {
      const currentTime = now();
      for (const [key, entry] of cache) {
        if (entry.expiresAt <= currentTime) cache.delete(key);
      }
      if (cache.size >= 256) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
    cache.set(root, { expiresAt: now() + ttl, value: { ...value } });
  }

  async function loadBridgeStatus(root) {
    const cached = cacheGet(root);
    if (cached) return cached;
    const pending = inflight.get(root);
    if (pending) return { ...(await pending) };

    const task = runLimited(async () => {
      const rechecked = cacheGet(root);
      if (rechecked) return rechecked;
      let inspection;
      try {
        inspection = await inspector(root);
      } catch {
        inspection = { registered: false, priority: null, archived: false };
      }
      const normalized = normalizeInspection(inspection);
      cacheSet(root, normalized);
      return { ...normalized };
    });
    inflight.set(root, task);
    try {
      return { ...(await task) };
    } finally {
      inflight.delete(root);
    }
  }

  async function getStatus() {
    const listed = await registry.list();
    if (!Array.isArray(listed)) {
      throw new WorkspaceError('INTERNAL', 'workspace registry returned an invalid list');
    }

    const seenRoots = new Set();
    const candidates = [];
    for (const workspace of listed) {
      if (!workspace || typeof workspace !== 'object') continue;
      if (typeof workspace.path !== 'string') continue;
      let root;
      try {
        root = await validateRoot(workspace.path);
      } catch {
        continue;
      }
      if (seenRoots.has(root)) continue;
      seenRoots.add(root);
      candidates.push({ workspace, root });
    }

    const workspaces = await Promise.all(
      candidates.map(async ({ workspace, root }) => {
        const status = await loadBridgeStatus(root);
        return {
          key: opaqueKey(workspace, root),
          title: sanitizeTitle(workspace),
          priority: status.priority,
          archived: status.archived,
          unregistered: !status.registered,
        };
      }),
    );

    return {
      updates: await updateStatus(homeDir),
      checkedAt: new Date(now()).toISOString(),
      service: normalizeServiceState(getServiceState()),
      lastRequestAt: normalizeTimestamp(getLastRequestAt()),
      workspaces,
    };
  }

  return { getStatus };
}

function rpcError(code, message) {
  return { ok: false, error: { code, message } };
}

export function createWorkspaceStatusRpcHandler(statusService) {
  if (!statusService || typeof statusService.getStatus !== 'function') {
    throw new TypeError('statusService with getStatus() is required');
  }
  const check = releaseChecker();
  return async function handleWorkspaceStatus(endpoint, payload, signal, peer) {
    if (!peer || !peer.principal || peer.principal.kind !== 'owner') {
      return rpcError('FORBIDDEN', 'owner access required');
    }
    if (endpoint !== 'status' && endpoint !== 'release') {
      return rpcError('NOT_FOUND', 'unknown endpoint');
    }
    if (payload !== undefined && payload !== null) {
      if (
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        Object.keys(payload).length !== 0
      ) {
        return rpcError('INVALID_REQUEST', 'status does not accept parameters');
      }
    }
    if (signal && signal.aborted) {
      return rpcError('ABORTED', 'request aborted');
    }
    try {
      const value = endpoint === 'release' ? await check() : await statusService.getStatus();
      return { ok: true, value };
    } catch (error) {
      if (error instanceof WorkspaceError) {
        return rpcError(error.code, error.message);
      }
      return rpcError('INTERNAL', 'status request failed');
    }
  };
}
