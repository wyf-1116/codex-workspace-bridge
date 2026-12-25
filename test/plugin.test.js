import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  WorkspaceError,
  createBridgeAuthorizer,
  createWorkspaceEnsurer,
  startWorkspaceServer,
} from '../index.js';
import * as plugin from '../index.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMP_BASE = existsSync('/tmp') ? '/tmp' : undefined;
import { FIXED_PYTHON } from '../lib/workspace.js';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function makeTempDir(t, prefix = 'dsh-test-') {
  const dir = await realpath(await mkdtemp(path.join(TEMP_BASE, prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeDir(base, name) {
  const dir = path.join(base, name);
  await mkdir(dir);
  return dir;
}

class FakeRegistry {
  constructor({ delayMs = 0, initial = [] } = {}) {
    this.workspaces = initial.map((workspace) => ({ ...workspace }));
    this.createCalls = [];
    this.listCalls = 0;
    this.resolveCalls = 0;
    this.activeCreates = 0;
    this.maxActiveCreates = 0;
    this.nextId = 1;
    this.delayMs = delayMs;
  }

  async list() {
    this.listCalls += 1;
    return this.workspaces.map((workspace) => ({ ...workspace }));
  }

  async resolveByPath(root) {
    this.resolveCalls += 1;
    const workspace = this.workspaces.find((entry) => entry.path === root);
    return workspace ? { ...workspace } : null;
  }

  async create(root) {
    this.createCalls.push(root);
    this.activeCreates += 1;
    this.maxActiveCreates = Math.max(this.maxActiveCreates, this.activeCreates);
    try {
      if (this.delayMs > 0) await delay(this.delayMs);
      const workspace = { id: `ws-${this.nextId++}`, path: root };
      this.workspaces.push(workspace);
      return { ...workspace };
    } finally {
      this.activeCreates -= 1;
    }
  }
}

function statusFor(root, overrides = {}) {
  return {
    root,
    level: 'medium',
    rules_match: true,
    archived: false,
    ...overrides,
  };
}

function fakeBridgeAuthorizer({ homeDir = '/tmp/fake-dsh-home', calls = [], status }) {
  return createBridgeAuthorizer({
    homeDir,
    execFileImpl: async (file, args, options) => {
      calls.push({ file, args, options });
      const value = typeof status === 'function' ? status(options.cwd) : status;
      return { stdout: JSON.stringify(value), stderr: '' };
    },
  });
}

function sendSocketLine(socketPath, line) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('socket response timeout'));
    }, 3000);
    socket.on('connect', () => socket.end(line));
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    socket.on('end', () => {
      clearTimeout(timer);
      resolve(data);
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function parseSingleJsonLine(raw) {
  assert.ok(raw.endsWith('\n'), 'response must end with a newline');
  const lines = raw.split('\n');
  assert.equal(lines.length, 2, 'response must contain exactly one line');
  return JSON.parse(lines[0]);
}

test('exports the expected ESM plugin contract', () => {
  assert.equal(plugin.name, 'dsh-workspace');
  assert.deepEqual(plugin.inject, ['workspaceRegistry', 'connection', 'webServer']);
  assert.equal(typeof plugin.apply, 'function');
});

test('registers a new workspace and returns the existing workspace on duplicates', async (t) => {
  const base = await makeTempDir(t);
  const root = await makeDir(base, 'project');
  const registry = new FakeRegistry();
  const authCalls = [];
  const ensurer = createWorkspaceEnsurer({
    registry,
    authorize: async (value) => {
      authCalls.push(value);
    },
  });

  const first = await ensurer.ensure(root);
  assert.deepEqual(first, { id: 'ws-1', root, created: true });

  const second = await ensurer.ensure(root);
  assert.deepEqual(second, { id: 'ws-1', root, created: false });

  assert.equal(registry.createCalls.length, 1);
  assert.equal(registry.workspaces.length, 1);
  assert.deepEqual(authCalls, [root, root]);
});

test('uses the fixed bridge command in the target cwd and accepts medium or low', async (t) => {
  const base = await makeTempDir(t);
  const root = await makeDir(base, 'project');
  const calls = [];
  const registry = new FakeRegistry();
  const authorize = fakeBridgeAuthorizer({
    calls,
    status: statusFor(root, { level: 'low' }),
  });
  const ensurer = createWorkspaceEnsurer({ registry, authorize });

  const result = await ensurer.ensure(root);
  assert.equal(result.created, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, FIXED_PYTHON);
  assert.deepEqual(calls[0].args, [
    '-I',
    '-B',
    '-X',
    'utf8',
    '/tmp/fake-dsh-home/.codex/skills/dsh-bridge/scripts/bridge.py',
    'status',
  ]);
  assert.equal(calls[0].options.cwd, root);
  assert.equal(calls[0].options.shell, false);
});

test('rejects unauthorized roots, archived workspaces, high priority, and loose rules_match', async (t) => {
  const base = await makeTempDir(t);
  const root = await makeDir(base, 'project');

  const cases = [
    ['root mismatch', (value) => statusFor(`${value}-other`)],
    ['rules_match false', (value) => statusFor(value, { rules_match: false })],
    ['rules_match string true', (value) => statusFor(value, { rules_match: 'true' })],
    ['archived true', (value) => statusFor(value, { archived: true })],
    ['archived_at set', (value) => statusFor(value, { archived_at: '2025-01-01T00:00:00Z' })],
    ['state archived', (value) => statusFor(value, { state: 'archived' })],
    ['high priority', (value) => statusFor(value, { level: 'high' })],
    ['unknown priority', (value) => statusFor(value, { level: 'critical' })],
  ];

  for (const [label, makeStatus] of cases) {
    await t.test(label, async () => {
      const registry = new FakeRegistry();
      const authorize = fakeBridgeAuthorizer({ status: makeStatus });
      const ensurer = createWorkspaceEnsurer({ registry, authorize });
      await assert.rejects(ensurer.ensure(root), (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.code, 'UNAUTHORIZED');
        return true;
      });
      assert.equal(registry.listCalls, 0);
      assert.equal(registry.createCalls.length, 0);
      assert.equal(registry.workspaces.length, 0);
    });
  }
});

test('rejects invalid directories before authorization or registry access', async (t) => {
  const base = await makeTempDir(t);
  const directory = await makeDir(base, 'projects');
  const file = path.join(base, 'file.txt');
  await writeFile(file, 'x');
  const link = path.join(base, 'project-link');
  await symlink(directory, link);

  const targets = [
    ['missing directory', path.join(base, 'missing')],
    ['relative path', 'projects'],
    ['file instead of directory', file],
    ['symlink directory', link],
    ['non-canonical path', `${directory}/.`],
    ['double separator', `${base}//projects`],
    ['trailing slash', `${directory}/`],
    ['empty root', ''],
    ['root with newline', `${directory}\n`],
    ['oversized root', `/${'a'.repeat(2048)}`],
  ];

  for (const [label, target] of targets) {
    await t.test(label, async () => {
      const registry = new FakeRegistry();
      let authCalls = 0;
      const ensurer = createWorkspaceEnsurer({
        registry,
        authorize: async () => {
          authCalls += 1;
        },
      });
      await assert.rejects(ensurer.ensure(target), (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.code, 'INVALID_ROOT');
        return true;
      });
      assert.equal(authCalls, 0);
      assert.equal(registry.listCalls, 0);
      assert.equal(registry.createCalls.length, 0);
    });
  }
});

test('serializes concurrent requests and creates only once', async (t) => {
  const base = await makeTempDir(t);
  const root = await makeDir(base, 'project');
  const registry = new FakeRegistry({ delayMs: 25 });
  let authCalls = 0;
  let activeAuth = 0;
  let maxActiveAuth = 0;
  const ensurer = createWorkspaceEnsurer({
    registry,
    authorize: async () => {
      authCalls += 1;
      activeAuth += 1;
      maxActiveAuth = Math.max(maxActiveAuth, activeAuth);
      await delay(5);
      activeAuth -= 1;
    },
  });

  const results = await Promise.all(Array.from({ length: 12 }, () => ensurer.ensure(root)));
  assert.equal(authCalls, 12);
  assert.equal(maxActiveAuth, 1);
  assert.equal(registry.createCalls.length, 1);
  assert.equal(registry.maxActiveCreates, 1);
  assert.equal(registry.workspaces.length, 1);
  assert.equal(results.filter((result) => result.created).length, 1);
  assert.equal(new Set(results.map((result) => result.id)).size, 1);
  assert.ok(results.every((result) => result.root === root));
});

test('a rejected request does not break the serial queue', async (t) => {
  const base = await makeTempDir(t);
  const root = await makeDir(base, 'project');
  const registry = new FakeRegistry();
  let allow = false;
  const ensurer = createWorkspaceEnsurer({
    registry,
    authorize: async () => {
      if (!allow) throw new WorkspaceError('UNAUTHORIZED', 'not allowed yet');
    },
  });

  await assert.rejects(ensurer.ensure(root), { code: 'UNAUTHORIZED' });
  allow = true;
  const result = await ensurer.ensure(root);
  assert.equal(result.created, true);
  assert.equal(registry.createCalls.length, 1);
});

test('revalidates root identity immediately before create and rejects replacement during authorization', async (t) => {
  const base = await makeTempDir(t);
  const cases = [
    ['replaced by a new directory', async (root) => {
      await rename(root, `${root}-moved`);
      await mkdir(root);
    }],
    ['replaced by a symlink', async (root) => {
      const moved = `${root}-moved`;
      await rename(root, moved);
      await symlink(moved, root);
    }],
  ];

  for (const [label, replaceRoot] of cases) {
    await t.test(label, async () => {
      const caseDir = await makeDir(base, label.includes('directory') ? 'dir-case' : 'link-case');
      const root = await makeDir(caseDir, 'project');
      const registry = new FakeRegistry();
      let authCalled = false;
      const ensurer = createWorkspaceEnsurer({
        registry,
        authorize: async (value) => {
          assert.equal(value, root);
          authCalled = true;
          await replaceRoot(root);
        },
      });

      await assert.rejects(ensurer.ensure(root), (error) => {
        assert.ok(error instanceof WorkspaceError);
        assert.equal(error.code, 'INVALID_ROOT');
        return true;
      });
      assert.equal(authCalled, true);
      assert.equal(registry.listCalls, 1);
      assert.equal(registry.createCalls.length, 0);
      assert.equal(registry.workspaces.length, 0);
    });
  }
});

test('socket server enforces private permissions and the one-line JSON protocol', async (t) => {
  const home = await makeTempDir(t);
  const root = await makeDir(home, 'project');
  const registry = new FakeRegistry({ delayMs: 15 });
  let rejectRoot = null;
  const authorize = async (value) => {
    if (value === rejectRoot) throw new WorkspaceError('UNAUTHORIZED', 'denied');
  };
  const server = await startWorkspaceServer({ registry, authorize, homeDir: home });
  t.after(() => server.close());

  const parentPath = path.join(home, '.local', 'state', 'dsh-workspace');
  const parentStats = await lstat(parentPath);
  const socketStats = await lstat(server.socketPath);
  assert.equal(parentStats.mode & 0o777, 0o700);
  assert.equal(parentStats.uid, process.geteuid());
  assert.equal(socketStats.mode & 0o777, 0o600);
  assert.equal(socketStats.uid, process.geteuid());
  assert.ok(socketStats.isSocket());
  assert.equal(server.socketPath, path.join(parentPath, 'socket'));

  const concurrent = await Promise.all(
    Array.from({ length: 6 }, () => sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n`)),
  );
  const concurrentResults = concurrent.map(parseSingleJsonLine);
  assert.equal(concurrentResults.filter((value) => value.created === true).length, 1);
  assert.equal(new Set(concurrentResults.map((value) => value.id)).size, 1);
  assert.equal(registry.createCalls.length, 1);

  const duplicate = parseSingleJsonLine(
    await sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n`),
  );
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.id, concurrentResults[0].id);

  const extraKey = parseSingleJsonLine(
    await sendSocketLine(server.socketPath, `${JSON.stringify({ root, command: 'ls' })}\n`),
  );
  assert.equal(extraKey.error.code, 'INVALID_REQUEST');

  const malformed = parseSingleJsonLine(await sendSocketLine(server.socketPath, '{bad json\n'));
  assert.equal(malformed.error.code, 'INVALID_REQUEST');

  const twoLines = parseSingleJsonLine(
    await sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n${JSON.stringify({ root })}\n`),
  );
  assert.equal(twoLines.error.code, 'INVALID_REQUEST');

  const tooLong = parseSingleJsonLine(
    await sendSocketLine(server.socketPath, `${'x'.repeat(5000)}\n`),
  );
  assert.equal(tooLong.error.code, 'LINE_TOO_LONG');

  rejectRoot = root;
  const unauthorized = parseSingleJsonLine(
    await sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n`),
  );
  assert.equal(unauthorized.error.code, 'UNAUTHORIZED');
  rejectRoot = null;

  const stillAlive = parseSingleJsonLine(
    await sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n`),
  );
  assert.equal(stillAlive.created, false);
  assert.equal(registry.createCalls.length, 1);

  await server.close();
  await assert.rejects(lstat(server.socketPath), { code: 'ENOENT' });
  await server.close();
});

test('socket server rejects insecure directories, symlinked sockets, and active sockets', async (t) => {
  const base = await makeTempDir(t);

  await t.test('non-0700 parent directory', async () => {
    const home = await makeDir(base, 'home-0755');
    await chmod(home, 0o700);
    const state = path.join(home, '.local', 'state');
    await mkdir(state, { recursive: true, mode: 0o700 });
    const parent = path.join(state, 'dsh-workspace');
    await mkdir(parent, { mode: 0o755 });
    await chmod(parent, 0o755);
    await assert.rejects(
      startWorkspaceServer({ registry: new FakeRegistry(), authorize: async () => {}, homeDir: home }),
      { code: 'SOCKET_SECURITY' },
    );
  });

  await t.test('symlinked socket path', async () => {
    const home = await makeDir(base, 'home-symlink');
    await chmod(home, 0o700);
    const parent = path.join(home, '.local', 'state', 'dsh-workspace');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const target = path.join(base, 'target.txt');
    await writeFile(target, 'untouched');
    await symlink(target, path.join(parent, 'socket'));
    await assert.rejects(
      startWorkspaceServer({ registry: new FakeRegistry(), authorize: async () => {}, homeDir: home }),
      { code: 'SOCKET_SECURITY' },
    );
    assert.equal(await readFile(target, 'utf8'), 'untouched');
  });

  await t.test('active socket is not replaced', async () => {
    const home = await makeDir(base, 'home-active');
    await chmod(home, 0o700);
    const root = await makeDir(base, 'project-active');
    const first = await startWorkspaceServer({
      registry: new FakeRegistry(),
      authorize: async () => {},
      homeDir: home,
    });
    try {
      await assert.rejects(
        startWorkspaceServer({
          registry: new FakeRegistry(),
          authorize: async () => {},
          homeDir: home,
        }),
        { code: 'SOCKET_IN_USE' },
      );
      const response = parseSingleJsonLine(
        await sendSocketLine(first.socketPath, `${JSON.stringify({ root })}\n`),
      );
      assert.equal(response.created, true);
    } finally {
      await first.close();
    }
  });
});

test('Python MCP server exposes only dsh_workspace_ensure and calls the fixed socket', { skip: !findPython() }, async (t) => {
  const python = findPython();
  const base = await makeTempDir(t);
  const home = await makeDir(base, 'home');
  await chmod(home, 0o700);
  const root = await makeDir(base, 'project');
  const registry = new FakeRegistry();
  const server = await startWorkspaceServer({
    registry,
    authorize: async () => {},
    homeDir: home,
  });
  t.after(() => server.close());

  const child = spawn(python, ['-I', '-B', '-X', 'utf8', path.join(PROJECT_ROOT, 'mcp_server.py')], {
    env: { ...process.env, HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'dsh_workspace_ensure', arguments: { root } },
    },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'dsh_workspace_ensure', arguments: { root } },
    },
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'dsh_workspace_ensure', arguments: { root, command: 'ls' } },
    },
  ];

  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`MCP server timed out; stderr=${stderr}`));
    }, 5000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
    child.stdin.end();
  });
  assert.equal(exitCode, 0, `stderr=${stderr}`);
  assert.equal(stderr, '');

  const responses = stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(responses.length, 5);
  const byId = new Map(responses.map((response) => [response.id, response]));

  assert.equal(byId.get(1).result.serverInfo.name, 'dsh-workspace');
  assert.equal(byId.get(2).result.tools.length, 1);
  assert.equal(byId.get(2).result.tools[0].name, 'dsh_workspace_ensure');
  assert.equal(byId.get(2).result.tools[0].inputSchema.additionalProperties, false);

  const first = byId.get(3).result;
  assert.equal(first.isError, false);
  const firstPayload = JSON.parse(first.content[0].text);
  assert.equal(firstPayload.created, true);
  assert.equal(firstPayload.root, root);

  const second = byId.get(4).result;
  assert.equal(second.isError, false);
  const secondPayload = JSON.parse(second.content[0].text);
  assert.equal(secondPayload.created, false);
  assert.equal(secondPayload.id, firstPayload.id);
  assert.equal(registry.createCalls.length, 1);

  assert.equal(byId.get(5).error.code, -32602);
});

test('Python MCP server rejects a root with an unpaired surrogate and stays alive', { skip: !findPython() }, async (t) => {
  const python = findPython();
  const base = await makeTempDir(t);
  const home = await makeDir(base, 'home');
  await chmod(home, 0o700);
  const root = await makeDir(base, 'project');
  const registry = new FakeRegistry();
  const server = await startWorkspaceServer({
    registry,
    authorize: async () => {},
    homeDir: home,
  });
  t.after(() => server.close());

  const child = spawn(python, ['-I', '-B', '-X', 'utf8', path.join(PROJECT_ROOT, 'mcp_server.py')], {
    env: { ...process.env, HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    },
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'dsh_workspace_ensure', arguments: { root: `${root}\ud800` } },
    },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'dsh_workspace_ensure', arguments: { root } },
    },
  ];

  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`MCP server timed out; stderr=${stderr}`));
    }, 5000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    for (const request of requests) child.stdin.write(`${JSON.stringify(request)}\n`);
    child.stdin.end();
  });
  assert.equal(exitCode, 0, `stderr=${stderr}`);
  assert.equal(stderr, '');

  const responses = stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.equal(responses.length, 3);
  const byId = new Map(responses.map((response) => [response.id, response]));

  const invalid = byId.get(2).result;
  assert.equal(invalid.isError, true);
  assert.equal(JSON.parse(invalid.content[0].text).error.code, 'INVALID_ROOT');

  const valid = byId.get(3).result;
  assert.equal(valid.isError, false);
  const payload = JSON.parse(valid.content[0].text);
  assert.equal(payload.created, true);
  assert.equal(payload.root, root);
  assert.equal(registry.createCalls.length, 1);
});

function findPython() {
  if (existsSync(FIXED_PYTHON)) return FIXED_PYTHON;
  try {
    const result = spawnSync('python3', ['--version'], { stdio: 'ignore' });
    return result.status === 0 ? 'python3' : null;
  } catch {
    return null;
  }
}
