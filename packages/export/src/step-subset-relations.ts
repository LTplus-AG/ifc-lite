// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Spatial and nesting relations for an extracted subset: which ones join it, and
 * what text each one emits.
 *
 * `IfcRelContainedInSpatialStructure` is one-to-MANY, and a real exporter
 * writes exactly ONE of them per storey, naming every product in that storey.
 * An all-or-nothing rule (keep the relation only when every id it mentions is
 * kept) therefore drops containment on ANY strict subset of a real model: the
 * extracted products land outside the spatial tree and a viewer shows the
 * storey with nothing under it. So the `RelatedElements` SET is rewritten down
 * to the kept members instead of the relation being dropped.
 *
 * The no-dangling-reference invariant is unchanged: every `#id` in an emitted
 * record is an id the subset keeps, and since #4128 the caller's forward
 * closure keeps only ids the file DEFINES, so kept implies defined. That covers
 * the ids this module CHOOSES; it does not cover the references inside a kept
 * record, which are emitted verbatim, so a source file that already dangles
 * still dangles. That is the rest of the rules:
 *   - the RELATING object (`RelatingStructure` / `RelatingObject`, the spatial
 *     parent) is a hard requirement. A containment with no parent is
 *     meaningless, and it would dangle. `buildSubset` keeps every spatial
 *     ancestor of what it selected (a backward closure, #4124, see
 *     `step-subset-spatial-ancestors.ts`), so a kept product's parent is kept
 *     too, an `IfcSpace` included.
 *   - an empty intersection drops the relation.
 *   - every other non-set reference must be kept too. That is attribute 1,
 *     `OwnerHistory`; usually it already is, because each kept product's own
 *     body names the same shared `IfcOwnerHistory` and the products' forward
 *     closure keeps it. An exporter that writes a PER-RELATIONSHIP
 *     `IfcOwnerHistory` referenced by nothing else hits this rule every time,
 *     and dropping there was the orphaned-storey symptom again (#4126). This
 *     function still takes no `parsed`, so it cannot close over such a
 *     reference; it REPORTS it in {@link SpatialRelationPlan.blockedOn} and the
 *     caller, which does have `parsed`, decides whether to keep it and replan.
 *     Purity is intact: `blockedOn` is a finding, not a mutation.
 *
 * A KNOWN gap: {@link keepWhole}, the fallback for a record this module could
 * not read as its six attributes, still drops on the same private
 * `OwnerHistory` and reports nothing. That is deliberate. Its references are
 * read off the raw body with no established string boundaries, so a `#6` it
 * names may be text rather than a reference, and forward-closing over it would
 * re-create the hash-in-a-Name bug the scanner exists to avoid.
 *
 * A relation that loses NO member re-emits its source line verbatim, so an
 * extraction that happened to keep every member does not churn.
 *
 * ## Near-twins elsewhere in this package
 *
 * This module moved here from the CLI, where `@ifc-lite/export`'s internals
 * were out of reach. Two near-twins remain, each different on purpose:
 *
 *   - `filterHiddenRefsFromRelationshipLine` (`reference-collector.ts`) does
 *     the same job for EVERY parenthesised attribute of ANY `IFCREL*` line.
 *     Fed only today's three types it would change no behaviour, because the
 *     CALLER picks which lines it sees; widening the type set is the separate
 *     decision that changes which relations survive an extraction.
 *   - `splitTopLevelStepArguments` (`step-argument-parser.ts`): see
 *     {@link splitTopLevelArgs} for the two ways it differs.
 *
 * `merged-empty-containers.ts` keeps a private copy of `STRUCTURE_RELATIONS`.
 */

import { stepStringLiteralEnd } from '@ifc-lite/encoding';
import { skipStepComment, withoutComments } from './step-comment-skip.js';
import { unwrapStepListSlot } from './step-argument-parser.js';
import { HOST_FEATURE_RELATIONS } from './host-feature-relations.js';
import { ATTACHMENT_RELATIONS, attachmentArguments, parseRelatingRefs, parseRelationMembers } from './step-subset-attachments.js';

/**
 * A selector that cannot be satisfied: `not-found` when it names nothing in the
 * file, `invalid` when it names the wrong kind of record. Callers map `kind` to
 * their own error codes instead of matching the message.
 */
export class SubsetSelectionError extends Error {
  constructor(readonly kind: 'not-found' | 'invalid', message: string) {
    super(message);
    this.name = 'SubsetSelectionError';
  }
}

/**
 * One parsed STEP record, as `step-subset.ts`'s `parseStep` produces it.
 * Declared HERE and imported there, rather than the other way round, so the
 * dependency runs one way: `step-subset.ts` imports this module, never
 * the reverse.
 */
export interface StepRecord {
  id: number;
  type: string;
  /** Argument text between the outermost parentheses. */
  body: string;
  /** The verbatim `#id= TYPE(...);` text. */
  full: string;
  /** Offset of `body` within `full`, when the parser knows it (a comment before the type may hold a `(`). */
  bodyStart?: number;
}

/**
 * The assembled subset: the ids to emit, plus the record text to emit for the
 * relations whose related-objects SET was filtered. An id absent from
 * `rewritten` emits its source line unchanged.
 */
export interface Subset {
  keep: Set<number>;
  rewritten: ReadonlyMap<number, string>;
  /** What the caller has to pass on about a damaged source file; absent when there is nothing. */
  warnings?: readonly string[];
}

/** What {@link planSpatialRelations} found: relations to add, and their text. */
export interface SpatialRelationPlan {
  /** Relation ids that join the subset. */
  add: number[];
  /** Relation id → rewritten record text, for the ones that lost a member. */
  rewritten: Map<number, string>;
  /**
   * One entry per relation this plan dropped for ONE reason alone: unkept non-SET references,
   * in practice a relation-private `OwnerHistory`. Its relating parent is kept and its member
   * intersection is non-empty, so keeping EVERY id in the entry is all that stands between it
   * and surviving. Grouped per relation, because keeping only SOME of one relation's blockers
   * leaves it dropped and those ids orphaned (#4150). A caller with the parsed model closes
   * over a group and replans (#4126). Every other drop is final and reports nothing here.
   */
  blockedOn: number[][];
}

/**
 * Spatial-structure relations, as `[relatingAttributeIndex, relatedAttributeIndex]`.
 * `IfcRelAggregates` names the whole (`RelatingObject`) first; the two containment
 * relations name the parts (`RelatedElements`) first. Same table as the private
 * `STRUCTURE_RELATIONS` in `merged-empty-containers.ts`, which reads the same three
 * records.
 *
 * `IfcRelReferencedInSpatialStructure` is here for the same reason the other two are:
 * same shape (one relating parent, one related SET), same one-per-storey authoring,
 * same claim in the command's own docs that the output "parses and renders on its
 * own". It used to be missing entirely, so a referenced-but-not-contained product was
 * always orphaned.
 */
export const STRUCTURE_RELATIONS: Record<string, [number, number]> = {
  IFCRELAGGREGATES: [4, 5],
  IFCRELCONTAINEDINSPATIALSTRUCTURE: [5, 4],
  IFCRELREFERENCEDINSPATIALSTRUCTURE: [5, 4],
};

// Nesting has the same slots as aggregation. Its related objects are ordered,
// and the member filter below preserves their original order. Keep this row
// out of STRUCTURE_RELATIONS so nesting does not add spatial ancestors.
const SUBSET_RELATIONS: Record<string, [number, number]> = {
  ...STRUCTURE_RELATIONS,
  IFCRELNESTS: STRUCTURE_RELATIONS.IFCRELAGGREGATES,
  // A host relation with a SET of features can lose a member like the ones above.
  ...Object.fromEntries(HOST_FEATURE_RELATIONS.filter((relation) => relation.featureIsSet)
    .map((relation): [string, [number, number]] => [relation.type, [4, 5]])),
  ...ATTACHMENT_RELATIONS,
};

/**
 * These relations are `GlobalId, OwnerHistory, Name, Description` plus the relating/related
 * pair: exactly 6 attributes in every schema that defines them. A record that does not
 * split into 6 was mis-scanned (or is not the entity the type name claims), so it falls
 * back to keep-whole-or-drop-whole rather than having a slot index written into
 * whatever it did split into.
 *
 * A relation type with a different attribute COUNT (`IfcRelAssignsToGroup` has 7)
 * therefore cannot simply be added as a row above: it would fail this check on every
 * record and fall silently back to keep-whole-or-drop-whole, which is the bug this
 * module exists to fix. Such a type needs the count moved into the table value first,
 * or the table derived from the schema registry, which returns 7 for that entity. Filed as #4123.
 */
export const STRUCTURE_RELATION_ATTRS = 6;

/**
 * Decide every spatial, nesting, or attachment relation against a kept-id set.
 *
 * Pure in both arguments: adding relation ids to `keep` afterwards cannot
 * change any verdict, because a relation of these types references products,
 * spatial containers, definitions/resources, and an OwnerHistory, never another relation.
 */
export function planSpatialRelations(
  instances: Iterable<StepRecord>,
  keep: ReadonlySet<number>,
): SpatialRelationPlan {
  const add: number[] = [];
  const rewritten = new Map<number, string>();
  const blockedOn: number[][] = [];
  for (const inst of instances) {
    if (!Object.hasOwn(SUBSET_RELATIONS, inst.type)) continue;
    const slots = SUBSET_RELATIONS[inst.type];
    const line = relationLine(inst, slots, keep, blockedOn);
    if (line === null) continue;
    add.push(inst.id);
    if (line !== inst.full) rewritten.set(inst.id, line);
  }
  return { add, rewritten, blockedOn };
}

/**
 * The record text this relation contributes to the subset, or null to drop it.
 * Returns `inst.full` unchanged when nothing was filtered out. Appends ONE entry
 * to `blocked` when the ONLY thing standing in the way is unkept non-member
 * references; see {@link SpatialRelationPlan.blockedOn}.
 */
function relationLine(
  inst: StepRecord,
  [relatingIdx, relatedIdx]: [number, number],
  keep: ReadonlySet<number>,
  blocked: number[][],
): string | null {
  // A null is a REJECTED scan, not an empty list: its parts are wherever the
  // scanner happened to be, so reading `args[relatingIdx]` or writing
  // `args[relatedIdx]` by index would land on the wrong attribute (#2470).
  const attachment = Object.hasOwn(ATTACHMENT_RELATIONS, inst.type);
  const args = attachment ? attachmentArguments(inst.body) : splitTopLevelArgs(inst.body);
  if (args === null || args.length !== STRUCTURE_RELATION_ATTRS) {
    return attachment ? null : keepWhole(inst, keep);
  }

  // Only spatial relations can fall back to an opaque record. An independently
  // kept definition does not make a malformed attachment safe to emit.
  const list = unwrapStepListSlot(args[relatedIdx]);
  const memberIds = list && parseRelationMembers(list.body);
  if (!list || !memberIds) return attachment ? null : keepWhole(inst, keep);

  // The relating parent/definition must be real, kept reference(s). The `every
  // reference outside the member list is kept` loop below would pass VACUOUSLY
  // on a `$` here, emitting a relation with no target.
  const relating = parseRelatingRefs(inst.type, args[relatingIdx]);
  if (relating === null || !relating.every((id) => keep.has(id))) return null;

  const kept = memberIds.filter((id) => keep.has(id));
  if (kept.length === 0) return null;

  // Every other reference (OwnerHistory) must be kept or the emitted
  // record dangles. Ordered AFTER the intersection so `blocked` names only the
  // references of a relation that would OTHERWISE survive; both checks drop the
  // relation, so which one runs first changes no verdict.
  const unkept: number[] = [];
  for (let i = 0; i < args.length; i++) {
    if (i === relatedIdx) continue;
    for (const id of refsOutsideStrings(args[i])) {
      if (!keep.has(id)) unkept.push(id);
    }
  }
  if (unkept.length > 0) {
    blocked.push(unkept);
    return null;
  }

  if (kept.length === memberIds.length) return inst.full;
  const next = [...args];
  next[relatedIdx] = `${list.leading}(${kept.map((id) => `#${id}`).join(',')})${list.trailing}`;
  return spliceArguments(inst, next);
}

/**
 * The `#id` object references in one argument, ignoring any that sit inside a
 * STEP string literal.
 *
 * A relation's `Name` and `Description` are free TEXT, and free text contains
 * `#`; `parseStep` tokenizes rather than regexes precisely because Revit
 * writes names like that. Read raw, the `#99` in `'Level #99 contents'` looks
 * like a reference to entity 99, and one unkept lookalike drops the WHOLE
 * relation: the orphaned-storey bug this module exists to fix, re-created for
 * any model that names a relation that way.
 *
 * Correct only on an argument whose split VALIDATED, so the quote boundaries
 * are the record's own. {@link keepWhole} deliberately does NOT use this. It
 * runs when the split FAILED, and also when it succeeded but the record is not
 * the six-attribute shape this module rewrites, so its boundaries are not
 * established in general. There, over-counting references (drop the record) is
 * the safe error, while under-counting (emit a dangling `#id`) is not.
 *
 * Exported for `step-subset.ts`'s `forwardClosure`, which has the same
 * hazard scanning a whole record body for its reference closure: nothing here
 * assumes `arg` is one split ARGUMENT rather than a whole body, since a comma
 * or `)` outside a string does not affect the in-string/out-of-string state
 * this walks.
 */
export function refsOutsideStrings(arg: string): number[] {
  const ids: number[] = [];
  for (let i = 0; i < arg.length; i++) {
    const char = arg[i];
    if (char === '/' && arg[i + 1] === '*') {
      // A comment is trivia: a `#id` inside it is not a reference.
      i = skipStepComment(arg, i) - 1;
    } else if (char === "'") {
      // #7589: the shared literal-end rule (`''`, PAGE-directive operand).
      const end = stepStringLiteralEnd(arg, i);
      if (end < 0) break; // never closes: the rest is string text
      i = end - 1;
    } else if (char === '#') {
      let start = i + 1;
      while (start < arg.length && /\s/.test(arg[start])) start++;
      let end = start;
      while (end < arg.length && arg[end] >= '0' && arg[end] <= '9') end++;
      if (end > start) ids.push(Number(arg.slice(start, end)));
      i = end - 1;
    }
  }
  return ids;
}

/**
 * Keep-whole-or-drop-whole, for a record this module could not scan, or could
 * not read as its six attributes. Reads references straight off the raw body,
 * so it needs no argument boundaries to be correct. Same no-dangling guarantee,
 * no rewriting.
 */
function keepWhole(inst: StepRecord, keep: ReadonlySet<number>): string | null {
  // Comments are trivia; string text is still over-counted, the safe direction.
  const refs = [...withoutComments(inst.body).matchAll(/#\s*(\d+)/g)].map((m) => Number(m[1]));
  return refs.length > 0 && refs.every((r) => keep.has(r)) ? inst.full : null;
}

/**
 * Re-emit the record with other top-level arguments. Rejoining the split
 * arguments normalizes only the whitespace BETWEEN them (each argument's own
 * text is untouched), and this runs only for a relation that actually lost a
 * reference, so an unfiltered subset stays byte-identical.
 */
export function spliceArguments(inst: StepRecord, next: readonly string[]): string | null {
  const open = inst.bodyStart !== undefined ? inst.bodyStart - 1 : inst.full.indexOf('(');
  // `bodyStart` from the parser is the authority (a comment before the type
  // may hold a `(`); the first `(` is only the fallback for records built
  // without it. A mismatch would mean the parser and this module disagree about
  // where the arguments are, and splicing on that offset corrupts the record,
  // so drop it instead of emitting something malformed.
  if (open < 0 || inst.full.slice(open + 1, open + 1 + inst.body.length) !== inst.body) return null;
  return inst.full.slice(0, open + 1) + next.join(',') + inst.full.slice(open + 1 + inst.body.length);
}

/**
 * Split a STEP argument list on top-level commas, respecting nested parens,
 * quoted strings, doubled-quote escapes, and `/* ... *\/` comments (#4227).
 * Returns null on an unterminated string, an unbalanced paren depth, or a
 * depth that ever goes negative -- {@link relationLine} writes a slot by
 * index (#2470), so a mis-scanned list must not hand back parts that look
 * like success. A comma/paren/quote inside a comment is skipped with it (see
 * {@link skipStepComment}): unskipped, its comma shifts every later slot
 * boundary and `relationLine` either mis-splices a member or falls back to
 * {@link keepWhole}, dropping a relation that should have survived -- the
 * orphaned-storey symptom (#4126) this module exists to fix, by a different
 * route. An EMPTY INTERIOR slot (`a,,b`) is one part, not rejected.
 *
 * Near-twin of `splitTopLevelStepArguments` in `step-argument-parser.ts` (see
 * the module header). Two differences: each part is `trim`med (because
 * `slotRef` reads one reference per slot), and a TRAILING empty slot (`a,b,`)
 * yields 2 parts, not 3.
 */
export function splitTopLevelArgs(text: string): string[] | null {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (char === '/' && text[i + 1] === '*') {
      // See skipStepComment's docstring: its content is skipped as one unit,
      // not read as argument-list structure.
      i = skipStepComment(text, i) - 1;
    } else if (char === "'") {
      // `''` and the PAGE directive's apostrophe operand (#7589) stay inside.
      const end = stepStringLiteralEnd(text, i);
      if (end < 0) return null; // unterminated string
      i = end - 1;
    } else if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
      if (depth < 0) return null;
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }

  if (depth !== 0) return null;
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}
