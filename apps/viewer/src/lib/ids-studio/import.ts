/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening files in IDS Studio (IDS-040): an IDS (`.ids` / `.xml`), a Studio
 * bundle (`.idsz`: the XML plus its `studio.json` sidecar) or an IDS-Light
 * file (`.yaml` / `.yml` / `.json`). Opening creates a new Studio document;
 * it is not an edit of the open one. IDS-Light is built by
 * `@ifc-lite/ids-authoring` through its ops; `state` keeps its one history
 * entry, which names the file, and `notes` lists what it changed or left out.
 */

import { parseIDS } from '@ifc-lite/ids';
import {
  attachSidecar,
  fromIdsDocument,
  importIdsLight,
  MAX_IMPORT_BYTES,
  readIdsz,
  TOO_LARGE,
  type ImportOutcome,
  type StudioDocument,
  type StudioState,
} from '@ifc-lite/ids-authoring';
import { decodeScheduleFileBytes } from '@/components/viewer/schedule/import/decode-text';
import { loadStudioContexts } from './context';

type StudioFileFormat = 'ids' | 'idsz' | 'yaml';

export type ImportResult =
  | { ok: true; doc: StudioDocument; format: StudioFileFormat; binding?: 'exact' | 'reidentified' | 'fresh'; state?: StudioState; notes?: string[] }
  | { ok: false; error: string };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const line = (n: { ref: string; message: string }): string => `${n.ref}: ${n.message}`;

export function importIdsXml(xml: string): ImportResult {
  try {
    return { ok: true, doc: fromIdsDocument(parseIDS(xml)), format: 'ids' };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

/** A bundle keeps its node ids and sidecar (comments, suppressions, custom sets) when the XML still matches it. */
export function importIdsz(bytes: Uint8Array, previous?: StudioDocument): ImportResult {
  try {
    const bundle = readIdsz(bytes);
    const ids = parseIDS(bundle.xml);
    if (!bundle.sidecar) return { ok: true, doc: fromIdsDocument(ids), format: 'idsz' };
    const attached = attachSidecar(ids, bundle.sidecar, previous ? { previous } : {});
    return { ok: true, doc: attached.doc, format: 'idsz', binding: attached.binding };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

function fromOutcome(outcome: ImportOutcome): ImportResult {
  if (!outcome.ok) return { ok: false, error: outcome.errors.map(line).join('; ') };
  return { ok: true, doc: outcome.state.doc, format: 'yaml', state: outcome.state, notes: outcome.notes.map(line) };
}

/** Read a picked or dropped file by its extension. */
export async function importStudioFile(file: File, previous?: StudioDocument): Promise<ImportResult> {
  const name = file.name;
  try {
    if (/\.idsz$/i.test(name)) return importIdsz(new Uint8Array(await file.arrayBuffer()), previous);
    if (!/\.(ya?ml|json)$/i.test(name)) return importIdsXml(await file.text());
    if (file.size > MAX_IMPORT_BYTES) return { ok: false, error: line(TOO_LARGE) };
    // With the schema tables, gate findings become notes. They are an extra:
    // when the tables do not load, the file still opens without them.
    const gateLoad = loadStudioContexts().then((c) => c.gate, (error: unknown) => {
      console.warn('[ids-studio] importing without schema tables', error);
      return undefined;
    });
    const [bytes, gate] = await Promise.all([file.arrayBuffer(), gateLoad]);
    return fromOutcome(importIdsLight(decodeScheduleFileBytes(bytes).replace(/^\ufeff/, ''), { ref: name, gate }));
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}
