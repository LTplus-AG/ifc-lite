/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared helpers used by tool handlers. Most importantly:
 *   - resolveModel(): pick the right LoadedModel given an optional model_id,
 *     erroring if none is loaded or the caller didn't pick when several are.
 *   - okResult(): build a standard CallToolResult with both human text and
 *     structuredContent.
 */

import { EntityNode } from '@ifc-lite/query';
import { iterateEffectiveEntityIds } from '@ifc-lite/mutations';
import type { CallToolResult, ContentBlock } from '../protocol/index.js';
import type { LoadedModel, ToolContext } from '../context.js';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { modelAllowed } from '../auth/scope.js';
import { pendingOverlay } from '@ifc-lite/sdk/headless';

/**
 * Throw PERMISSION_DENIED when the caller's scope carries a model allowlist
 * that excludes `model`. Central guard so per-model access control is enforced
 * at the model-resolution choke point rather than per-tool.
 */
export function assertModelAccess(ctx: ToolContext, model: LoadedModel): LoadedModel {
  if (!modelAllowed(ctx.scope, model.id)) {
    throw new ToolExecutionError({
      code: ToolErrorCode.PERMISSION_DENIED,
      message: `Access to model '${model.id}' is not permitted for this token.`,
    });
  }
  return model;
}

/** Model IDs the caller's scope permits — never leak identifiers outside scope. */
export function listAllowedModelIds(ctx: ToolContext): string[] {
  return ctx.registry.list().filter((m) => modelAllowed(ctx.scope, m.id)).map((m) => m.id);
}

/** The first loaded model the caller's scope permits, for a tool that works the same on any model. */
export function firstAllowedModel(ctx: ToolContext): LoadedModel | undefined {
  return ctx.registry.list().find((m) => modelAllowed(ctx.scope, m.id));
}

/** Whether the open viewer shows a model the token may not read. A call may then learn that a viewer is open, and no more. */
export function viewerShowsHiddenModel(ctx: ToolContext): boolean {
  const modelId = ctx.viewer?.state()?.modelId;
  return Boolean(modelId) && !modelAllowed(ctx.scope, modelId!);
}

export function resolveModel(ctx: ToolContext, modelId?: string): LoadedModel {
  if (ctx.registry.count() === 0) {
    throw new ToolExecutionError({
      code: ToolErrorCode.MODEL_NOT_FOUND,
      message: 'No models loaded. Call `model_load` first or start the server with a file path.',
    });
  }
  if (modelId) {
    const found = ctx.registry.get(modelId);
    if (!found) {
      throw new ToolExecutionError({
        code: ToolErrorCode.MODEL_NOT_FOUND,
        message: `Model '${modelId}' not loaded.`,
        details: { available: listAllowedModelIds(ctx) },
      });
    }
    return assertModelAccess(ctx, found);
  }
  if (ctx.registry.count() > 1) {
    throw new ToolExecutionError({
      code: ToolErrorCode.MODEL_REQUIRED,
      message: 'Multiple models loaded; pass `model_id` to pick one.',
      details: { available: listAllowedModelIds(ctx) },
    });
  }
  const only = ctx.registry.resolve();
  if (!only) throw new ToolExecutionError({ code: ToolErrorCode.MODEL_NOT_FOUND, message: 'No model available.' });
  if (!modelAllowed(ctx.scope, only.id)) {
    // The caller did not name this model, so the error does not either.
    throw new ToolExecutionError({ code: ToolErrorCode.PERMISSION_DENIED, message: 'The loaded model is not permitted for this token.' });
  }
  return only;
}

/**
 * An entity "not found" in a model the scan read short may be one of the
 * records it dropped (an unescaped apostrophe, #7541) rather than one the file
 * never declared. Say so on the error's `hint` (#7610), where a tool's error
 * becomes a result: the dispatcher, and `mutation_batch`, which runs its
 * sub-tools itself. The lookup mirrors resolveModel without its errors, and a
 * model the caller may not access is never mentioned: a tool can miss an
 * entity (a BCF topic, say) without resolving any model.
 */
export function withScanHint(err: ToolExecutionError, ctx: ToolContext, modelId?: string): ToolExecutionError {
  if (err.code !== ToolErrorCode.ENTITY_NOT_FOUND || err.hint) return err;
  const model = modelId ? ctx.registry.get(modelId) : ctx.registry.count() === 1 ? ctx.registry.resolve() : undefined;
  if (!model?.scanWarnings?.length || !modelAllowed(ctx.scope, model.id)) return err;
  return new ToolExecutionError({
    code: err.code,
    message: err.message,
    details: err.details,
    hint: `Model '${model.id}' was read short: the scan dropped or skipped records its file declares ` +
      '(see the warnings `model_load` returned), so this entity may be one of them.',
  });
}

/**
 * **The GlobalId precedence rule, defined once.**
 *
 * A `model_id` names a session, not a file, so resolving a GlobalId has to
 * include what `entity_create` queued and exclude what `entity_delete`
 * tombstoned (#2004). An agent that creates an entity and then addresses it by
 * the GlobalId it just wrote — to read it back, or to set a property on it — has
 * to reach it, and one that addresses an entity it deleted must not.
 *
 * **Queued entities come first.** They are few, and a re-GUID that reuses a
 * deleted entity's GlobalId should resolve to the live one. That order is not an
 * implementation detail: it is what `get_entity`, `entity_set_property`,
 * `entity_delete` and `bsdd_match` all answer with, so anything keyed by
 * GlobalId has to agree with it or the same identifier names two different
 * entities depending on which tool you asked (#2015).
 *
 * A GlobalId is supposed to be unique and in practice is not — a session can
 * create an entity under an id the file already uses, which is exactly what
 * `model_audit`'s `duplicate-globalid` rule reports. Both functions below apply
 * the same order; {@link resolveGlobalIds} additionally hands back the whole
 * carrier list, because a caller that asked by GlobalId and got one of two
 * entities deserves to be told rather than to guess.
 */

/** The expressId carrying `globalId` in this session, or null — the first entry
 *  {@link resolveGlobalIds} would list for it. Early-exits on the first match,
 *  which is why it is the single-lookup path; error policy is the caller's, so
 *  it returns null rather than throwing. */
export function findByGlobalId(model: LoadedModel, globalId: string): number | null {
  const overlay = pendingOverlay(model);
  for (const created of overlay?.created ?? []) {
    if (created.globalId === globalId) return created.expressId;
  }
  for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, model.backend.getMutationView())) {
    if (overlayCreated) continue; // Queued carriers already took precedence.
    if (new EntityNode(model.store, expressId).globalId === globalId) return expressId;
  }
  return null;
}

/**
 * Every live carrier of each requested GlobalId, in the precedence above.
 *
 * One pass over the store for the whole request rather than one per key, which
 * is why bulk readers use this instead of calling {@link findByGlobalId} in a
 * loop. Keys with no carrier are absent from the result.
 */
export function resolveGlobalIds(model: LoadedModel, globalIds: Iterable<string>): Map<string, number[]> {
  const wanted = new Set(globalIds);
  const carriers = new Map<string, number[]>();
  if (wanted.size === 0) return carriers;
  const note = (globalId: string, expressId: number): void => {
    const list = carriers.get(globalId);
    if (list) list.push(expressId);
    else carriers.set(globalId, [expressId]);
  };
  const overlay = pendingOverlay(model);
  for (const created of overlay?.created ?? []) {
    if (wanted.has(created.globalId)) note(created.globalId, created.expressId);
  }
  for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, model.backend.getMutationView())) {
    if (overlayCreated) continue; // Queued carriers already took precedence.
    // A store entity's GlobalId is the one attribute no MCP write can change —
    // `entity_set_attribute` accepts Name/Description/ObjectType/Tag — so
    // reading it off the store is exact, not stale.
    const globalId = new EntityNode(model.store, expressId).globalId;
    if (wanted.has(globalId)) note(globalId, expressId);
  }
  return carriers;
}

export function okResult<T extends Record<string, unknown>>(text: string, structured: T): CallToolResult & { structuredContent: T };
export function okResult(text: string, structured?: Record<string, unknown>): CallToolResult;
export function okResult(text: string, structured?: Record<string, unknown>): CallToolResult {
  const content: ContentBlock[] = [{ type: 'text', text }];
  if (structured) {
    return { content, structuredContent: structured };
  }
  return { content };
}

/**
 * A number for tool TEXT, grouped the en-US way (`2,500`) on every host.
 *
 * `toLocaleString()` with no argument follows the host's `LC_ALL` / `LANG`, so
 * the same tool call answered `2 500` on a Swedish machine and `2.500` on a
 * German one (#7027). Tool text is English prose read by a model and a person;
 * its numbers are en-US wherever the server runs. Machine-read values do not
 * come through here: they travel as plain numbers in `structuredContent`.
 */
export function fmtInt(n: number): string {
  return n.toLocaleString('en-US');
}

export function fmtCount(n: number, singular: string, plural?: string): string {
  if (n === 1) return `1 ${singular}`;
  return `${fmtInt(n)} ${plural ?? singular + 's'}`;
}

/** Slice a large array down to `limit` and return `{ items, truncated }`. */
export function paginate<T>(items: T[], limit: number, offset = 0): { items: T[]; truncated: boolean; total: number } {
  const total = items.length;
  const slice = items.slice(offset, offset + limit);
  return { items: slice, truncated: offset + limit < total, total };
}
