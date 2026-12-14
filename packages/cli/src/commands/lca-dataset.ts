/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The KBOB dataset for `ifc-lite lca`. `@ifc-lite/lca` ships no KBOB data, so
 * the command reads `--dataset <file>`, or fetches the edition from
 * lcadata.ch once and keeps it in the user cache directory
 * (`$XDG_CACHE_HOME/ifc-lite/lca`, default `~/.cache/ifc-lite/lca`).
 */

import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { kbobEditionLabel, lcadataSource, parseDataset, type LcaDataset } from '@ifc-lite/lca';
import { defaultCacheDir, publish } from './site-context-cache.js';

export interface LcaDatasetOptions {
  /** A `lcadata/dataset@1` file; nothing is fetched or cached. */
  file?: string;
  /** `current` (the default) or a KBOB edition (`9.0`, `2009-1-2022-v9.0`). */
  edition?: string;
  /** Fetch again even when the edition is cached. */
  refresh: boolean;
}

/** How long the first fetch may take before the command gives up and suggests `--dataset`. */
const FETCH_TIMEOUT_MS = 60_000;
/** `current` or a KBOB label such as `9.0`; anything else could name a path outside the cache. */
const EDITION = /^(current|\d+(\.\d+)*)$/;

async function readDatasetFile(path: string): Promise<LcaDataset> {
  return parseDataset(JSON.parse(await readFile(path, 'utf-8')));
}

export async function loadLcaDataset(options: LcaDatasetOptions): Promise<LcaDataset> {
  if (options.file !== undefined) {
    try {
      return await readDatasetFile(options.file);
    } catch (err) {
      throw new Error(`--dataset ${options.file}: ${(err as Error).message}`);
    }
  }

  const edition = kbobEditionLabel(options.edition ?? 'current');
  if (!EDITION.test(edition)) throw new Error(`--edition "${options.edition}": expected current or a KBOB edition such as 9.0.`);
  const dir = defaultCacheDir('lca');
  const cached = join(dir, `kbob-${edition}.json`);
  if (!options.refresh) {
    try {
      const dataset = await readDatasetFile(cached);
      if (edition !== 'current' && kbobEditionLabel(dataset.version) !== edition) {
        throw new Error(`it holds ${dataset.version}, not ${edition}`);
      }
      if (edition === 'current') {
        // `current` moves when KBOB publishes; say which edition the cached copy is.
        const fetched = (await stat(cached)).mtime.toISOString().slice(0, 10);
        process.stderr.write(`Note: using KBOB ${dataset.version}, cached as current on ${fetched}; --refresh checks for a newer edition.\n`);
      }
      return dataset;
    } catch (err) {
      // A missing file is the normal first run; a damaged one is fetched again.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        process.stderr.write(`Note: ignoring cached dataset ${cached}: ${(err as Error).message}\n`);
      }
    }
  }

  let dataset: LcaDataset;
  try {
    const source = lcadataSource({ version: edition, baseUrl: process.env.IFC_LITE_LCADATA_URL || undefined });
    dataset = await source.load(AbortSignal.timeout(FETCH_TIMEOUT_MS));
  } catch (err) {
    throw new Error(
      `could not load KBOB ${edition} from lcadata.ch (${(err as Error).message}). ` +
        `Pass --dataset <file>, or retry when lcadata.ch is reachable; a fetched edition is cached in ${dir}.`,
    );
  }
  try {
    await mkdir(dir, { recursive: true });
    await publish(cached, JSON.stringify(dataset));
  } catch (err) {
    process.stderr.write(`Note: could not cache the dataset in ${cached}: ${(err as Error).message}\n`);
  }
  return dataset;
}
