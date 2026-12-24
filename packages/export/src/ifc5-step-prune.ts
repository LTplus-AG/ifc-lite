// SPDX-License-Identifier: MPL-2.0

import { BARE_REF_RE, filterHiddenRefsFromRelationshipLine } from './reference-collector.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { skipStepTrivia } from './step-slot-grammar.js';
import { refsOutsideStrings } from './step-subset-relations.js';
import type { IfcSchemaVersion } from './schema-converter.js';

function stepBodySlice(line: string): string {
  let i = skipStepTrivia(line, 0);
  if (i < 0 || line.charCodeAt(i) !== 0x23) return line;
  i++;
  while (i < line.length && line.charCodeAt(i) >= 0x30 && line.charCodeAt(i) <= 0x39) i++;
  const eq = skipStepTrivia(line, i);
  return eq >= 0 && line.charCodeAt(eq) === 0x3d ? line.slice(eq + 1) : line;
}

/** Prune references to deleted IFCX entities from IFCREL* lines and warn on non-relationship dangling refs. */
export function pruneDeletedStepRecords<T extends { id: number; line: string }>(
  records: T[],
  deletedIds: Set<number>,
  schema: IfcSchemaVersion,
  warnings: string[],
): T[] {
  if (deletedIds.size === 0) return records;
  const excluded = new Set(deletedIds);
  const isDeleted = (id: number): boolean => excluded.has(id);
  const dependents = new Map<number, Set<T>>();
  const relationships = new Map<T, string>();
  for (const rec of records) {
    if (!readStepSlots(rec.line)?.type.startsWith('IFCREL')) continue;
    relationships.set(rec, rec.line);
    for (const ref of refsOutsideStrings(stepBodySlice(rec.line))) {
      let group = dependents.get(ref);
      if (!group) dependents.set(ref, group = new Set());
      group.add(rec);
    }
  }

  // Resolve withheld relationships before emitting records, including forward references and cycles.
  let removed = [...excluded];
  while (removed.length > 0) {
    const affected = new Set<T>();
    for (const id of removed) {
      for (const rec of dependents.get(id) ?? []) affected.add(rec);
      dependents.delete(id);
    }
    removed = [];
    for (const rec of affected) {
      if (isDeleted(rec.id)) continue;
      const parsed = readStepSlots(rec.line);
      let line = rec.line;
      const parent = parsed?.type === 'IFCRELSPACEBOUNDARY1STLEVEL' || parsed?.type === 'IFCRELSPACEBOUNDARY2NDLEVEL'
        ? parsed.slots[9]?.match(BARE_REF_RE)
        : null;
      if (parent && schema !== 'IFC2X3' && isDeleted(Number(parent[1]))) {
        line = replaceStepArgument(line, 9, '$') ?? line;
      }
      if (parsed?.type === 'IFCRELSPACEBOUNDARY2NDLEVEL' && schema !== 'IFC2X3') {
        const counterpart = parsed.slots[10]?.match(BARE_REF_RE);
        if (counterpart && isDeleted(Number(counterpart[1]))) line = replaceStepArgument(line, 10, '$') ?? line;
      }
      const pruned = filterHiddenRefsFromRelationshipLine(line, isDeleted, schema);
      if (pruned === null) {
        excluded.add(rec.id);
        removed.push(rec.id);
      } else {
        relationships.set(rec, pruned);
      }
    }
  }

  const kept: T[] = [];
  for (const rec of records) {
    if (isDeleted(rec.id)) continue;
    const line = relationships.get(rec) ?? rec.line;
    for (const ref of refsOutsideStrings(stepBodySlice(line))) {
      if (isDeleted(ref)) {
        warnings.push(`STEP record #${rec.id} still references deleted entity #${ref}.`);
        break;
      }
    }
    kept.push(line === rec.line ? rec : { ...rec, line });
  }
  return kept;
}
