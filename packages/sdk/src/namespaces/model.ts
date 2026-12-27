/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { AABB, BimBackend, EntityRef, ModelInfo, ProjectUnitsData } from '../types.js';

/** bim.model — Model loading and management */
export class ModelNamespace {
  constructor(private backend: BimBackend) {}

  /** List all loaded models */
  list(): ModelInfo[] {
    return this.backend.model.list();
  }

  /** Get the currently active model ID */
  activeId(): string | null {
    return this.backend.model.activeId();
  }

  /** Get the active model info, or null */
  active(): ModelInfo | null {
    const id = this.activeId();
    if (!id) return null;
    return this.list().find(m => m.id === id) ?? null;
  }

  /** Get model info by ID */
  get(modelId: string): ModelInfo | null {
    return this.list().find(m => m.id === modelId) ?? null;
  }

  /** Project length, area and volume units for a model (defaults to the active model). */
  units(modelId?: string): ProjectUnitsData | null {
    return this.backend.model.units?.(modelId) ?? null;
  }

  /** Bounds of one element in the viewer workspace, in IFC Z-up metres. */
  async bounds(ref: EntityRef): Promise<AABB | null> {
    return await this.backend.model.bounds?.(ref) ?? null;
  }

  /**
   * Load IFC content into the 3D viewer.
   * Triggers the full parsing + geometry pipeline.
   */
  loadIfc(content: string, filename?: string): void {
    this.backend.model.loadIfc(content, filename ?? 'created.ifc');
  }
}
