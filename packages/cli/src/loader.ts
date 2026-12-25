/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC file loader — reads and parses IFC files for CLI commands.
 */

import { logger } from './logger.js';
import { readModelInput, type ModelInput } from './model-input.js';
import { IfcParser, IfcInputError, assertParsedEntities, unwrapIfcZipWithResources, validateStepInput, type IfcDataStore } from '@ifc-lite/parser';
import { createBimContext, type BimContext } from '@ifc-lite/sdk';
import { HeadlessBackend } from './headless-backend.js';
import { createStreamingViewerAdapter, createStreamingVisibilityAdapter } from './streaming-viewer.js';

/**
 * Parse an IFC model (a local path or an `oci://` reference) into an
 * IfcDataStore. Suppresses parser console output for clean CLI experience.
 */
export async function loadIfcFile(filePath: string): Promise<IfcDataStore> {
  const input = await readModelInput(filePath);
  return loadIfcBytes(input.bytes, input.label);
}

/**
 * Parse IFC bytes ALREADY in memory into an IfcDataStore — same validation and
 * console-capture as {@link loadIfcFile}, but without a disk read. Lets callers
 * that already hold the file buffer (e.g. `diagnose-geometry`, which read the
 * bytes once for the geometry pass) resolve GlobalId→expressId without a second
 * `readFile` of the same file. `label` is only used in error messages.
 */
export async function loadIfcBytes(
  bytes: Uint8Array,
  label = 'input',
): Promise<IfcDataStore> {
  try {
    return await parseIfcBytes(bytes, label);
  } catch (err) {
    if (!(err instanceof IfcBytesRejectedError)) throw err;
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}

/** The `scan:` diagnostics each loaded store was parsed with (#7610). */
const incompleteScans = new WeakMap<IfcDataStore, readonly string[]>();

/** Sibling texture resources retained from `.ifczip` archives for headless USDZ export. */
const retainedZipResources = new WeakMap<IfcDataStore, ReadonlyMap<string, Uint8Array>>();

/** Return retained `.ifczip` sibling resources (if any) associated with `store`. */
export function retainedArchiveResources(store: IfcDataStore): ReadonlyMap<string, Uint8Array> | undefined {
  return retainedZipResources.get(store);
}

function normalizeArchiveResources(
  unwrapped: Awaited<ReturnType<typeof unwrapIfcZipWithResources>>,
): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const modelDir = unwrapped.modelPath
    ? unwrapped.modelPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/[^/]+$/, '')
    : '';
  // Pass 1: raw and cleaned original archive paths.
  for (const [key, bytes] of unwrapped.originalResources) {
    out.set(key, bytes);
    const clean = key.replace(/\\/g, '/').replace(/^\.\//, '');
    if (clean !== key) out.set(clean, bytes);
  }
  // Pass 2: paths relative to the model entry directory override root entries on collision.
  if (modelDir) {
    for (const [key, bytes] of unwrapped.originalResources) {
      const clean = key.replace(/\\/g, '/').replace(/^\.\//, '');
      if (clean.startsWith(modelDir) && clean.length > modelDir.length) {
        out.set(clean.slice(modelDir.length), bytes);
      }
    }
  }
  // Pass 3: lowercase basename aliases as non-overwriting fallback.
  for (const [key, bytes] of unwrapped.resources) {
    if (!out.has(key)) out.set(key, bytes);
  }
  return out;
}

/**
 * The scan diagnostics `store` was loaded with: empty when every record the
 * file declares was read, otherwise the lines already warned on stderr. Lets
 * a command explain an answer the missing records change, such as an id that
 * is "not found" because the scan refused its record.
 */
export function scanCompletenessWarnings(store: IfcDataStore): readonly string[] {
  return incompleteScans.get(store) ?? [];
}

/** Bytes {@link parseIfcBytes} refused: empty, not STEP, truncated, with no DATA section, or with no readable entity. */
class IfcBytesRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IfcBytesRejectedError';
  }
}

/**
 * {@link loadIfcBytes} for a caller that must survive a bad file (a flow's
 * `model.openFromSource` mid-run): the same checks, but a rejection throws
 * {@link IfcBytesRejectedError} instead of exiting the process.
 */
export async function parseIfcBytes(
  bytes: Uint8Array,
  label = 'input',
): Promise<IfcDataStore> {
  try {
    let stepInput = bytes;
    let zipResources: Map<string, Uint8Array> | undefined;
    if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const exact = new Uint8Array(bytes.byteLength);
      exact.set(bytes);
      try {
        const unwrapped = await unwrapIfcZipWithResources(exact.buffer);
        stepInput = new Uint8Array(unwrapped.model);
        if (unwrapped.originalResources.size > 0 || unwrapped.resources.size > 0) {
          zipResources = normalizeArchiveResources(unwrapped);
        }
      } catch (err) {
        throw new IfcInputError('INVALID_ARCHIVE', `${label}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }
    }
    const store = await parseValidStep(await validateStepInput(stepInput, label), label);
    if (zipResources && zipResources.size > 0) retainedZipResources.set(store, zipResources);
    return store;
  } catch (error) {
    if (!(error instanceof IfcInputError)) throw error;
    throw new IfcBytesRejectedError(error.message);
  }
}

/** Parse bytes that passed {@link validateStepInput}; throws `IfcInputError` for a store with no entity. */
async function parseValidStep(bytes: Uint8Array, label: string): Promise<IfcDataStore> {
  const parser = new IfcParser();

  // Capture the parser's internal console.log/warn during parsing and route
  // them to logger.debug: silent by default (stdout stays clean for payloads),
  // visible on stderr under --verbose/--debug. The console capture is the
  // belt-and-suspenders for raw console lines the parser emits outside its
  // onDiagnostic channel.
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...parts: unknown[]) => {
    logger.debug(`parser: ${parts.map(String).join(' ')}`);
  };
  console.warn = (...parts: unknown[]) => {
    logger.debug(`parser: ${parts.map(String).join(' ')}`);
  };
  try {
    // Ensure we pass the exact slice — Node Buffers / Uint8Array views may be
    // windows into a larger pooled ArrayBuffer, so `.buffer` can include extra
    // bytes.
    const arrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const scanWarnings: string[] = [];
    const store = await parser.parseColumnar(arrayBuffer, {
      // The structured diagnostic channel, captured directly. A `scan:` line
      // says the model is SHORT: records were dropped (#3695, #7541) or
      // skipped (#3395). Like the truncation check above, that is not debug
      // detail: every command would otherwise answer, and `mutate`/`export`
      // write, from a model missing records with nothing said (#7610). So
      // those go to stderr at warn level, which keeps stdout clean for
      // payloads; the rest stays debug. A `schema:` line (an IFC 4.4 draft
      // read as IFC4X3) is a warning too, but the model is not short.
      onDiagnostic: (m: string) => {
        const short = m.startsWith('scan: ');
        if (!short && !m.startsWith('schema: ')) return logger.debug(`parser: ${m}`);
        if (short) scanWarnings.push(m);
        logger.warn(`Warning: ${label}: ${m}`);
      },
    });
    assertParsedEntities(store, bytes, label); // a DATA section of only unreadable records is not a model
    store.fileSize = bytes.byteLength;
    if (scanWarnings.length > 0) incompleteScans.set(store, scanWarnings);
    return store;
  } finally {
    console.log = origLog;
    console.warn = origWarn;
  }
}

/**
 * Create a BimContext backed by a headless backend from an IFC model: a path
 * or `oci://` reference, or a {@link ModelInput} the caller already read.
 */
export async function createHeadlessContext(source: string | ModelInput): Promise<{ bim: BimContext; store: IfcDataStore; backend: HeadlessBackend }> {
  const input = typeof source === 'string' ? await readModelInput(source) : source;
  const store = await loadIfcBytes(input.bytes, input.label);
  const backend = new HeadlessBackend(store, input.name);
  const bim = createBimContext({ backend });
  return { bim, store, backend };
}

/**
 * Create a BimContext that streams viewer commands to a running `ifc-lite view` server.
 *
 * SDK calls like `bim.viewer.colorize(...)` and `bim.viewer.isolate(...)` are
 * forwarded to the viewer via its REST API, updating the 3D view in real time.
 */
export async function createStreamingContext(
  filePath: string,
  viewerPort: number,
): Promise<{ bim: BimContext; store: IfcDataStore }> {
  const input = await readModelInput(filePath);
  const store = await loadIfcBytes(input.bytes, input.label);
  const backend = new HeadlessBackend(store, input.name);

  backend.attachStreamingAdapters(createStreamingViewerAdapter(viewerPort), createStreamingVisibilityAdapter(viewerPort));

  const bim = createBimContext({ backend });
  return { bim, store };
}
