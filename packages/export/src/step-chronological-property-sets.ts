/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, type Property } from '@ifc-lite/data';
import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import { extractPsetMemberRows, type ComplexPropertyBudget } from '@ifc-lite/parser';
import type { AttachmentOwnership } from './step-attachment-ownership.js';
import { asMetadataReadView } from './step-overlay-property-base.js';
import { editedSourceEnumerations } from './step-property-set-enumerations.js';
import type { PropertySetContext } from './step-property-set-readers.js';
import { sourceSetText } from './step-property-set-source-text.js';
import { editedSourceMemberUnits, type SourceMember } from './step-pset-copy-on-write.js';
import { liveSetMembers } from './step-pset-live-members.js';
import type { ExportPass } from './step-export-types.js';
import { isTypeClass } from './type-owned-psets.js';

function editedProperty(name: string, row: Mutation, base?: Property): Property {
  return {
    name, type: row.valueType ?? base?.type ?? PropertyValueType.String, value: row.newValue ?? null,
    dataType: row.dataType ?? base?.dataType,
    unit: row.unit === null ? undefined : row.unit ?? base?.unit,
  };
}

/** Queue each edited source instance independently, preserving exact source atoms. */
export function collectChronologicalPropertySets(
  ctx: PropertySetContext,
  pass: ExportPass,
  owner: number,
  scopes: ReadonlyMap<string, AttachmentOwnership> | undefined,
  scopedSetIds: ReadonlySet<number>,
  budget: ComplexPropertyBudget,
): boolean {
  if (!scopes) return false;
  const view = ctx.mutationView as MutablePropertyView;
  let rewrittenType = false;
  for (const name of [...scopes.keys()].sort()) {
    const scope = scopes.get(name)!;
    if (!scope.enabled) continue;
    for (const [setId, attachment] of [...scope.attached].sort(([a], [b]) => a - b)) {
      if (!scopedSetIds.has(setId) || !attachment.edits.size) continue;
      const direct = attachment.relationships.has(undefined);
      const { live, unwritable } = liveSetMembers(ctx, view, owner, [[name, setId]], undefined, budget);
      const members = live.get(name) ?? [];
      const extractor = ctx.entityExtractor;
      const props = extractor
        ? extractPsetMemberRows(ctx.dataStore, extractor, setId, members.map(member => member.record), asMetadataReadView(view), budget)
        : [];
      const atoms = new Map<string, SourceMember[]>();
      const edits = new Map(attachment.edits);
      const properties: Property[] = [];
      for (const [i, member] of members.entries()) {
        const base = props[i] as Property;
        const edit = edits.get(member.name);
        if (edit) {
          edits.delete(member.name);
          if (edit.type !== 'DELETE_PROPERTY') properties.push(editedProperty(member.name, edit, base));
        } else {
          properties.push(base);
          const atom = { id: member.id, name: member.name };
          const sameName = atoms.get(member.name);
          if (sameName) sameName.push(atom);
          else atoms.set(member.name, [atom]);
        }
      }
      for (const [member, row] of edits) {
        if (row.type !== 'DELETE_PROPERTY') properties.push(editedProperty(member, row));
      }
      const pset = { name, globalId: '', properties };
      const sourceMembers = new Map([[name, atoms]]);
      const unavailable = unwritable.get(name)?.find(member =>
        member.setLevel || attachment.edits.get(member.name)?.type !== 'DELETE_PROPERTY');
      if (unavailable && pass.willBeEmitted(owner)) {
        throw new Error(`Cannot rebuild property set #${setId} on #${owner}: unreadable member in "${name}"`, { cause: unavailable.error });
      }
      const text = sourceSetText(ctx, setId, false, Boolean(extractor) || !pass.willBeEmitted(owner));
      const relIds = [...attachment.relationships].filter((id): id is number => id !== undefined);
      pass.newPropertySets.push({
        entityId: owner, psets: [pset], replaces: new Map([[name, { setId, relIds }]]),
        chronological: { direct, sourceId: setId }, sourceMembers,
        sourceText: text ? new Map([[name, text]]) : undefined,
        sourceEnums: new Map([[name, editedSourceEnumerations(ctx, view, owner, name, members)]]),
        sourceUnits: new Map([[name, editedSourceMemberUnits(view, owner, name, members)]]),
      });
      rewrittenType ||= direct;
    }
    if (scope.pending.size || scope.replacement) {
      const direct = isTypeClass(pass.effective.typeOf(owner));
      const properties = scope.replacement ? [...scope.replacement.values()]
        : [...scope.pending].map(([member, row]) => editedProperty(member, row));
      pass.newPropertySets.push({
        entityId: owner, psets: [{ name, globalId: '', properties }], replaces: new Map(),
        chronological: { direct },
      });
      rewrittenType ||= direct;
    }
  }
  return rewrittenType;
}
