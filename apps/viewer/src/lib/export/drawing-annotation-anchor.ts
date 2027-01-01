/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { effectiveMetadataRecord, extractLengthUnitScale, readCurrentProjectUnits, resolveOwningIfcProjectId, type IfcDataStore } from '@ifc-lite/parser';
import { iterateEffectiveEntityIds, type StoreEditor, type MutablePropertyView } from '@ifc-lite/mutations';

/** Annotation placements are absolute: an unplaced storey is still a valid container. */
export function drawingAnnotationAnchor(store: IfcDataStore, editor: StoreEditor, requestedStorey: number) {
  const view = editor.getMutationView();
  const first = (type: string) => iterateEffectiveEntityIds(store, view, [type]).next().value?.expressId ?? null;
  const storeyId = effectiveMetadataRecord(store, requestedStorey, view)?.type.toUpperCase() === 'IFCBUILDINGSTOREY'
    ? requestedStorey : first('IFCBUILDINGSTOREY');
  let rootContextId: number | null = null;
  for (const { expressId } of iterateEffectiveEntityIds(store, view, ['IFCGEOMETRICREPRESENTATIONCONTEXT'])) {
    if (effectiveMetadataRecord(store, expressId, view)?.attributes[2] === 3) { rootContextId = expressId; break; }
  }
  if (rootContextId === null) {
    const point = editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
    const axes = editor.addEntity('IfcAxis2Placement3D', [`#${point}`, null, null]).expressId;
    rootContextId = editor.addEntity('IfcGeometricRepresentationContext', [null, 'Model', 3, 1e-5, `#${axes}`, null]).expressId;
    const project = first('IFCPROJECT');
    if (project) {
      const existing = effectiveMetadataRecord(store, project, view)?.attributes[7];
      const contexts = Array.isArray(existing) ? existing.map(id => typeof id === 'number' ? `#${id}` : id) : [];
      editor.setPositionalAttribute(project, 7, [...contexts, `#${rootContextId}`]);
    }
  }
  return { rootContextId, storeyId, lengthUnitScale: storeyLengthUnitScale(store, view, storeyId), ownerHistoryId: first('IFCOWNERHISTORY'), schema: store.schemaVersion };
}

/** The unit of the project that has the storey, which is the unit its annotation is read in (#14634). */
function storeyLengthUnitScale(store: IfcDataStore, view: MutablePropertyView, storeyId: number | null): number {
  const file = drawingAnnotationLengthUnitScale(store, view);
  // @raw-entity-enumeration-ok the parsed projects; a session creates none
  const [first, ...later] = store.entityIndex.byType.get('IFCPROJECT') ?? [];
  if (storeyId === null || later.length === 0 || !store.relationships) return file;
  const owner = resolveOwningIfcProjectId(store.entityIndex, store.relationships, storeyId);
  if (owner === undefined || owner === first) return file;
  const { value: units, reason } = readCurrentProjectUnits(store, view, owner);
  if (!units || units.isUnreadable('LENGTHUNIT')) {
    throw new Error(`Cannot write drawing annotations on storey #${storeyId}: the length unit of its project cannot be read${reason ? ` (${reason})` : ''}`);
  }
  // A project that declares no length unit has the first one's.
  return units.resolvedForUnitType('LENGTHUNIT')?.siScale ?? file;
}

/** Author coordinates in the unit assignment the export view will actually write. */
export function drawingAnnotationLengthUnitScale(store: IfcDataStore, view?: MutablePropertyView): number {
  let lengthUnitScale = 1;
  try {
    const current = view ? readCurrentProjectUnits(store, view) : null;
    if (current?.status === 'unavailable') console.warn('Cannot read current drawing annotation units; using source units', current.reason);
    const scale = current?.value?.resolvedForUnitType('LENGTHUNIT')?.siScale ?? extractLengthUnitScale(store.source, store.entityIndex);
    if (Number.isFinite(scale) && scale > 0) lengthUnitScale = scale;
    else console.warn('Drawing annotation length unit scale is invalid', scale);
  } catch (error) { console.warn('Cannot read drawing annotation length units', error); }
  return lengthUnitScale;
}
