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
import type { RattleBinaryName } from './locate.js';
import { RattleExecutionError, RattleTimeoutError, RattleUnavailableError, type ProgramResult, type ProgramRunner } from './run.js';

/** Default OCI image carrying the standalone verified Linux x64 Rattle binaries. */
export const DEFAULT_RATTLE_DOCKER_IMAGE = 'ghcr.io/ltplus-ag/ifc-lite-rattle:latest';

/** Directory inside the container image where the verified Rattle binaries live. */
export const RATTLE_DOCKER_BIN_DIR = '/usr/local/bin';

const MAX_STDERR_BYTES = 4096;

export type DockerSpawnFn = (
  command: string,
  args: readonly string[],
  options: { stdio: ['pipe', 'pipe', 'pipe']; timeout: number; killSignal: 'SIGKILL' },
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
  const args = buildDockerRunArgs(image, binaryName);
  const dockerBin = options.dockerBin ?? 'docker';
  const spawnFn: DockerSpawnFn = options.spawn ?? nodeSpawn;

  return new Promise((resolve, reject) => {
    const child = spawnFn(dockerBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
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
        `${dockerBin} (${image} ${binaryName}) ${why}${detail ? `: ${detail}` : ''}`,
      )));
    };

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(() => reject(new RattleUnavailableError(
          `Docker CLI (${dockerBin}) was not found in PATH; install Docker Desktop / Docker Engine or pass --rattle-bin on Linux x64`,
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
          `${dockerBin} (${image} ${binaryName}) did not finish within ${timeoutMs} ms`,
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
