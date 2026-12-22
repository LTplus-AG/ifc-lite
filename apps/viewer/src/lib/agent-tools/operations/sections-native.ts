/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { JSONSchemaType } from 'ajv';
import { useViewerStore } from '@/store';
import { isToolAvailable } from '@/lib/features/tools';
import { viewerOperation, schemaViewerOperation, emptySchema, pointSchema } from './contract';
import { disabled, invalidInput, unavailable } from './refusals';
import { parseSectionCapStylePatch } from './schema-parsers';
const outputSchema = { type: 'object', properties: { native_json: { type: 'string' } }, required: ['native_json'], additionalProperties: false };
function snapshot() {
  const s = useViewerStore.getState();
  return { native_json: JSON.stringify({ active: s.sectionPlane, inactive: s.inactiveSectionPlanes, undo: s.sectionUndo }) };
}
function change<T>(id: string, description: string, schema: JSONSchemaType<T>, action: (input: T) => void) {
  return viewerOperation({ id, owner: 'viewport', description: `${description} Coordinates are renderer Y-up metres. Uses native section actions and undo ownership.`,
    features: ['tools.section'], effects: ['view'], capability: 'commands-and-edits', implementation: 'native-store', synchronous: true, outputSchema }, schema, input => {
    if (!isToolAvailable('section')) throw disabled('Section tools are disabled by the host.');
    action(input); return snapshot();
  });
}
const rgba = { type: 'array', items: { type: 'number', minimum: 0, maximum: 1 }, minItems: 4, maxItems: 4, nullable: true };
const capSchema: Record<string, unknown> = { type: 'object', properties: {
  fillColor: rgba, strokeColor: rgba,
  pattern: { type: 'string', enum: ['solid', 'diagonal', 'crossHatch', 'horizontal', 'vertical', 'concrete', 'brick', 'insulation'], nullable: true },
  fillMode: { type: 'string', enum: ['uniform', 'element'], nullable: true },
  spacingPx: { type: 'number', minimum: 2, maximum: 1000, nullable: true },
  angleRad: { type: 'number', nullable: true }, secondaryAngleRad: { type: 'number', nullable: true },
  widthPx: { type: 'number', minimum: 1, maximum: 100, nullable: true },
}, required: [], additionalProperties: false };
export const nativeSectionOperations = [
  viewerOperation({ id: 'section.nativeState', owner: 'viewport', description: 'Read native cardinal/custom/box cuts, named planes, cap appearance, gizmos and pending Undo state. native_json follows the native SectionPlane snapshot.', features: ['tools.section'], effects: ['read'], capability: 'read', implementation: 'native-store', outputSchema }, emptySchema, snapshot),
  change<{ min: [number, number, number]; max: [number, number, number] }>('section.box', 'Install a numerical native section box, replacing the custom-plane mode.', {
    type: 'object', properties: { min: pointSchema, max: pointSchema }, required: ['min', 'max'], additionalProperties: false,
  }, i => {
    if (i.min.some((value, index) => value >= i.max[index] || !Number.isFinite(i.max[index] - value))) throw invalidInput('invalid-value', 'Every box minimum must be below its maximum.');
    useViewerStore.getState().setSectionBox(i);
  }),
  change<{ normal: [number, number, number]; point: [number, number, number] }>('section.facePlane', 'Install a numerical face plane through the native face-pick commit policy, including its native inset and kept-side semantics.', {
    type: 'object', properties: { normal: pointSchema, point: pointSchema }, required: ['normal', 'point'], additionalProperties: false,
  }, i => {
    const length = Math.hypot(...i.normal);
    if (!Number.isFinite(length) || length < 1e-6) throw invalidInput('invalid-value', 'Face normal must have a finite nonzero magnitude.');
    if (!Number.isFinite(i.normal.reduce((sum, value, index) => sum + value / length * i.point[index], 0))) throw invalidInput('invalid-value', 'Plane distance exceeds the finite coordinate range.');
    useViewerStore.getState().setSectionPlaneFromFace(i.normal, i.point);
  }),
  change<{ distance: number }>('section.customDistance', 'Move the current native custom plane by its signed distance. Refuses cardinal/box mode.', {
    type: 'object', properties: { distance: { type: 'number' } }, required: ['distance'], additionalProperties: false,
  }, i => {
    // Ajv (strictNumbers) already refuses NaN/Infinity; this keeps finite values within the section.box coordinate range.
    if (i.distance < -1e9 || i.distance > 1e9) throw invalidInput('invalid-value', 'distance must be within ±1e9 metres, like section.box coordinates.');
    const s = useViewerStore.getState(); if (!s.sectionPlane.custom) throw unavailable('No active custom plane.');
    s.setSectionCustomDistance(i.distance);
  }),
  change<{ id: string; action: 'activate' | 'rename' | 'duplicate' | 'cutting' | 'gizmo'; name?: string; enabled?: boolean }>('section.managePlane', 'Activate, rename, duplicate, enable cutting or show the gizmo of one exact existing native plane.', {
    type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 200 }, action: { type: 'string', enum: ['activate', 'rename', 'duplicate', 'cutting', 'gizmo'] }, name: { type: 'string', minLength: 1, maxLength: 200, nullable: true }, enabled: { type: 'boolean', nullable: true } }, required: ['id', 'action'], additionalProperties: false,
  }, i => {
    const s = useViewerStore.getState();
    if (![s.sectionPlane, ...s.inactiveSectionPlanes].some(plane => plane.id === i.id)) throw invalidInput('unknown-target', 'Unknown native plane.');
    if (i.name === null || i.enabled === null) throw invalidInput('invalid-value', 'Plane values cannot be null.');
    switch (i.action) {
      case 'activate': s.activateSectionPlane(i.id); break;
      case 'rename': if (!i.name?.trim()) throw invalidInput('invalid-value', 'Name is required.'); s.renameSectionPlane(i.id, i.name); break;
      case 'duplicate': if (!s.duplicateSectionPlane(i.id)) throw unavailable('Native plane limit reached.'); break;
      case 'cutting': if (typeof i.enabled !== 'boolean') throw invalidInput('invalid-value', 'enabled is required.'); s.setSectionPlaneCutting(i.id, i.enabled); break;
      case 'gizmo': if (typeof i.enabled !== 'boolean') throw invalidInput('invalid-value', 'enabled is required.'); s.setSectionPlaneShowGizmo(i.id, i.enabled); break;
    }
  }),
  schemaViewerOperation({ id: 'section.capStyle', owner: 'viewport', description: 'Patch the native cut-cap appearance through its shared persisted style action. Browser persistence is best effort. Coordinates are renderer Y-up metres. Uses native section actions and undo ownership.',
    features: ['tools.section'], effects: ['view'], capability: 'commands-and-edits', implementation: 'native-store', synchronous: true, outputSchema }, capSchema, parseSectionCapStylePatch, i => {
    if (!isToolAvailable('section')) throw disabled('Section tools are disabled by the host.');
    useViewerStore.getState().setSectionCapStyle(i);
    return snapshot();
  }),
  change<{ cap: boolean; outlines: boolean }>('section.display', 'Set native cap and outline visibility.', {
    type: 'object', properties: { cap: { type: 'boolean' }, outlines: { type: 'boolean' } }, required: ['cap', 'outlines'], additionalProperties: false,
  }, i => { const s = useViewerStore.getState(); s.setSectionShowCap(i.cap); s.setSectionShowOutlines(i.outlines); }),
  change<{ action: 'undo' | 'dismiss' | 'clear' }>('section.history', 'Undo/dismiss the native last section change or clear cutting planes through native history.', {
    type: 'object', properties: { action: { type: 'string', enum: ['undo', 'dismiss', 'clear'] } }, required: ['action'], additionalProperties: false,
  }, i => { const s = useViewerStore.getState(); if (i.action === 'undo') s.undoSectionChange(); else if (i.action === 'dismiss') s.dismissSectionUndo(); else s.clearSectionPlanes(); }),
];
