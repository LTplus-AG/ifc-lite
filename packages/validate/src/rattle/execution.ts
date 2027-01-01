/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Finds the programs and rule tables of one run, in a directory or a Docker image, and checks them against `SHA256SUMS`. */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { SchemaRelease } from '../index.js';
import type { SchemaRuntime } from '../runtime/schema-runtime.js';
import { createDockerRunner, RATTLE_DOCKER_BIN_DIR, resolveDockerImage, validateDockerImageRef, withDockerImage } from './docker.js';
import type { RuleBundles } from './engine.js';
import { bundleNames, locateRattleBinaries, type RattleBinaries, type RattleBinaryName, type RattleBundleName } from './locate.js';
import { formatManifestFailure, RattleIntegrityError, verifyRattleManifest } from './manifest.js';
import { readWhereRules, type WhereRules } from './rules.js';
import { RattleUnavailableError, type ProgramRunner } from './run.js';
import type { RattleAttestation, RattleOptions, RattleTransport } from './validate.js';

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface LoadedBundles extends RuleBundles {
  rules?: WhereRules;
  used: RattleAttestation['bundlesUsed'];
}

/** Reads the bundles of the optional checks. A check without its program or bundle is left out. */
async function loadBundles({ binaries, bundles }: RattleBinaries, family: SchemaRelease, schema: SchemaRuntime): Promise<LoadedBundles> {
  const names = bundleNames(family);
  const out: LoadedBundles = { used: [] };
  if (!names) return out;
  const read = async (name: RattleBundleName, path: string) => {
    const bytes = await readFile(path);
    out.used.push({ name, sha256: sha256(bytes) });
    return bytes;
  };
  const [bin, list] = names.where;
  const binPath = bundles[bin], listPath = bundles[list], typePath = bundles[names.type];
  if (binaries['ifc-where'] && binPath && listPath) {
    out.rules = readWhereRules((await read(list, listPath)).toString('utf8'), schema);
    out.where = await read(bin, binPath);
  }
  if (binaries['ifc-type'] && typePath) out.types = await read(names.type, typePath);
  return out;
}

interface ResolvedExecution {
  transport: RattleTransport;
  dockerImage?: string;
  /** The programs of a directory. Those of an image are known only after they were copied out of it. */
  located?: RattleBinaries;
  sumsText?: string;
  manifestSha256?: string;
}

/** Every program and table in the directories must be listed in the manifest and match it. */
async function checkPinned(sumsText: string, parts: ReadonlyArray<{ directory: string; files: string[] }>): Promise<void> {
  const checks = await Promise.all(parts.map(({ directory, files }) => verifyRattleManifest(directory, sumsText, { requiredFiles: files })));
  const all = { ok: true, verified: checks.flatMap(c => c.verified), mismatched: checks.flatMap(c => c.mismatched), missing: checks.flatMap(c => c.missing) };
  if (all.verified.length === 0 || all.mismatched.length > 0 || all.missing.length > 0) throw new RattleIntegrityError(formatManifestFailure(all));
}

export async function resolveExecution(options: RattleOptions): Promise<ResolvedExecution> {
  const configuredDocker = options.dockerImage !== undefined
    ? resolveDockerImage(options.dockerImage)
    : (options.binDir === undefined && !process.env.IFC_LITE_RATTLE_BIN ? resolveDockerImage(undefined) : undefined);
  const sums = typeof options.verifySums === 'string' ? await readFile(options.verifySums) : options.verifySums;
  const pin = sums && { manifestSha256: sha256(sums), sumsText: new TextDecoder().decode(sums) };
  if (configuredDocker !== undefined) return { transport: 'docker', dockerImage: validateDockerImageRef(configuredDocker), ...pin };

  const located = locateRattleBinaries(options.binDir);
  if (!located.available) throw new RattleUnavailableError(located.reason ?? 'The verified Rattle programs are unavailable');
  if (pin) await checkPinned(pin.sumsText, [{ directory: located.binDir!, files: [...Object.keys(located.binaries), ...Object.keys(located.bundles)] }]);
  return { transport: 'local', located, ...pin };
}

export interface LoadedPrograms {
  located: RattleBinaries;
  bundles: LoadedBundles;
  runner?: ProgramRunner;
  /** Set for an image: the id that every program runs from, and the hashes of the programs copied out of it. */
  imageId?: string;
  hashes?: Map<RattleBinaryName, string>;
}

/** Reads the rule tables. For an image, this also settles which image runs and compares its programs and tables with the manifest. */
export async function loadPrograms(
  { dockerImage, located, sumsText }: ResolvedExecution, { dockerTransport }: RattleOptions, timeoutMs: number, family: SchemaRelease, schema: SchemaRuntime,
): Promise<LoadedPrograms> {
  if (dockerImage === undefined) return { located: located!, bundles: await loadBundles(located!, family, schema) };
  return withDockerImage(dockerImage, timeoutMs, dockerTransport ?? {}, async ({ imageId, programs, tables }) => {
    if (sumsText !== undefined) {
      const files = [programs, tables].map(({ directory, paths }) => ({ directory, files: Object.keys(paths) }));
      await checkPinned(sumsText, files.filter(part => part.files.length > 0));
    }
    const names = Object.keys(programs.paths) as RattleBinaryName[];
    const hashes = new Map(await Promise.all(names.map(async name => [name, sha256(await readFile(programs.paths[name]!))] as const)));
    const inImage: RattleBinaries = {
      available: true, binDir: RATTLE_DOCKER_BIN_DIR, bundles: tables.paths,
      binaries: Object.fromEntries(names.map(name => [name, `${RATTLE_DOCKER_BIN_DIR}/${name}`])),
    };
    return { located: inImage, bundles: await loadBundles(inImage, family, schema), runner: createDockerRunner(imageId, dockerTransport), imageId, hashes };
  });
}
