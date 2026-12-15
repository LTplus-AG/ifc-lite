/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Runs in a short-lived Node child process. Its current directory is the
 * allowed-root directory handle retained by the operating system, so every
 * relative operation below stays attached to the checked ancestry even when
 * another process renames or replaces pathname components.
 */
export const SAFE_WRITE_CHILD_SOURCE = String.raw`
const fs = require('node:fs');
const crypto = require('node:crypto');

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function sameIdentity(left, right) {
  return String(left.dev) === String(right.dev) && String(left.ino) === String(right.ino);
}

function missing(error) {
  return error && error.code === 'ENOENT';
}

function lstatIfPresent(path) {
  try {
    return fs.lstatSync(path, { bigint: true });
  } catch (error) {
    if (!missing(error)) throw error;
    return undefined;
  }
}

/** vanishedOk: a planned destination that is now gone counts as absent. */
function verifyExpected(config, vanishedOk = false) {
  const current = lstatIfPresent(config.leaf);
  const expected = config.expectedTarget;
  if (!expected.exists) {
    if (current) failure('SAFE_PATH_CHANGED', 'The output destination appeared after validation.');
    return undefined;
  }
  if (!current && vanishedOk) return undefined;
  if (!current || !sameIdentity(current, expected)) {
    failure('SAFE_PATH_CHANGED', 'The output destination changed after validation.');
  }
  if (current.isSymbolicLink()) failure('SAFE_PATH_CHANGED', 'The output destination became a symbolic link.');
  if (current.isDirectory()) failure('EISDIR', 'The output destination is a directory.');
  return current;
}

/** A backslash separates paths only on Windows; on POSIX it is a legal filename character. */
function invalidName(name) {
  return !name || name === '.' || name === '..' ||
    name.includes('/') || name.includes('\0') ||
    (process.platform === 'win32' && name.includes('\\'));
}

/**
 * Walk to the output parent relative to the retained anchor. Returns false
 * when a parent is missing and createMissing is off (remove, checkpoint),
 * so those operations never create directories.
 */
function enterParent(config, createMissing) {
  const anchor = fs.statSync('.', { bigint: true });
  if (!sameIdentity(anchor, { dev: config.anchorDev, ino: config.anchorIno })) {
    failure('SAFE_PATH_CHANGED', 'The allowed-root directory changed before the write.');
  }
  if (invalidName(config.leaf)) failure('SAFE_PATH_CHANGED', 'The output filename is invalid.');
  for (const segment of config.parentSegments) {
    if (invalidName(segment)) {
      failure('SAFE_PATH_CHANGED', 'The output path contains an invalid relative segment.');
    }
    let before = lstatIfPresent(segment);
    if (!before) {
      if (!createMissing) return false;
      try {
        fs.mkdirSync(segment);
      } catch (error) {
        // A concurrent legitimate writer may have created it; the identity
        // checks below still refuse anything that is not a real directory.
        if (!error || error.code !== 'EEXIST') throw error;
      }
      before = fs.lstatSync(segment, { bigint: true });
    }
    if (before.isSymbolicLink() || !before.isDirectory()) {
      failure('SAFE_PATH_CHANGED', 'An output parent is not a real directory.');
    }
    process.chdir(segment);
    const entered = fs.statSync('.', { bigint: true });
    if (!sameIdentity(before, entered)) {
      failure('SAFE_PATH_CHANGED', 'An output parent changed while it was opened.');
    }
  }
  return true;
}

const CREATE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
  (fs.constants.O_NOFOLLOW || 0);

/**
 * Create a new file (never following or reusing an entry) and stream the
 * payload into it, so the helper never holds the whole body in memory.
 * exact: apply mode without umask, to carry over a replaced file's mode.
 */
async function writeNew(name, payload, mode, exact) {
  const fd = fs.openSync(name, CREATE_FLAGS, mode);
  // Complete only once the data is written and the descriptor closed; a
  // failed close (EIO on a network share) removes the file too.
  let complete = false;
  try {
    try {
      if (exact) fs.fchmodSync(fd, mode);
      let written = 0;
      for await (const chunk of payload.chunks) {
        written += chunk.length;
        if (written > payload.length) break;
        for (let offset = 0; offset < chunk.length;) offset += fs.writeSync(fd, chunk, offset);
      }
      // A host that dies mid-request closes stdin early: never keep a short payload.
      if (written !== payload.length) failure('EINVAL', 'Incomplete safe-write request payload.');
    } finally {
      fs.closeSync(fd);
    }
    complete = true;
  } finally {
    if (!complete) {
      // swallow-ok: runs only while the write's own error propagates; keep that cause.
      try { fs.unlinkSync(name); } catch { /* swallow-ok */ }
    }
  }
}

/** Fixed-length name: embedding the leaf would push long legal names past NAME_MAX. */
function tempName(extension) {
  return '.ifclite-' + crypto.randomBytes(12).toString('hex') + extension;
}

function refuseExisting(leaf) {
  const current = lstatIfPresent(leaf);
  if (current && current.isSymbolicLink()) {
    failure('SAFE_PATH_CHANGED', 'The output destination became a symbolic link.');
  }
  if (current) failure('EEXIST', 'The output destination already exists.');
}

/**
 * flag 'wx': refuse any existing entry, including a dangling link. The body
 * streams into a temp that is then linked into place, so a helper killed
 * mid-stream leaves a temp for the reaper, never a partial file at the
 * final name that would refuse the next exclusive write. Beside a file-only
 * root nothing is reaped, so the file is written in place instead.
 */
async function createExclusive(config, payload) {
  refuseExisting(config.leaf);
  const mode = config.mode == null ? 0o666 : config.mode;
  if (config.fileRoot) return writeNew(config.leaf, payload, mode);
  const temp = tempName('.tmp');
  await writeNew(temp, payload, mode);
  try {
    fs.linkSync(temp, config.leaf);
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      refuseExisting(config.leaf);
      throw error;
    }
    // No hard links here (FAT reports EPERM on POSIX, EISDIR on Windows; some
    // shares ENOTSUP): an exclusive copy still never replaces an entry or
    // follows a link, though a kill during the copy can leave a partial file.
    fs.copyFileSync(temp, config.leaf, fs.constants.COPYFILE_EXCL);
  } finally {
    // swallow-ok: the output is in place or the link error propagates; a stale temp is reaped later.
    try { fs.unlinkSync(temp); } catch { /* swallow-ok */ }
  }
}

/**
 * The checks a destination must pass before it is replaced or removed.
 * prepare runs them too, so a transform refuses before it drops its old map.
 */
function replaceableDestination(config) {
  const previous = verifyExpected(config, true);
  if (!previous) return undefined;
  // A rename would silently replace a FIFO, socket or device with a plain file.
  if (!previous.isFile()) failure('EINVAL', 'The output destination is not a regular file.');
  // The swap needs only the parent to be writable; keep honouring a
  // destination its owner made read-only, as an in-place write would.
  fs.accessSync(config.leaf, fs.constants.W_OK);
  return previous;
}

async function replaceFile(config, payload) {
  if (config.exclusive) return createExclusive(config, payload);
  const previous = replaceableDestination(config);
  const mode = config.mode == null
    ? (previous ? Number(previous.mode & 0o777n) : 0o666)
    : config.mode;
  const temp = tempName('.tmp');
  // Clean up only a temp file this helper created: an EEXIST from the
  // exclusive open must leave the existing entry alone.
  let created = false;
  try {
    await writeNew(temp, payload, mode, Boolean(previous) && config.mode == null);
    created = true;
    // Streaming takes time: recheck the destination before replacing it.
    replaceableDestination(config);
    try {
      fs.renameSync(temp, config.leaf);
    } catch (error) {
      // Windows can refuse to rename over an existing file. POSIX rename
      // replaces atomically, so EACCES/EPERM there are real refusals.
      if (process.platform !== 'win32' || !['EEXIST', 'EPERM', 'EACCES'].includes(error && error.code)) throw error;
      if (!verifyExpected(config, true)) throw error;
      replaceAside(config.leaf, temp);
    }
  } catch (error) {
    if (created) {
      // swallow-ok: keep the write or rename error as the cause.
      try { fs.unlinkSync(temp); } catch { /* swallow-ok */ }
    }
    throw error;
  }
}

/** Windows fallback: move the original aside, swap, and restore it on failure. */
function replaceAside(leaf, temp) {
  const aside = tempName('.old');
  fs.renameSync(leaf, aside);
  try {
    fs.renameSync(temp, leaf);
  } catch (error) {
    try {
      fs.renameSync(aside, leaf);
    } catch {
      // swallow-ok: the swap error below is the cause; name where the original now is.
      if (error instanceof Error) error.message += ' The previous output could not be restored and is at ' + aside + '.';
    }
    throw error;
  }
  // The new output is in place; a leftover copy of the old one is not a failure.
  try { fs.unlinkSync(aside); } catch { /* swallow-ok: the swap succeeded; a leftover .old copy is harmless */ }
}

function removeFile(config) {
  const current = replaceableDestination(config);
  if (!current) return;
  fs.unlinkSync(config.leaf);
}

async function checkpoint(config) {
  const current = lstatIfPresent(config.leaf);
  if (current && current.isSymbolicLink()) {
    failure('SAFE_PATH_CHANGED', 'The checkpoint destination became a symbolic link.');
  }
  // A FIFO or device would block the read forever.
  if (current && !current.isFile()) {
    failure('SAFE_PATH_CHANGED', 'The checkpoint destination is not a regular file.');
  }
  const imported = await import(config.checkpointModule);
  const store = new imported.FileCheckpointStore(config.leaf);
  if (config.checkpointMethod === 'load') return store.load();
  if (config.checkpointMethod === 'read') return store.read(config.checkpointArgs[0]);
  if (config.checkpointMethod === 'write') {
    return store.write(config.checkpointArgs[0], config.checkpointArgs[1]);
  }
  failure('SAFE_PATH_CHANGED', 'Unknown checkpoint operation.');
}

/** A parent of the target is missing and the operation must not create it. */
function missingParent(config) {
  if (config.expectedTarget.exists) {
    failure('SAFE_PATH_CHANGED', 'An output parent disappeared after validation.');
  }
  if (config.operation === 'remove') return null;
  if (config.operation === 'checkpoint' && config.checkpointMethod === 'read') return null;
  failure('ENOENT', 'The output parent directory does not exist.');
}

/**
 * Read the length-prefixed header, then hand back the rest of stdin as a
 * stream: only a write consumes it, straight into its temporary file.
 */
async function readRequest() {
  const input = process.stdin[Symbol.asyncIterator]();
  let head = Buffer.alloc(0);
  const fill = async (size, message) => {
    while (head.length < size) {
      const next = await input.next();
      if (next.done) failure('EINVAL', message);
      head = Buffer.concat([head, next.value]);
    }
  };
  await fill(4, 'Missing safe-write request header.');
  const headerLength = head.readUInt32BE(0);
  await fill(4 + headerLength, 'Invalid safe-write request header.');
  const config = JSON.parse(head.subarray(4, 4 + headerLength).toString('utf8'));
  const rest = head.subarray(4 + headerLength);
  head = undefined;
  async function* chunks() {
    if (rest.length > 0) yield rest;
    for (let next = await input.next(); !next.done; next = await input.next()) yield next.value;
  }
  return { config, payload: { length: config.payloadLength, chunks: chunks() } };
}

/** Older than this, a temporary sibling belongs to a helper that was killed. */
const STALE_TEMP_MS = 60 * 60 * 1000;
const HELPER_TEMP = /^\.ifclite-[0-9a-f]{24}\.tmp$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Remove temporary files that a killed helper or checkpoint store left in
 * the current (output parent) directory. An active write keeps its file's
 * mtime fresh. '.ifclite-*.old' files are kept: after a failed Windows
 * restore one may hold the only copy of the previous output.
 */
function reapStaleTemps(leaf) {
  const escaped = leaf.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&');
  const storeTemp = new RegExp('^' + escaped + '\\.\\d+\\.' + UUID + '\\.tmp$');
  const cutoff = Date.now() - STALE_TEMP_MS;
  // swallow-ok: best-effort cleanup must never fail the write it precedes
  // (a write-only drop-box directory cannot even be listed).
  try {
    for (const name of fs.readdirSync('.')) {
      // The destination itself may carry a temp-like name: never reap it.
      if (name === leaf || (!HELPER_TEMP.test(name) && !storeTemp.test(name))) continue;
      try {
        const entry = fs.lstatSync(name);
        if (entry.isFile() && entry.mtimeMs < cutoff) fs.unlinkSync(name);
      } catch { /* swallow-ok */ }
    }
  } catch { /* swallow-ok */ }
}

async function main() {
  const { config, payload } = await readRequest();
  if (config.operation !== 'write' && payload.length !== 0) failure('EINVAL', 'Only a write carries a payload.');
  const createMissing = config.operation === 'prepare' || config.operation === 'write';
  const entered = enterParent(config, createMissing);
  const writes = config.operation === 'write' || config.checkpointMethod === 'write';
  if (entered && writes && !config.fileRoot) reapStaleTemps(config.leaf);
  let result = null;
  if (!entered) result = missingParent(config);
  // prepare runs before a transform removes its old sidecar; refusing an
  // unwritable parent or destination here keeps that map when the swap could
  // never happen.
  else if (config.operation === 'prepare') {
    fs.accessSync('.', fs.constants.W_OK);
    replaceableDestination(config);
  }
  else if (config.operation === 'write') await replaceFile(config, payload);
  else if (config.operation === 'remove') removeFile(config);
  else if (config.operation === 'checkpoint') result = await checkpoint(config);
  else failure('EINVAL', 'Unknown safe-write operation.');
  process.stdout.write(JSON.stringify({ ok: true, result }));
}

main().catch((error) => {
  process.stdout.write(JSON.stringify({
    ok: false,
    code: error && typeof error === 'object' && typeof error.code === 'string' ? error.code : 'UNKNOWN',
    message: error instanceof Error ? error.message : String(error),
  }));
  process.exitCode = 1;
});
`;
