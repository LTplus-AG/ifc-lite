/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createLogger } from '@ifc-lite/data';
import type { GridAxisCollection, SymbolicRepresentationCollection } from '@ifc-lite/wasm';
import { IfcLiteBridgeEngine } from './ifc-lite-bridge-engine.js';
import type { RtcFrame } from './rtc-frame.js';

const log = createLogger('Geometry');

/**
 * Overlay queries share the bridge's live API and trap recovery. Only an
 * omitted frame selects automatic placement. Collection handles still
 * belong to the caller, while line queries return copied vertices.
 */
export abstract class IfcLiteBridgeOverlays extends IfcLiteBridgeEngine {
  /**
   * Parse IFC content and return symbolic representations (Plan, Annotation, FootPrint)
   * These are pre-authored 2D curves for architectural drawings
   */
  parseSymbolicRepresentations(content: string, frame?: RtcFrame): SymbolicRepresentationCollection {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      const api = this.ifcApi;
      const collection = frame === undefined
        ? api.parseSymbolicRepresentations(content)
        : api.parseSymbolicRepresentationsInFrame(content, { ...frame });
      log.debug(`Parsed ${collection.totalCount} symbolic items (${collection.polylineCount} polylines, ${collection.circleCount} circles)`, { operation: 'parseSymbolicRepresentations' });
      return collection;
    } catch (error) {
      log.error('Failed to parse symbolic representations', error, {
        operation: 'parseSymbolicRepresentations',
        data: { contentLength: content.length },
      });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /**
   * Parse IfcAlignment directrix curves into a flat Float32Array of 3D
   * line-list vertices `[x0,y0,z0, x1,y1,z1, …]` in renderer Y-up world space
   * (RTC-subtracted, metres). Feed straight to `renderer.setLineOverlay('alignment', …)`.
   * Empty when the file has no alignments.
   */
  parseAlignmentLines(content: string, frame?: RtcFrame): Float32Array {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      const api = this.ifcApi;
      const vertices = frame === undefined
        ? api.parseAlignmentLines(content)
        : api.parseAlignmentLinesInFrame(content, { ...frame });
      log.debug(`Parsed ${vertices.length / 3} alignment line vertices`, { operation: 'parseAlignmentLines' });
      return vertices;
    } catch (error) {
      log.error('Failed to parse alignment lines', error, {
        operation: 'parseAlignmentLines',
        data: { contentLength: content.length },
      });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /**
   * Parse `IfcGrid` / `IfcGridAxis` into a flat Float32Array of 3D line-list
   * vertices `[x0,y0,z0, x1,y1,z1, …]` (one segment per axis) in renderer Y-up
   * world space (RTC-subtracted, metres) — the same frame the streamed meshes
   * render in, so grids overlay the model by construction (issue #945). Feed to
   * `setLineOverlay('grid', …)`, NOT `'annotation'` (it expands bounds, #967).
   * Empty when the file has no grids.
   */
  parseGridLines(content: string, frame?: RtcFrame): Float32Array {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      const api = this.ifcApi;
      const vertices = frame === undefined
        ? api.parseGridLines(content)
        : api.parseGridLinesInFrame(content, { ...frame });
      log.debug(`Parsed ${vertices.length / 3} grid line vertices`, { operation: 'parseGridLines' });
      return vertices;
    } catch (error) {
      log.error('Failed to parse grid lines', error, {
        operation: 'parseGridLines',
        data: { contentLength: content.length },
      });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }

  /**
   * Parse `IfcGrid` / `IfcGridAxis` into structured per-axis data
   * (`{ gridId, axisId, tag, points, start, end }`) in renderer Y-up world space
   * (RTC-subtracted, metres). Use this when you also need the axis tags to
   * render grid bubbles / labels. See issue #945.
   */
  parseGridAxes(content: string, frame?: RtcFrame): GridAxisCollection {
    if (!this.ifcApi) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    try {
      const api = this.ifcApi;
      const collection = frame === undefined
        ? api.parseGridAxes(content)
        : api.parseGridAxesInFrame(content, { ...frame });
      log.debug(`Parsed ${collection.length} grid axes`, { operation: 'parseGridAxes' });
      return collection;
    } catch (error) {
      log.error('Failed to parse grid axes', error, {
        operation: 'parseGridAxes',
        data: { contentLength: content.length },
      });
      if (this.isWasmRuntimeError(error)) {
        this.recordWasmRuntimeTrap();
      }
      throw error;
    }
  }
}
