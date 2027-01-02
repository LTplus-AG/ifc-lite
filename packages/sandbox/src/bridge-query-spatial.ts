/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Spatial relationship and selection methods for the `bim.query` namespace.
 */

import type { EntityData } from '@ifc-lite/sdk';
import type { MethodSchema } from './bridge-schema.js';
import { withAliases, toRef } from './bridge-helpers.js';

/** Build the spatial traversal, storey, path, and selection `bim.query` methods. */
export function buildSpatialQueryMethods(): MethodSchema[] {
  return [
    {
      name: 'related',
      doc: 'Get related entities by IFC relationship type',
      args: ['dump', 'string', 'string'],
      paramNames: ['entity', 'relType', 'direction'],
      tsParamTypes: ['BimEntity', undefined, "'forward' | 'inverse'"],
      tsReturn: 'BimEntity[]',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return [];
        return sdk.related(ref, args[1] as string, args[2] as 'forward' | 'inverse').map(withAliases);
      },
      returns: 'value',
      llmSemantics: {
        taskTags: ['inspect', 'repair'],
        inspectFirst: true,
        useWhen: 'Traverse a known IFC relationship type in forward or inverse direction.',
      },
    },
    {
      name: 'containedIn',
      doc: 'Get the spatial container of an entity',
      args: ['dump'],
      paramNames: ['entity'],
      tsParamTypes: ['BimEntity'],
      tsReturn: 'BimEntity | null',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return null;
        const entity = sdk.containedIn(ref);
        return entity ? withAliases(entity) : null;
      },
      returns: 'value',
    },
    {
      name: 'contains',
      doc: 'Get entities contained in a spatial container',
      args: ['dump'],
      paramNames: ['entity'],
      tsParamTypes: ['BimEntity'],
      tsReturn: 'BimEntity[]',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return [];
        return sdk.contains(ref).map(withAliases);
      },
      returns: 'value',
    },
    {
      name: 'decomposedBy',
      doc: 'Get the parent aggregate of an entity',
      args: ['dump'],
      paramNames: ['entity'],
      tsParamTypes: ['BimEntity'],
      tsReturn: 'BimEntity | null',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return null;
        const entity = sdk.decomposedBy(ref);
        return entity ? withAliases(entity) : null;
      },
      returns: 'value',
    },
    {
      name: 'decomposes',
      doc: 'Get parts of an entity via IfcRelAggregates/IfcRelNests (pass { transitive: true } for every level, nearest first, omitting the entity itself; does not follow spatial containment)',
      args: ['dump', 'dump'],
      paramNames: ['entity', 'options'],
      tsParamTypes: ['BimEntity', '{ transitive?: boolean } | undefined'],
      tsReturn: 'BimEntity[]',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return [];
        const rawOptions = args[1];
        const options =
          rawOptions !== null && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
            ? (rawOptions as { transitive?: boolean })
            : undefined;
        return options !== undefined
          ? sdk.decomposes(ref, options).map(withAliases)
          : sdk.decomposes(ref).map(withAliases);
      },
      returns: 'value',
    },
    {
      name: 'storey',
      doc: 'Get the containing building storey of an entity',
      args: ['dump'],
      paramNames: ['entity'],
      tsParamTypes: ['BimEntity'],
      tsReturn: 'BimEntity | null',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return null;
        const entity = sdk.storey(ref);
        return entity ? withAliases(entity) : null;
      },
      returns: 'value',
      llmSemantics: {
        taskTags: ['inspect', 'repair'],
        inspectFirst: true,
        useWhen: 'Resolve which building storey currently contains an entity.',
      },
    },
    {
      name: 'path',
      doc: 'Get the spatial/aggregation path from project to entity',
      args: ['dump'],
      paramNames: ['entity'],
      tsParamTypes: ['BimEntity'],
      tsReturn: 'BimEntity[]',
      call: (sdk, args) => {
        const ref = toRef(args[0]);
        if (!ref) return [];
        return sdk.path(ref).map(withAliases);
      },
      returns: 'value',
      llmSemantics: {
        taskTags: ['inspect', 'repair'],
        inspectFirst: true,
        useWhen: 'Inspect the full project-to-entity spatial path before generating hierarchy-aware edits.',
      },
    },
    {
      name: 'storeys',
      doc: 'List all building storeys',
      args: [],
      tsReturn: 'BimEntity[]',
      call: (sdk) => {
        return sdk.storeys().map(withAliases);
      },
      returns: 'value',
      llmSemantics: {
        taskTags: ['inspect', 'repair'],
        inspectFirst: true,
        useWhen: 'List all building storeys and use their actual names/elevations as generation targets.',
      },
    },
    {
      name: 'selection',
      doc: 'Get the current viewer selection as entities',
      args: [],
      tsReturn: 'BimEntity[]',
      call: (sdk) => {
        return sdk.viewer.getSelection()
          .map((ref) => sdk.entity(ref))
          .filter((entity): entity is EntityData => Boolean(entity))
          .map(withAliases);
      },
      returns: 'value',
      llmSemantics: {
        taskTags: ['inspect', 'repair'],
        inspectFirst: true,
        useWhen: 'Inspect what the user currently selected in the viewer before proposing targeted edits or analysis.',
      },
    },
  ];
}
