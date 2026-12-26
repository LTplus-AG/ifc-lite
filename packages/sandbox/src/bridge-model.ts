/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge schema — bim.model namespace methods.
 */

import { toRef } from './bridge-helpers.js';
import type { NamespaceSchema } from './bridge-schema.js';

export function buildModelNamespace(): NamespaceSchema {
  return {
    name: 'model',
    doc: 'Model operations',
    permission: 'model',
    methods: [
      {
        name: 'list',
        doc: 'List loaded models',
        args: [],
        tsReturn: 'BimModelInfo[]',
        call: (sdk) => sdk.model.list(),
        returns: 'value',
      },
      {
        name: 'active',
        doc: 'Get active model',
        args: [],
        tsReturn: 'BimModelInfo | null',
        call: (sdk) => sdk.model.active(),
        returns: 'value',
      },
      {
        name: 'activeId',
        doc: 'Get active model ID',
        args: [],
        tsReturn: 'string | null',
        call: (sdk) => sdk.model.activeId(),
        returns: 'value',
      },
      {
        name: 'units',
        doc: 'Get the project length, area and volume units (symbol and SI scale, or unresolved) for a model, defaulting to the active model.',
        args: ['dump'],
        paramNames: ['modelId'],
        tsParamTypes: ['string | undefined'],
        tsReturn: 'BimSdk.ProjectUnitsData | null',
        call: (sdk, [modelId]) => {
          if (modelId !== undefined && (typeof modelId !== 'string' || modelId.length === 0)) {
            throw new Error('modelId must be a non-empty string when provided');
          }
          return sdk.model.units(modelId);
        },
        returns: 'value',
      },
      {
        name: 'bounds',
        doc: 'Get an element’s world-space axis-aligned bounds in IFC Z-up metres, or null when unavailable.',
        args: ['dump'],
        paramNames: ['entity'],
        tsParamTypes: ['BimEntity | BimEntity["ref"]'],
        tsReturn: 'Promise<{ min: [number, number, number]; max: [number, number, number] } | null>',
        call: async (sdk, [entity]) => {
          const ref = toRef(entity);
          return ref ? sdk.model.bounds(ref) : null;
        },
        returns: 'value',
      },
      {
        name: 'loadIfc',
        doc: 'Load IFC content into the 3D viewer for preview',
        args: ['string', 'string'],
        paramNames: ['content', 'filename'],
        call: (sdk, args) => { sdk.model.loadIfc(args[0] as string, args[1] as string); },
        returns: 'void',
      },
    ],
  };
}
