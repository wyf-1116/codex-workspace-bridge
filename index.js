import { startSessionLinks } from './lib/session-links.js';
import os from 'node:os';
import { startPipe } from './lib/pipe.js';

import { startWorkspaceServer } from './lib/socket-server.js';
import {
  createStatusService,
  createWorkspaceStatusRpcHandler,
} from './lib/status.js';

export const name = 'dsh-workspace';
export const inject = ['workspaceRegistry', 'connection', 'webServer'];

export const RPC_SERVICE = '/codex-workspace-bridge';

export function apply(ctx) {
  if (!ctx || (typeof ctx.effect !== 'function' && typeof ctx.on !== 'function')) {
    throw new TypeError('plugin context with cleanup support is required');
  }
  if (!ctx.workspaceRegistry) {
    throw new TypeError('workspaceRegistry is required');
  }
  if (!ctx.connection || !ctx.connection.rpc || typeof ctx.connection.rpc.handle !== 'function') {
    throw new TypeError('connection.rpc.handle() is required');
  }

  let stopLinks;
  let disposed = false;
  let server = null;
  let serviceState = 'starting';
  let serviceFailed = false;
  let lastSuccessAt = null;
  const homeDir = os.homedir();

  function getServiceState() {
    if (disposed || serviceState === 'stopped') {
      return { running: false, state: 'stopped' };
    }
    if (serviceFailed) {
      return { running: false, state: 'error' };
    }
    if (server && typeof server.isRunning === 'function') {
      const running = server.isRunning();
      return { running, state: running ? 'running' : 'stopped' };
    }
    return { running: false, state: 'starting' };
  }

  const statusService = createStatusService({
    registry: ctx.workspaceRegistry,
    homeDir,
    getServiceState,
    getLastRequestAt: () => {
      const socketTime = server && typeof server.getLastSuccessAt === 'function'
        ? server.getLastSuccessAt()
        : null;
      return socketTime ?? lastSuccessAt;
    },
  });
  const disposeRpc = ctx.connection.rpc.handle(
    RPC_SERVICE,
    createWorkspaceStatusRpcHandler(statusService),
  );

  async function startTransport() {
    if (process.platform === 'win32') {
      const pipe = await startPipe(ctx, () => { lastSuccessAt = Date.now(); });
      // startPipe owns cleanup via the Cordis disposal hook.
      return { isRunning: () => pipe.listening, close: async () => {} };
    }
    return startWorkspaceServer({
    registry: ctx.workspaceRegistry,
    homeDir,
    onSuccess: ({ at }) => {
      lastSuccessAt = at;
    },
    });
  }
  const ready = startTransport().then(async (started) => {
    server = started;
    if (disposed) {
      serviceState = 'stopped';
      await started.close();
    } else {
      serviceState = 'running';
      stopLinks = startSessionLinks(ctx.workspaceRegistry, homeDir);
    }
    return started;
  }).catch((error) => {
    serviceFailed = true;
    serviceState = 'error';
    throw error;
  });
  ready.catch(() => {});

  const cleanup = async () => {
    disposed = true;
    serviceState = 'stopped';
    await stopLinks?.();
    try {
      if (typeof disposeRpc === 'function') {
        await disposeRpc();
      } else if (disposeRpc && typeof disposeRpc.then === 'function') {
        const resolved = await disposeRpc;
        if (typeof resolved === 'function') await resolved();
      }
    } catch {
      // Disposal should continue even if the RPC handle is already gone.
    }
    try {
      const started = server ?? (await ready);
      await started.close();
    } catch {
      // Startup failures are surfaced through the ready promise.
    }
  };
  // Current Cordis scopes own their disposers via effect(), not an emitted event.
  if (typeof ctx.effect === 'function') ctx.effect(() => cleanup);
  else ctx.on('dispose', cleanup);

  return ready;
}

export { startWorkspaceServer } from './lib/socket-server.js';
export {
  createBridgeStatusInspector,
  isArchivedStatus,
  WorkspaceError,
  createBridgeAuthorizer,
  createWorkspaceEnsurer,
  parseBridgeStatus,
  validateRoot,
} from './lib/workspace.js';
export {
  createStatusService,
  createWorkspaceStatusRpcHandler,
  DEFAULT_STATUS_CACHE_TTL_MS,
  MAX_STATUS_CONCURRENCY,
} from './lib/status.js';
