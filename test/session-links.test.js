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
