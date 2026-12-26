import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import {
  createBridgeStatusInspector,
  createStatusService,
  createWorkspaceStatusRpcHandler,
  startWorkspaceServer,
} from '../index.js';
import { FIXED_PYTHON } from '../lib/workspace.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMP_BASE = existsSync('/tmp') ? '/tmp' : undefined;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function makeTempDir(t, prefix = 'dsh-bundle-test-') {
  const dir = await realpath(await mkdtemp(path.join(TEMP_BASE, prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeDir(base, name, mode) {
  const dir = path.join(base, name);
  await mkdir(dir, mode ? { mode } : undefined);
  if (mode) await chmod(dir, mode);
  return dir;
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

class FakeRegistry {
  constructor(workspaces = []) {
    this.workspaces = workspaces.map((workspace) => ({ ...workspace }));
    this.listCalls = 0;
    this.createCalls = [];
  }

  async list() {
    this.listCalls += 1;
    return this.workspaces.map((workspace) => ({ ...workspace }));
  }

  async resolveByPath(root) {
    const workspace = this.workspaces.find((entry) => entry.path === root);
    return workspace ? { ...workspace } : null;
  }

  async create(root) {
    this.createCalls.push(root);
    const workspace = { id: `ws-${this.workspaces.length + 1}`, path: root };
    this.workspaces.push(workspace);
    return { ...workspace };
  }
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

test('package metadata matches the Cordis bundle contract', async () => {
  const pkg = JSON.parse(await readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'codex-workspace-bridge');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.main, './index.js');
  assert.deepEqual(pkg.exports, {
    '.': './index.js',
    './client': './client/client.js',
    './locale/*': './locale/*',
    './package.json': './package.json',
  });
  assert.deepEqual(pkg.dsh, {
    bundle: { patch: './cordis.patch.yml' },
    client: {
      inject: ['@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-client-connection', '@deepseek-ai/dsh-client-ui-slots'],
      platform: 'web',
    },
  });
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);

  const patch = await readFile(path.join(PROJECT_ROOT, 'cordis.patch.yml'), 'utf8');
  const lines = patch
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  assert.deepEqual(lines, [
    '- insert:',
    '- id: codex-workspace-bridge',
    'name: codex-workspace-bridge',
  ]);

  for (const locale of ['zh', 'en']) {
    const messages = JSON.parse(
      await readFile(path.join(PROJECT_ROOT, 'locale', `${locale}.json`), 'utf8'),
    );
    assert.equal(messages.meta.title, 'Codex Workspace Bridge');
    assert.equal(typeof messages.meta.description, 'string');
    assert.ok(messages.meta.description.length > 0);
  }
});

test('status RPC enforces owner identity, read-only status, and hides paths', async (t) => {
  const base = await makeTempDir(t);
  const home = await makeDir(base, 'home', 0o700);
  const rootA = await makeDir(base, 'alpha');
  const rootB = await makeDir(base, 'beta');
  const rootC = await makeDir(base, 'gamma');
  const rootD = await makeDir(base, 'delta');
  const rootE = await makeDir(base, 'epsilon');
  const rootF = await makeDir(base, 'zeta');
  const missing = path.join(base, 'missing');

  const registry = new FakeRegistry([
    { id: 'ws-a', path: rootA, title: 'Alpha' },
    { id: 'ws-b', path: rootB, title: 'Beta' },
    { id: 'ws-c', path: rootC, title: 'Gamma' },
    { id: 'ws-d', path: rootD, title: 'Delta' },
    { id: 'ws-e', path: rootE, title: 'Epsilon' },
    { id: 'ws-f', path: rootF, title: 'Zeta' },
    { id: 'ws-m', path: missing, title: 'Missing' },
  ]);

  const calls = [];
  const execFileImpl = async (file, args, options) => {
    calls.push({ file, args, options });
    if (options.cwd === rootA) return { stdout: JSON.stringify(statusFor(rootA)), stderr: '' };
    if (options.cwd === rootB) {
      return {
        stdout: JSON.stringify(
          statusFor(rootB, { level: 'high', rules_match: false, archived: true }),
        ),
        stderr: '',
      };
    }
    if (options.cwd === rootC) throw new Error('bridge status failed');
    if (options.cwd === rootE) {
      return {
        stdout: JSON.stringify(statusFor(rootE, { level: 'high', rules_match: true })),
        stderr: '',
      };
    }
    if (options.cwd === rootF) {
      return {
        stdout: JSON.stringify(
          statusFor(rootF, { level: 'low', rules_match: true, archived: true }),
        ),
        stderr: '',
      };
    }
    return { stdout: JSON.stringify(statusFor(rootA, { level: 'low' })), stderr: '' };
  };

  const inspect = createBridgeStatusInspector({ homeDir: home, execFileImpl });
  let nowMs = 1_700_000_000_000;
  let lastRequestAt = null;
  let serviceState = { running: true, state: 'running' };
  const service = createStatusService({
    registry,
    inspect,
    cacheTtlMs: 1000,
    maxConcurrency: 2,
    now: () => nowMs,
    getServiceState: () => serviceState,
    getLastRequestAt: () => lastRequestAt,
  });
  const handler = createWorkspaceStatusRpcHandler(service);
  const owner = { principal: { kind: 'owner' } };

  for (const peer of [
    undefined,
    null,
    {},
    { principal: null },
    { principal: { kind: 'guest' } },
    { principal: { kind: 'member' } },
    { principal: { kind: 'Owner' } },
  ]) {
    const denied = await handler('status', {}, undefined, peer);
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, 'FORBIDDEN');
  }
  assert.equal(calls.length, 0);
  assert.equal(registry.listCalls, 0);

  const withPath = await handler('status', { root: rootA }, undefined, owner);
  assert.equal(withPath.ok, false);
  assert.equal(withPath.error.code, 'INVALID_REQUEST');
  const withPathArray = await handler('status', [rootA], undefined, owner);
  assert.equal(withPathArray.ok, false);
  assert.equal(withPathArray.error.code, 'INVALID_REQUEST');
  const unknownEndpoint = await handler('other', {}, undefined, owner);
  assert.equal(unknownEndpoint.ok, false);
  assert.equal(unknownEndpoint.error.code, 'NOT_FOUND');
  assert.equal(calls.length, 0);

  const result = await handler('status', {}, undefined, owner);
  assert.equal(result.ok, true);
  const value = result.value;
  assert.deepEqual(value.service, { running: true, state: 'running' });
  assert.equal(value.lastRequestAt, null);
  assert.equal(value.workspaces.length, 6);
  assert.deepEqual(
    value.workspaces.map((workspace) => workspace.title),
    ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'],
  );
  const [alpha, beta, gamma, delta, epsilon, zeta] = value.workspaces;
  assert.equal(alpha.priority, 'medium');
  assert.equal(alpha.archived, false);
  assert.equal(alpha.unregistered, false);
  assert.equal(beta.priority, null);
  assert.equal(beta.archived, true);
  assert.equal(beta.unregistered, true);
  assert.equal(gamma.priority, null);
  assert.equal(gamma.archived, false);
  assert.equal(gamma.unregistered, true);
  assert.equal(delta.priority, null);
  assert.equal(delta.unregistered, true);
  assert.equal(epsilon.archived, false);
  assert.equal(epsilon.priority, 'high');
  assert.equal(epsilon.unregistered, false);
  assert.equal(zeta.priority, 'low');
  assert.equal(zeta.archived, true);
  assert.equal(zeta.unregistered, false);
  assert.ok(
    value.workspaces.every(
      (workspace) =>
        typeof workspace.key === 'string' &&
        workspace.key.length === 16 &&
        !('path' in workspace) &&
        !('root' in workspace),
    ),
  );
  const serialized = JSON.stringify(value);
  for (const root of [rootA, rootB, rootC, rootD, rootE, rootF, missing, base, home]) {
    assert.equal(serialized.includes(root), false, `payload must not include ${root}`);
  }

  assert.equal(calls.length, 6);
  assert.ok(
    calls.every(
      (call) =>
        call.file === FIXED_PYTHON &&
        call.options.shell === false &&
        call.args[0] === '-I' &&
        call.args[1] === '-B' &&
        call.args[2] === '-X' &&
        call.args[3] === 'utf8' &&
        call.args[4] === path.join(home, '.codex', 'skills', 'dsh-bridge', 'scripts', 'bridge.py') &&
        call.args[5] === 'status',
    ),
  );

  const cached = await handler('status', {}, undefined, owner);
  assert.equal(cached.ok, true);
  assert.equal(calls.length, 6);

  nowMs += 1001;
  lastRequestAt = 1_700_000_123_456;
  serviceState = { running: false, state: 'stopped' };
  const refreshed = await handler('status', {}, undefined, owner);
  assert.equal(refreshed.ok, true);
  assert.equal(calls.length, 12);
  assert.equal(refreshed.value.lastRequestAt, new Date(1_700_000_123_456).toISOString());
  assert.deepEqual(refreshed.value.service, { running: false, state: 'stopped' });
});

test('status queries use bounded concurrency', async (t) => {
  const base = await makeTempDir(t);
  const home = await makeDir(base, 'home', 0o700);
  const roots = [];
  for (let index = 0; index < 6; index += 1) {
    roots.push(await makeDir(base, `project-${index}`));
  }
  const registry = new FakeRegistry(
    roots.map((root, index) => ({ id: `ws-${index}`, path: root, title: `Project ${index}` })),
  );
  let active = 0;
  let maxActive = 0;
  const inspect = async (root) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      await delay(15);
      return { registered: true, priority: 'medium', archived: false };
    } finally {
      active -= 1;
    }
  };
  const service = createStatusService({
    registry,
    inspect,
    homeDir: home,
    maxConcurrency: 2,
  });
  const status = await service.getStatus();
  assert.equal(status.workspaces.length, 6);
  assert.equal(maxActive, 2);
});

test('socket successes update last MCP request time and real service state', async (t) => {
  const base = await makeTempDir(t);
  const home = await makeDir(base, 'home', 0o700);
  const root = await makeDir(base, 'project');
  const registry = new FakeRegistry();
  const successes = [];
  const server = await startWorkspaceServer({
    registry,
    authorize: async () => {},
    homeDir: home,
    onSuccess: (event) => successes.push(event),
  });
  t.after(() => server.close());

  assert.equal(server.isRunning(), true);
  assert.equal(server.getLastSuccessAt(), null);

  const invalid = JSON.parse(
    (await sendSocketLine(server.socketPath, '{bad json\n')).trim(),
  );
  assert.equal(invalid.error.code, 'INVALID_REQUEST');
  assert.equal(server.getLastSuccessAt(), null);
  assert.equal(successes.length, 0);

  const first = JSON.parse(
    (await sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n`)).trim(),
  );
  assert.equal(first.created, true);
  const firstAt = server.getLastSuccessAt();
  assert.equal(typeof firstAt, 'number');
  assert.equal(successes.length, 1);
  assert.equal(successes[0].at, firstAt);
  assert.equal(successes[0].result.id, first.id);
  assert.ok(Array.isArray(registry.createCalls) && registry.createCalls.length === 1);

  await delay(2);
  const second = JSON.parse(
    (await sendSocketLine(server.socketPath, `${JSON.stringify({ root })}\n`)).trim(),
  );
  assert.equal(second.created, false);
  assert.ok(server.getLastSuccessAt() >= firstAt);
  assert.equal(successes.length, 2);

  await server.close();
  assert.equal(server.isRunning(), false);
});

test('host apply registers owner-only RPC status and cleans up on dispose', async (t) => {
  const base = await makeTempDir(t);
  const home = await makeDir(base, 'home', 0o700);
  const indexUrl = pathToFileURL(path.join(PROJECT_ROOT, 'index.js')).href;
  const script = `
    import * as plugin from ${JSON.stringify(indexUrl)};
    const handlers = new Map();
    let disposeHandler = null;
    const ctx = {
      workspaceRegistry: { list: async () => [], create: async () => ({}) },
      connection: {
        rpc: {
          handle(service, handler) {
            handlers.set(service, handler);
            return () => { handlers.delete(service); };
          },
        },
      },
      on(event, handler) {
        if (event === 'dispose') disposeHandler = handler;
      },
    };
    await plugin.apply(ctx);
    const handler = handlers.get('/codex-workspace-bridge');
    const forbidden = await handler('status', {}, undefined, { principal: { kind: 'guest' } });
    const missingPeer = await handler('status', {}, undefined, null);
    const result = await handler('status', {}, undefined, { principal: { kind: 'owner' } });
    const disposedBefore = handlers.has('/codex-workspace-bridge');
    await disposeHandler();
    const disposedAfter = handlers.has('/codex-workspace-bridge');
    // A real Cordis scope tears down effect disposers without emitting 'dispose'.
    ctx.effect = register => { disposeHandler = register(); };
    ctx.on = () => { throw Error('legacy callback used'); };
    for (let reload = 0; reload < 2; reload++) {
      await plugin.apply(ctx);
      await disposeHandler();
    }
    console.log(JSON.stringify({ forbidden, missingPeer, result, disposedBefore, disposedAfter }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(child.status, 0, `stderr=${child.stderr}`);
  assert.equal(child.stderr, '');
  const output = JSON.parse(child.stdout.trim().split('\n').pop());
  assert.equal(output.forbidden.ok, false);
  assert.equal(output.forbidden.error.code, 'FORBIDDEN');
  assert.equal(output.missingPeer.ok, false);
  assert.equal(output.missingPeer.error.code, 'FORBIDDEN');
  assert.equal(output.result.ok, true);
  assert.deepEqual(output.result.value.service, { running: true, state: 'running' });
  assert.equal(output.result.value.lastRequestAt, null);
  assert.deepEqual(output.result.value.workspaces, []);
  assert.equal(output.disposedBefore, true);
  assert.equal(output.disposedAfter, false);
  await assert.rejects(lstat(path.join(home, '.local', 'state', 'dsh-workspace', 'socket')), {
    code: 'ENOENT',
  });
});

function createHookReact() {
  const hooks = [];
  let cursor = 0;
  let pendingEffects = [];

  function sameDeps(previous, next) {
    if (!previous || !next || previous.length !== next.length) return false;
    return previous.every((value, index) => Object.is(value, next[index]));
  }

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children };
    },
    useState(initial) {
      const index = cursor;
      cursor += 1;
      if (!(index in hooks)) {
        hooks[index] = {
          value: typeof initial === 'function' ? initial() : initial,
        };
      }
      const setValue = (next) => {
        const hook = hooks[index];
        hook.value = typeof next === 'function' ? next(hook.value) : next;
      };
      return [hooks[index].value, setValue];
    },
    useRef(initial) {
      const index = cursor;
      cursor += 1;
      if (!(index in hooks)) hooks[index] = { current: initial };
      return hooks[index];
    },
    useCallback(fn, deps) {
      const index = cursor;
      cursor += 1;
      if (!hooks[index] || !sameDeps(hooks[index].deps, deps)) {
        hooks[index] = { fn, deps };
      }
      return hooks[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor;
      cursor += 1;
      if (!hooks[index] || !sameDeps(hooks[index].deps, deps)) {
        hooks[index] = { deps, fn, cleanup: null, isEffect: true };
        pendingEffects.push(index);
      }
    },
  };

  function render(Component) {
    cursor = 0;
    pendingEffects = [];
    const tree = Component();
    const effects = pendingEffects;
    pendingEffects = [];
    for (const index of effects) {
      const hook = hooks[index];
      if (hook.cleanup) hook.cleanup();
      const cleanup = hook.fn();
      hook.cleanup = typeof cleanup === 'function' ? cleanup : null;
    }
    return tree;
  }

  function cleanup() {
    for (const hook of hooks) {
      if (hook && hook.cleanup) {
        hook.cleanup();
        hook.cleanup = null;
      }
    }
  }

  return { React, render, cleanup };
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node === 'object') return collectText(node.children);
  return '';
}

test('client registers the bundle config panel and reads status over RPC', async (t) => {
  const source = await readFile(path.join(PROJECT_ROOT, 'client', 'client.js'), 'utf8');
  const pkg = JSON.parse(await readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  let loaded = null;
  const stored = new Map();
  const storage = {
    getItem(key) {
      return stored.has(key) ? stored.get(key) : null;
    },
    setItem(key, value) {
      stored.set(key, String(value));
    },
  };
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(config) {
          loaded = config;
        },
      },
      localStorage: storage,
    },
    AbortController: class {
      constructor() {
        this.signal = { aborted: false };
      }
      abort() {
        this.signal.aborted = true;
      }
    },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  vm.runInNewContext(source, sandbox, { filename: 'client/client.js' });
  assert.ok(loaded);
  assert.equal(loaded.id, pkg.name);
  assert.equal(typeof loaded.factory, 'function');

  const harness = createHookReact();
  const plugin = loaded.factory((request) => {
    assert.equal(request, 'react');
    return harness.React;
  });
  assert.equal(plugin.name, 'codex-workspace-bridge');
  assert.deepEqual(Array.from(plugin.inject), ['connection', 'slots', 'remote', 'remote.pluginManager']);
  assert.equal(typeof plugin.apply, 'function');

  const rpcCalls = [];
  const injectCalls = [];
  const registerCalls = [];
  const installs = [];
  const ctx = {
    remote: {pluginManager:{async updateBundle(...args) {
      installs.push(args);
      return {ok:true, value:{step:'install',result:{application:'restart-required'}}};
    }}},

    connection: {
      rpc: {
        call(...args) {
          if (args[1] === 'release') return Promise.resolve({ok:true,
            value:{current:'0.3.1',latest:'0.4.0',commit:'a'.repeat(40)}});
          rpcCalls.push(args);
          return Promise.resolve({
            ok: true,
            value: {
              checkedAt: '2025-01-01T00:00:00.000Z',
              service: { running: true, state: 'running' },
              lastRequestAt: null,
              workspaces: [
                {
                  key: 'k1',
                  title: 'Alpha',
                  priority: 'medium',
                  archived: false,
                  unregistered: false,
                },
                {
                  key: 'k2',
                  title: 'Beta',
                  priority: 'high',
                  archived: true,
                  unregistered: true,
                },
              ],
            },
          });
        },
      },
    },
    slots: {
      inject(name, callback) {
        injectCalls.push(name);
        return callback();
      },
      register(meta, Component) {
        registerCalls.push({ meta, Component });
        return () => {};
      },
    },
  };
  plugin.apply(ctx);
  assert.deepEqual([...injectCalls], ['plugins.bundle.config']);
  assert.equal(registerCalls.length, 1);
  assert.equal(registerCalls[0].meta.name, 'plugins.bundle.config');
  assert.equal(registerCalls[0].meta.key, 'codex-workspace-bridge');
  const Component = registerCalls[0].Component;
  assert.equal(typeof Component, 'function');

  t.after(() => harness.cleanup());
  harness.render(Component);
  await delay(0);
  const tree = harness.render(Component);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0][0], '/codex-workspace-bridge');
  assert.equal(rpcCalls[0][1], 'status');
  assert.deepEqual(Object.keys(rpcCalls[0][2]), []);
  assert.ok(rpcCalls[0][3] && 'aborted' in rpcCalls[0][3]);

  const text = collectText(tree);
  assert.match(text, /更新至 v0.4.0/);
  assert.equal(installs.length, 0);
  function button(node) {
    if (node?.type === 'button' && collectText(node).includes('更新至')) return node;
    return node?.children?.map(button).find(Boolean);
  }
  const action = button(tree).props.onClick;
  await Promise.all([action(),action()]);
  assert.equal(installs.length, 1);
  assert.equal(installs[0][0], 'codex-workspace-bridge');
  assert.equal(installs[0][1], '0.4.0');
  assert.equal(installs[0][2].spec,'github:wyf-1116/codex-workspace-bridge#'+'a'.repeat(40));
  assert.match(collectText(harness.render(Component)), /重启 Harness 生效/);
  assert.ok(text.includes('Codex Workspace Bridge'));
  assert.ok(text.includes('工作区服务运行中'));
  assert.ok(text.includes('无请求'));
  assert.ok(text.includes('Alpha'));
  assert.ok(text.includes('Beta'));
  assert.ok(text.includes('高优先级'));
  assert.ok(text.includes('已归档'));
  assert.ok(text.includes('未登记'));
  assert.equal(text.includes('工作区（2/2）'), true);

  const preferences = JSON.parse(stored.get('codex-workspace-bridge:display-preferences'));
  assert.deepEqual(Object.keys(preferences).sort(), ['autoRefreshMs', 'hiddenKeys']);
  assert.equal(preferences.autoRefreshMs, 30000);
  assert.deepEqual(preferences.hiddenKeys, []);
});

test('update panel exposes only public status fields', async (t) => {
  const home = await mkdtemp(path.join(TEMP_BASE, 'cwb-update-'));
  t.after(() => rm(home, {recursive:true, force:true}));
  const state = path.join(home, '.local/state/codex-workspace-bridge');
  await mkdir(state, {recursive:true});
  const {writeFile} = await import('node:fs/promises');
  await writeFile(path.join(state, 'updates.json'), JSON.stringify({
    enabled: true, version: '0.3.0', latest: 'v0.3.0', result:'ok', error:'sensitive',
  }));
  const service = createStatusService({homeDir:home, registry:{list:async () => []}});
  const {updates} = await service.getStatus();
  assert.deepEqual(updates, {enabled:true,version:'0.3.0', latest:'v0.3.0', result:'ok',
    checked:null, channel:'Stable'});
});

test('stable check is cached, coalesced and never selects a downgrade or foreign spec', async () => {
  const {selectRelease,releaseChecker} = await import('../lib/releases.js');
  const stable = {draft:false, prerelease:false, tag_name:'v0.10.0', target_commitish:'a'.repeat(40)};
  assert.equal(selectRelease(stable,'0.9.9').commit, stable.target_commitish);
  assert.equal(selectRelease(stable,'0.10.0').commit, null);
  assert.equal(selectRelease(stable,'1.0.0').commit, null);
  for (const bad of [{draft:true},{prerelease:true},{target_commitish:'main'},{tag_name:'v1.0.0-alpha'}]) {
    assert.throws(() => selectRelease({...stable,...bad}));
  }
  let calls = 0;
  const check = releaseChecker(async () => {calls++;return {ok:true,json:async()=>stable};});
  await Promise.all([check(),check()]);
  assert.equal((await check()).latest,'0.10.0');
  assert.equal(calls,1);
  assert.equal((await releaseChecker(async()=>{throw Error();})()).latest,null);
});

test('native status ignores stale scheduler information', async (t) => {
  const home = await mkdtemp(path.join(TEMP_BASE, 'cwb-native-'));
  t.after(() => rm(home, {recursive:true,force:true}));
  const {writeFile} = await import('node:fs/promises');
  const state = path.join(home,'.local/state/codex-workspace-bridge');
  await mkdir(state,{recursive:true});
  await writeFile(path.join(state,'native.json'),'{}');
  await writeFile(path.join(state,'updates.json'),'{"enabled":false}');
  for (const version of ['0.9.9','0.10.0']) {
    const dir = path.join(home,'.codex/plugins/cache/wyf-bridge/dsh-bridge',version,'.codex-plugin');
    await mkdir(dir,{recursive:true});
    await writeFile(path.join(dir,'plugin.json'), JSON.stringify({name:'dsh-bridge',version}));
  }
  const status = createStatusService({homeDir:home,registry:{list:async()=>[]}});
  assert.deepEqual((await status.getStatus()).updates,{native:true,version:'0.10.0'});
});
