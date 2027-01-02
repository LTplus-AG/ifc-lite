/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The capabilities `@ifc-lite/georef-check` takes, built from the other two
 * first-wave packages:
 *
 * - the CRS catalogue is `@ifc-lite/data`'s EPSG catalogue (area of use,
 *   native unit; the checker tests a box across the antimeridian itself), with names resolved by
 *   `@ifc-lite/geo` first (it knows aliases such as `LV95` and `RD New`,
 *   which the catalogue refuses as ambiguous) and by the catalogue second;
 * - the reprojector is synchronous, as the checker calls it, over
 *   `@ifc-lite/geo` transformers resolved beforehand for exactly the CRSs
 *   `crsRequirements(facts)` names. Coordinates go in as metres, easting first.
 *
 * Nothing here touches the network unless `allowNetwork` is set: then the
 * engine may fetch EPSG definitions from epsg.io and datum grids from cdn.proj.org.
 */

import { datumNote } from './datum-note.js';
import { createEpsgCrsCatalog, loadEpsgExtentsDatasetVersion } from '@ifc-lite/data';
import { createCrsEngine, epsgIoDefinitionLoader, projCdnGridLoader, resolveTransformOperation, type CrsEngine, type CrsTransformer } from '@ifc-lite/geo';
import type { CrsCatalog, CrsRequirement, GeorefFacts, Reprojector } from '@ifc-lite/georef-check';
import type { GeorefCrsResolution } from './types.js';

let offlineEngine: CrsEngine | null = null;
let onlineEngine: CrsEngine | null = null;

/**
 * One engine per mode for the process: an engine keeps the definitions and
 * grids it loaded, and its loaders are fixed when it is made, so the offline
 * one can never reach the network.
 */
export function crsEngine(allowNetwork: boolean): CrsEngine {
  if (!allowNetwork) return offlineEngine ??= createCrsEngine();
  return onlineEngine ??= createCrsEngine({ loaders: { epsgDefinition: epsgIoDefinitionLoader(), gridFile: projCdnGridLoader() } });
}

export interface LoadedCatalog {
  catalog: CrsCatalog;
  datasetVersion: string;
}

/** `@ifc-lite/data`'s bundled EPSG catalogue (lazily loaded, no network). */
export async function loadEpsgCatalog(): Promise<LoadedCatalog> {
  const [catalog, datasetVersion] = await Promise.all([createEpsgCrsCatalog(), loadEpsgExtentsDatasetVersion()]);
  return { catalog, datasetVersion };
}

/** Every CRS Name the facts carry. */
export function crsNames(facts: GeorefFacts): string[] {
  const names = [facts.entities?.crs?.name, facts.ePSet?.crs?.name, ...(facts.additionalMapConversions ?? []).map((s) => s.crs?.name)];
  return [...new Set(names.map((n) => n?.trim()).filter((n): n is string => !!n))];
}

/** Name → EPSG code as `@ifc-lite/geo` resolves it, for every name it knows. */
export async function geoNameIndex(engine: CrsEngine, names: readonly string[]): Promise<Map<string, number>> {
  const index = new Map<string, number>();
  for (const name of names) {
    const transformer = await engine.resolveCrs({ name });
    if (transformer?.epsg != null) index.set(name, transformer.epsg);
  }
  return index;
}

/** The catalogue the checker sees: entries from `@ifc-lite/data`; names through `@ifc-lite/geo`, then the catalogue. */
export function composeCatalog(catalog: CrsCatalog | null, geoNames: ReadonlyMap<string, number>): CrsCatalog {
  return {
    isRegister: catalog !== null,
    lookup: (code) => catalog?.lookup(code),
    resolveName: (name) => geoNames.get(name.trim()) ?? catalog?.resolveName?.(name),
  };
}

export interface ResolvedReprojection {
  reprojector: Reprojector;
  transformers: Map<number, CrsTransformer>;
  resolutions: GeorefCrsResolution[];
  placementExactCodes: Set<number>;
  unsupportedAxisCodes: Set<number>;
  probeUnavailableCodes: Set<number>;
}

/** Resolve each required CRS once, then answer the checker synchronously. */
export async function resolveRequirements(engine: CrsEngine, requirements: readonly CrsRequirement[], allowNetwork: boolean): Promise<ResolvedReprojection> {
  const transformers = new Map<number, CrsTransformer>();
  const resolutions: GeorefCrsResolution[] = [];
  const placementExactCodes = new Set<number>();
  const unsupportedAxisCodes = new Set<number>();
  const probeUnavailableCodes = new Set<number>();
  for (const requirement of requirements) {
    // A readable WKT defines the CRS (geo's precedence); else the EPSG code.
    const transformer = await engine.resolveCrs({ epsg: requirement.epsg, ...(requirement.wkt ? { wkt: requirement.wkt } : {}) });
    if (!transformer || transformer.kind !== 'projected') {
      resolutions.push({
        epsg: requirement.epsg,
        resolved: false,
        note: datumNote(requirement.epsg) ?? (allowNetwork
          ? `EPSG:${requirement.epsg} could not be resolved to a projected CRS, even with network access.`
          : `EPSG:${requirement.epsg} is not in the bundled EPSG index; allow network access to fetch its definition from epsg.io.`),
      });
      continue;
    }
    transformers.set(requirement.epsg, transformer);
    const effectiveEpsg = transformer.epsg ?? requirement.epsg;
    const offline = crsEngine(false);
    // Validate declared WKT axes offline regardless of datum-shift status
    // (including explicit `as-defined` TOWGS84 and BOUNDCRS definitions).
    let wktOp: Awaited<ReturnType<typeof resolveTransformOperation>> | undefined;
    if (requirement.wkt) {
      try {
        wktOp = await resolveTransformOperation({
          source: { crs: { epsg: requirement.epsg, wkt: requirement.wkt } },
          target: { crs: { epsg: 4326 } },
          requestedToleranceMetres: 1,
          accuracyPolicy: 'allow-unestablished',
          verticalPolicy: 'context-preview-unconverted',
        }, offline);
      } catch (error) {
        // Fail closed on WKT axis verification so a catalogue/probe error cannot
        // bypass unsupported-axis checks while still returning a degraded report.
        console.warn(`[georef check] Offline WKT probe failed for EPSG:${requirement.epsg}: ${error instanceof Error ? error.message : String(error)}`);
        probeUnavailableCodes.add(requirement.epsg);
      }
    }
    if (wktOp?.kind === 'refused' && wktOp.reason === 'unsupported-axis') {
      unsupportedAxisCodes.add(requirement.epsg);
    }
    if (transformer.datumShift === 'helmert-approximation') {
      // Require BOTH the offline EPSG-only check (catches missing downloadable/required
      // grids, stripped +nadgrids, unmapped compounds, and network retry races) AND,
      // when WKT is present, the offline actual-WKT check (catches unsupported WKT axes/units).
      try {
        const epsgOp = await resolveTransformOperation({
          source: { crs: { epsg: effectiveEpsg } },
          target: { crs: { epsg: 4326 } },
          requestedToleranceMetres: 1,
          accuracyPolicy: 'allow-unestablished',
          verticalPolicy: 'context-preview-unconverted',
        }, offline);
        if (epsgOp.kind === 'supported' && (!requirement.wkt || wktOp?.kind === 'supported')) {
          placementExactCodes.add(requirement.epsg);
        }
      } catch (error) {
        // Fail closed on placement-exactness so a catalogue/probe error withholds
        // automatic site derivation instead of rejecting check().
        console.warn(`[georef check] Offline placement probe failed for EPSG:${effectiveEpsg}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const note = datumNote(effectiveEpsg, transformer.datumShift);
    resolutions.push({
      epsg: requirement.epsg,
      resolved: true,
      datumShift: transformer.datumShift,
      ...(note ? { note } : {}),
    });
  }
  const reprojector: Reprojector = {
    toWgs84(code, [easting, northing]) {
      const out = transformers.get(code)?.toWgs84([easting, northing]);
      return out ? [out[0], out[1]] : undefined;
    },
  };
  return { reprojector, transformers, resolutions, placementExactCodes, unsupportedAxisCodes, probeUnavailableCodes };
}
