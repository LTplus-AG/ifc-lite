/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * bim.create — IFC creation from scratch
 *
 * Provides a fluent API for building IFC files with building elements,
 * geometry, property sets, and quantities.
 *
 * The create namespace does NOT require a backend since it builds
 * standalone IFC content without querying an existing model.
 */

import type { BimBackend } from '../types.js';
import {
  IfcCreator,
  ags4ToIfc,
  parseAgs4,
  type Ags4Document,
  type Ags4ParseOptions,
  type Ags4ToIfcOptions,
  type Ags4ToIfcResult,
  type ProjectParams,
  type CreateResult,
} from '@ifc-lite/create';

/** bim.create — Build IFC files from scratch */
export class CreateNamespace {
  private backend: BimBackend | null;

  constructor(backend?: BimBackend) {
    this.backend = backend ?? null;
  }

  /**
   * Create a new IfcCreator instance.
   *
   * ```ts
   * const creator = bim.create.project({ Name: 'My Building' });
   * const storey = creator.addIfcBuildingStorey({ Name: 'Ground Floor', Elevation: 0 });
   * creator.addIfcWall(storey, { Start: [0,0,0], End: [5,0,0], Thickness: 0.2, Height: 3 });
   * const { content } = creator.toIfc();
   * ```
   */
  project(params?: ProjectParams): IfcCreator {
    return new IfcCreator(params);
  }

  /**
   * Quick helper: create a simple building with one storey.
   * Returns { creator, localExpressId } for adding elements.
   */
  building(params?: ProjectParams & { StoreyName?: string; StoreyElevation?: number }): { creator: IfcCreator; localExpressId: number } {
    const creator = new IfcCreator(params);
    const localExpressId = creator.addIfcBuildingStorey({
      Name: params?.StoreyName ?? 'Ground Floor',
      Elevation: params?.StoreyElevation ?? 0,
    });
    return { creator, localExpressId };
  }

  /**
   * Parse an AGS 4 ground investigation file into its groups, units, types, and dictionaries.
   */
  parseAgs4(input: Uint8Array | string, options?: Ags4ParseOptions): Ags4Document {
    return parseAgs4(input, options);
  }

  /**
   * Convert an AGS 4 ground investigation file (text, bytes, or parsed document)
   * into an IFC4X3 STEP file with boreholes, strata, property sets, and CRS.
   */
  fromAgs4(input: Uint8Array | string | Ags4Document, options?: Ags4ToIfcOptions): Ags4ToIfcResult {
    return ags4ToIfc(input, options);
  }

  /**
   * Trigger browser download for generated IFC content.
   * Requires a backend (viewer context).
   */
  download(result: CreateResult, filename?: string): void {
    if (!this.backend) {
      throw new Error('bim.create.download requires a backend (viewer context)');
    }
    this.backend.export.download(
      result.content,
      filename ?? 'created.ifc',
      'application/x-step;charset=utf-8;',
    );
  }
}
