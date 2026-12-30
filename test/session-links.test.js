import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { linkSessions } from '../lib/session-links.js';

test('offline receipts survive missing workspace, denied root and host failure', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bridge-links-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, '.local/state/dsh-bridge/session-links');
  await mkdir(dir, { recursive: true });
  for (const [time, session] of ['session-z', 'session-a', 'session-existing', 'session-other'].entries()) {
    await writeFile(path.join(dir, session + '.json'), JSON.stringify({ root, session, time }));
  }
  const workspaces = [];
  const registry = { list: () => workspaces };
  const drain = () => linkSessions(registry, root, async value => assert.equal(value, root));
  await drain();
  assert.equal((await readdir(dir)).length, 4);
  const added = [];
  let offline = true;
  workspaces.push({ path: root, sessionIds: ['session-existing'], async attachSession(id) {
    if (offline) throw Error('not persisted yet');
    added.push(id);
  } }, { path: root + '-other', sessionIds: ['session-other'] });
  await linkSessions(registry, root, async () => { throw Error('high'); });
  assert.equal((await readdir(dir)).length, 4);
  await drain();
  assert.equal((await readdir(dir)).length, 3);
  offline = false;
  await drain();
  await drain();
  assert.deepEqual(added, ['session-z', 'session-a']);
  assert.deepEqual(await readdir(dir), ['session-other.json']);
});

test('environment workspaces require an unambiguous directory and matching session header', async t => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'bridge-env-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, '.local/state/dsh-bridge/session-links');
  await mkdir(dir, { recursive: true });
  const session = 'session-live';
  await writeFile(path.join(dir, session + '.json'), JSON.stringify({ root, session, time: 1 }));
  const added = [];
  const w = { id: 'one', defaultEnvironmentId: 'env', sessionIds: [], attachSession: id => added.push(id) };
  const rooms = [w, { ...w, id: 'two' }];
  const header = { id: session, cwd: root };
  const registry = {
    list: () => rooms, environments: { mainDirectory: id => id === 'env' ? root : undefined },
    readSessionHeader: async () => header,
    create: () => assert.fail('must reuse existing workspace'),
  };
  const drain = () => linkSessions(registry, root, async () => {});
  await drain();
  rooms.pop();
  header.cwd = dir;
  await drain();
  assert.deepEqual(added, []);
  header.cwd = root;
  await drain();
  assert.deepEqual(added, [session]);
  assert.deepEqual(await readdir(dir), []);
  const { createWorkspaceEnsurer } = await import('../lib/workspace.js');
  const service = createWorkspaceEnsurer({ registry, authorize: async () => {} });
  assert.deepEqual(await service.ensure(root), { id: 'one', root, created: false });
});
