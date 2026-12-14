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

function verifyExpected(config) {
  const current = lstatIfPresent(config.leaf);
  const expected = config.expectedTarget;
  if (!expected.exists) {
    if (current) failure('SAFE_PATH_CHANGED', 'The output destination appeared after validation.');
    return undefined;
  }
  if (!current || String(current.dev) !== expected.dev || String(current.ino) !== expected.ino) {
    failure('SAFE_PATH_CHANGED', 'The output destination changed after validation.');
  }
  if (current.isSymbolicLink()) failure('SAFE_PATH_CHANGED', 'The output destination became a symbolic link.');
  if (current.isDirectory()) failure('EISDIR', 'The output destination is a directory.');
  return current;
}

function enterParent(config) {
  const anchor = fs.statSync('.', { bigint: true });
  if (String(anchor.dev) !== config.anchorDev || String(anchor.ino) !== config.anchorIno) {
    failure('SAFE_PATH_CHANGED', 'The allowed-root directory changed before the write.');
  }
  for (const segment of config.parentSegments) {
    if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) {
      failure('SAFE_PATH_CHANGED', 'The output path contains an invalid relative segment.');
    }
    let before = lstatIfPresent(segment);
    if (!before) {
      fs.mkdirSync(segment, { mode: 0o700 });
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
  if (!config.leaf || config.leaf === '.' || config.leaf === '..' ||
      config.leaf.includes('/') || config.leaf.includes('\\')) {
    failure('SAFE_PATH_CHANGED', 'The output filename is invalid.');
  }
}

function replaceFile(config, payload) {
  const previous = verifyExpected(config);
  const mode = config.mode == null
    ? (previous ? Number(previous.mode & 0o777n) : 0o666)
    : config.mode;
  const temp = '.' + config.leaf + '.' + process.pid + '.' + crypto.randomUUID() + '.tmp';
  let created = false;
  try {
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(temp, flags, mode);
    created = true;
    try {
      fs.writeFileSync(fd, payload);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(temp, config.leaf);
    } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error && error.code)) throw error;
      verifyExpected(config);
      fs.unlinkSync(config.leaf);
      fs.renameSync(temp, config.leaf);
    }
    created = false;
  } finally {
    if (created) {
      try { fs.unlinkSync(temp); } catch (error) { if (!missing(error)) throw error; }
    }
  }
}

function removeFile(config) {
  const current = verifyExpected(config);
  if (!current) return;
  fs.unlinkSync(config.leaf);
}

async function checkpoint(config) {
  const current = lstatIfPresent(config.leaf);
  if (current && current.isSymbolicLink()) {
    failure('SAFE_PATH_CHANGED', 'The checkpoint destination became a symbolic link.');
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

async function main() {
  const input = fs.readFileSync(0);
  if (input.length < 4) failure('EINVAL', 'Missing safe-write request header.');
  const headerLength = input.readUInt32BE(0);
  if (headerLength > input.length - 4) failure('EINVAL', 'Invalid safe-write request header.');
  const config = JSON.parse(input.subarray(4, 4 + headerLength).toString('utf8'));
  const payload = input.subarray(4 + headerLength);
  enterParent(config);
  let result = null;
  if (config.operation === 'prepare') result = null;
  else if (config.operation === 'write') replaceFile(config, payload);
  else if (config.operation === 'remove') removeFile(config);
  else if (config.operation === 'checkpoint') result = await checkpoint(config);
  else failure('EINVAL', 'Unknown safe-write operation.');
  process.stdout.write(JSON.stringify({ ok: true, result }));
}

main().catch((error) => {
  process.stdout.write(JSON.stringify({
    ok: false,
    code: typeof error.code === 'string' ? error.code : 'UNKNOWN',
    message: error instanceof Error ? error.message : String(error),
  }));
  process.exitCode = 1;
});
`;
