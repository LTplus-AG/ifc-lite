/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Shared hosted size/position commit (#6232). Resize the actual occurrence's
 * geometry and its cut together, preserving the source's topology and style.
 * Placement, movement and resize share one conservative fit/overlap decision. */
import { recordSchemaOf } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { fromNativeLength, toNativeLength, type HostBounds } from './anchor.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { localBodyExtent, placedBodyExtent, resolveHostAnchor } from './resolve-host.js';
import { readHostedFill, type HostedFillRead } from './hosted-fill-read.js';
import { validateWallOpeningBounds } from './hosted-element.js';
import { editSectionRefusal, hostSection, SECTION_REFUSAL } from './wall-section.js';
import { scaleHostedShape } from './hosted-shape-edit.js';
import { moveHostedOpeningPlacement } from './hosted-placement-edit.js';
import { placementInAncestor, refId, transformBounds, type Frame3, type Vec3 } from './host-geometry-frame.js';
import { assertElementUnit, elementUnitRefusal } from './edit/element-unit-guard.js';
import { safeLengthUnitScale } from './length-unit-scale.js';

export interface HostedElementSize {
  /** Effective IfcDoor / IfcWindow dimension, metres. Geometry supplies the
   * dimension when the optional EXPRESS attribute is omitted. */
  readonly OverallWidth: number;
  readonly OverallHeight: number;
}

export interface HostedElementEdit {
  readonly OverallWidth?: number;
  readonly OverallHeight?: number;
  /** Along the host's local X to the opening placement origin, metres. */
  readonly Offset?: number;
  /** Height of the opening placement origin in the host frame, metres. */
  readonly Sill?: number;
}

interface HostedGeometry {
  readonly read: HostedFillRead;
  readonly cut: HostBounds;
  readonly openingFrame: Frame3;
  readonly fillingFrame: Frame3 | null;
  /** Body centre across the wall in host units, null for an unfilled opening. */
  readonly fillY: number | null;
  readonly size: HostedElementSize | null;
}

function geometry(store: IfcDataStore, reader: AnchorEntityReader, id: number, view?: MutablePropertyView | null, withSize = true): HostedGeometry | null {
  const read = readHostedFill(store, id, view);
  const host = read ? reader.entity(read.hostId) : null;
  const hostPlacement = host ? refId(host.attributes[5]) : null;
  const opening = read ? reader.entity(read.openingId) : null;
  const openingPlacement = opening ? refId(opening.attributes[5]) : null;
  const openingFrame = hostPlacement === null || openingPlacement === null ? null : placementInAncestor(reader, openingPlacement, hostPlacement);
  const cut = read ? placedBodyExtent(store, read.openingId, view) : null;
  if (!read || !cut || !openingFrame || hostPlacement === null) return null;
  if (read.fillingId === null) return { read, cut, openingFrame, fillingFrame: null, fillY: null, size: null };
  const filling = reader.entity(read.fillingId);
  if (!filling || !['IFCDOOR', 'IFCWINDOW'].includes(filling.type.toUpperCase())) return null;
  const fillingPlacement = refId(filling.attributes[5]);
  const fillingFrame = fillingPlacement === null ? null : placementInAncestor(reader, fillingPlacement, hostPlacement);
  if (!fillingFrame) return null;
  const local = localBodyExtent(store, read.fillingId, view);
  const body = local && transformBounds(local, fillingFrame);
  // A filling without a readable Body can still move (#6571). Its opening
  // centre is the only position we can check in that case.
  const extent = body ?? cut;
  const fillY = (extent.min[1] + extent.max[1]) / 2;
  if (!withSize) return { read, cut, openingFrame, fillingFrame, fillY, size: null };
  if (!body) return null;
  const scale = store.source.byteLength > 0 ? safeLengthUnitScale(store.source, store.entityIndex, 'readHostedElementSize') ?? 1 : 1;
  const dimension = (name: 'OverallWidth' | 'OverallHeight', axis: 0 | 2): number | null => {
    const index = filling.names.indexOf(name);
    const value = index < 0 ? null : filling.attributes[index];
    const native = value === null || value === undefined ? body.max[axis] - body.min[axis] : value;
    return typeof native === 'number' && Number.isFinite(native) && native > 0 ? fromNativeLength({ lengthUnitScale: scale }, native) : null;
  };
  const OverallWidth = dimension('OverallWidth', 0), OverallHeight = dimension('OverallHeight', 2);
  return OverallWidth === null || OverallHeight === null ? null : {
    read, cut, openingFrame, fillingFrame, fillY, size: { OverallWidth, OverallHeight },
  };
}

/** Read through the effective overlay, including imported mapped geometry.
 * A missing or unsupported physical shape is unreadable, never a rectangle,
 * and so is an element whose lengths cannot be edited (`elementUnitRefusal`). */
export function readHostedElementSize(store: IfcDataStore, id: number, view?: MutablePropertyView | null): HostedElementSize | null {
  if (elementUnitRefusal(store, view, id)) return null;
  return geometry(store, new AnchorEntityReader(store, view), id, view)?.size ?? null;
}

/** The slide preview needs the same host-frame filling and cut as a move. */
export function readHostedSlideGeometry(store: IfcDataStore, id: number, view?: MutablePropertyView | null) {
  return geometry(store, new AnchorEntityReader(store, view), id, view, false);
}

/** Atomic params-to-commit operation. Affine resizing is centred across the
 * existing cut and held at its bottom; host thickness stays unchanged. Only
 * the occurrence's Representation/placement/dimensions change, never its type
 * maps, GlobalId, metadata or relationships. Refusals leave no overlay writes. */
export function editHostedElementInStore(store: IfcDataStore, editor: StoreEditor, id: number, patch: HostedElementEdit): HostedFillRead {
  if (!['IFC2X3', 'IFC4', 'IFC4X3'].includes(recordSchemaOf(store) ?? 'IFC4')) throw new Error('Hosted edits support IFC2X3, IFC4 and IFC4X3 only');
  for (const [name, value] of Object.entries(patch)) {
    if (value !== undefined && (!Number.isFinite(value) || ((name === 'OverallWidth' || name === 'OverallHeight') && value <= 0))) {
      throw new Error(`${name} must be ${name.startsWith('Overall') ? 'positive and ' : ''}finite`);
    }
  }
  return editor.runAtomic(draft => {
    const view = draft.getMutationView(), reader = new AnchorEntityReader(store, view);
    assertElementUnit(store, view, id);
    const sizing = patch.OverallWidth !== undefined || patch.OverallHeight !== undefined;
    const current = geometry(store, reader, id, view, sizing);
    if (!current) throw new Error(`The hosted geometry of #${id} cannot be read, so the edit is refused`);
    const { read, cut, size } = current;
    const host = resolveHostAnchor(store, read.hostId, view);
    if (host.hostKind !== 'wall') throw new Error('Hosted size/position edits require a wall host');
    if (sizing && !size) throw new Error('Overall dimensions apply to a hosted IfcDoor or IfcWindow');
    const widthScale = patch.OverallWidth === undefined || !size ? 1 : patch.OverallWidth / size.OverallWidth;
    const heightScale = patch.OverallHeight === undefined || !size ? 1 : patch.OverallHeight / size.OverallHeight;
    const dx = patch.Offset === undefined ? 0 : toNativeLength(host, patch.Offset) - read.location[0];
    const dz = patch.Sill === undefined ? 0 : toNativeLength(host, patch.Sill) - read.location[2];
    const anchor: Vec3 = [(cut.min[0] + cut.max[0]) / 2, (cut.min[1] + cut.max[1]) / 2, cut.min[2]];
    const proposed: HostBounds = {
      min: [anchor[0] + (cut.min[0] - anchor[0]) * widthScale + dx, cut.min[1], cut.min[2] + dz],
      max: [anchor[0] + (cut.max[0] - anchor[0]) * widthScale + dx, cut.max[1], cut.min[2] + (cut.max[2] - cut.min[2]) * heightScale + dz],
    };
    validateWallOpeningBounds(store, view, host, proposed, read.openingId);
    const before = hostSection(host, cut.min[0], cut.max[0]);
    const after = hostSection(host, proposed.min[0], proposed.max[0]);
    if (before && after) {
      const refusal = editSectionRefusal(before, after, [cut.min[1], cut.max[1]], current.fillY, toNativeLength(host, 1));
      if (refusal) throw new Error(SECTION_REFUSAL[refusal]);
    }
    if (widthScale !== 1 || heightScale !== 1) {
      scaleHostedShape(store, reader, draft, read.openingId, current.openingFrame, anchor, widthScale, heightScale);
      if (read.fillingId !== null && current.fillingFrame) {
        scaleHostedShape(store, reader, draft, read.fillingId, current.fillingFrame, anchor, widthScale, heightScale);
      }
    }
    if (read.fillingId !== null && size) {
      const filling = reader.entity(read.fillingId)!;
      for (const name of ['OverallWidth', 'OverallHeight'] as const) {
        const value = patch[name], index = filling.names.indexOf(name);
        if (value !== undefined) {
          if (index < 0) throw new Error(`${filling.type} has no ${name} attribute in this schema`);
          draft.setPositionalAttribute(read.fillingId, index, toNativeLength(host, value));
        }
      }
    }
    if (dx !== 0 || dz !== 0) moveHostedOpeningPlacement(reader, draft, read, [read.location[0] + dx, read.location[1], read.location[2] + dz]);
    const updated = readHostedFill(store, id, view);
    const actual = placedBodyExtent(store, read.openingId, view);
    const eps = toNativeLength(host, 1e-6);
    if (!updated || !actual || actual.min.some((value, axis) => Math.abs(value - proposed.min[axis]) > eps)
      || actual.max.some((value, axis) => Math.abs(value - proposed.max[axis]) > eps)) {
      throw new Error('The hosted edit cannot reproduce its validated bounds; all writes were rolled back');
    }
    return updated;
  });
}
