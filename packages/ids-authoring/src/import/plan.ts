/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shared back half of every foreign-format importer. A format adapter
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
 * IDS does, and lint keeps flagging what is wrong in it. A requirement the
 * IDS audit refuses for its cardinality (an optional property without a
 * data type) is left out with a note, as the export would refuse it.
 */

import { auditRequirementCardinality, notXmlChar, type IDSAuditIssue, type IDSFacet, type IFCVersion, type RequirementOptionality } from '@ifc-lite/ids';
import { createStudioDocument } from '../document/from-ids.js';
import type { Provenance, Section } from '../document/types.js';
import { checkOps } from '../gate/check.js';
import type { GateContext } from '../gate/context.js';
import { checkConstraint } from '../gate/values.js';
import { commit, createStudioState, type HistorySource, type StudioState } from '../history/history.js';
import { DraftError, facetFromDraft } from '../ops/draft.js';
import type { FacetDraft, InfoField, PrimitiveOp, ValueInput } from '../ops/types.js';
import { apply, OpApplyError } from '../reducer/apply.js';
import { uuidv7, type Uuid } from '../uuid.js';

/** Something the importer changed, left out or could not read. `ref` points into the input (`ids.rules[2].properties[0]`, `line 4`), or names the field (`title`). */
export interface ImportNote {
  ref: string;
  message: string;
}

export interface ImportFacet {
  draft: FacetDraft;
  /** Where a note about this facet points; default the specification's `ref`. */
  ref?: string;
  /** Requirements only. Default `required`. */
  optionality?: RequirementOptionality;
  /** Requirements only. */
  instructions?: string;
}

/** Input larger than this is refused before it is read. */
export const MAX_IMPORT_BYTES = 1 << 20;
/**
 * Whether `text` is longer than `max` bytes in UTF-8, without encoding it. A character
 * is at least one byte, so text of more than `max` characters is decided at once.
 */
export function exceedsUtf8Bytes(text: string, max: number): boolean {
  if (text.length > max) return true;
  // A UTF-16 code unit is at most 3 bytes in UTF-8.
  if (text.length * 3 <= max) return false;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    // A surrogate pair is one 4-byte character; a lone half counts as the 3 bytes of U+FFFD.
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    if (bytes > max) return true;
  }
  return false;
}
export const TOO_LARGE: ImportNote = { ref: 'input', message: `larger than ${MAX_IMPORT_BYTES >> 20} MB; an import reads at most that` };
/** Applying ops costs more as the document grows; aliases can fan a small file out to many facets. */
const MAX_IMPORT_FACETS = 2000;
/** Literals across every facet value; checking and writing each one costs, and a fanned-out input multiplies them. */
const MAX_IMPORT_VALUES = 20_000;
/** Array items and object entries (rules, facets, values) a parsed input may expand to before it is planned. */
export const MAX_IMPORT_ENTRIES = 50_000;

/**
 * Whether `value` holds more than `max` array items and object entries, counting a node shared
 * by aliases each time it appears. It stops once past `max`, so the walk itself is bounded.
 */
export function exceedsEntries(value: unknown, max: number): boolean {
  // An explicit stack: a self-referencing alias is a cycle, which recursion would follow off the call stack.
  const stack = [value];
  let left = max;
  while (stack.length > 0) {
    const v = stack.pop();
    if (!v || typeof v !== 'object') continue;
    for (const x of Array.isArray(v) ? v : Object.values(v)) {
      if (--left < 0) return true;
      stack.push(x);
    }
  }
  return false;
}

/** The literals a value constraint lists. */
function literals(v: ValueInput | undefined): number {
  if (!v) return 0;
  if (v.kind === 'oneOf') return v.values.length;
  if (v.kind === 'all') return v.of.reduce((n, c) => n + literals(c), 0);
  return 1;
}

/** The first string in `value` that XML cannot carry, as a note at its path (`ids.rules[0].name`). */
export function notXmlAt(value: unknown, path = ''): ImportNote | undefined {
  if (typeof value === 'string') {
    const bad = notXmlChar(value);
    return bad ? { ref: path || 'input', message: `contains ${bad}, which XML cannot carry` } : undefined;
  }
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const note = notXmlAt(v, `${path}[${i}]`);
      if (note) return note;
    }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const note = notXmlAt(v, path ? `${path}.${k}` : k);
      if (note) return note;
    }
  }
  return undefined;
}

const optionalityOf = (f: ImportFacet): RequirementOptionality => f.optionality ?? 'required';

/**
 * Why the written IDS could not hold `facet`'s value (a literal its base does not, a bound the
 * wrong way round). The gate only notes these, so an import checks them itself.
 */
const valueProblem = (facet: IDSFacet): string | undefined =>
  ('value' in facet && facet.value ? checkConstraint(facet.value)[0]?.message : undefined);

/** A literal value. */
export const eq = (value: string): ValueInput => ({ kind: 'equals', value });

/** `Pset_WallCommon.FireRating` → `['Pset_WallCommon', 'FireRating']`, split at the first dot; undefined without one. */
export function splitPsetName(name: string): [string, string] | undefined {
  const dot = name.indexOf('.');
  return dot > 0 && dot < name.length - 1 ? [name.slice(0, dot), name.slice(dot + 1)] : undefined;
}

export interface ImportSpec {
  ref: string;
  name: string;
  ifcVersions: IFCVersion[];
  description?: string;
  applicability: ImportFacet[];
  requirements: ImportFacet[];
  /** Requirements the source asked for, counting any the planner already dropped; default `requirements.length`. */
  asked?: number;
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
      ...(requirement ? { optionality: optionalityOf(f) } : {}),
      ...(requirement && f.instructions ? { instructions: f.instructions } : {}),
    },
  };
}

type ImportProvenance = Omit<Extract<Provenance, { by: 'import' }>, 'opId'>;

function specOps(s: ImportSpec, newId: () => Uuid, provenance: ImportProvenance): PrimitiveOp[] {
  const specId = newId();
  const addId = newId();
  const ops: PrimitiveOp[] = [{
    kind: 'spec.add',
    opId: addId,
    payload: {
      specId,
      name: s.name,
      ifcVersions: s.ifcVersions,
      ...(s.description ? { description: s.description } : {}),
    },
  }];
  for (const f of s.applicability) ops.push(facetOp(specId, 'applicability', f, newId));
  for (const f of s.requirements) ops.push(facetOp(specId, 'requirements', f, newId));
  // Where the specification came from, kept in the sidecar so an .idsz bundle carries it.
  ops.push({ kind: 'meta.provenance.add', opId: newId(), payload: { nodeId: specId, entry: { ...provenance, opId: addId } } });
  return ops;
}

/** Commit `plan` to a new document as one import transaction. */
export function buildImport(plan: ImportPlan, options: BuildImportOptions): ImportOutcome {
  let facets = 0;
  let values = 0;
  for (const s of plan.specs) {
    for (const f of [s.applicability, s.requirements].flat()) {
      facets++;
      if ('value' in f.draft) values += literals(f.draft.value);
    }
  }
  if (facets > MAX_IMPORT_FACETS) return { ok: false, errors: [{ ref: 'input', message: `${facets} facets; an import holds at most ${MAX_IMPORT_FACETS}` }] };
  if (values > MAX_IMPORT_VALUES) return { ok: false, errors: [{ ref: 'input', message: `${values} values; an import holds at most ${MAX_IMPORT_VALUES}` }] };
  const newId = options.newId ?? uuidv7;
  const notes = [...plan.notes];
  let title = plan.info.title;
  if (!title?.trim()) {
    // IDS needs a title: the file name stands in.
    const stem = options.ref?.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim();
    // A file name XML cannot carry (a control character) would break the written IDS.
    title = stem && !notXmlAt(stem) ? stem : 'Untitled';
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
  const at = options.at ?? new Date().toISOString();
  const source = { by: 'import' as const, format: options.format, ...(options.ref ? { ref: options.ref } : {}) };
  const provenance: ImportProvenance = { ...source, at };
  let specCount = 0;
  for (const s of plan.specs) {
    try {
      // Without an applicability facet it names, a specification would apply more widely: it is left out.
      const bad = s.applicability.map((f) => ({ f, problem: valueProblem(facetFromDraft(f.draft)) })).find((x) => x.problem);
      if (bad) {
        notes.push({ ref: bad.f.ref ?? s.ref, message: `left out: ${bad.problem}` });
        continue;
      }
      const refused: ImportNote[] = [];
      // Leaving a requirement out only drops a check, where dropping its value could change what it asks.
      const requirements = s.requirements.filter((f) => {
        const facet = facetFromDraft(f.draft);
        const issues: IDSAuditIssue[] = [];
        const problem = valueProblem(facet);
        if (!problem) auditRequirementCardinality({ id: '', facet, optionality: optionalityOf(f) }, '', issues);
        const why = problem ?? issues[0]?.message;
        if (why) refused.push({ ref: f.ref ?? s.ref, message: `left out: ${why}` });
        return !why;
      });
      if (requirements.length === 0 && (s.asked ?? s.requirements.length) > 0) {
        notes.push(...refused, { ref: s.ref, message: 'left out: none of its requirements could be written' });
        continue;
      }
      const batch = specOps({ ...s, requirements }, newId, provenance);
      apply(empty, batch);
      if (options.gate) {
        for (const issue of checkOps(batch, empty, options.gate).issues) {
          const hint = issue.candidates.length ? ` (did you mean ${issue.candidates.slice(0, 3).map((c) => c.value).join(', ')}?)` : '';
          notes.push({ ref: s.ref, message: `${issue.code} ${issue.message}${hint}` });
        }
      }
      notes.push(...refused);
      ops.push(...batch);
      specCount++;
    } catch (err) {
      if (!(err instanceof OpApplyError) && !(err instanceof DraftError)) throw err;
      notes.push({ ref: s.ref, message: `left out: ${err.message}` });
    }
  }
  if (plan.specs.length > 0 && specCount === 0) return { ok: false, errors: notes };
  const { state } = commit(createStudioState(base), ops, { source, at, label: `Import ${options.format}` });
  return { ok: true, state, notes, specCount };
}
