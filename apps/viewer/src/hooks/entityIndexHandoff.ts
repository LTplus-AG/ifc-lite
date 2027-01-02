/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one hop between the geometry pre-pass and the parser worker.
 *
 * On every SAB-backed worker load at or above 2 MB the parser does not scan
 * the file at all -- the geometry pre-pass hands it a finished entity index and
 * the whole model is built from those columns. Anything the pre-pass dropped
 * is therefore invisible on the parser side by construction: a record refused
 * for an oversized express id (#3395) is not in `ids`, and a scan that stopped
 * at an unterminated string or comment (#3790) takes the entire tail of the
 * file with it. Both counts have to make this hop or the viewer renders a
 * short model and reports a clean load.
 *
 * A named function rather than an inline closure in `useIfcLoader.ts` so the
 * forwarding can be tested by calling it, instead of by reading the hook's
 * source text -- the pre-pass and the parser worker both live behind Workers,
 * and this hop is the part the viewer owns.
 */

/** The slice of `WorkerParser` this handoff needs (it may not exist yet). */
export interface EntityIndexSink {
  setEntityIndex(
    ids: Uint32Array,
    starts: Uint32Array,
    lengths: Uint32Array,
    oversizedIdCount?: number,
    malformedRecordCount?: number,
    typeIndices?: Uint16Array,
    typeStrings?: string[],
  ): void;
}

/**
 * Build the `onEntityIndex` callback for `processAdaptive`, forwarding to
 * whatever `resolveSink` returns -- or doing nothing when the parser fell back
 * to the main thread and there is no worker to hand anything to.
 *
 * A resolver rather than the sink itself, because the sink does not exist yet
 * when this callback is built. `useIfcLoader` calls `processAdaptive`
 * synchronously and only assigns its `WorkerParser` in the
 * `setTimeout(startDataModelParsing, 0)` task that runs afterwards, so a helper
 * that captured the VALUE would close over null for the life of the load and
 * drop both counts on every load large enough to take this path.
 *
 * Deferred mode holds the shared columns until `release()` so parser allocation
 * can follow a geometry worker's completion. Callers also release on stream
 * completion or shutdown: empty or failed geometry must never park metadata.
 * A deadline also releases slow streams before the parser's own handoff timeout
 * could start a redundant scan. Use a null deadline when a File parser has not
 * started yet and must wait for its source. Release is idempotent; late indexes pass through.
 */
export interface RetainedEntityIndex {
  ids: Uint32Array;
  starts: Uint32Array;
  lengths: Uint32Array;
  oversizedIdCount?: number;
  malformedRecordCount?: number;
  typeIndices?: Uint16Array;
  typeStrings?: string[];
}

/** Give a sink an index that is already complete. */
export function handOverEntityIndex(sink: EntityIndexSink, index: RetainedEntityIndex): void {
  sink.setEntityIndex(
    index.ids, index.starts, index.lengths, index.oversizedIdCount, index.malformedRecordCount, index.typeIndices, index.typeStrings,
  );
}

export function forwardEntityIndexTo(
  resolveSink: () => EntityIndexSink | null | undefined,
  deferUntilWorkerFinishes = false,
  maximumWaitMs: number | null = 10_000,
  onMissing?: () => void,
) {
  let ready = !deferUntilWorkerFinishes;
  let finished = false;
  let pending: Parameters<EntityIndexSink['setEntityIndex']> | undefined;
  let latest: RetainedEntityIndex | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const forward = (
    ids: Uint32Array,
    starts: Uint32Array,
    lengths: Uint32Array,
    oversizedIdCount?: number,
    malformedRecordCount?: number,
    typeIndices?: Uint16Array,
    typeStrings?: string[],
  ): void => {
    latest = { ids, starts, lengths, oversizedIdCount, malformedRecordCount, typeIndices, typeStrings };
    const args: Parameters<EntityIndexSink['setEntityIndex']> = [
      ids, starts, lengths, oversizedIdCount, malformedRecordCount, typeIndices, typeStrings,
    ];
    if (!ready) { pending = args; return; }
    resolveSink()?.setEntityIndex(...args);
  };
  const release = (endOfStream = false): void => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    ready = true;
    const args = pending;
    pending = undefined;
    if (args) forward(...args);
    // A worker finishing or the memory timer expiring can precede the
    // index. Only stream shutdown guarantees that no more columns can arrive.
    if (endOfStream && !finished) {
      finished = true;
      if (!latest) onMissing?.();
    }
  };
  // The pre-pass can win the race with the task that starts the parser.
  const connect = () => {
    const sink = resolveSink();
    if (ready && latest && sink) handOverEntityIndex(sink, latest);
  };
  const getLatest = (): RetainedEntityIndex | undefined => latest;
  const clear = (): void => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    pending = undefined;
    latest = undefined;
    finished = true;
  };
  if (deferUntilWorkerFinishes && maximumWaitMs !== null) timer = setTimeout(release, maximumWaitMs);
  return Object.assign(forward, { release, getLatest, clear, connect });
}

/** One immutable-source fingerprint slot per load; never cache or reuse it. */
export function createSourceFingerprintCell(source: SharedArrayBuffer | null | undefined, enabled: boolean): SharedArrayBuffer | undefined {
  if (!enabled || !source) return undefined;
  const cell = new SharedArrayBuffer(16), words = new Uint32Array(cell);
  words[0] = source.byteLength >>> 0;
  words[1] = Math.floor(source.byteLength / 0x100000000);
  return cell;
}
