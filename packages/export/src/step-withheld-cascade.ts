/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Fixed-point cascade over records withheld by the reference filter (#15065):
 * any record withheld during source/overlay emission counts as missing for
 * every record that names it, over arbitrary chain lengths and cycles, in
 * the reverse-reference index only revisits records naming an omitted id.
 *
 * Fast path: when nothing was withheld (`pass.withheldByFilter.size === 0`),
 * returns immediately without scanning any records.
 */

import { IFC_ENTITY_NAMES } from '@ifc-lite/data';
import { getSchemaRegistryForVersion } from '@ifc-lite/parser';
import { filterHiddenRefsFromRelationshipLine } from './reference-line-filter.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { outputRecordId } from './schema-converter-unrooted-upgrade.js';
import { VERBATIM_UPGRADE } from './schema-untranslatable.js';
import { readStepSlots, splitStepListBody, unwrapStepListSlot } from './step-argument-parser.js';
import {
  relationshipWithheldWarning,
  styleEntityWithheldWarning,
  type ExportPass,
} from './step-export-types.js';
import { stepRecordHead } from './step-record-frame.js';
import { forEachExpressRef, referencesAnyExpressId } from './step-ref-scan.js';
import { STYLE_RESCUE_TYPES } from './style-closure.js';

type RegistrySchema = 'IFC2X3' | 'IFC4' | 'IFC4X3';
type AttrMeta = {
  readonly optional: boolean;
  readonly isList: boolean;
  readonly isSet: boolean;
  readonly arrayBounds?: readonly [number, number];
};

type FilterOutcome =
  | { readonly kind: 'keep' }
  | { readonly kind: 'rewrite'; readonly line: string }
  | { readonly kind: 'withhold'; readonly warning: string };

interface LiveEntry {
  readonly id: number;
  readonly type: string;
  line: string;
  withheld: boolean;
  warning: string | null;
}

const layoutCache = new Map<RegistrySchema, Map<string, readonly AttrMeta[]>>();

function schemaAttributes(type: string, schema: RegistrySchema): readonly AttrMeta[] | undefined {
  let table = layoutCache.get(schema);
  if (!table) {
    table = new Map(
      Object.entries(getSchemaRegistryForVersion(schema).entities).map(([name, info]) => [
        name.toUpperCase(),
        info.allAttributes ?? info.attributes,
      ]),
    );
    layoutCache.set(schema, table);
  }
  const own = table.get(type);
  if (own !== undefined) return own;
  if (schema !== 'IFC2X3' && VERBATIM_UPGRADE.has(type)) {
    return schemaAttributes(type, 'IFC2X3');
  }
  return undefined;
}

function argsTail(line: string): string {
  const head = stepRecordHead(line);
  return head ? line.slice(head.open + 1) : line;
}

function filterOtherRecord(
  line: string,
  id: number,
  upperType: string,
  displayType: string,
  schema: RegistrySchema,
  withheld: ReadonlySet<number>,
): FilterOutcome {
  const record = readStepSlots(line);
  const layout = record ? schemaAttributes(upperType, schema) : undefined;
  if (!record || !layout || record.slots.length !== layout.length) {
    return { kind: 'withhold', warning: styleEntityWithheldWarning(id, displayType) };
  }

  let changed = false;
  const nextSlots: string[] = [];
  for (let index = 0; index < record.slots.length; index++) {
    const raw = record.slots[index];
    if (!referencesAnyExpressId(raw, withheld)) {
      nextSlots.push(raw);
      continue;
    }
    const attr = layout[index];
    const narrowable = (attr.isList || attr.isSet) && upperType !== 'IFCSECTIONEDSPINE';
    const list = narrowable ? unwrapStepListSlot(raw) : null;
    if (list !== null) {
      const items = splitStepListBody(list.body);
      const survivors = items.filter((item) => !referencesAnyExpressId(item, withheld));
      const min = attr.arrayBounds?.[0] ?? 1;
      if (survivors.length > 0 && survivors.length >= min) {
        changed = true;
        nextSlots.push(`${list.leading}(${survivors.join(',')})${list.trailing}`);
        continue;
      }
      if (survivors.length === 0 && min === 0 && !attr.optional) {
        changed = true;
        nextSlots.push(`${list.leading}()${list.trailing}`);
        continue;
      }
      if (attr.optional) {
        changed = true;
        nextSlots.push(`${list.leading}$${list.trailing}`);
        continue;
      }
      return { kind: 'withhold', warning: styleEntityWithheldWarning(id, displayType) };
    }
    if (attr.optional) {
      const trimmed = raw.trim();
      const leadEnd = raw.indexOf(trimmed);
      const lead = leadEnd >= 0 ? raw.slice(0, leadEnd) : '';
      const trail = leadEnd >= 0 ? raw.slice(leadEnd + trimmed.length) : '';
      changed = true;
      nextSlots.push(`${lead}$${trail}`);
      continue;
    }
    return { kind: 'withhold', warning: styleEntityWithheldWarning(id, displayType) };
  }
  return changed
    ? { kind: 'rewrite', line: `${record.prefix}${nextSlots.join(',')}${record.suffix}` }
    : { kind: 'keep' };
}

function filterEntryForWithheld(
  line: string,
  id: number,
  upperType: string,
  schema: IfcSchemaVersion,
  withheld: ReadonlySet<number>,
  isWithheld: (ref: number) => boolean,
): FilterOutcome {
  const displayType = IFC_ENTITY_NAMES[upperType] ?? upperType;
  if (upperType.startsWith('IFCREL')) {
    const filtered = filterHiddenRefsFromRelationshipLine(line, isWithheld);
    if (filtered === null || referencesAnyExpressId(argsTail(filtered), withheld)) {
      return { kind: 'withhold', warning: relationshipWithheldWarning(id, displayType) };
    }
    return filtered === line ? { kind: 'keep' } : { kind: 'rewrite', line: filtered };
  }
  if (STYLE_RESCUE_TYPES.has(upperType)) {
    const filtered = filterHiddenRefsFromRelationshipLine(line, isWithheld, schema);
    if (filtered === null || referencesAnyExpressId(argsTail(filtered), withheld)) {
      return { kind: 'withhold', warning: styleEntityWithheldWarning(id, displayType) };
    }
    return filtered === line ? { kind: 'keep' } : { kind: 'rewrite', line: filtered };
  }
  const layoutSchema: RegistrySchema = schema === 'IFC5' ? 'IFC4X3' : schema;
  return filterOtherRecord(line, id, upperType, displayType, layoutSchema, withheld);
}

function pruneRounded(pass: ExportPass, withheld: ReadonlySet<number>): void {
  if (pass.roundedValues.length === 0) return;
  let keep = 0;
  for (let i = 0; i < pass.roundedValues.length; i++) {
    if (!withheld.has(pass.roundedValues[i].recordId)) {
      pass.roundedValues[keep++] = pass.roundedValues[i];
    }
  }
  pass.roundedValues.length = keep;
}

function runCascade(
  lines: string[],
  pass: ExportPass,
  schema: IfcSchemaVersion,
  onWithheld: (id: number) => void,
): Int32Array {
  const entries: Array<LiveEntry | null> = new Array(lines.length);
  const referrers = new Map<number, number[]>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const head = stepRecordHead(line);
    if (!head) {
      entries[i] = null;
      continue;
    }
    const id = outputRecordId(line);
    if (!Number.isSafeInteger(id)) {
      entries[i] = null;
      continue;
    }
    const type = line.slice(head.typeStart, head.typeEnd).toUpperCase();
    entries[i] = { id, type, line, withheld: false, warning: null };
    forEachExpressRef(line.slice(head.open + 1), (ref) => {
      let list = referrers.get(ref);
      if (!list) {
        list = [i];
        referrers.set(ref, list);
      } else if (list[list.length - 1] !== i) {
        list.push(i);
      }
      return false;
    });
  }

  const withheld = new Set<number>(pass.withheldByFilter);
  const queue: number[] = [...withheld];
  const isWithheld = (ref: number): boolean => withheld.has(ref);
  let cursor = 0;
  while (cursor < queue.length) {
    const missingId = queue[cursor++];
    const users = referrers.get(missingId);
    if (!users) continue;
    for (let k = 0; k < users.length; k++) {
      const entry = entries[users[k]];
      if (!entry || entry.withheld) continue;
      const outcome = filterEntryForWithheld(entry.line, entry.id, entry.type, schema, withheld, isWithheld);
      if (outcome.kind === 'rewrite') {
        entry.line = outcome.line;
      } else if (outcome.kind === 'withhold') {
        entry.withheld = true;
        entry.warning = outcome.warning;
        if (!withheld.has(entry.id)) {
          withheld.add(entry.id);
          queue.push(entry.id);
        }
      }
    }
  }

  const keptBefore = new Int32Array(entries.length + 1);
  let writePos = 0;
  for (let i = 0; i < entries.length; i++) {
    keptBefore[i] = writePos;
    const entry = entries[i];
    if (entry?.withheld) {
      if (entry.warning) pass.warnings.push(entry.warning);
      pass.withheldByFilter.add(entry.id);
      pass.enums.boundaries.noteWithheldReferrer(entry.id);
      pass.modifications.revokeInPlace(entry.id);
      pass.modifiedEntities.delete(entry.id);
      onWithheld(entry.id);
      continue;
    }
    lines[writePos++] = entry ? entry.line : lines[i];
  }
  keptBefore[entries.length] = writePos;
  lines.length = writePos;
  pruneRounded(pass, withheld);
  return keptBefore;
}

/**
 * Cascade withheld ids across a pre-conversion batch (`writeSourceEntityLines`
 * or `writeOverlayCreatedEntities`) in `pass.sourceSchema` before conversion
 * touches `slotFill`, `ifc4Slots`, `enums`, or `styleFlatten` (#15065).
 */
export function cascadeWithheldLines(
  lines: string[],
  pass: ExportPass,
  schema: IfcSchemaVersion,
  decrementNewCount: boolean,
): Int32Array | undefined {
  if (pass.withheldByFilter.size === 0 || lines.length === 0) return undefined;
  return runCascade(lines, pass, schema, () => {
    if (decrementNewCount) pass.newEntityCount--;
  });
}

/**
 * Settle the source batch before converting its records, and translate
 * quantity-relation anchor offsets through withholding and conversion.
 */
export function writeWithheldSourceBatch(
  pending: string[],
  pass: ExportPass,
  write: (line: string) => void,
): void {
  const keptBefore = cascadeWithheldLines(pending, pass, pass.sourceSchema, false);
  const anchors = pass.anchoredQuantityRels.positions;
  if (anchors.size === 0) {
    for (const line of pending) write(line);
    return;
  }
  const writtenBefore = new Int32Array(pending.length + 1);
  for (let i = 0; i < pending.length; i++) {
    writtenBefore[i] = pass.entities.length;
    write(pending[i]);
  }
  writtenBefore[pending.length] = pass.entities.length;
  for (const anchor of anchors.values()) {
    if (anchor.before >= 0) anchor.before = writtenBefore[keptBefore?.[anchor.before] ?? anchor.before];
    if (anchor.after >= 0) anchor.after = writtenBefore[keptBefore?.[anchor.after] ?? anchor.after];
  }
}

/**
 * Cascade every id in `pass.withheldByFilter` across all emitted lines in
 * `pass.entities`, returning updated `countedRanges` indices.
 */
export function cascadeWithheldRecords(
  pass: ExportPass,
  countedRanges: readonly (readonly [start: number, end: number])[],
): Array<readonly [start: number, end: number]> {
  if (pass.withheldByFilter.size === 0 || pass.entities.length === 0) return [...countedRanges];
  const countedIds = new Set<number>();
  for (const [start, end] of countedRanges) {
    for (let i = start; i < end; i++) countedIds.add(outputRecordId(pass.entities[i]));
  }
  const keptBefore = runCascade(pass.entities, pass, pass.schema, (id) => {
    if (countedIds.delete(id)) pass.newEntityCount--;
  });
  return countedRanges.map(([start, end]) => [keptBefore[start], keptBefore[end]] as const);
}
