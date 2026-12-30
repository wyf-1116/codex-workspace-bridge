import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

import {readFileSync} from 'node:fs';
export const runtimeDir = path.join(os.homedir(), '.local', 'state', 'codex-workspace-bridge');
function interpreter() {
  try {
    const {python} = JSON.parse(readFileSync(path.join(runtimeDir,'runtime.json'),'utf8'));
    if (typeof python === 'string' && path.isAbsolute(python)) return python;
  } catch {}
  return process.platform === 'win32' ? path.join(runtimeDir,'python.exe') : '/opt/homebrew/bin/python3';
}
export const FIXED_PYTHON = interpreter();
export const MAX_ROOT_BYTES = 2048;
const AUTH_TIMEOUT_MS = 5000;
const AUTH_MAX_BUFFER = 64 * 1024;
const ALLOWED_LEVELS = new Set(['medium', 'low']);
const DISPLAY_LEVELS = new Set(['low', 'medium', 'high']);

export class WorkspaceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
  }
}

export async function validateRoot(rawRoot) {
  if (typeof rawRoot !== 'string' || rawRoot.length === 0) {
    throw new WorkspaceError('INVALID_ROOT', 'root must be a non-empty string');
  }
  if (Buffer.byteLength(rawRoot, 'utf8') > MAX_ROOT_BYTES) {
    throw new WorkspaceError('INVALID_ROOT', 'root is too long');
  }
  if (!path.isAbsolute(rawRoot) || (process.platform === 'win32' && !/^[A-Za-z]:\\/.test(rawRoot))) {
    throw new WorkspaceError('INVALID_ROOT', 'root must be an absolute path');
  }
  if (rawRoot.includes('\0') || /[\r\n]/.test(rawRoot)) {
    throw new WorkspaceError('INVALID_ROOT', 'root contains invalid characters');
  }
  if (path.resolve(rawRoot) !== rawRoot) {
    throw new WorkspaceError('INVALID_ROOT', 'root must be a canonical absolute path');
  }

  let stats;
  try {
    stats = await lstat(rawRoot);
  } catch {
    throw new WorkspaceError('INVALID_ROOT', 'root directory does not exist');
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new WorkspaceError('INVALID_ROOT', 'root must be an existing directory, not a symlink');
  }

  let resolved;
  try {
    resolved = await realpath(rawRoot);
  } catch {
    throw new WorkspaceError('INVALID_ROOT', 'root directory cannot be resolved');
  }
  if (resolved !== rawRoot) {
    throw new WorkspaceError('INVALID_ROOT', 'root must be an existing canonical absolute path');
  }
  return resolved;
}

export function isArchivedStatus(status) {
  if (Object.hasOwn(status, 'archived') && status.archived !== false) return true;
  if (Object.hasOwn(status, 'archived_at') && status.archived_at != null) return true;
  if (Object.hasOwn(status, 'archivedAt') && status.archivedAt != null) return true;
  if (status.status === 'archived' || status.state === 'archived') return true;
  return false;
}

function isUnarchived(status) {
  return !isArchivedStatus(status);
}

export function parseBridgeStatus(stdout, expectedRoot) {
  let status;
  try {
    status = JSON.parse(String(stdout).trim());
  } catch {
    throw new WorkspaceError('UNAUTHORIZED', 'authorization status is not valid JSON');
  }
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    throw new WorkspaceError('UNAUTHORIZED', 'authorization status must be a JSON object');
  }
  if (status.root !== expectedRoot) {
    throw new WorkspaceError('UNAUTHORIZED', 'authorization root does not match');
  }
  if (!ALLOWED_LEVELS.has(status.level)) {
    throw new WorkspaceError('UNAUTHORIZED', 'workspace priority is not allowed');
  }
  if (status.rules_match !== true) {
    throw new WorkspaceError('UNAUTHORIZED', 'rules_match must be true');
  }
  if (!isUnarchived(status)) {
    throw new WorkspaceError('UNAUTHORIZED', 'workspace is archived');
  }
  return status;
}

export function createBridgeAuthorizer({
  homeDir = os.homedir(),
  execFileImpl = execFileAsync,
} = {}) {
  const scriptPath = path.join(homeDir, '.codex', 'skills', 'dsh-bridge', 'scripts', 'bridge.py');
  return async function authorize(root) {
    let result;
    try {
      result = await execFileImpl(
        FIXED_PYTHON,
        ['-I', '-B', '-X', 'utf8', scriptPath, 'status'],
        {
          cwd: root,
          shell: false,
          timeout: AUTH_TIMEOUT_MS,
          maxBuffer: AUTH_MAX_BUFFER,
          encoding: 'utf8',
          windowsHide: true,
        },
      );
    } catch {
      throw new WorkspaceError('UNAUTHORIZED', 'authorization status command failed');
    }
    parseBridgeStatus(result.stdout, root);
    return root;
  };
}

function emptyBridgeStatus() {
  return { registered: false, priority: null, archived: false, rulesMatch: false };
}

export function createBridgeStatusInspector({
  homeDir = os.homedir(),
  execFileImpl = execFileAsync,
} = {}) {
  const scriptPath = path.join(homeDir, '.codex', 'skills', 'dsh-bridge', 'scripts', 'bridge.py');
  return async function inspectBridgeStatus(root) {
    let result;
    try {
      result = await execFileImpl(
        FIXED_PYTHON,
        ['-I', '-B', '-X', 'utf8', scriptPath, 'status'],
        {
          cwd: root,
          shell: false,
          timeout: AUTH_TIMEOUT_MS,
          maxBuffer: AUTH_MAX_BUFFER,
          encoding: 'utf8',
          windowsHide: true,
        },
      );
    } catch {
      return emptyBridgeStatus();
    }

    let status;
    try {
      status = JSON.parse(String(result.stdout).trim());
    } catch {
      return emptyBridgeStatus();
    }
    if (!status || typeof status !== 'object' || Array.isArray(status)) {
      return emptyBridgeStatus();
    }
    if (status.root !== root) {
      return emptyBridgeStatus();
    }
    const rulesMatch = status.rules_match === true;
    const validPriority = DISPLAY_LEVELS.has(status.level);
    const registered = rulesMatch && validPriority;
    const priority = registered ? status.level : null;
    return {
      registered,
      priority,
      archived: isArchivedStatus(status),
      rulesMatch,
    };
  };
}

function validId(id) {
  return typeof id === 'string' && id.length > 0;
}

// Harness 0.4 stores the main directory on the default environment.
export function workspaceRoot(registry, workspace) {
  if (workspace?.defaultEnvironmentId == null) return workspace?.path;
  try {
    return registry.environments.mainDirectory(workspace.defaultEnvironmentId);
  } catch {
    return undefined;
  }
}

function isExactWorkspace(registry, workspace, root) {
  return Boolean(workspace) && validId(workspace.id) && workspaceRoot(registry, workspace) === root;
}

async function findExisting(registry, root) {
  const listed = await registry.list();
  if (!Array.isArray(listed)) {
    throw new WorkspaceError('INTERNAL', 'workspace registry returned an invalid list');
  }
  const listedMatch = listed.find((workspace) => isExactWorkspace(registry, workspace, root));
  if (listedMatch) return listedMatch;

  if (typeof registry.resolveByPath === 'function') {
    const resolved = await registry.resolveByPath(root);
    if (isExactWorkspace(registry, resolved, root)) return resolved;
  }
  return null;
}

async function readRootIdentity(root) {
  let stats;
  try {
    stats = await lstat(root, { bigint: true });
  } catch {
    throw new WorkspaceError('INVALID_ROOT', 'root directory is no longer available');
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new WorkspaceError('INVALID_ROOT', 'root must remain an existing directory, not a symlink');
  }
  return { dev: stats.dev, ino: stats.ino };
}

async function assertRootUnchanged(root, identity) {
  let resolved;
  try {
    resolved = await realpath(root);
  } catch {
    throw new WorkspaceError('INVALID_ROOT', 'root changed during authorization');
  }
  if (resolved !== root) {
    throw new WorkspaceError('INVALID_ROOT', 'root must remain an existing canonical absolute path');
  }
  const current = await readRootIdentity(root);
  if (current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new WorkspaceError('INVALID_ROOT', 'root changed during authorization');
  }
}

export function createWorkspaceEnsurer({ registry, authorize } = {}) {
  if (!registry || typeof registry.list !== 'function' || typeof registry.create !== 'function') {
    throw new TypeError('workspaceRegistry with list() and create(path) is required');
  }
  if (typeof authorize !== 'function') {
    throw new TypeError('authorize(root) must be a function');
  }

  let tail = Promise.resolve();

  async function ensureOnce(rawRoot) {
    const root = await validateRoot(rawRoot);
    const identity = await readRootIdentity(root);
    await authorize(root);

    const existing = await findExisting(registry, root);
    if (existing) {
      return { id: existing.id, root, created: false };
    }

    await assertRootUnchanged(root, identity);

    let workspace;
    try {
      workspace = await registry.create(root);
    } catch (error) {
      const raced = await findExisting(registry, root).catch(() => null);
      if (raced) return { id: raced.id, root, created: false };
      throw error;
    }
    if (!workspace || !validId(workspace.id)) {
      throw new WorkspaceError('INTERNAL', 'workspace registry returned an invalid workspace');
    }
    if (workspaceRoot(registry, workspace) !== root) {
      throw new WorkspaceError('INTERNAL', 'workspace registry returned an unexpected workspace path');
    }
    return { id: workspace.id, root, created: true };
  }

  function ensure(rawRoot) {
    const operation = tail.then(() => ensureOnce(rawRoot));
    tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  function drain() {
    return tail;
  }

  return { ensure, drain };
}
