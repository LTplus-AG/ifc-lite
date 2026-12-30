/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where a param_* call finds what a definition pins: in the definitions, data
 * packages and meshes that one open IFCX model or one draft layer embeds. The
 * evaluator picks them by digest. Nothing is read from disk or the network, and
 * another open model is never looked in, so a result names the model it is from.
 */

import { snapshotToIfcx } from '@ifc-lite/collab';
import { composeIfcx, embeddedDocuments, type EvaluationFile } from '@ifc-lite/ifcx';
import { MAX_BUNDLE, type ToolResult } from 'ifcx-param/tools';
import { modelAllowed } from '../auth/scope.js';
import type { ToolContext } from '../context.js';
import { requireOwnedDraft } from './layer-access.js';
import { getLayerWorkspace } from './layer-store.js';
import { resolveModel } from './util.js';

/** The arguments this server adds to the package's own. */
export const DOCUMENT_ARGUMENTS = {
  model_id: { type: 'string', description: 'The open IFCX model to look in. Needed when several models are open.' },
  draft_id: { type: 'string', description: 'A draft layer to look in instead. Give `model_id` too to use both.' },
} as const;

/** What those arguments do, for the description of a tool. Seven tools carry it, so it is short; {@link HINT} says it in full. */
export const DOCUMENTS_NOTE = 'The bundle is what the open IFCX model or the draft layer embeds: pins are found there by digest, and nowhere else.';

const HINT = 'A pinned definition, data package or mesh is found by its digest in what the open IFCX model or the draft layer embeds, and nowhere else. Load the IFCX file that embeds it with model_load, or name another model with `model_id` or a draft with `draft_id`.';

export interface PinnedDocuments {
  /** Recheck access after the evaluator has finished, including for an implicit selection. */
  modelId: string | undefined;
  file: EvaluationFile;
  /** What to add to the message of a pin that was not found. */
  absent: string;
  /** The definition itself may be present but unable to load a dependency. */
  searched?: string;
}

/** The documents the call may use. Throws for a model or a draft that is unknown to the caller. */
export function pinnedDocuments(ctx: ToolContext, modelId?: string, draftId?: string): PinnedDocuments {
  const files: (EvaluationFile | undefined)[] = [];
  const places: string[] = [];
  const open = ctx.registry.list().filter((m) => modelAllowed(ctx.scope, m.id));
  // Most calls need no model, so neither none nor several is an error here. A draft holds the layers it is based on and
  // may revise what the model embeds, so the model is not added to it unasked.
  const model = modelId ? resolveModel(ctx, modelId) : open.length === 1 && !draftId ? open[0] : undefined;
  if (model) {
    files.push(model.embedded);
    places.push(`the open model '${model.id}'`);
  }
  if (draftId) {
    const { doc } = requireOwnedDraft(getLayerWorkspace(ctx.session?.id), draftId, ctx.session?.principal);
    files.push(embeddedDocuments(composeIfcx(snapshotToIfcx(doc))));
    places.push(`the draft '${draftId}'`);
  }

  // Keep the declared kind through deduplication and the worker cache. Identical text under
  // a different project edge is a different input, even when it came from the previous call.
  const collect = (key: 'documents' | 'meshes') => [...new Set(files.flatMap((file) => file?.[key] ?? []))];
  const file = { documents: collect('documents'), meshes: collect('meshes') };
  const size = (texts: readonly string[]) => texts.reduce((bytes, text) => bytes + Buffer.byteLength(text), 0);
  const unnamed = model || draftId || !open.length ? '' : ` ${open.length} models are open: name the one to look in with \`model_id\`.`;
  if (size(file.documents) + size(file.meshes) > MAX_BUNDLE) {
    // The tools would refuse the whole bundle at the first pin, and a definition without one needs none.
    return { modelId: model?.id, file: { documents: [], meshes: [] }, absent: `None of the documents in ${places.join(' and ')} was used: together they hold more than ${MAX_BUNDLE} bytes (limitEmbedded).${unnamed}` };
  }
  const where = places.length ? `It is not in ${places.join(' or ')}.` : open.length ? '' : 'No model is open to find it in.';
  const searched = places.length ? `Searched ${places.join(' and ')}.` : undefined;
  return { modelId: model?.id, file, absent: `${where}${unnamed}`.trim(), searched };
}

interface Entry { diagnostic: { code?: string }; message: string; hint?: string }

const isAbsent = ({ diagnostic: { code } }: Entry) => code === 'unresolved' || code === 'meshUnresolved';

/** `result` with the place that was searched at each pin that was not found, or `result` itself when all were. */
export function withPlace(result: ToolResult, source: PinnedDocuments): ToolResult {
  const { diagnostics = [], check } = result as { diagnostics?: Entry[]; check?: ToolResult };
  const checked = check && withPlace(check, source);
  if (checked === check && !diagnostics.some(isAbsent)) return result;
  const told = (entry: Entry): Entry => {
    if (!isAbsent(entry)) return entry;
    // A mesh that was placed may also be there and not on the pin list. param_pin, which gives a kind, only looks for it.
    const missing = entry.diagnostic.code === 'unresolved' || result.kind === 'mesh';
    const place = typeof result.definition === 'string' ? source.searched ?? source.absent : source.absent;
    const hint = entry.hint ? `${entry.hint} ${HINT}` : HINT;
    return { ...entry, message: missing ? `${entry.message}. ${place}` : entry.message, hint };
  };
  return {
    ...result,
    ...(result.diagnostics !== undefined && { diagnostics: diagnostics.map(told) }),
    ...(checked && { check: checked }),
  };
}
