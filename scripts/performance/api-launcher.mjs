import net from 'node:net';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, lstatSync, openSync, rmSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

const API_COMMAND = 'api';
const ALLOWED_API_OPTIONS = new Set(['--env-file', '--db-env-file', '--grafana', '--port']);
const FORWARDED_ENVIRONMENT_PREFIX = 'PERF_';
const MESSAGE_DELIMITER = '\n';
const MAX_REQUEST_BYTES = 64 * 1024;
// sun_path holds 108 bytes on Linux and 104 on macOS, including the terminating NUL.
const MAX_SOCKET_PATH_BYTES = process.platform === 'darwin' ? 103 : 107;
const SOCKET_MODE = 0o600;
const LOG_MODE = 0o600;
const CLI_RELATIVE_PATH = 'scripts/performance/cli.mjs';
const INVALID_LAUNCH_REQUEST = 'Invalid API launch request';
const INVALID_SOCKET_PATH = `The API launcher socket must be an absolute path of at most ${MAX_SOCKET_PATH_BYTES} bytes.`;
const SOCKET_IN_USE = 'Another API launcher is already listening on this socket.';
const SOCKET_PATH_OCCUPIED = 'The API launcher socket path exists and is not a socket.';
const REQUEST_TOO_LARGE = 'API launch request is too large';
const LAUNCHER_DISCONNECTED = 'API launcher disconnected before the API exited';
const LAUNCHER_ERROR_CODE = 'API_LAUNCHER_ERROR';
const LAUNCHER_DISCONNECTED_CODE = 'API_LAUNCHER_DISCONNECTED';
const SPAWN_FAILED_CODE = 'SPAWN_FAILED';

export function validateApiLaunchRequest(request) {
  if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error(INVALID_LAUNCH_REQUEST);
  const { root, args, logPath, environment = {} } = request;
  if (typeof root !== 'string' || !isAbsolute(root) || !existsSync(resolve(root, CLI_RELATIVE_PATH)))
    throw new Error(INVALID_LAUNCH_REQUEST);
  if (typeof logPath !== 'string' || !isAbsolute(logPath)) throw new Error(INVALID_LAUNCH_REQUEST);
  if (!Array.isArray(args) || args[0] !== API_COMMAND || args.length % 2 !== 1) throw new Error(INVALID_LAUNCH_REQUEST);
  for (let index = 1; index < args.length; index += 2) {
    const option = args[index];
    const value = args[index + 1];
    if (!ALLOWED_API_OPTIONS.has(option) || typeof value !== 'string' || value.length === 0 || value.startsWith('--'))
      throw new Error(INVALID_LAUNCH_REQUEST);
  }
  if (environment === null || typeof environment !== 'object' || Array.isArray(environment)) throw new Error(INVALID_LAUNCH_REQUEST);
  for (const [name, value] of Object.entries(environment)) {
    if (!name.startsWith(FORWARDED_ENVIRONMENT_PREFIX) || typeof value !== 'string') throw new Error(INVALID_LAUNCH_REQUEST);
  }
  return { root, args: [...args], logPath, environment: { ...environment } };
}

export function listForwardedEnvironment(environment = process.env) {
  return Object.fromEntries(
    Object.entries(environment).filter(([name, value]) => name.startsWith(FORWARDED_ENVIRONMENT_PREFIX) && typeof value === 'string'),
  );
}

function writeMessage({ connection, message }) {
  if (connection.destroyed) return;
  connection.write(`${JSON.stringify(message)}${MESSAGE_DELIMITER}`);
}

function readMessages({ connection, onMessage, onOversized }) {
  let buffered = '';
  connection.setEncoding('utf8');
  connection.on('data', (chunk) => {
    buffered += chunk;
    if (Buffer.byteLength(buffered) > MAX_REQUEST_BYTES) {
      onOversized();
      return;
    }
    let delimiterIndex = buffered.indexOf(MESSAGE_DELIMITER);
    while (delimiterIndex >= 0) {
      const line = buffered.slice(0, delimiterIndex);
      buffered = buffered.slice(delimiterIndex + 1);
      onMessage(line);
      delimiterIndex = buffered.indexOf(MESSAGE_DELIMITER);
    }
  });
}

function signalProcessGroup({ pid, signal }) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function spawnApi({ request, connection, children }) {
  const descriptor = openSync(request.logPath, 'wx', LOG_MODE);
  let child;
  try {
    child = spawn(process.execPath, ['--expose-gc', resolve(request.root, CLI_RELATIVE_PATH), ...request.args], {
      cwd: request.root,
      env: { ...process.env, ...request.environment },
      // A separate process group lets the controller stop the API and its bootstrap child together.
      detached: true,
      stdio: ['ignore', descriptor, descriptor],
    });
  } finally {
    closeSync(descriptor);
  }
  child.once('error', (error) => {
    if (child.pid !== undefined) return;
    writeMessage({ connection, message: { type: 'error', code: error.code ?? SPAWN_FAILED_CODE, message: error.message } });
    connection.end();
  });
  if (child.pid === undefined) return;
  children.add(child);
  writeMessage({ connection, message: { type: 'started', pid: child.pid } });
  child.once('exit', (code, signal) => {
    children.delete(child);
    writeMessage({ connection, message: { type: 'exit', code, signal } });
    connection.end();
  });
  // The API must not outlive a controller that lost its connection.
  connection.once('close', () => {
    if (child.exitCode === null && child.signalCode === null) signalProcessGroup({ pid: child.pid, signal: 'SIGTERM' });
  });
}

function handleConnection({ connection, children }) {
  let hasRequest = false;
  readMessages({
    connection,
    onOversized: () => {
      writeMessage({ connection, message: { type: 'error', code: LAUNCHER_ERROR_CODE, message: REQUEST_TOO_LARGE } });
      connection.destroy();
    },
    onMessage: (line) => {
      if (hasRequest) return;
      hasRequest = true;
      try {
        spawnApi({ request: validateApiLaunchRequest(JSON.parse(line)), connection, children });
      } catch (error) {
        writeMessage({ connection, message: { type: 'error', code: error.code ?? LAUNCHER_ERROR_CODE, message: error.message } });
        connection.end();
      }
    },
  });
  connection.on('error', (error) => process.stderr.write(`API launcher connection failed: ${error.message}\n`));
}

async function checkSocketListening(socketPath) {
  return new Promise((resolveCheck) => {
    const probe = net.connect(socketPath);
    probe.once('connect', () => {
      probe.destroy();
      resolveCheck(true);
    });
    probe.once('error', () => resolveCheck(false));
  });
}

async function deleteStaleSocket(socketPath) {
  if (!existsSync(socketPath)) return;
  if (!lstatSync(socketPath).isSocket()) throw new Error(SOCKET_PATH_OCCUPIED);
  if (await checkSocketListening(socketPath)) throw new Error(SOCKET_IN_USE);
  rmSync(socketPath);
}

function validateSocketPath(socketPath) {
  if (typeof socketPath !== 'string' || !isAbsolute(socketPath) || Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES)
    throw new Error(INVALID_SOCKET_PATH);
}

export async function startApiLauncher({ socketPath }) {
  validateSocketPath(socketPath);
  await deleteStaleSocket(socketPath);
  const children = new Set();
  const server = net.createServer((connection) => handleConnection({ connection, children }));
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolveListen();
    });
  });
  chmodSync(socketPath, SOCKET_MODE);
  const close = async () => {
    for (const child of children) signalProcessGroup({ pid: child.pid, signal: 'SIGTERM' });
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    rmSync(socketPath, { force: true });
  };
  return { server, children, close };
}

/**
 * Starts the performance API through a launcher in another container and returns a handle with the
 * same shape the experiment controller uses for a locally spawned child process.
 */
export async function startLauncherApiChild({ socketPath, root, args, logPath, environment = listForwardedEnvironment() }) {
  validateSocketPath(socketPath);
  const request = validateApiLaunchRequest({ root, args, logPath, environment });
  const connection = net.connect(socketPath);
  const child = {
    pid: undefined,
    exitCode: null,
    signalCode: null,
    kill(signal) {
      process.kill(this.pid, signal);
      return true;
    },
  };
  const handle = { child, isDisconnected: false };
  let resolveCompleted;
  handle.completed = new Promise((resolveExit) => {
    resolveCompleted = resolveExit;
  });
  let isSettled = false;
  const finish = (outcome) => {
    if (isSettled) return;
    isSettled = true;
    resolveCompleted(outcome);
  };
  const started = new Promise((resolveStarted, reject) => {
    readMessages({
      connection,
      onOversized: () => connection.destroy(),
      onMessage: (line) => {
        const message = JSON.parse(line);
        if (message.type === 'started') {
          child.pid = message.pid;
          resolveStarted();
          return;
        }
        if (message.type === 'exit') {
          child.exitCode = message.code;
          child.signalCode = message.signal;
          finish({ code: message.code, signal: message.signal });
          return;
        }
        if (message.type === 'error') {
          const error = new Error(message.message);
          error.code = message.code;
          finish({ code: null, signal: null, error: SPAWN_FAILED_CODE, errorCode: message.code, errorMessage: message.message });
          reject(error);
        }
      },
    });
    connection.once('error', (error) => {
      finish({
        code: null,
        signal: null,
        error: SPAWN_FAILED_CODE,
        errorCode: error.code ?? LAUNCHER_ERROR_CODE,
        errorMessage: error.message,
      });
      reject(error);
    });
    connection.once('close', () => {
      if (isSettled) return;
      handle.isDisconnected = true;
      finish({
        code: null,
        signal: null,
        error: LAUNCHER_DISCONNECTED_CODE,
        errorCode: LAUNCHER_DISCONNECTED_CODE,
        errorMessage: LAUNCHER_DISCONNECTED,
      });
      const error = new Error(LAUNCHER_DISCONNECTED);
      error.code = LAUNCHER_DISCONNECTED_CODE;
      reject(error);
    });
  });
  connection.once('connect', () => writeMessage({ connection, message: request }));
  try {
    await started;
  } catch (error) {
    connection.destroy();
    throw error;
  }
  return handle;
}
