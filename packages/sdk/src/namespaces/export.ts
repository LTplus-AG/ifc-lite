/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * bim.export — Multi-format data export
 *
 * Wraps @ifc-lite/export for GLTF, CSV, STEP, and Parquet export.
 * The export namespace works with EntityRef to determine which
 * entities to include, and delegates to the appropriate exporter.
 */

import { validateStepTargetSchema, type StepTargetIdentifier } from '@ifc-lite/data';
import {
  escapeCsvCell,
  packRadianceBundle,
  type ExportWarningDetail,
  type RadianceExportOptions,
  type RadianceExportResult,
  type UsdzExportOptions,
} from '@ifc-lite/export';
import { findPropertyInSets, findQuantityInSets } from '@ifc-lite/query';
import type { BimBackend, EntityRef, EntityData, EntityAttributeData, PropertySetData, QuantitySetData } from '../types.js';
import { buildTargetUnitsCsv, validateQuantityColumnsOptions } from './export-csv-plan.js';

export interface ExportCsvOptions {
  columns: string[];
  filename?: string;
  separator?: string;
  /**
   * Optional target units for length, area and volume quantity columns.
   * When omitted, `csv()` emits raw values unchanged for existing scripts.
   * When provided, quantity cells (and door/window `OverallWidth`/`OverallHeight`
   * fallbacks) are converted on the host, readable zeros stay `0`, and values
   * with unreadable or uncertain units are left blank and reported via `onWarnings`.
   */
  targetUnits?: {
    length: { symbol: string; siScale: number };
    area: { symbol: string; siScale: number };
    volume: { symbol: string; siScale: number };
  };
  /**
   * Optional host-side quantity column planner (requires `targetUnits`).
   * Scans all exported entities once and appends structured quantity columns
   * (disambiguating colliding unit symbols by scale, keeping readable `0`, and
   * optionally including Door/Window `OverallWidth`/`OverallHeight` fallbacks).
   */
  quantityColumns?: {
    nameIncludes?: string[];
    maxColumns?: number;
    includeOpeningDimensions?: boolean;
  };
  /**
   * Called once with any warnings produced during CSV export (for example,
   * quantity cells left blank because their unit was unreadable or mixed, or
   * quantity columns cut off by `quantityColumns.maxColumns`).
   */
  onWarnings?: (warnings: readonly string[]) => void;
}

export interface ExportStepOptions {
  schema?: StepTargetIdentifier;
  filename?: string;
  includeMutations?: boolean;
  visibleOnly?: boolean;
  /**
   * Called once with what the export left out, changed or could not write, if
   * there is anything. Receives the English warning lines and one structured
   * `ExportWarningDetail` per line (with `routine: true` on harmless clean-up);
   * one-argument callbacks keep working. Thrown errors propagate. Without it,
   * the headless SDK and the viewer print each line with `console.warn`; the
   * viewer also shows a notice. Not available in sandbox scripts or over the
   * remote backend (callbacks cannot cross those boundaries).
   */
  onWarnings?: (warnings: readonly string[], details: readonly ExportWarningDetail[]) => void;
}

export interface ExportHbjsonOptions {
  /** Honeybee model identifier / display name (defaults to the model name). */
  name?: string;
  /** When set, also trigger a download with this filename. */
  filename?: string;
}

export interface ExportDfjsonOptions {
  /** Dragonfly model identifier / display name (defaults to the model name). */
  name?: string;
  /** When set, also trigger a download with this filename. */
  filename?: string;
}

export interface ExportUsdzOptions extends UsdzExportOptions {
  /** When set, also trigger a download of the USDZ archive with this filename. */
  filename?: string;
}

export interface ExportRadianceOptions extends RadianceExportOptions {
  /** When set, also trigger a browser download of the packed Radiance ZIP with this filename. */
  filename?: string;
}

/** bim.export — Data export in multiple formats */
export class ExportNamespace {
  constructor(private backend: BimBackend) {}

  /**
   * Export entities to CSV format.
   * Columns can be entity attributes (name, type, globalId) or
   * property paths (Pset_WallCommon.FireRating).
   */
  csv(refs: EntityRef[], options: ExportCsvOptions): string {
    const targetUnits = options.targetUnits;
    const qtyPlanOpts = options.quantityColumns;
    if (qtyPlanOpts) validateQuantityColumnsOptions(qtyPlanOpts, targetUnits);

    const hasDotColumns = options.columns.some(c => c.indexOf('.') > 0);
    const sep = options.separator ?? ',';

    if (targetUnits) {
      const { rows, omittedUnreadable, omittedMixed, truncatedHeaders } = buildTargetUnitsCsv(
        this.backend,
        refs,
        options.columns,
        targetUnits,
        qtyPlanOpts,
        (data, col, getAttrs) => this.openingDimension(data, col, getAttrs),
      );
      const csvString = rows.map(r => r.map(cell => this.escapeCsv(cell, sep)).join(sep)).join('\n');
      const warnings: string[] = [];
      if (omittedUnreadable > 0) {
        warnings.push(`CSV export omitted ${omittedUnreadable} quantity value${omittedUnreadable === 1 ? '' : 's'} with an unreadable unit.`);
      }
      if (omittedMixed > 0) {
        warnings.push(`CSV export omitted ${omittedMixed} quantity value${omittedMixed === 1 ? '' : 's'} in mixed units (add a unit suffix to the column header to keep them separate).`);
      }
      if (truncatedHeaders.length > 0) {
        const n = truncatedHeaders.length;
        warnings.push(`CSV export truncated ${n} quantity column${n === 1 ? '' : 's'} due to maxColumns (${qtyPlanOpts?.maxColumns}): ${truncatedHeaders.join(', ')}.`);
      }
      if (warnings.length > 0 && options.onWarnings) options.onWarnings(warnings);
      if (options.filename) this.backend.export.download(csvString, options.filename, 'text/csv;charset=utf-8;');
      return csvString;
    }

    const rows: string[][] = [options.columns];
    for (const ref of refs) {
      const data = this.backend.query.entityData(ref);
      if (!data) continue;
      const psets = hasDotColumns ? this.backend.query.properties(ref) : null;
      const qsets = hasDotColumns ? this.backend.query.quantities(ref) : null;
      let attrs: EntityAttributeData[] | null = null;
      const row: string[] = [];
      for (const col of options.columns) {
        if (col === 'Name' || col === 'name') { row.push(data.name); continue; }
        if (col === 'Type' || col === 'type') { row.push(data.type); continue; }
        if (col === 'GlobalId' || col === 'globalId') { row.push(data.globalId); continue; }
        if (col === 'Description' || col === 'description') { row.push(data.description); continue; }
        if (col === 'ObjectType' || col === 'objectType') { row.push(data.objectType); continue; }
        const dotIdx = col.indexOf('.');
        if (dotIdx > 0) {
          const setName = col.slice(0, dotIdx);
          const valueName = col.slice(dotIdx + 1);
          const prop = psets ? findPropertyInSets(psets, setName, valueName) : null;
          if (prop?.value != null) { row.push(String(prop.value)); continue; }
          const qty = qsets ? findQuantityInSets(qsets, setName, valueName) : null;
          if (qty?.value != null) { row.push(String(qty.value)); continue; }
          row.push(String(this.openingDimension(data, col, () => attrs ??= this.backend.query.attributes(ref)) ?? ''));
        } else {
          row.push('');
        }
      }
      rows.push(row);
    }
    const csvString = rows.map(r => r.map(cell => this.escapeCsv(cell, sep)).join(sep)).join('\n');
    if (options.filename) this.backend.export.download(csvString, options.filename, 'text/csv;charset=utf-8;');
    return csvString;
  }

  /**
   * Export entities as a JSON array of objects.
   * Each object has the specified columns as keys.
   */
  json(refs: EntityRef[], columns: string[]): Record<string, unknown>[] {
    const result: Record<string, unknown>[] = [];
    const hasDotColumns = columns.some(c => c.indexOf('.') > 0);

    for (const ref of refs) {
      const data = this.backend.query.entityData(ref);
      if (!data) continue;

      // Fetch properties/quantities once per entity (not per column)
      let psets: PropertySetData[] | null = null;
      let qsets: QuantitySetData[] | null = null;
      let attrs: EntityAttributeData[] | null = null;
      if (hasDotColumns) {
        psets = this.backend.query.properties(ref);
        qsets = this.backend.query.quantities(ref);
      }

      const row: Record<string, unknown> = {};
      for (const col of columns) {
        // IFC PascalCase attribute names (per IFC EXPRESS schema) — also accept legacy camelCase
        if (col === 'Name' || col === 'name') { row[col] = data.name; continue; }
        if (col === 'Type' || col === 'type') { row[col] = data.type; continue; }
        if (col === 'GlobalId' || col === 'globalId') { row[col] = data.globalId; continue; }
        if (col === 'Description' || col === 'description') { row[col] = data.description; continue; }
        if (col === 'ObjectType' || col === 'objectType') { row[col] = data.objectType; continue; }

        const dotIdx = col.indexOf('.');
        if (dotIdx > 0) {
          const setName = col.slice(0, dotIdx);
          const valueName = col.slice(dotIdx + 1);
          let resolved = false;

          // Try property sets first
          if (psets) {
            const prop = findPropertyInSets(psets, setName, valueName);
            if (prop?.value != null) { row[col] = prop.value; resolved = true; }
          }

          // Fall back to quantity sets
          if (!resolved && qsets) {
            const qty = findQuantityInSets(qsets, setName, valueName);
            if (qty?.value != null) { row[col] = qty.value; resolved = true; }
          }

          if (!resolved) row[col] = this.openingDimension(data, col, () => attrs ??= this.backend.query.attributes(ref));
        }
      }
      result.push(row);
    }

    return result;
  }

  /**
   * Export entities to IFC STEP format.
   * Accepts IFC2X3, IFC4, IFC4X3 and their supported revisions, plus IFC5.
   *
   * `refs` carries the same null-vs-empty distinction the wasm exporters got
   * in #4364/#4386/#4659: OMIT it (or pass `undefined`/`null`) for "no
   * isolation filter", i.e. the whole model, and pass an array for an ACTIVE
   * filter. An active filter that matched nothing is REFUSED here rather than
   * widened back into a whole-model export — the collapse that let a
   * zero-match filter silently hand the caller the entire model (#4738).
   *
   * This is the one home for that rule: every surface (CLI, MCP, the browser
   * playground, sandboxed scripts, the viewer) reaches a STEP export through
   * this method, so no caller has to carry a zero-match guard for the export
   * to fail closed (several keep one anyway, for a better message).
   *
   * The absence travels with the call rather than stopping here: a backend
   * receives `undefined` for "no filter" and never an empty array, which is
   * what `ExportBackendMethods.ifc`'s signature says and what lets a backend
   * that cannot guess a model (`export-adapter.ts` in the viewer) answer the
   * whole model instead of refusing.
   */
  ifc(refs?: EntityRef[] | null, options: ExportStepOptions = {}): string | Uint8Array {
    if (refs?.length === 0) {
      throw new Error(
        'export.ifc: the entity list is empty, so an isolation filter matched nothing. '
        + 'Refusing to export the whole model instead. Omit the argument to export the whole model.',
      );
    }
    const target = validateStepTargetSchema(options.schema);
    const forwarded = target && options.schema !== target.normalized
      ? { ...options, schema: target.normalized }
      : options;
    const content = this.backend.export.ifc(refs ?? undefined, forwarded);
    if (options.filename) {
      this.backend.export.download(content, options.filename, 'application/x-step;charset=utf-8;');
    }
    return content;
  }

  /**
   * Export the model as a Honeybee HBJSON energy/daylight model — `IfcSpace` volumes become
   * watertight rooms, windows/doors become apertures/doors, railings become shades, material
   * layer sets become opaque constructions, and shared interior walls are paired as `Surface`
   * adjacencies. Loads directly in Honeybee / Ladybug Tools / Pollination.
   *
   * Requires a geometry-capable backend (the CLI and browser carry the wasm engine); the
   * data-only SDK never meshes, so this throws on a backend that does not provide it.
   */
  async hbjson(options: ExportHbjsonOptions = {}): Promise<string> {
    if (!this.backend.export.hbjson) {
      throw new Error('HBJSON export requires a geometry-capable backend; the active backend does not provide it.');
    }
    const content = await this.backend.export.hbjson(options.name);
    if (options.filename) {
      this.backend.export.download(content, options.filename, 'application/json');
    }
    return content;
  }

  /**
   * Export the model as a Dragonfly DFJSON energy model — each `IfcSpace` becomes an
   * extruded `Room2D` (floor polygon + floor-to-ceiling height) grouped into stories. This
   * is the simpler Ladybug Tools target for mostly-vertical-wall models. Loads via
   * `dragonfly.model.Model.from_dfjson`.
   *
   * Requires a geometry-capable backend (the CLI and browser carry the wasm engine); the
   * data-only SDK never meshes, so this throws on a backend that does not provide it.
   */
  async dfjson(options: ExportDfjsonOptions = {}): Promise<string> {
    if (!this.backend.export.dfjson) {
      throw new Error('DFJSON export requires a geometry-capable backend; the active backend does not provide it.');
    }
    const content = await this.backend.export.dfjson(options.name);
    if (options.filename) {
      this.backend.export.download(content, options.filename, 'application/json');
    }
    return content;
  }

  /**
   * Export the model as an uncompressed, 64-byte-aligned USDZ archive ready
   * for phone viewing (Y-up, centimetres/metres, embedded textures).
   * Requires a geometry-capable backend.
   */
  async usdz(options: ExportUsdzOptions = {}): Promise<Uint8Array> {
    if (!this.backend.export.usdz) {
      throw new Error('USDZ export requires a geometry-capable backend; the active backend does not provide it.');
    }
    const { filename, ...exportOptions } = options;
    const content = await this.backend.export.usdz(exportOptions);
    if (filename) {
      this.backend.export.download(content, filename, 'model/vnd.usdz+zip');
    }
    return content;
  }

  /**
   * Export the model as Radiance daylight simulation files (`materials.rad`,
   * `geometry.rad`, `glazing.rad`, `sky.rad`, `grids/*.pts`, `scene.rif`).
   * Requires a geometry-capable backend.
   */
  async radiance(options: ExportRadianceOptions = {}): Promise<RadianceExportResult> {
    if (!this.backend.export.radiance) {
      throw new Error('Radiance export requires a geometry-capable backend; the active backend does not provide it.');
    }
    const { filename, ...exportOptions } = options;
    const result = await this.backend.export.radiance(exportOptions);
    if (filename) {
      this.backend.export.download(packRadianceBundle(result), filename, 'application/zip');
    }
    return result;
  }

  /**
   * Trigger a browser file download with raw content.
   */
  download(content: string, filename: string, mimeType?: string): void {
    this.backend.export.download(content, filename, mimeType ?? 'text/plain');
  }

  /** Match CLI resolveColumnValue: supplied quantities win over native opening dimensions. */
  private openingDimension(data: EntityData, column: string, attributes: () => EntityAttributeData[]): unknown {
    const opening = /^Qto_(Door|Window)BaseQuantities\.(Width|Height)$/.exec(column);
    if (!opening || ![`Ifc${opening[1]}`, `Ifc${opening[1]}StandardCase`].includes(data.type)) return null;
    return attributes().find(attr => attr.name === `Overall${opening[2]}`)?.value ?? null;
  }

  /**
   * RFC 4180 quoting + the CWE-1236 formula-injection guard, delegated to
   * `@ifc-lite/export`'s single escaper.
   *
   * This method used to carry the repo's reference copy of the guard (#1944).
   * It was the best of nine, but still its own: its invisible class was
   * `\p{Zs}`, which leaves U+2028 LINE SEPARATOR and U+2029 PARAGRAPH
   * SEPARATOR usable as hiding places for a trigger. The shared escaper uses
   * `\p{Z}`, covering `Zl`/`Zp` too.
   */
  private escapeCsv(value: string, sep: string): string {
    return escapeCsvCell(value, { delimiter: sep });
  }
}
