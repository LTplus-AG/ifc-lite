/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Local layer store for `ifc-lite layer` / `ifc-lite ref` commands.
 *
 * Rooted at `.ifc-lite/` of the cwd (overridable with `--store <dir>`):
 *
 *   .ifc-lite/layers/<blake3 hex>.ifcx   published layer documents
 *   .ifc-lite/refs.json                  named refs → ordered layer ids
 *   .ifc-lite/draft.json                 draft descriptor (layer create)
 *   .ifc-lite/evidence/<blake3 hex>      check-evidence bytes (IDS specs +
 *                                        reports) behind manifest digests
 *
 * Spec: docs/architecture/layer-prs/09-cli.md.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { IfcxFile } from '@ifc-lite/ifcx';
import { blake3Digest, computeLayerId, computeStackHash, parseIfcxLayerJson as parseIfcxDocument, readIfcxStack, stringifyIfcx } from '@ifc-lite/ifcx';
import type { RefEntry } from '@ifc-lite/merge';
import { fatal, getFlag } from '../output.js';

let atomicWriteSeq = 0;

/**
 * Write via temp file + rename so a crash or a concurrent CLI process
 * never leaves a torn refs.json or layer file behind.
 */
function writeFileAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.${atomicWriteSeq++}.tmp`;
  writeFileSync(tmp, text, 'utf-8');
  renameSync(tmp, path);
}

// Ref shapes are owned by the shared merge flow (`@ifc-lite/merge`
// ref-flow.ts) so the CLI store and the registry store cannot drift.
export type { RefEntry } from '@ifc-lite/merge';

export interface RefsFile {
  refs: Record<string, RefEntry>;
}

/** Draft descriptor recorded by `ifc-lite layer create`. */
export interface DraftDescriptor {
  /** Base ref name ('-' for none). */
  base: string;
  /** Stack hash of the base ref at draft-creation time. */
  baseStackHash: string;
  intent: string;
  scope: string[];
  created: string;
}

export interface LayerStore {
  dir: string;
}

/** Open (without creating) a store rooted at `dir` or `<cwd>/.ifc-lite`. */
export function openStore(dir?: string): LayerStore {
  return { dir: resolve(dir ?? join(process.cwd(), '.ifc-lite')) };
}

/** Store from CLI args: honours the `--store <dir>` override. */
export function storeFromArgs(args: string[]): LayerStore {
  return openStore(getFlag(args, '--store'));
}

function layersDir(store: LayerStore): string {
  return join(store.dir, 'layers');
}

function refsPath(store: LayerStore): string {
  return join(store.dir, 'refs.json');
}

function draftPath(store: LayerStore): string {
  return join(store.dir, 'draft.json');
}

// ---------------------------------------------------------------------------
// refs.json
// ---------------------------------------------------------------------------

export function readRefs(store: LayerStore): RefsFile {
  if (!existsSync(refsPath(store))) return { refs: {} };
  const parsed: unknown = JSON.parse(readFileSync(refsPath(store), 'utf-8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Corrupt refs.json at ${refsPath(store)}: expected an object`);
  }
  const refs = (parsed as { refs?: unknown }).refs;
  if (typeof refs !== 'object' || refs === null || Array.isArray(refs)) {
    throw new Error(`Corrupt refs.json at ${refsPath(store)}: missing "refs" object`);
  }
  for (const [name, entry] of Object.entries(refs)) {
    const candidate = entry as Partial<RefEntry> | null;
    if (
      typeof candidate !== 'object' ||
      candidate === null ||
      !Array.isArray(candidate.layers) ||
      !candidate.layers.every((id) => typeof id === 'string')
    ) {
      throw new Error(
        `Corrupt refs.json at ${refsPath(store)}: ref "${name}" must have layers: string[]`
      );
    }
    const policy = candidate.policy;
    if (policy !== undefined) {
      const okApproval =
        policy.requireHumanApproval === undefined || typeof policy.requireHumanApproval === 'boolean';
      const okChecks =
        policy.requiredChecks === undefined ||
        (Array.isArray(policy.requiredChecks) && policy.requiredChecks.every((c) => typeof c === 'string'));
      if (typeof policy !== 'object' || policy === null || !okApproval || !okChecks) {
        throw new Error(`Corrupt refs.json at ${refsPath(store)}: ref "${name}" has an invalid policy`);
      }
    }
  }
  return { refs: refs as Record<string, RefEntry> };
}

function writeRefs(store: LayerStore, refs: RefsFile): void {
  mkdirSync(store.dir, { recursive: true });
  writeFileAtomic(refsPath(store), `${JSON.stringify(refs, null, 2)}\n`);
}

export function getRef(store: LayerStore, name: string): RefEntry | undefined {
  return readRefs(store).refs[name];
}

export function requireRef(store: LayerStore, name: string): RefEntry {
  const entry = getRef(store, name);
  if (!entry) throw new Error(`No ref named "${name}" in store ${store.dir}`);
  return entry;
}

export function setRef(store: LayerStore, name: string, entry: RefEntry): void {
  const refs = readRefs(store);
  const previous = refs.refs[name]?.layers;
  if (!previous || previous.length !== entry.layers.length || entry.layers.some((id, i) => id !== previous[i])) {
    checkStack(store, entry.layers);
  }
  refs.refs[name] = entry;
  writeRefs(store, refs);
}

/**
 * Refuse a ref whose layers, read one by one, are fine and together are not: ifcx-param data in one puts its
 * limits on all. A layer that is missing or damaged is reported when it is loaded.
 */
function checkStack(store: LayerStore, layers: readonly string[]): void {
  const stored = layers.filter((id) => hasLayer(store, id)).map((id) => layerSource(store, id));
  readIfcxStack(stored, ({ content }): { data?: unknown } => {
    try {
      return parseIfcxDocument(content.toString('utf-8')) as { data?: unknown };
    } catch { /* swallow-ok: loading the layer reports it */
      return {};
    }
  });
}

/** Stack hash of a ref's current layer list. */
export function refStackHash(store: LayerStore, name: string): string {
  return computeStackHash(requireRef(store, name).layers);
}

// ---------------------------------------------------------------------------
// layers/<hex>.ifcx
// ---------------------------------------------------------------------------

function hexOf(layerId: string): string {
  return layerId.startsWith('blake3:') ? layerId.slice('blake3:'.length) : layerId;
}

/** Persist a published layer; `file.header.id` must be its blake3 id. */
export function storeLayer(store: LayerStore, file: IfcxFile, base: readonly LoadedLayer[] = []): string {
  const id = file.header.id;
  if (!id.startsWith('blake3:')) {
    throw new Error(`Layer header.id must be a blake3 content address, got "${id}"`);
  }
  // Provenance or pretty printing can put the stored bytes under limits the raw delta passed.
  const text = `${stringifyIfcx(file, true)}\n`;
  const source = { content: Buffer.from(text), label: `IFCX (layer ${id})`, id };
  readIfcxStack([...base, source], (_, i) => base[i]?.file ?? verifiedLayer(store, source));
  mkdirSync(layersDir(store), { recursive: true });
  writeFileAtomic(join(layersDir(store), `${hexOf(id)}.ifcx`), text);
  return id;
}

function hasLayer(store: LayerStore, layerId: string): boolean {
  return existsSync(join(layersDir(store), `${hexOf(layerId)}.ifcx`));
}

/** Resolve a full id, bare hex, or unique hex prefix to a full layer id. */
export function resolveLayerId(store: LayerStore, idOrPrefix: string): string {
  const hex = hexOf(idOrPrefix);
  if (existsSync(join(layersDir(store), `${hex}.ifcx`))) return `blake3:${hex}`;
  if (!existsSync(layersDir(store))) {
    throw new Error(`No layer "${idOrPrefix}" — store ${store.dir} has no layers`);
  }
  const matches = readdirSync(layersDir(store)).filter(
    (f) => f.endsWith('.ifcx') && f.startsWith(hex)
  );
  if (matches.length === 1) return `blake3:${matches[0].slice(0, -'.ifcx'.length)}`;
  if (matches.length === 0) throw new Error(`No layer "${idOrPrefix}" in store ${store.dir}`);
  throw new Error(`Layer id prefix "${idOrPrefix}" is ambiguous (${matches.length} matches)`);
}

/** The bytes of an IFCX document, and the id its content must hash to if it is a stored layer. */
interface LayerSource {
  content: Buffer;
  label: string;
  id?: string;
}

function layerSource(store: LayerStore, layerId: string): LayerSource {
  const id = resolveLayerId(store, layerId);
  const content = readFileSync(join(layersDir(store), `${hexOf(id)}.ifcx`));
  return { content, label: `IFCX (layer ${id})`, id };
}

const fileSource = (path: string): LayerSource => ({ content: readFileSync(path), label: `IFCX (${path})` });

export function loadLayer(store: LayerStore, layerId: string): IfcxFile {
  return readSources(store, [layerSource(store, layerId)])[0];
}

/** Read documents that are composed together: ifcx-param data in one puts its limits on all. */
function readSources(store: LayerStore, sources: LayerSource[]): IfcxFile[] {
  return readIfcxStack(sources, (source) => verifiedLayer(store, source));
}

function verifiedLayer(store: LayerStore, { content, label, id }: LayerSource): IfcxFile {
  const file = parseLayerJson(content.toString('utf-8'), label);
  if (id === undefined) return file;
  // Content addressing is only protection if it is checked: a layer file
  // edited or bit-rotted on disk must fail loudly here, not compose
  // silently into refs and merges.
  const actual = computeLayerId(file);
  if (actual !== id) {
    throw new Error(
      `Layer ${id} failed integrity verification — its content hashes to ${actual}. ` +
        `The file in ${layersDir(store)} was modified or corrupted after publishing.`
    );
  }
  return file;
}

type LoadedLayer = LayerSource & { file: IfcxFile };

/** Keep the original bytes for checking an overlay that may activate limits on its base. */
export function loadStack(store: LayerStore, ids: readonly string[]): LoadedLayer[] {
  const sources = ids.map((id) => layerSource(store, id));
  const files = readSources(store, sources);
  return sources.map((source, i) => ({ ...source, file: files[i] }));
}

/** Load a ref's layer documents, ordered weakest first. */
export function loadRefLayers(store: LayerStore, name: string): IfcxFile[] {
  return loadStack(store, requireRef(store, name).layers).map(({ file }) => file);
}

// ---------------------------------------------------------------------------
// evidence/<hex> — check-evidence bytes (08-review.md §8.4)
// ---------------------------------------------------------------------------

function evidenceDir(store: LayerStore): string {
  return join(store.dir, 'evidence');
}

/**
 * Content-address check evidence (an IDS spec or report) so `layer push`
 * can later upload the bytes a manifest's `specDigest`/`report` name.
 * Returns the `blake3:<hex>` digest — the same value the manifest carries.
 */
export function storeEvidence(store: LayerStore, content: string): string {
  const digest = blake3Digest(content);
  mkdirSync(evidenceDir(store), { recursive: true });
  writeFileAtomic(join(evidenceDir(store), hexOf(digest)), content);
  return digest;
}

export function loadEvidence(store: LayerStore, digest: string): string | undefined {
  // Digests come from provenance manifests, i.e. FOREIGN data: a crafted
  // check entry like `report: "../../.env"` must not become a path under
  // the evidence dir (layer push would read and upload the file). Only the
  // exact content-address shape ever reaches the filesystem.
  const hex = hexOf(digest);
  if (!/^[0-9a-f]{64}$/.test(hex)) return undefined;
  const file = join(evidenceDir(store), hex);
  if (!existsSync(file)) return undefined;
  return readFileSync(file, 'utf-8');
}

// ---------------------------------------------------------------------------
// draft.json
// ---------------------------------------------------------------------------

export function readDraft(store: LayerStore): DraftDescriptor | undefined {
  if (!existsSync(draftPath(store))) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(draftPath(store), 'utf-8'));
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Corrupt draft.json at ${draftPath(store)}`);
  }
  return parsed as DraftDescriptor;
}

export function writeDraft(store: LayerStore, draft: DraftDescriptor): void {
  mkdirSync(store.dir, { recursive: true });
  writeFileAtomic(draftPath(store), `${JSON.stringify(draft, null, 2)}\n`);
}

export function deleteDraft(store: LayerStore): void {
  if (existsSync(draftPath(store))) rmSync(draftPath(store));
}

// ---------------------------------------------------------------------------
// IFCX file helpers + side resolution
// ---------------------------------------------------------------------------

function parseLayerJson(text: string, label: string): IfcxFile {
  let parsed: unknown;
  try {
    parsed = parseIfcxDocument(text);
  } catch (err) {
    throw new Error(`Invalid ${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const file = parsed as IfcxFile;
  if (typeof file !== 'object' || file === null || typeof file.header !== 'object' || !Array.isArray(file.data)) {
    throw new Error(`Invalid ${label}: expected { header, imports, schemas, data }`);
  }
  return {
    header: file.header,
    imports: Array.isArray(file.imports) ? file.imports : [],
    schemas: typeof file.schemas === 'object' && file.schemas !== null ? file.schemas : {},
    data: file.data,
  };
}

/** Read a document from `path` that goes on top of the ref `base`, if there is one. */
export function readIfcxFile(store: LayerStore, path: string, base: string | null = null): IfcxFile {
  const below = base === null ? [] : requireRef(store, base).layers.map((id) => layerSource(store, id));
  return readSources(store, [...below, fileSource(path)])[below.length];
}

export interface ResolvedSide {
  kind: 'ref' | 'layer' | 'file';
  /** Ordered layer documents (a ref's stack, or a single document). */
  layers: IfcxFile[];
  label: string;
}

/**
 * Resolve a `<layer-id|ref|file.ifcx>` argument to an ordered layer list:
 * refs win over layer ids, layer ids over file paths.
 */
export function resolveSide(store: LayerStore, spec: string): ResolvedSide {
  if (getRef(store, spec)) {
    return { kind: 'ref', layers: loadRefLayers(store, spec), label: `ref ${spec}` };
  }
  if (spec.startsWith('blake3:') || hasLayer(store, spec)) {
    const id = resolveLayerId(store, spec);
    return { kind: 'layer', layers: [loadLayer(store, id)], label: id };
  }
  if (existsSync(spec)) {
    return { kind: 'file', layers: [readIfcxFile(store, spec)], label: spec };
  }
  // Last chance: maybe it is a layer-id prefix.
  const id = resolveLayerId(store, spec);
  return { kind: 'layer', layers: [loadLayer(store, id)], label: id };
}

/** Short display form of a `blake3:<hex>` id. */
export function shortId(layerId: string): string {
  return hexOf(layerId).slice(0, 12);
}

/** `--principal`, refused when blank: a blank principal names nobody. */
export function principalFlag(args: string[]): string | undefined {
  const principal = getFlag(args, '--principal');
  if (principal !== undefined && !principal.trim()) fatal('--principal must name someone');
  return principal;
}

/** Default principal for provenance authorship; a blank env value names nobody. */
export function defaultPrincipal(): string {
  return [process.env.USER, process.env.USERNAME].find((name) => name?.trim()) ?? 'unknown';
}
