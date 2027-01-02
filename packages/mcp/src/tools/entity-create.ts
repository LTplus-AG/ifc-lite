/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `entity_create`: the MCP surface's one STEP-level creator.
 *
 * `global_id` is the MCP spelling of the `GlobalId` every in-store builder and
 * `bim.store.add*` accept (#5167 Phase 2): a caller that re-runs the same
 * authoring step can pin the identity instead of minting a fresh one each run.
 * It is validated with the encoder's own rule (`isValidIfcGuid`) and written
 * to positional slot 0, which is where `GlobalId` sits on every `IfcRoot`
 * subtype. Two refusals, both `INVALID_INPUT`, both before the editor exists
 * so a refused call leaves the session untouched:
 *
 *   - the class has no GlobalId (not an `IfcRoot` subtype), or `attributes[0]`
 *     already names a different one: silently overwriting either would author
 *     something the caller did not ask for;
 *   - the GlobalId is already carried by an entity in the effective model
 *     (parsed or created this session). The store editor does not check this
 *     itself, and a duplicate GlobalId corrupts every GlobalId-keyed lookup.
 */

import { isValidIfcGuid } from '@ifc-lite/encoding';
import { getInheritanceChainAcrossSchemas, isInstantiable, normalizeIfcTypeName } from '@ifc-lite/parser';
import type { Tool } from './types.js';
import { findByGlobalId, okResult, resolveModel } from './util.js';
import { stepText } from '@ifc-lite/sdk/headless';
import { ToolErrorCode, ToolExecutionError } from '../errors.js';
import { EDIT } from './annotations.js';
import { resolveCreateEntityType, type EffectiveEntityLookup } from './entity-create-schema.js';
import { validateAndNormalizeCreateAttributes } from './entity-create-validate.js';

function invalid(message: string, details: Record<string, unknown>): ToolExecutionError {
  return new ToolExecutionError({ code: ToolErrorCode.INVALID_INPUT, message, details });
}

/** Positional attributes with the requested GlobalId in slot 0, or a refusal. */
function withGlobalId(
  m: ReturnType<typeof resolveModel>,
  type: string,
  attrs: unknown[],
  globalId: string,
): unknown[] {
  if (!isValidIfcGuid(globalId)) {
    throw invalid(
      `global_id "${globalId}" is not a valid IFC GlobalId (22 characters of the IFC base64 alphabet, first character 0-3).`,
      { globalId },
    );
  }
  if (!getInheritanceChainAcrossSchemas(normalizeIfcTypeName(type)).includes('IfcRoot')) {
    throw invalid(`${type} is not an IfcRoot subtype, so it has no GlobalId; omit global_id.`, { type, globalId });
  }
  const rawSlot0 = attrs.length > 0 ? attrs[0] : undefined;
  if (typeof rawSlot0 === 'string' && rawSlot0.trim() === '*') {
    throw invalid(
      `Invalid ${type}.GlobalId (attribute 0): "*" is only valid on attributes redeclared as DERIVE in EXPRESS; ${type}.GlobalId is not derived.`,
      { type, attribute: 'GlobalId', index: 0, globalId },
    );
  }
  const positional = attrs.length > 0 ? stepText(attrs[0]) : undefined;
  if (positional !== undefined && positional !== globalId) {
    throw invalid(
      `global_id "${globalId}" conflicts with attributes[0] "${positional}"; give the GlobalId once.`,
      { globalId, positional },
    );
  }
  const holder = findByGlobalId(m, globalId);
  if (holder !== null) {
    throw invalid(
      `GlobalId "${globalId}" is already used by #${holder} in model '${m.id}'; GlobalIds must be unique.`,
      { globalId, expressId: holder, modelId: m.id },
    );
  }
  const out = [...attrs];
  out[0] = globalId;
  return out;
}

/** Overlay-aware lookup of effective entity existence and type without creating an overlay. */
function createEffectiveLookup(m: ReturnType<typeof resolveModel>): EffectiveEntityLookup {
  return {
    checkRef: (expressId) => m.backend.checkEntityRef({ modelId: m.id, expressId }),
    getEffectiveType: (expressId) => {
      const view = m.backend.getMutationView();
      if (view !== null) {
        const retyped = view.getEntityTypeMutation(expressId);
        if (retyped !== null) return retyped.newType;
        const createdType = view.getNewEntityType(expressId);
        if (createdType !== null) return createdType;
      }
      // @raw-entity-enumeration-ok point lookup of one entity's base class after checking live overlay retypes/creations; checkRef guards existence and tombstones
      const indexed = (m.store.entityIndex.byId.get(expressId) ?? m.store.deferredEntityIndex?.get(expressId))?.type;
      if (indexed !== undefined) return indexed;
      const tableType = m.store.entities.getTypeName(expressId);
      return tableType && tableType !== 'Unknown' ? tableType : undefined;
    },
  };
}

export const entityCreate: Tool = {
  name: 'entity_create', title: 'Create entity', annotations: EDIT,
  description:
    'Create a new IFC entity with raw positional attributes. Returns the new expressId. ' +
    'Entity classes and positional attributes are validated against the model\'s active IFC schema before writing: ' +
    'unknown or abstract classes, surplus or missing mandatory attributes, non-positive lengths/radii, wrong list shapes, ' +
    'and unresolved or wrong-type "#N" references are refused with INVALID_INPUT. ' +
    'STEP enum values MUST use dot-wrapped syntax (e.g. ".DIFFERENCE.", ".AREA.", ".NOTDEFINED.") — ' +
    'plain strings like "DIFFERENCE" or "AREA" are refused because STEP writes them as quoted text. ' +
    'Entity references use "#N" pointing to an existing or staged entity of a compatible type; null or "$" omits an optional attribute. ' +
    'Typed SELECT values accept {"typed":{"type":"IfcLengthMeasure","value":2}}, ["IfcLengthMeasure",2], or "IFCLENGTHMEASURE(2.)". ' +
    'Optional `global_id` sets the GlobalId of an IfcRoot subtype (attribute 0); it must be a valid ' +
    '22-character IFC GUID not already used in the model.',
  scope: 'mutate',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string' },
      type: { type: 'string', description: 'Concrete IFC entity name in the model schema, e.g. IfcWall or IfcBooleanResult.' },
      attributes: {
        type: 'array',
        description:
          'Positional STEP attributes in schema order: strings, numbers, booleans, null/"$" (optional slots only), "*" (derived), ' +
          'dot-wrapped STEP enums (e.g. ".AREA.", ".DIFFERENCE.", NOT "AREA" or "DIFFERENCE"), ' +
          'existing/staged typed entity refs ("#42"), typed SELECT values, or lists matching the attribute schema.',
        items: {},
      },
      global_id: {
        type: 'string',
        minLength: 22,
        maxLength: 22,
        description:
          'GlobalId for the new entity (IfcRoot subtypes only), written to attribute 0. ' +
          'A 22-character IFC GUID; refused if invalid or already used in the model.',
      },
    },
    required: ['type'],
    additionalProperties: false,
  },
  handler(input, ctx) {
    const m = resolveModel(ctx, input.model_id as string | undefined);
    const type = input.type as string;
    const resolved = resolveCreateEntityType(type, m.store.schemaVersion);
    let attrs = (input.attributes as unknown[] | undefined) ?? [];
    const globalId = input.global_id as string | undefined;
    if (globalId !== undefined) attrs = withGlobalId(m, resolved.canonical, attrs, globalId);
    const normalizedAttrs = validateAndNormalizeCreateAttributes(resolved, attrs, createEffectiveLookup(m));
    let expressId: number;
    if (isInstantiable(resolved.canonical)) {
      expressId = m.backend.store.addEntity(m.id, { type, attributes: normalizedAttrs }).expressId;
    } else {
      // Concrete in the model's active schema (e.g. IFC2X3 IfcRepresentationContext)
      // but abstract in newer schemas; StoreEditor's cross-schema normalizer would reject it.
      const editor = m.backend.ensureEditor();
      editor.refreshWatermark();
      expressId = editor.getMutationView().createEntity(resolved.canonical, normalizedAttrs).expressId;
    }
    return okResult(`Created ${type} as #${expressId}.`, {
      expressId,
      type,
      ...(globalId !== undefined ? { globalId } : {}),
    });
  },
};
