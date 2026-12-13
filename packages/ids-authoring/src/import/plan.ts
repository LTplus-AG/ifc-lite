/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shared back half of every foreign-format importer (IDS-Light YAML
 * first; the format enum reserves `xlsx` and `csv` too). A format adapter
 * turns its input into an `ImportPlan`;
 * `buildImport` turns the plan into ops and commits them to a fresh
 * document as ONE history entry whose source names the format. Nothing
 * here writes `ids` directly: every specification and facet goes through
 * the reducer, like any other edit.
 *
 * A specification whose ops do not apply (a draft the reducer refuses) is
 * left out with a note instead of failing the whole import. With a gate
 * context, what the grounding gate says about each specification's ops is
 * noted too, but not enforced: an import opens a file the way opening an
 * IDS does, and lint keeps flagging what is wrong in it.
 */

import type { IFCVersion, RequirementOptionality } from '@ifc-lite/ids';
import { createStudioDocument } from '../document/from-ids.js';
import type { Section } from '../document/types.js';
import { checkOps } from '../gate/check.js';
import type { GateContext } from '../gate/context.js';
import { commit, createStudioState, type HistorySource, type StudioState } from '../history/history.js';
import { DraftError } from '../ops/draft.js';
import type { FacetDraft, InfoField, PrimitiveOp, SpecCardinality, ValueInput } from '../ops/types.js';
import { apply, OpApplyError } from '../reducer/apply.js';
import { uuidv7, type Uuid } from '../uuid.js';

/** Something the importer changed, left out or could not read. `ref` points into the input (`ids.rules[2].properties[0]`, `line 4`), or names the field (`title`). */
export interface ImportNote {
  ref: string;
  message: string;
}

export interface ImportFacet {
  draft: FacetDraft;
  /** Requirements only. Default `required`. */
  optionality?: RequirementOptionality;
  /** Requirements only. */
  instructions?: string;
}

/** A literal value. */
export const eq = (value: string): ValueInput => ({ kind: 'equals', value });

export interface ImportSpec {
  ref: string;
  name: string;
  ifcVersions: IFCVersion[];
  description?: string;
  cardinality?: SpecCardinality;
  applicability: ImportFacet[];
  requirements: ImportFacet[];
}

export interface ImportPlan {
  info: Partial<Record<InfoField, string>>;
  specs: ImportSpec[];
  notes: ImportNote[];
}

export type ImportFormat = Extract<HistorySource, { by: 'import' }>['format'];

export interface BuildImportOptions {
  format: ImportFormat;
  /** File name or other reference, kept on the history entry. */
  ref?: string;
  /** Id source; defaults to `uuidv7()`. Inject for deterministic tests. */
  newId?: () => Uuid;
  /** ISO timestamp of the history entry. */
  at?: string;
  /** Schema tables: gate findings become notes. */
  gate?: GateContext;
}

export type ImportOutcome =
  | { ok: true; state: StudioState; notes: ImportNote[]; specCount: number }
  | { ok: false; errors: ImportNote[] };

function facetOp(spec: Uuid, section: Section, f: ImportFacet, newId: () => Uuid): PrimitiveOp {
  const requirement = section === 'requirements';
  return {
    kind: 'facet.add',
    opId: newId(),
    payload: {
      specId: spec,
      section,
      facetId: newId(),
      facet: f.draft,
      ...(requirement ? { optionality: f.optionality ?? 'required' } : {}),
      ...(requirement && f.instructions ? { instructions: f.instructions } : {}),
    },
  };
}

function specOps(s: ImportSpec, newId: () => Uuid): PrimitiveOp[] {
  const specId = newId();
  const ops: PrimitiveOp[] = [{
    kind: 'spec.add',
    opId: newId(),
    payload: {
      specId,
      name: s.name,
      ifcVersions: s.ifcVersions,
      ...(s.description ? { description: s.description } : {}),
      ...(s.cardinality ? { cardinality: s.cardinality } : {}),
    },
  }];
  for (const f of s.applicability) ops.push(facetOp(specId, 'applicability', f, newId));
  for (const f of s.requirements) ops.push(facetOp(specId, 'requirements', f, newId));
  return ops;
}

/** Commit `plan` to a new document as one import transaction. */
export function buildImport(plan: ImportPlan, options: BuildImportOptions): ImportOutcome {
  const newId = options.newId ?? uuidv7;
  const notes = [...plan.notes];
  let title = plan.info.title;
  if (!title?.trim()) {
    // IDS needs a title: the file name stands in.
    title = options.ref?.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || 'Untitled';
    notes.push({ ref: 'title', message: `no title; using "${title}"` });
  }
  const base = createStudioDocument({ newId, title });
  const ops: PrimitiveOp[] = [];
  for (const [field, value] of Object.entries(plan.info) as [InfoField, string][]) {
    if (field !== 'title') ops.push({ kind: 'doc.setInfo', opId: newId(), payload: { field, value } });
  }
  // Each specification is checked on its own against the empty document: its ops
  // touch no other specification, and a small document keeps every check cheap.
  // The whole batch is applied once, by `commit`.
  const empty = apply(base, ops).doc;
  let specCount = 0;
  for (const s of plan.specs) {
    try {
      const batch = specOps(s, newId);
      apply(empty, batch);
      if (options.gate) {
        for (const issue of checkOps(batch, empty, options.gate).issues) {
          const hint = issue.candidates.length ? ` (did you mean ${issue.candidates.slice(0, 3).map((c) => c.value).join(', ')}?)` : '';
          notes.push({ ref: s.ref, message: `${issue.code} ${issue.message}${hint}` });
        }
      }
      ops.push(...batch);
      specCount++;
    } catch (err) {
      if (!(err instanceof OpApplyError) && !(err instanceof DraftError)) throw err;
      notes.push({ ref: s.ref, message: `left out: ${err.message}` });
    }
  }
  if (plan.specs.length > 0 && specCount === 0) return { ok: false, errors: notes };
  const source: HistorySource = { by: 'import', format: options.format, ...(options.ref ? { ref: options.ref } : {}) };
  const { state } = commit(createStudioState(base), ops, { source, ...(options.at ? { at: options.at } : {}), label: `Import ${options.format}` });
  return { ok: true, state, notes, specCount };
}
