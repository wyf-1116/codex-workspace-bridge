import { realpath, readdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createBridgeAuthorizer, validateRoot, workspaceRoot } from './workspace.js';

// Only consume local Bridge receipts. Legacy hosts check cwd in attachSession.
// Environment-based hosts enforce ownership only, so verify their headers here.
export async function linkSessions(registry, homeDir, authorize = createBridgeAuthorizer({ homeDir })) {
  const dir = path.join(homeDir, '.local/state/dsh-bridge/session-links');
  const files = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const pending = new Map();
  for (const file of files) {
    if (!file.isFile() || !/^session-[a-zA-Z0-9_-]{1,128}\.json$/.test(file.name)) continue;
    const filename = path.join(dir, file.name);
    try {
      const { root, session, time } = JSON.parse(await readFile(filename, 'utf8'));
      if (typeof root !== 'string' || typeof session !== 'string' ||
          file.name !== session + '.json' || !Number.isFinite(time)) continue;
      if (!pending.has(root)) pending.set(root, []);
      pending.get(root).push({ session, time, filename });
    } catch { /* Leave unreadable receipts for a later pass. */ }
  }
  if (!pending.size) return;
  const workspaces = await registry.list();
  for (const [root, items] of pending) {
    const matches = workspaces.filter(w => workspaceRoot(registry, w) === root);
    if (matches.length !== 1) continue;
    const [workspace] = matches;
    if (typeof workspace?.attachSession !== 'function') continue;
    try {
      await validateRoot(root);
      await authorize(root);
    } catch { continue; }
    for (const { session, filename } of items.sort((a, b) => a.time - b.time)) {
      try {
        if (workspaces.some(w => w !== workspace && w.sessionIds.includes(session))) continue;
        if (!workspace.sessionIds.includes(session)) {
          if (workspace.defaultEnvironmentId != null) {
            const header = await registry.readSessionHeader(session);
            if (header.id !== session || !path.isAbsolute(header.cwd) ||
                await realpath(header.cwd) !== root) continue;
          }
          if (workspaceRoot(registry, workspace) !== root) continue;
          await workspace.attachSession(session);
        }
        await unlink(filename);
      } catch { /* The headless session may still be flushing to disk. */ }
    }
  }
}

export function startSessionLinks(registry, homeDir) {
  let stopped = false;
  let timer;
  let running;
  function tick() {
    running = linkSessions(registry, homeDir).catch(() => {
      console.warn('Bridge session sync unavailable, retrying later');
    }).finally(() => {
      if (!stopped) {
        timer = setTimeout(tick, 30000);
        timer.unref();
      }
    });
  }
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
