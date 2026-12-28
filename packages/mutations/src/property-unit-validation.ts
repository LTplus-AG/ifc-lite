/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Property, PropertySet } from '@ifc-lite/data';
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { overlayRowKey } from './overlay-row-key.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import type { PropertyOverlayContext } from './property-overlay-ops.js';
import { memberId } from './rename-member-visibility.js';
import { ownRows } from './stored-set-rows.js';
import type { Mutation, PropertyMutation, SetOverlaySnapshot } from './types.js';

function isRenamedSet(pset: PropertySet): boolean {
  return 'renamedFrom' in pset && (pset as { renamedFrom?: unknown }).renamedFrom !== undefined;
}

function validateCreatedPropMatchesRow(prop: Property, row: PropertyMutation | undefined, renamedSet = false): void {
  if (row?.operation !== 'SET') {
    if (renamedSet || prop.unitSiScale !== undefined || prop.unitSiOffset !== undefined || memberId(prop) !== undefined) {
      throw new TypeError('Created property set member requires a matching SET overlay row.');
    }
    return;
  }
  const expected = row.renamedFrom ? row.renamedFrom.property : row;
  const expScale = row.renamedFrom ? row.renamedFrom.property.unitSiScale : undefined;
  const expOffset = row.renamedFrom ? row.renamedFrom.property.unitSiOffset : undefined;
  if (prop.unit !== expected.unit || prop.unitSiScale !== expScale || prop.unitSiOffset !== expOffset
    || (row.unit !== undefined && row.unit !== prop.unit)) {
    throw new TypeError('Created property set member units conflict with its overlay row.');
  }
}

function readObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Whether optional SI unit scale/offset metadata on a property object is valid (#14989). */
export function hasValidPropertySiUnits(property: { readonly unitSiScale?: unknown; readonly unitSiOffset?: unknown }): boolean {
  const { unitSiScale, unitSiOffset } = property;
  if (unitSiScale !== undefined && !(typeof unitSiScale === 'number' && Number.isFinite(unitSiScale) && unitSiScale > 0)) return false;
  if (unitSiOffset !== undefined && (!(typeof unitSiOffset === 'number' && Number.isFinite(unitSiOffset)) || unitSiScale === undefined)) return false;
  return true;
}

/** Validate optional SI unit scale/offset metadata on a property object (#14989). */
export function validatePropertySiUnits(property: { readonly unitSiScale?: unknown; readonly unitSiOffset?: unknown }): void {
  if (hasValidPropertySiUnits(property)) return;
  if (property.unitSiScale !== undefined
    && !(typeof property.unitSiScale === 'number' && Number.isFinite(property.unitSiScale) && property.unitSiScale > 0)) {
    throw new TypeError('Invalid snapshot property unitSiScale.');
  }
  if (property.unitSiOffset !== undefined && (typeof property.unitSiOffset !== 'number' || !Number.isFinite(property.unitSiOffset))) {
    throw new TypeError('Invalid snapshot property unitSiOffset.');
  }
  throw new TypeError('Snapshot property unitSiOffset requires unitSiScale.');
}

export function validateOverlayRowSiUnits(row: unknown): void {
  const rowRecord = readObject(row);
  if (!rowRecord || rowRecord.renamedFrom === undefined) return;
  const origin = readObject(rowRecord.renamedFrom);
  const property = readObject(origin?.property);
  if (!origin || !property) throw new TypeError('Invalid renamed property origin.');
  validatePropertySiUnits(property);
  if (rowRecord.operation === 'SET' && rowRecord.unit !== undefined && rowRecord.unit !== property.unit) {
    throw new TypeError('Renamed property overlay row unit conflicts with its origin.');
  }
}

function validateCreatedSetMembers(
  pset: PropertySet,
  rowFor: (name: string) => PropertyMutation | undefined,
  checkSiUnits: boolean,
): void {
  const renamedSet = isRenamedSet(pset);
  const byName = new Map<string, Property[]>();
  for (const prop of pset.properties) {
    if (checkSiUnits) validatePropertySiUnits(prop);
    const list = byName.get(prop.name);
    if (list) list.push(prop);
    else byName.set(prop.name, [prop]);
  }
  for (const [name, props] of byName) {
    const row = rowFor(name);
    if (props.length === 1) {
      validateCreatedPropMatchesRow(props[0], row, renamedSet);
      continue;
    }
    if (renamedSet || row?.renamedFrom) {
      throw new TypeError('Renamed property set cannot contain duplicate member names.');
    }
    // Previously saved non-renamed sets could retain duplicate member names where either the last
    // creation row or a subsequent pre-fix edit at index 0 settled the overlay row.
    for (const prop of props) {
      if (prop.unitSiScale !== undefined || prop.unitSiOffset !== undefined || memberId(prop) !== undefined) {
        throw new TypeError('Created property set member requires a matching SET overlay row.');
      }
    }
    const matchesPlain = (prop: Property) =>
      prop.unit === row?.unit && sameOverlayValue(prop.value ?? null, row?.value ?? null);
    if (row?.operation === 'SET' && !matchesPlain(props[0]) && !matchesPlain(props[props.length - 1])) {
      throw new TypeError('Created property set member units conflict with its overlay row.');
    }
  }
}

/** Validate SI metadata and created-member consistency on a property `SetOverlaySnapshot` before restoring it (#14989). */
export function validatePropertySetOverlay(snapshot: SetOverlaySnapshot): void {
  if (snapshot.kind !== 'property') return;
  for (const [, row] of snapshot.entries) validateOverlayRowSiUnits(row);
  if (!snapshot.created) return;
  const rows = new Map(ownRows(snapshot));
  validateCreatedSetMembers(snapshot.created, name => rows.get(name) as PropertyMutation | undefined, true);
}

/** Verify intra-session consistency of restored created property sets and setOverlay sides without comparing against the file
 * (an undamaged session may have edited unit or set records before/after a rename, #14989). */
export function validateRestoredCreatedSets(
  ctx: Pick<PropertyOverlayContext, 'newPsets' | 'propertyMutations'> & Pick<EntityOverlayStateRefs, 'mutationHistory' | 'forgottenEntityOverlay'>,
): void {
  const checkJournal = (rows: readonly Mutation[]) => {
    for (const m of rows) {
      if (!m.setOverlay) continue;
      for (const s of [m.setOverlay.before, m.setOverlay.after, m.setOverlay.recorded?.before, m.setOverlay.recorded?.after]) {
        if (s) validatePropertySetOverlay(s);
      }
    }
  };
  for (const [id, sets] of ctx.newPsets) {
    for (const [psetName, pset] of sets) {
      validateCreatedSetMembers(pset, name => ctx.propertyMutations.get(overlayRowKey(id, psetName, name)), false);
    }
  }
  checkJournal(ctx.mutationHistory);
  for (const [id, stash] of ctx.forgottenEntityOverlay) {
    if (stash.newPsets) {
      const rows = new Map(stash.propertyEntries);
      for (const [psetName, pset] of stash.newPsets) {
        validateCreatedSetMembers(pset, name => rows.get(overlayRowKey(id, psetName, name)), false);
      }
    }
    checkJournal(stash.historyEntries);
  }
}

/** Effective named-unit scale/unscaled mark for a renamed property edit, falling back to `rows.after` on unmarked legacy rows (#14989). */
export function effectiveNamedScale(
  m: Pick<Mutation, 'type' | 'unit' | 'unitFromFile' | 'unitSiScale' | 'unitSiOffset' | 'unitUnscaled' | 'rows' | 'renamedPath'>,
): { unitSiScale?: number; unitSiOffset?: number; unitUnscaled?: true } | undefined {
  if ((m.type !== 'CREATE_PROPERTY' && m.type !== 'UPDATE_PROPERTY') || m.unitFromFile === true || typeof m.unit !== 'string') return undefined;
  if (m.unitSiScale !== undefined) return { unitSiScale: m.unitSiScale, ...(m.unitSiOffset !== undefined && { unitSiOffset: m.unitSiOffset }) };
  if (m.unitUnscaled === true) return { unitUnscaled: true };
  if (m.renamedPath) return undefined;
  const after = m.rows?.after;
  if (after?.operation !== 'SET' || !after.renamedFrom || after.unit !== m.unit || after.renamedFrom.property.unit !== m.unit) return undefined;
  const { unitSiScale, unitSiOffset } = after.renamedFrom.property;
  return unitSiScale !== undefined ? { unitSiScale, ...(unitSiOffset !== undefined && { unitSiOffset }) } : { unitUnscaled: true };
}

function validateMarkAgainstAfterRow(
  row: {
    readonly unit?: unknown;
    readonly unitFromFile?: unknown;
    readonly unitSiScale?: unknown;
    readonly unitSiOffset?: unknown;
    readonly unitUnscaled?: unknown;
    readonly unitDropped?: unknown;
    readonly unitRemoved?: unknown;
  },
  after: unknown,
  before?: unknown,
): void {
  const afterRow = readObject(after);
  if (!afterRow || afterRow.operation !== 'SET') {
    throw new TypeError('Property journal unit mark requires a SET after row.');
  }
  const origin = readObject(afterRow.renamedFrom);
  const prop = readObject(origin?.property);
  const afterScale = prop?.unitSiScale;
  const afterOffset = prop?.unitSiOffset;
  const afterUnit = prop ? prop.unit : afterRow.unit;
  if (row.unitUnscaled === true) {
    if (afterScale !== undefined || afterOffset !== undefined || afterUnit !== row.unit || afterRow.unit !== row.unit || !origin || origin.unitChanged !== true) {
      throw new TypeError('Property journal unitUnscaled mark conflicts with rows.after.');
    }
  } else if (row.unitSiScale !== undefined) {
    if (afterScale !== row.unitSiScale || afterOffset !== row.unitSiOffset || afterUnit !== row.unit || afterRow.unit !== row.unit || !origin || origin.unitChanged !== true) {
      throw new TypeError('Property journal unitSiScale mark conflicts with rows.after.');
    }
  } else if (row.unitFromFile === true) {
    if (afterRow.unit !== undefined || !origin || origin.unitChanged === true || prop?.unit !== row.unit) {
      throw new TypeError('Property journal unitFromFile mark conflicts with rows.after.');
    }
  } else if (row.unitDropped === true) {
    if (afterRow.unit !== undefined || !origin || origin.unitChanged !== true || prop?.unit !== undefined || afterScale !== undefined || afterOffset !== undefined) {
      throw new TypeError('Property journal unitDropped mark conflicts with rows.after.');
    }
  } else if (row.unitRemoved === true && row.unit === undefined) {
    // 6.1.0 emits unmarked `{ unitRemoved: true, unit: undefined }` with `origin.unitChanged === true`
    // when clearing a renamed property whose source is absent from `fileSets` (#14989).
    if (afterRow.unit !== undefined) {
      throw new TypeError('Property journal unit removal conflicts with rows.after.');
    }
    if (origin && origin.unitChanged === true) {
      const beforeRow = readObject(before);
      const beforeOrigin = beforeRow?.operation === 'SET' ? readObject(beforeRow.renamedFrom) : undefined;
      const beforeProp = readObject(beforeOrigin?.property);
      const sameOrigin = Boolean(
        beforeOrigin && beforeProp && prop
        && beforeOrigin.psetName === origin.psetName
        && beforeOrigin.sourceId === origin.sourceId
        && beforeProp.name === prop.name,
      );
      const hasAfterUnit = prop?.unit !== undefined || afterScale !== undefined || afterOffset !== undefined;
      if (beforeOrigin && (!sameOrigin || beforeOrigin.unitChanged !== true
        || (hasAfterUnit && (prop?.unit !== beforeProp?.unit
          || afterScale !== beforeProp?.unitSiScale
          || afterOffset !== beforeProp?.unitSiOffset)))) {
        throw new TypeError('Property journal unit removal conflicts with rows.after.');
      }
    }
  } else if (row.unitRemoved === true || typeof row.unit !== 'string') {
    if (afterRow.unit !== undefined || origin?.unitChanged === true) {
      throw new TypeError('Property journal unit removal conflicts with rows.after.');
    }
  } else if (afterRow.unit !== row.unit || afterUnit !== row.unit) {
    throw new TypeError('Property journal unit conflicts with rows.after.');
  }
}

/** Validate recorded property unit-scale marks and nested `rows` SI metadata before restore or replay,
 * preserving unmarked legacy rows and quantity semantics (#14989, #14996). */
export function validatePropertyUnitMarks(row: {
  readonly type?: unknown;
  readonly unit?: unknown;
  readonly unitFromFile?: unknown;
  readonly unitSiScale?: unknown;
  readonly unitSiOffset?: unknown;
  readonly unitUnscaled?: unknown;
  readonly unitDropped?: unknown;
  readonly unitRemoved?: unknown;
  readonly rows?: unknown;
}): void {
  let rowsRecord: Record<string, unknown> | undefined;
  if (row.rows !== undefined) {
    rowsRecord = readObject(row.rows);
    if (!rowsRecord) throw new TypeError('Invalid property journal rows.');
    if (rowsRecord.before !== null && rowsRecord.before !== undefined) validateOverlayRowSiUnits(rowsRecord.before);
    if (rowsRecord.after !== null && rowsRecord.after !== undefined) validateOverlayRowSiUnits(rowsRecord.after);
  }
  const isProperty = row.type === 'CREATE_PROPERTY' || row.type === 'UPDATE_PROPERTY';
  if (row.unitUnscaled !== undefined && row.unitUnscaled !== true) {
    throw new TypeError('Invalid snapshot journal unit scale mark.');
  }
  if (row.unitDropped !== undefined && row.unitDropped !== true) {
    throw new TypeError('Invalid snapshot journal unit dropped mark.');
  }
  if (row.unitSiOffset !== undefined && !(typeof row.unitSiOffset === 'number' && Number.isFinite(row.unitSiOffset))) {
    throw new TypeError('Invalid snapshot journal unit offset.');
  }
  if (!isProperty) {
    if (row.unitUnscaled !== undefined || row.unitSiOffset !== undefined || row.unitDropped !== undefined) {
      throw new TypeError('Unexpected property unit scale mark on a non-property mutation.');
    }
    return;
  }
  if (row.unitFromFile !== undefined && row.unitFromFile !== true) {
    throw new TypeError('Invalid property journal unitFromFile mark.');
  }
  if (row.unitSiScale !== undefined && !(typeof row.unitSiScale === 'number' && Number.isFinite(row.unitSiScale) && row.unitSiScale > 0)) {
    throw new TypeError('Invalid property journal unitSiScale.');
  }
  const hasScale = row.unitSiScale !== undefined;
  const hasOffset = row.unitSiOffset !== undefined;
  const isUnscaled = row.unitUnscaled === true;
  const isDropped = row.unitDropped === true;
  const fromFile = row.unitFromFile === true;
  const hasUnit = typeof row.unit === 'string';
  if (hasOffset && !hasScale) throw new TypeError('Property journal unitSiOffset requires unitSiScale.');
  if (isUnscaled && (hasScale || hasOffset || fromFile || row.unitRemoved === true || !hasUnit)) {
    throw new TypeError('Conflicting property journal unitUnscaled mark.');
  }
  if (isDropped && (hasScale || hasOffset || isUnscaled || fromFile || hasUnit)) {
    throw new TypeError('Conflicting property journal unitDropped mark.');
  }
  if (hasScale && (fromFile || row.unitRemoved === true || !hasUnit)) {
    throw new TypeError('Conflicting property journal unitSiScale mark.');
  }
  if (row.unitRemoved === true && !fromFile && hasUnit) {
    throw new TypeError('Conflicting property journal unitRemoved mark.');
  }
  if (rowsRecord) {
    validateMarkAgainstAfterRow(row, rowsRecord.after, rowsRecord.before);
  }
}
