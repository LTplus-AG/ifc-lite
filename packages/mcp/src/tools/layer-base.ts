/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Resolve a draft's immutable base before registering any private state. */
import {
  computeLayerId, computeStackHash, parseIfcxLayerJson, readIfcxStack, readProvenance,
  type IfcxFile, type ProvenanceBase,
} from '@ifc-lite/ifcx';
import { modelAllowed, scopeAllows } from '../auth/scope.js';
import type { LoadedModel, ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { createDraft, isCurrentWorkspace, resolveBase, type CreateDraftInit, type LayerWorkspace } from './layer-store.js';

const MAX_DEPTH = 128;
const MAX_LAYERS = 4096;
// Computing a prefix hash visits every id in the prefix. Charge for those visits too.
const MAX_WORK = 1_000_000;

function invalid(reason: string): never {
  throw new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message: `Cannot resolve draft base: ${reason}.` });
}

function readable(ctx: ToolContext, model: LoadedModel): boolean {
  const live = ctx.currentScope?.() ?? ctx.scope;
  return scopeAllows(ctx.scope, 'read') && modelAllowed(ctx.scope, model.id)
    && scopeAllows(live, 'read') && modelAllowed(live, model.id);
}

function missing(ctx: ToolContext, name?: string): never {
  throw new ToolExecutionError({
    code: ToolErrorCode.ENTITY_NOT_FOUND,
    message: name === undefined ? 'The draft base is incomplete.' : `Unknown draft base '${name}'.`,
    details: { models: ctx.registry.list().filter((model) => readable(ctx, model)).map((model) => model.id) },
    hint: 'Load the original IFCX file and make sure every layer in the base is available.',
  });
}

function unsupported(reason: string): never {
  throw new ToolExecutionError({ code: ToolErrorCode.UNSUPPORTED_OPERATION, message: `Cannot open a draft on this model: ${reason}.` });
}

function checkSource(model: LoadedModel, direct: boolean): void {
  if (model.store.schemaVersion !== 'IFC5') unsupported('it is not an IFCX model');
  if (!model.store.source.byteLength) unsupported('its source is unavailable. Load the file again');
  // An ancestor is addressed by the hash of the original bytes' layer, independently of pending changes.
  if (direct && model.backend.hasPendingChanges()) unsupported('it has unsaved edits. Save and reload it first');
}

async function readSource(model: LoadedModel) {
  const source = model.store.source;
  const file = await source.withMaterializedAsync(async (content) => {
    // Use the same integer and layer identity rules as the CLI layer store (#15106).
    const [parsed] = readIfcxStack([{ content, label: 'IFCX draft base' }], ({ content: bytes }) =>
      parseIfcxLayerJson(new TextDecoder().decode(bytes)) as IfcxFile);
    return parsed;
  });
  return { model, source, file, id: computeLayerId(file) };
}

type Source = Awaited<ReturnType<typeof readSource>>;

/** Finish all checks and seed the draft in the same turn, even after an asynchronous source read. */
function install(ws: LayerWorkspace, ctx: ToolContext, init: CreateDraftInit, sources: Source[], direct?: Source) {
  if (ctx.signal.aborted || !isCurrentWorkspace(ws, ctx.session?.id)) throw new ToolExecutionError({ code: ToolErrorCode.CANCELLED, message: 'Draft creation cancelled.' });
  for (const { model, source } of sources) {
    if (!readable(ctx, model) || ctx.registry.get(model.id) !== model || model.store.source !== source) missing(ctx);
    checkSource(model, model === direct?.model);
  }
  const live = ctx.currentScope?.() ?? ctx.scope;
  if (!scopeAllows(live, 'mutate') || live.user !== ctx.scope.user) {
    throw new ToolExecutionError({ code: ToolErrorCode.PERMISSION_DENIED, message: 'Draft creation requires mutate scope.' });
  }
  return createDraft(ws, init);
}

/** Follow the same provenance for loaded files, published layers and review bases. */
async function history(ws: LayerWorkspace, ctx: ToolContext, roots: IfcxFile[] | ProvenanceBase, direct?: Source, into?: string) {
  let work = MAX_WORK;
  function charge(count = 1) {
    work -= count;
    if (work < 0) invalid('provenance work limit exceeded');
  }
  const stacks = new Map<string, IfcxFile[]>();
  const refs = [...ws.refs.keys()].filter((ref) => ref !== into);
  if (into !== undefined && ws.refs.has(into)) refs.unshift(into);
  function prefix(hash: string): IfcxFile[] {
    if (hash === computeStackHash([])) return [];
    const known = stacks.get(hash);
    if (known) return known;
    // A ref can have advanced since the layer was written. Only the matching prefix belongs to it.
    for (const ref of refs) {
      const ids = ws.refs.get(ref)!;
      charge();
      for (let end = 1; end <= ids.length; end++) {
        charge(end);
        const part = ids.slice(0, end);
        if (computeStackHash(part) !== hash) continue;
        const files = part.map((id) => ws.layers.get(id) ?? missing(ctx));
        stacks.set(hash, files);
        return files;
      }
    }
    return missing(ctx);
  }

  const files: IfcxFile[] = [];
  const sources = new Map<string, Source>();
  if (direct) sources.set(direct.id, direct);
  // Retain parsed files only for actual ancestors. Remember other content IDs
  // so a chain of loaded deltas does not require parsing every model at each step.
  const scanned = new Map<LoadedModel, string>();
  async function loaded(id: string): Promise<IfcxFile> {
    const known = sources.get(id);
    if (known) return known.file;
    for (const model of ctx.registry.list()) {
      charge();
      if (!readable(ctx, model) || model.store.schemaVersion !== 'IFC5' || !model.store.source.byteLength) continue;
      const prior = scanned.get(model);
      if (prior !== undefined && prior !== id) continue;
      if (prior === undefined && scanned.size >= MAX_LAYERS) invalid('too many model candidates');
      const source = await readSource(model);
      scanned.set(model, source.id);
      if (source.id !== id) continue;
      sources.set(id, source);
      return source.file;
    }
    return missing(ctx);
  }

  const active = new Set<IfcxFile>();
  const visited = new Set<IfcxFile>();
  async function visit(file: IfcxFile): Promise<void> {
    charge();
    if (visited.has(file)) return;
    if (active.has(file)) invalid('cycle in layer provenance');
    if (active.size >= MAX_DEPTH) invalid('provenance depth limit exceeded');
    if (visited.size + active.size >= MAX_LAYERS) invalid('too many ancestor layers');
    active.add(file);
    const base = readProvenance(file)?.base;
    if (base) await follow(base);
    active.delete(file);
    visited.add(file);
    files.push(file);
  }
  async function follow(base: ProvenanceBase): Promise<void> {
    if (base.kind === 'stack') {
      for (const file of prefix(base.id)) await visit(file);
    } else if (ws.layers.has(base.id)) {
      // Older layers have no manifest. Their ref prefix is part of the
      // baseline even when another delta names them as its parent.
      const parent = ws.layers.get(base.id)!;
      if (readProvenance(parent)) return visit(parent);
      for (const ids of ws.refs.values()) charge(1 + ids.length);
      for (const file of resolveBase(ws, base.id, true).files) await visit(file);
    } else {
      await visit(await loaded(base.id));
    }
  }
  if (Array.isArray(roots)) {
    for (const file of roots) await visit(file);
  } else {
    await follow(roots);
  }
  return { files, sources: [...sources.values()] };
}

/** A name comes from create_draft_layer. A review already carries a typed, immutable identity. */
export async function openBasedDraft(
  ws: LayerWorkspace, ctx: ToolContext, requested: string | ProvenanceBase | null | undefined,
  init: Omit<CreateDraftInit, 'base' | 'baseFiles'>, into?: string,
) {
  if (requested === undefined || requested === null) {
    return install(ws, ctx, { ...init, base: null, baseFiles: [] }, []);
  }
  // Published files are immutable, but a ref can advance while reading a model.
  if (ws.refs.size > MAX_LAYERS) invalid('too many refs');
  const refs = new Map<string, string[]>();
  let count = 0;
  for (const [name, ids] of ws.refs) {
    count += ids.length;
    if (count > MAX_LAYERS) invalid('too many ref entries');
    refs.set(name, ids.slice());
  }
  const snapshot = { ...ws, refs };
  let direct: Source | undefined;
  let base: ProvenanceBase | null;
  let roots: IfcxFile[] | ProvenanceBase;
  if (typeof requested !== 'string') {
    base = requested;
    roots = requested;
  } else if (refs.has(requested) || ws.layers.has(requested)) {
    ({ base, files: roots } = resolveBase(snapshot, requested));
  } else {
    const model = ctx.registry.get(requested);
    if (!model || !readable(ctx, model)) missing(ctx, requested);
    checkSource(model, true);
    direct = await readSource(model);
    base = { kind: 'layer', id: direct.id };
    // The same layer may already belong to a legacy ref. Resolve by content
    // identity so reopening a later edit uses exactly the same ancestors.
    roots = base;
  }
  const { files, sources } = await history(snapshot, ctx, roots, direct, into);
  return install(ws, ctx, { ...init, base, baseFiles: files }, sources, direct);
}
