import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import {
  WorkspaceError,
  createBridgeAuthorizer,
  createWorkspaceEnsurer,
} from './workspace.js';

export const MAX_LINE_BYTES = 4096;
const REQUEST_TIMEOUT_MS = 10000;

function securityError(message) {
  return new WorkspaceError('SOCKET_SECURITY', message);
}

function assertPrivateOwner(stats, uid, label) {
  if (stats.isSymbolicLink()) {
    throw securityError(`${label} must not be a symlink`);
  }
  if (stats.uid !== uid) {
    throw securityError(`${label} is not owned by the current user`);
  }
}

async function prepareSocketDirectory(homeDir) {
  const uid = process.geteuid();
  const home = path.resolve(homeDir);
  let homeStats;
  try {
    homeStats = await lstat(home);
  } catch {
    throw securityError('home directory does not exist');
  }
  assertPrivateOwner(homeStats, uid, 'home directory');
  if (!homeStats.isDirectory()) {
    throw securityError('home directory is not a directory');
  }

  let current = home;
  const parts = [
    ['.local', false],
    ['state', false],
    ['dsh-workspace', true],
  ];
  for (const [part, exactPrivate] of parts) {
    current = path.join(current, part);
    let stats = null;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw securityError(`${part} cannot be inspected`);
    }
    if (!stats) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw securityError(`${part} cannot be created`);
      }
      try {
        stats = await lstat(current);
      } catch {
        throw securityError(`${part} cannot be inspected`);
      }
    }
    assertPrivateOwner(stats, uid, part);
    if (!stats.isDirectory()) {
      throw securityError(`${part} is not a directory`);
    }
    const mode = stats.mode & 0o777;
    if (exactPrivate) {
      if (mode !== 0o700) {
        throw securityError(`${part} must have mode 0700`);
      }
    } else if ((mode & 0o022) !== 0) {
      throw securityError(`${part} must not be group or world writable`);
    }
  }
  return current;
}

function probeSocket(socketPath) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ path: socketPath });
    const finish = (state) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(state);
    };
    socket.setTimeout(500, () => finish('timeout'));
    socket.once('connect', () => finish('alive'));
    socket.once('error', (error) => {
      const code = error && error.code;
      if (code === 'ECONNREFUSED' || code === 'ENOENT') finish('stale');
      else finish('error');
    });
  });
}

async function prepareSocketPath(socketPath) {
  const uid = process.geteuid();
  let stats;
  try {
    stats = await lstat(socketPath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw securityError('socket path cannot be inspected');
  }
  assertPrivateOwner(stats, uid, 'socket');
  if (!stats.isSocket()) {
    throw securityError('socket path must be a Unix socket');
  }
  if ((stats.mode & 0o777) !== 0o600) {
    throw securityError('socket must have mode 0600');
  }
  const state = await probeSocket(socketPath);
  if (state === 'alive' || state === 'timeout') {
    throw new WorkspaceError('SOCKET_IN_USE', 'socket is already in use');
  }
  if (state !== 'stale') {
    throw securityError('existing socket cannot be checked safely');
  }
  try {
    await unlink(socketPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw securityError('stale socket cannot be removed');
  }
}

function parseRequestLine(buffer) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new WorkspaceError('INVALID_REQUEST', 'request must be valid UTF-8');
  }
  let request;
  try {
    request = JSON.parse(text);
  } catch {
    throw new WorkspaceError('INVALID_REQUEST', 'request must be valid JSON');
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new WorkspaceError('INVALID_REQUEST', 'request must be a JSON object');
  }
  const keys = Object.keys(request);
  if (keys.length !== 1 || keys[0] !== 'root' || typeof request.root !== 'string') {
    throw new WorkspaceError('INVALID_REQUEST', 'request must be exactly {"root": string}');
  }
  return { root: request.root };
}

function errorResponse(error) {
  if (error instanceof WorkspaceError) {
    return { error: { code: error.code, message: error.message } };
  }
  return { error: { code: 'INTERNAL', message: 'internal error' } };
}

function handleConnection(socket, ensurer, state, onSuccess) {
  if (state.closing) {
    socket.destroy();
    return;
  }
  state.sockets.add(socket);
  socket.once('close', () => state.sockets.delete(socket));

  let buffer = Buffer.alloc(0);
  let handled = false;
  let replied = false;

  socket.setTimeout(REQUEST_TIMEOUT_MS, () => {
    if (!replied) {
      replied = true;
      socket.end(`${JSON.stringify(errorResponse(new WorkspaceError('TIMEOUT', 'request timed out')))}\n`);
    } else {
      socket.destroy();
    }
  });

  const respond = (payload) => {
    if (replied) return;
    replied = true;
    socket.end(`${JSON.stringify(payload)}\n`);
  };

  socket.on('error', () => {
    socket.destroy();
  });

  socket.on('end', () => {
    if (!handled) {
      handled = true;
      respond(errorResponse(new WorkspaceError('INVALID_REQUEST', 'request line is incomplete')));
    }
  });

  socket.on('data', (chunk) => {
    if (handled || state.closing) return;
    if (buffer.length + chunk.length > MAX_LINE_BYTES) {
      handled = true;
      respond(errorResponse(new WorkspaceError('LINE_TOO_LONG', 'request line is too large')));
      return;
    }
    buffer = Buffer.concat([buffer, chunk]);
    const newline = buffer.indexOf(0x0a);
    if (newline === -1) return;
    handled = true;

    if (buffer.length > newline + 1) {
      respond(errorResponse(new WorkspaceError('INVALID_REQUEST', 'only one JSON line is allowed')));
      return;
    }

    let request;
    try {
      request = parseRequestLine(buffer.subarray(0, newline));
    } catch (error) {
      respond(errorResponse(error));
      return;
    }

    ensurer.ensure(request.root).then(
      (result) => {
        const at = Date.now();
        state.lastSuccessAt = at;
        if (typeof onSuccess === 'function') {
          try {
            onSuccess({ at, result });
          } catch {
            // Observers must not break the socket response.
          }
        }
        respond(result);
      },
      (error) => respond(errorResponse(error)),
    );
  });
}

async function removeOwnedSocket(socketPath, identity, uid) {
  let stats;
  try {
    stats = await lstat(socketPath);
  } catch {
    return;
  }
  if (
    stats.isSymbolicLink() ||
    !stats.isSocket() ||
    stats.uid !== uid ||
    stats.dev !== identity.dev ||
    stats.ino !== identity.ino
  ) {
    return;
  }
  try {
    await unlink(socketPath);
  } catch {
    // The socket may already have been removed during server close.
  }
}

export async function startWorkspaceServer({
  registry,
  authorize,
  homeDir = os.homedir(),
  onSuccess,
} = {}) {
  const home = path.resolve(homeDir);
  const authorizer = authorize ?? createBridgeAuthorizer({ homeDir: home });
  const ensurer = createWorkspaceEnsurer({ registry, authorize: authorizer });
  const socketDir = await prepareSocketDirectory(home);
  const socketPath = path.join(socketDir, 'socket');
  await prepareSocketPath(socketPath);

  const state = { closing: false, sockets: new Set(), lastSuccessAt: null };
  const server = net.createServer(
    { allowHalfOpen: true },
    (socket) => handleConnection(socket, ensurer, state, onSuccess),
  );

  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      server.once('error', onError);
      server.listen(socketPath, () => {
        server.removeListener('error', onError);
        resolve();
      });
    });
  } catch (error) {
    throw new WorkspaceError('SOCKET_ERROR', `socket listen failed: ${error.code ?? 'unknown'}`);
  }

  const uid = process.geteuid();
  let identity;
  try {
    const initialStats = await lstat(socketPath);
    if (
      initialStats.isSymbolicLink() ||
      !initialStats.isSocket() ||
      initialStats.uid !== uid
    ) {
      throw securityError('socket failed ownership verification');
    }
    identity = { dev: initialStats.dev, ino: initialStats.ino };

    await chmod(socketPath, 0o600);
    const stats = await lstat(socketPath);
    if (
      stats.isSymbolicLink() ||
      !stats.isSocket() ||
      stats.uid !== uid ||
      stats.dev !== identity.dev ||
      stats.ino !== identity.ino ||
      (stats.mode & 0o777) !== 0o600
    ) {
      throw securityError('socket failed ownership or mode verification');
    }
  } catch (error) {
    state.closing = true;
    await new Promise((resolve) => server.close(() => resolve()));
    if (identity) await removeOwnedSocket(socketPath, identity, uid);
    throw error;
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    state.closing = true;
    for (const socket of state.sockets) socket.destroy();
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
    await ensurer.drain();
    await removeOwnedSocket(socketPath, identity, uid);
  }

  return {
    socketPath,
    close,
    ensurer,
    isRunning: () => !state.closing && server.listening,
    getLastSuccessAt: () => state.lastSuccessAt,
  };
}
