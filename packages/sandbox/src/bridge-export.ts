/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge schema — bim.export namespace methods.
 */

import type { EntityRef, ExportCsvOptions, ExportStepOptions } from '@ifc-lite/sdk';
import type { NamespaceSchema } from './bridge-schema.js';

export function buildExportNamespace(): NamespaceSchema {
  return {
    name: 'export',
    doc: 'Data export',
    permission: 'export',
    methods: [
      {
        name: 'csv',
        doc: 'Export entities to CSV string',
        args: ['entityRefs', 'dump'],
        paramNames: ['entities', 'options'],
        tsParamTypes: [undefined, '{ columns: string[]; filename?: string; separator?: string; targetUnits?: { length: { symbol: string; siScale: number }; area: { symbol: string; siScale: number }; volume: { symbol: string; siScale: number } }; quantityColumns?: { nameIncludes?: string[]; maxColumns?: number; includeOpeningDimensions?: boolean } }'],
        tsReturn: 'string',
        call: (sdk, args, context) => {
          const raw = args[1] as Partial<ExportCsvOptions> | null | undefined;
          const columns = raw?.columns;
          if (!Array.isArray(columns) || !columns.every(column => typeof column === 'string')) {
            throw new TypeError('bim.export.csv requires options.columns to be an array of strings');
          }
          return sdk.export.csv(args[0] as EntityRef[], {
            ...raw,
            columns,
            // Scripts cannot pass a callback. Send warnings to the script log and the host.
            onWarnings: warnings => {
              for (const warning of warnings) context.logWarning?.(warning);
              context.onExportWarnings?.(warnings);
            },
          });
        },
        returns: 'string',
      },
      {
        name: 'json',
        doc: 'Export entities to JSON array',
        args: ['entityRefs', 'dump'],
        paramNames: ['entities', 'columns'],
        tsParamTypes: [undefined, 'string[]'],
        tsReturn: 'Record<string, unknown>[]',
        call: (sdk, args) => {
          return sdk.export.json(
            args[0] as EntityRef[],
            args[1] as string[],
          );
        },
        returns: 'value',
      },
      {
        name: 'ifc',
        doc: 'Export entities to IFC STEP text. Omit `entities` for the whole model; an empty list is a filter that matched nothing and is refused. Pass filename to auto-download a valid .ifc file',
        // `entityRefs?`, so an omitted `entities` stays `undefined` rather than
        // becoming an empty list, which `export.ifc` refuses (#4738).
        args: ['entityRefs?', 'dump'],
        paramNames: ['entities', 'options'],
        tsParamTypes: ['BimEntity[] | undefined', 'BimExport.ExportStepOptions | undefined'],
        tsReturn: 'string | Uint8Array',
        call: (sdk, args, context) => {
          return sdk.export.ifc(
            args[0] as EntityRef[] | undefined,
            {
              ...(args[1] as ExportStepOptions | undefined),
              // A script cannot pass a callback, so the warnings go to its log, and to the host if it asks for them.
              onWarnings: warnings => {
                for (const warning of warnings) context.logWarning?.(warning);
                context.onExportWarnings?.(warnings);
              },
            },
          );
        },
        returns: 'stringOrUint8Array',
      },
      {
        name: 'download',
        doc: 'Trigger a browser file download with the given content. mimeType defaults to text/plain.',
        args: ['string', 'string', 'string'],
        paramNames: ['content', 'filename', 'mimeType'],
        tsParamTypes: [undefined, undefined, 'string | undefined'],
        call: (sdk, args) => {
          sdk.export.download(
            args[0] as string,
            args[1] as string,
            (args[2] as string) || 'text/plain',
          );
        },
        returns: 'void',
      },
    ],
  };
}
