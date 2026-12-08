#!/usr/bin/env node
/**
 * Cross-platform WASI Preview1 runner for GenOffice's Rust `xlsx-sidecar.wasm`
 * (`calamine` + `ironcalc` + `quick-xml` + `cfb`, Apache-2.0).
 *
 * Runs 100% headless on Node.js (`node:wasi`) across macOS (arm64/x64),
 * Windows (x64/arm64), and Linux with zero native platform `.exe`/`.dylib`
 * binaries and zero Electron dependencies.
 *
 * Windows path bridge: the WASI guest only understands POSIX-style guest paths
 * (`/c/Users/...`, preopened from `C:\`), while the host side of the sidecar
 * protocol speaks native paths (`C:\Users\...`). On win32 this file therefore
 * runs as a thin line-oriented proxy in front of an inner copy of itself and
 * rewrites path fields in both directions. The rewrite is idempotent, so it
 * stays harmless if the bundled client already converts paths itself.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const INNER_FLAG = '--wasi-inner';

// Request fields carrying host paths that must become guest paths.
const TO_GUEST_KEYS = new Set([
  'path',
  'outputDir',
  'targetPath',
  'sourcePath',
  'contentPath',
  'patchPath',
]);
// Response fields carrying guest paths that must become host paths again.
const TO_HOST_KEYS = new Set(['path', 'resolvedPath', 'sourcePath', 'targetPath']);

const HOST_PATH_RE = /^(?:\\\\\?\\)?([A-Za-z]):[\\/](.*)$/s;
const GUEST_PATH_RE = /^\/([a-z])\/(.*)$/s;
const HOST_PATH_HINT = /[A-Za-z]:(?:\\|\/)/;
const GUEST_PATH_HINT = /"\/[a-z]\//;

function hostToGuest(value) {
  const match = HOST_PATH_RE.exec(value);
  return match ? `/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}` : value;
}

function guestToHost(value) {
  const match = GUEST_PATH_RE.exec(value);
  return match ? `${match[1].toUpperCase()}:\\${match[2].replace(/\//g, '\\')}` : value;
}

function rewrite(value, keys, convert) {
  if (Array.isArray(value)) {
    return value.map((item) => rewrite(item, keys, convert));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] =
        typeof item === 'string' && keys.has(key) ? convert(item) : rewrite(item, keys, convert);
    }
    return out;
  }
  return value;
}

function rewriteLine(line, hint, keys, convert) {
  if (!hint.test(line)) return line;
  try {
    return JSON.stringify(rewrite(JSON.parse(line), keys, convert));
  } catch {
    return line;
  }
}

// The sidecar keeps scratch files under `/tmp`. POSIX hosts get it through the
// `/` preopen; on Windows it needs an explicit private scratch directory,
// otherwise every `open` fails with ENOENT (os error 44).
const SCRATCH_PREFIX = 'urjarvis-xlsx-';
const STALE_SCRATCH_MS = 6 * 60 * 60 * 1000;

// The host usually stops the sidecar with a hard kill, which skips exit hooks,
// so also sweep scratch directories that earlier runs left behind.
function sweepStaleScratchDirs(root) {
  try {
    const cutoff = Date.now() - STALE_SCRATCH_MS;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(SCRATCH_PREFIX)) continue;
      const target = path.join(root, entry.name);
      try {
        if (fs.statSync(target).mtimeMs < cutoff) {
          fs.rmSync(target, { recursive: true, force: true });
        }
      } catch {
        // Another run may still own it, or it is locked; leave it.
      }
    }
  } catch {
    // Sweeping is best effort.
  }
}

function createWindowsScratchDir() {
  sweepStaleScratchDirs(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), SCRATCH_PREFIX));
  process.on('exit', () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best effort: the OS temp cleaner will pick up leftovers.
    }
  });
  return dir;
}

function buildPreopens() {
  if (process.platform !== 'win32') {
    return { '/': '/' };
  }
  const cwdUpper = (() => {
    try {
      return process.cwd().toUpperCase();
    } catch {
      return '';
    }
  })();
  const preopens = { '/tmp': createWindowsScratchDir() };
  for (const code of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    // Skip legacy A:/B: floppy drive letters unless explicitly active in cwd.
    if ((code === 'A' || code === 'B') && !cwdUpper.startsWith(`${code}:`)) {
      continue;
    }
    const root = `${code}:\\`;
    try {
      if (fs.statSync(root).isDirectory()) {
        // Probe directory readability so unready DVD/removable drives do not fail uv_fs_open in WASI.
        fs.readdirSync(root);
        preopens[`/${code.toLowerCase()}`] = root;
      }
    } catch {
      // Ignore inaccessible, empty-media, or unmounted removable/network drives.
    }
  }
  return preopens;
}

// Node's WASI (uvwasi) answers `fd_readdir` with ENOSYS on Windows, but the
// sidecar lists its scratch directory while paging through large sheets. Track
// which host directory every guest fd points at and serve `fd_readdir` from
// `fs.readdirSync` instead. Only used on win32; POSIX hosts keep Node's own.
const WASI_ERRNO = { SUCCESS: 0, ACCES: 2, BADF: 8, IO: 29, NOENT: 44, NOTDIR: 54, NOSYS: 52 };
const WASI_FILETYPE = { UNKNOWN: 0, DIRECTORY: 3, REGULAR_FILE: 4, SYMBOLIC_LINK: 7 };
const DIRENT_HEADER_BYTES = 24;

function installWindowsReaddir(imports, preopens, getMemory) {
  const wasiNs = imports.wasi_snapshot_preview1 || imports.wasi_unstable;
  if (!wasiNs || typeof wasiNs.fd_readdir !== 'function') return;

  // Node numbers preopened directories from fd 3 in declaration order.
  const hostPaths = new Map(Object.values(preopens).map((host, index) => [3 + index, host]));
  const nativePathOpen = wasiNs.path_open;
  const nativeFdClose = wasiNs.fd_close;

  wasiNs.path_open = (dirFd, dirFlags, pathPtr, pathLen, ...rest) => {
    const status = nativePathOpen(dirFd, dirFlags, pathPtr, pathLen, ...rest);
    const openedFdPtr = rest[rest.length - 1];
    const parent = hostPaths.get(dirFd);
    if (status === WASI_ERRNO.SUCCESS && parent !== undefined) {
      const memory = getMemory();
      const relative = Buffer.from(memory.buffer, pathPtr, pathLen).toString('utf8');
      const openedFd = new DataView(memory.buffer).getUint32(openedFdPtr, true);
      hostPaths.set(openedFd, path.join(parent, relative));
    }
    return status;
  };

  wasiNs.fd_close = (fd) => {
    hostPaths.delete(fd);
    return nativeFdClose(fd);
  };

  wasiNs.fd_readdir = (fd, bufPtr, bufLen, cookie, usedPtr) => {
    const host = hostPaths.get(fd);
    if (host === undefined) return WASI_ERRNO.BADF;
    let dirents;
    try {
      dirents = fs.readdirSync(host, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOTDIR') return WASI_ERRNO.NOTDIR;
      if (error && (error.code === 'EACCES' || error.code === 'EPERM')) return WASI_ERRNO.ACCES;
      if (error && error.code === 'ENOENT') return WASI_ERRNO.NOENT;
      return WASI_ERRNO.IO;
    }
    const entries = [
      { name: '.', type: WASI_FILETYPE.DIRECTORY },
      { name: '..', type: WASI_FILETYPE.DIRECTORY },
      ...dirents.map((entry) => ({
        name: entry.name,
        type: entry.isDirectory()
          ? WASI_FILETYPE.DIRECTORY
          : entry.isFile()
            ? WASI_FILETYPE.REGULAR_FILE
            : entry.isSymbolicLink()
              ? WASI_FILETYPE.SYMBOLIC_LINK
              : WASI_FILETYPE.UNKNOWN,
      })),
    ];

    const memory = getMemory();
    const bytes = new Uint8Array(memory.buffer);
    let used = 0;
    for (let index = Number(cookie); index < entries.length && used < bufLen; index += 1) {
      const name = Buffer.from(entries[index].name, 'utf8');
      const record = Buffer.alloc(DIRENT_HEADER_BYTES + name.length);
      record.writeBigUInt64LE(BigInt(index + 1), 0); // d_next: cookie of the following entry
      record.writeBigUInt64LE(0n, 8); // d_ino
      record.writeUInt32LE(name.length, 16); // d_namlen
      record.writeUInt8(entries[index].type, 20); // d_type
      name.copy(record, DIRENT_HEADER_BYTES);
      const room = Math.min(record.length, bufLen - used);
      bytes.set(record.subarray(0, room), bufPtr + used);
      used += room;
      // A truncated record fills the buffer, which tells the guest to retry larger.
      if (room < record.length) break;
    }
    new DataView(memory.buffer).setUint32(usedPtr, used, true);
    return WASI_ERRNO.SUCCESS;
  };
}

function runWasi() {
  const { WASI } = require('node:wasi');
  const wasmPath =
    process.env.XLSX_WASM_PATH || path.join(__dirname, 'wasm', 'xlsx-sidecar.wasm');

  const preopens = buildPreopens();
  const wasi = new WASI({
    version: 'preview1',
    args: ['xlsx-sidecar'],
    env: {},
    preopens,
    stdin: 0,
    stdout: 1,
    stderr: 2,
  });

  const wasmBytes = fs.readFileSync(wasmPath);
  const wasmModule = new WebAssembly.Module(wasmBytes);
  const imports = wasi.getImportObject();
  let wasmInstance = null;
  if (process.platform === 'win32') {
    installWindowsReaddir(imports, preopens, () => wasmInstance.exports.memory);
  }
  wasmInstance = new WebAssembly.Instance(wasmModule, imports);
  wasi.start(wasmInstance);
}

function runWindowsProxy() {
  const { spawn } = require('node:child_process');
  const readline = require('node:readline');

  const child = spawn(
    process.execPath,
    ['--no-warnings', __filename, INNER_FLAG],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, env: process.env },
  );

  const fromHost = readline.createInterface({ input: process.stdin });
  fromHost.on('line', (line) => {
    if (!child.stdin.writable) return;
    child.stdin.write(`${rewriteLine(line, HOST_PATH_HINT, TO_GUEST_KEYS, hostToGuest)}\n`);
  });
  fromHost.on('close', () => {
    if (child.stdin.writable) child.stdin.end();
  });
  child.stdin.on('error', () => {});

  const fromGuest = readline.createInterface({ input: child.stdout });
  fromGuest.on('line', (line) => {
    process.stdout.write(`${rewriteLine(line, GUEST_PATH_HINT, TO_HOST_KEYS, guestToHost)}\n`);
  });

  const forward = (signal) => () => {
    try {
      child.kill(signal);
    } catch {
      // The child is already gone.
    }
  };
  process.on('SIGTERM', forward('SIGTERM'));
  process.on('SIGINT', forward('SIGINT'));

  child.on('error', (error) => {
    process.stderr.write(`xlsx-sidecar proxy failed to start the WASI runner: ${error.message}\n`);
    process.exit(1);
  });
  let guestClosed = false;
  fromGuest.on('close', () => {
    guestClosed = true;
  });
  child.on('exit', (code, signal) => {
    const status = code === null ? (signal ? 1 : 0) : code;
    // Let buffered guest output flush before exiting with the guest's status.
    if (guestClosed) process.exit(status);
    fromGuest.once('close', () => process.exit(status));
  });
}

if (process.platform === 'win32' && !process.argv.includes(INNER_FLAG)) {
  runWindowsProxy();
} else {
  runWasi();
}
