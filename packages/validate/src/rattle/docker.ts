/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-platform container transport for the formally verified Linux x64 Rattle
 * programs via Docker / WSL2. Runs each tool inside a strictly isolated container
 * (`--rm -i --network=none --read-only --platform=linux/amd64`) using the exact
 * same stdin/stdout/exit-code protocol as local execution.
 */

import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBundles, RATTLE_BINARIES, type RattleBinaries, type RattleBinaryName } from './locate.js';
import { killAfter, RattleExecutionError, RattleTimeoutError, RattleUnavailableError, type ProgramResult, type ProgramRunner } from './run.js';

/** Name of the OCI image with the verified Linux x64 programs. */
export const DEFAULT_RATTLE_DOCKER_IMAGE = 'ghcr.io/ltplus-ag/ifc-lite-rattle:latest';

/** Directory inside the container image where the verified Rattle binaries live. */
export const RATTLE_DOCKER_BIN_DIR = '/usr/local/bin';

/** Directory inside the container image with the compiled rule and type tables. */
const RATTLE_DOCKER_BUNDLE_DIR = '/usr/local/share/rattle';

const MAX_STDERR_BYTES = 4096;

export type DockerSpawnFn = (
  command: string,
  args: readonly string[],
  options: { stdio: ['pipe', 'pipe', 'pipe'] },
) => ChildProcess;

export interface DockerTransportOptions {
  /** Docker CLI binary to invoke. Defaults to `'docker'`. */
  dockerBin?: string;
  /** Optional custom `spawn` implementation (for unit tests). */
  spawn?: DockerSpawnFn;
}

/** Validates an OCI image reference so it cannot inject Docker CLI flags. */
export function validateDockerImageRef(image: string): string {
  const trimmed = image.trim();
  if (!trimmed || trimmed.startsWith('-') || /[\s\0]/.test(trimmed)) {
    throw new RattleExecutionError(`Invalid Docker image reference: ${JSON.stringify(image)}`);
  }
  return trimmed;
}

/** Resolves the configured Docker image from an explicit option or `IFC_LITE_RATTLE_DOCKER`. */
export function resolveDockerImage(
  explicitImage?: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const value = explicitImage ?? (env.IFC_LITE_RATTLE_DOCKER || undefined);
  return value ? value.trim() : undefined;
}

/**
 * Builds the `docker run` argument vector for one verified binary.
 * Strictly disables networking, mounts the root filesystem read-only,
 * pins `linux/amd64`, and pipes request/report over stdin/stdout.
 */
export function buildDockerRunArgs(image: string, binaryName: RattleBinaryName): string[] {
  const ref = validateDockerImageRef(image);
  return [
    'run',
    '--rm',
    '-i',
    '--network=none',
    '--read-only',
    '--platform=linux/amd64',
    // An image can name an ENTRYPOINT, which would run instead of the program and get its name as an argument.
    '--entrypoint=',
    ref,
    `${RATTLE_DOCKER_BIN_DIR}/${binaryName}`,
  ];
}

/** Runs one verified Rattle binary inside a read-only, network-isolated Docker container. */
export function runDockerProgram(
  image: string,
  binaryName: RattleBinaryName,
  request: readonly Uint8Array[],
  accepted: readonly number[],
  timeoutMs: number,
  options: DockerTransportOptions = {},
): Promise<ProgramResult> {
  return runDocker(buildDockerRunArgs(image, binaryName), `${image} ${binaryName}`, request, accepted, timeoutMs, options);
}

/** Runs one Docker command. `subject` names it in errors. */
function runDocker(
  args: readonly string[],
  subject: string,
  request: readonly Uint8Array[],
  accepted: readonly number[],
  timeoutMs: number,
  options: DockerTransportOptions,
): Promise<ProgramResult> {
  const dockerBin = options.dockerBin ?? 'docker';
  const spawnFn: DockerSpawnFn = options.spawn ?? nodeSpawn;

  return new Promise((resolve, reject) => {
    const child = spawnFn(dockerBin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    killAfter(child, timeoutMs);
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const stderrText = () => Buffer.concat(stderrChunks).toString('utf8').trim();
    const fail = (why: string) => {
      const detail = stderrText();
      finish(() => reject(new RattleExecutionError(
        `${dockerBin} (${subject}) ${why}${detail ? `: ${detail}` : ''}`,
      )));
    };

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(() => reject(new RattleUnavailableError(
          `Docker CLI (${dockerBin}) was not found in PATH; install Docker Desktop / Docker Engine or pass --rattle-bin on Linux x86-64`,
        )));
        return;
      }
      fail(`could not start: ${error.message}`);
    });

    child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_STDERR_BYTES) return;
      const slice = chunk.subarray(0, MAX_STDERR_BYTES - stderrBytes);
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    // A verified program that exits early closes stdin; its exit status says why.
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') fail(`rejected its input: ${error.message}`);
    });

    child.once('close', (status, signal) => {
      if (status === null && child.killed) {
        finish(() => reject(new RattleTimeoutError(
          `${dockerBin} (${subject}) did not finish within ${timeoutMs} ms`,
        )));
      } else if (status === null) {
        fail(`was stopped by ${signal}`);
      } else if (!accepted.includes(status)) {
        fail(`failed with exit status ${status}`);
      } else {
        finish(() => resolve({ status, stdout: Buffer.concat(stdoutChunks) }));
      }
    });

    for (const part of request) child.stdin?.write(part);
    child.stdin?.end();
  });
}

/** Creates an `Engine`-compatible `ProgramRunner` backed by Docker container execution. */
export function createDockerRunner(image: string, options: DockerTransportOptions = {}): ProgramRunner {
  validateDockerImageRef(image);
  return (name, _path, request, accepted, timeoutMs) =>
    runDockerProgram(image, name, request, accepted, timeoutMs, options);
}

/** The files that a run takes from an image, copied to this computer. */
export interface DockerImageContents {
  /** `docker run` must use this id: the tag that led to it can move to another image at any time. */
  imageId: string;
  programs: { directory: string; paths: RattleBinaries['binaries'] };
  tables: { directory: string; paths: RattleBinaries['bundles'] };
}

/** The programs in `directory`. A link would be resolved here and not in the image, so its hash could be that of another file. */
async function findPrograms(directory: string): Promise<RattleBinaries['binaries']> {
  const paths: RattleBinaries['binaries'] = {};
  for (const name of RATTLE_BINARIES) {
    const path = join(directory, name);
    const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    if (!entry) continue;
    if (!entry.isFile()) throw new RattleExecutionError(`${name} in the Docker image is not a regular file`);
    paths[name] = path;
  }
  return paths;
}

/**
 * Copies the programs and the compiled rule and type tables out of the image and hands them to `read`.
 * The image holds nothing else, so no program in it could print them. The container that `docker cp`
 * needs is created but never started. An image without tables gives an empty record, like a program
 * directory without them.
 */
export async function withDockerImage<T>(
  image: string,
  timeoutMs: number,
  options: DockerTransportOptions,
  read: (contents: DockerImageContents) => Promise<T>,
): Promise<T> {
  const ref = validateDockerImageRef(image);
  const docker = async (args: readonly string[]) => (await runDocker(args, `${ref} ${args[0]}`, [], [0], timeoutMs, options)).stdout.toString('utf8').trim();
  const container = await docker(['create', '--network=none', '--read-only', '--platform=linux/amd64', ref, `${RATTLE_DOCKER_BIN_DIR}/ifc-certify`]);
  if (!/^[0-9a-f]{12,64}$/.test(container)) throw new RattleExecutionError(`docker create gave no container id: ${container.slice(0, 80)}`);
  const directory = await mkdtemp(join(tmpdir(), 'ifc-lite-rattle-'));
  try {
    const imageId = await docker(['inspect', '--type=container', '--format={{.Image}}', container]);
    if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) throw new RattleExecutionError(`docker inspect gave no image id: ${imageId.slice(0, 80)}`);
    const programs = join(directory, 'programs'), tables = join(directory, 'tables');
    await Promise.all([mkdir(programs), mkdir(tables)]);
    await docker(['cp', `${container}:${RATTLE_DOCKER_BIN_DIR}/.`, programs]);
    try {
      await docker(['cp', `${container}:${RATTLE_DOCKER_BUNDLE_DIR}/.`, tables]);
    } catch (error) {
      // Docker's words for a path that the image does not have. Any other failure must not look like an image without tables.
      if (!(error instanceof RattleExecutionError) || !/could not find the file|no such container:path/i.test(error.message)) throw error;
    }
    return await read({
      imageId, programs: { directory: programs, paths: await findPrograms(programs) }, tables: { directory: tables, paths: findBundles(tables) },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
    await docker(['rm', container]).catch(() => {
      // swallow-ok: a leftover container that never ran does not change the verdict, and it must not hide an error from above.
    });
  }
}
