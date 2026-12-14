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
import { DatasetError, kbobEditionLabel, lcadataSource, matchesEdition, parseDataset, withoutSecrets, type LcaDataset, type LcaDataSource } from '@ifc-lite/lca';
import { defaultCacheDir, publish } from './site-context-cache.js';

export interface LcaDatasetOptions {
  /** A `lcadata/dataset@1` file; nothing is fetched or cached. */
  file?: string;
  /** A KBOB edition: a full key (`2009-1-2022-v9.0`, the default), a label (`9.0`, any edition with it), or `current`. */
  edition?: string;
  /** Fetch again even when the edition is cached. */
  refresh: boolean;
}

/** How long the first fetch may take before the command gives up and suggests `--dataset`. */
const FETCH_TIMEOUT_MS = 60_000;
/**
 * KBOB 2009/1:2022 v9.0, the edition #13585 asks for. The full key, so another recommendation's v9.0 is refused;
 * `current` is opt-in so results stay reproducible.
 */
const DEFAULT_EDITION = '2009-1-2022-v9.0';

async function readDatasetFile(path: string): Promise<LcaDataset> {
  return parseDataset(JSON.parse(await readFile(path, 'utf-8')));
}

/** The message with its cause: fetch reports a refused redirect or a reset only as `fetch failed`. */
function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const { message, cause } = err;
  // A refused connection can come as an AggregateError with no message, only a code.
  const why = cause instanceof Error ? cause.message || (cause as NodeJS.ErrnoException).code : undefined;
  return why && !message.includes(why) ? `${message}: ${why}` : message;
}

export async function loadLcaDataset(options: LcaDatasetOptions): Promise<LcaDataset> {
  if (options.file !== undefined) {
    try {
      return await readDatasetFile(options.file);
    } catch (err) {
      throw new Error(`--dataset ${options.file}: ${(err as Error).message}`);
    }
  }

  // Kept whole: a full key pins more than its label, on the cache and on the fetch.
  const requested = options.edition ?? DEFAULT_EDITION;
  let edition: string;
  try {
    // Throws unless requested is current (or an alias), a KBOB label or a full key, so it is safe as a file name.
    edition = kbobEditionLabel(requested);
  } catch (err) {
    throw new Error(`--edition: ${(err as Error).message}`);
  }
  const dir = defaultCacheDir('lca');
  // A full key gets its own file, so `--edition 9.0` never replaces the pinned default's copy.
  const cached = join(dir, `kbob-${edition === 'current' ? edition : requested}.json`);
  if (!options.refresh) {
    try {
      const dataset = await readDatasetFile(cached);
      if (!matchesEdition(requested, dataset.version)) throw new Error(`it holds ${dataset.version}, not ${requested}`);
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

  const baseUrl = process.env.IFC_LITE_LCADATA_URL || undefined;
  const host = baseUrl === undefined ? 'lcadata.ch' : `IFC_LITE_LCADATA_URL (${withoutSecrets(baseUrl)})`;
  let source: LcaDataSource;
  try {
    source = lcadataSource({ version: requested, baseUrl });
  } catch (err) {
    // A setting to fix, not an outage to wait out.
    throw new Error(baseUrl === undefined ? (err as Error).message : `IFC_LITE_LCADATA_URL: ${(err as Error).message}`);
  }
  let dataset: LcaDataset;
  try {
    dataset = await source.load(AbortSignal.timeout(FETCH_TIMEOUT_MS));
  } catch (err) {
    if (err instanceof DatasetError && err.status === 404) {
      // The host answered: retrying will not help, another edition or a file will.
      const what = options.edition === undefined ? `KBOB ${requested} (the default edition)` : `--edition ${requested}`;
      throw new Error(`${what}: ${err.message}. Pick another edition or pass --dataset <file>.`);
    }
    throw new Error(
      `could not load KBOB ${requested} from ${host} (${describe(err)}). ` +
        `Pass --dataset <file>, or retry when ${host} is reachable; a fetched edition is cached in ${dir}.`,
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
