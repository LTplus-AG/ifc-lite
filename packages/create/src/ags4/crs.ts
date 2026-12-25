/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coordinate reference system (CRS) resolution and local-origin rebasing
 * for AGS 4 -> IFC4X3 (`IfcProjectedCRS` + `IfcMapConversion`).
 *
 * Invariant:
 * - No placeholder CRS is ever invented. If neither `options.crs` nor a national
 *   projected grid reference (`LOCA_GREF`, excluding the official `LOCAL` code)
 *   is declared, `resolveAgs4Crs` returns `null`, no `IfcMapConversion` is
 *   emitted, and borehole local coordinates remain untouched (unshifted).
 *   Local site grids (`LOCA_LREF`) are recorded in `AGS4_Location` without
 *   emitting `IfcProjectedCRS`.
 * - National coordinates read their vertical datum from `LOCA_NATD`; local
 *   coordinates read it from `LOCA_DATM`. A legacy `LOCA_DATM` on national
 *   coordinates is preserved as a property with a warning, never promoted to
 *   `IfcProjectedCRS.VerticalDatum` or `IfcProjectedCRS.Name`.
 * - When a CRS IS emitted, rebasing Eastings/Northings into `IfcMapConversion`
 *   keeps local model coordinates near `(0, 0)` while preserving exact world
 *   coordinates (`MapConversion + localPlacement`).
 */

import type {
  Ags4Borehole,
  Ags4CrsInput,
  Ags4CrsResolution,
  Ags4Warning,
} from './types.js';

interface KnownCrsPreset {
  Name: string;
  Description: string;
  GeodeticDatum: string;
  MapProjection: string;
}

const KNOWN_CRS_PRESETS: ReadonlyMap<string, KnownCrsPreset> = new Map([
  ['OSGB36', {
    Name: 'EPSG:27700',
    Description: 'OSGB36 / British National Grid',
    GeodeticDatum: 'OSGB36',
    MapProjection: 'Transverse Mercator',
  }],
  ['OSGB', {
    Name: 'EPSG:27700',
    Description: 'OSGB36 / British National Grid',
    GeodeticDatum: 'OSGB36',
    MapProjection: 'Transverse Mercator',
  }],
  ['BNG', {
    Name: 'EPSG:27700',
    Description: 'OSGB36 / British National Grid',
    GeodeticDatum: 'OSGB36',
    MapProjection: 'Transverse Mercator',
  }],
  ['BRITISH NATIONAL GRID', {
    Name: 'EPSG:27700',
    Description: 'OSGB36 / British National Grid',
    GeodeticDatum: 'OSGB36',
    MapProjection: 'Transverse Mercator',
  }],
  ['OSGB 1936 / BRITISH NATIONAL GRID', {
    Name: 'EPSG:27700',
    Description: 'OSGB36 / British National Grid',
    GeodeticDatum: 'OSGB36',
    MapProjection: 'Transverse Mercator',
  }],
  ['ITM', {
    Name: 'EPSG:2157',
    Description: 'IRENET95 / Irish Transverse Mercator',
    GeodeticDatum: 'IRENET95',
    MapProjection: 'Transverse Mercator',
  }],
  ['LV95', {
    Name: 'EPSG:2056',
    Description: 'CH1903+ / LV95',
    GeodeticDatum: 'CH1903+',
    MapProjection: 'Oblique Mercator',
  }],
  ['CH1903+ / LV95', {
    Name: 'EPSG:2056',
    Description: 'CH1903+ / LV95',
    GeodeticDatum: 'CH1903+',
    MapProjection: 'Oblique Mercator',
  }],
]);

function normalizeDeclaredCrs(rawGridRef: string, verticalDatum?: string): Omit<Ags4CrsResolution, 'Eastings' | 'Northings' | 'OrthogonalHeight'> {
  const trimmed = rawGridRef.trim();
  const upper = trimmed.toUpperCase().replace(/\s+/g, ' ');
  const preset = KNOWN_CRS_PRESETS.get(upper);
  if (preset) {
    return {
      Name: preset.Name,
      Description: preset.Description,
      GeodeticDatum: preset.GeodeticDatum,
      VerticalDatum: verticalDatum,
      MapProjection: preset.MapProjection,
    };
  }
  const epsgMatch = /^EPSG\s*:\s*(\d+)$/i.exec(trimmed);
  if (epsgMatch) {
    return {
      Name: `EPSG:${epsgMatch[1]}`,
      VerticalDatum: verticalDatum,
    };
  }
  return {
    Name: trimmed,
    VerticalDatum: verticalDatum,
  };
}

/** Extract grid reference and vertical datum headings from one `LOCA` row per AGS 4 dictionaries. */
export function extractLocaCrsAndDatum(
  row: Readonly<Record<string, string>>,
  hasNational: boolean,
  locaId: string,
  line: number,
  warnings: Ags4Warning[],
): { gridRef?: string; verticalDatum?: string } {
  const clean = (value: string | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  if (hasNational) {
    const gridRef = clean(row['LOCA_GREF']);
    const verticalDatum = clean(row['LOCA_NATD']);
    const legacyDatm = clean(row['LOCA_DATM']);
    if (!verticalDatum && legacyDatm) {
      warnings.push({
        code: 'AGS4_LEGACY_LOCAL_DATUM',
        group: 'LOCA',
        line,
        message:
          `LOCA "${locaId}" at line ${line} sets LOCA_DATM ("${legacyDatm}") on national coordinates without LOCA_NATD; `
          + 'kept as a property in AGS4_Location and not used as IfcProjectedCRS.VerticalDatum.',
      });
    }
    return { gridRef, verticalDatum };
  }
  return {
    gridRef: clean(row['LOCA_LREF']),
    verticalDatum: clean(row['LOCA_DATM']),
  };
}

/**
 * Resolve `IfcProjectedCRS` + `IfcMapConversion` parameters from explicit
 * options or AGS 4 `LOCA` grid reference metadata.
 */
export function resolveAgs4Crs(
  boreholes: readonly Ags4Borehole[],
  declaredCrs: { rawGridReference?: string; verticalDatum?: string } | undefined,
  explicitCrs: Ags4CrsInput | undefined,
  rebaseCoordinates: boolean,
  warnings: Ags4Warning[],
): Ags4CrsResolution | null {
  const rawGridRef = declaredCrs?.rawGridReference?.trim();
  const isLocalGridOnly =
    rawGridRef !== undefined && (
      rawGridRef.toUpperCase() === 'LOCAL' ||
      boreholes[0]?.coordinateSource === 'Local'
    );

  const baseCrs = explicitCrs
    ? {
        Name: explicitCrs.Name.trim(),
        Description: explicitCrs.Description,
        GeodeticDatum: explicitCrs.GeodeticDatum,
        VerticalDatum: explicitCrs.VerticalDatum ?? declaredCrs?.verticalDatum,
        MapProjection: explicitCrs.MapProjection,
        MapZone: explicitCrs.MapZone,
      }
    : rawGridRef && !isLocalGridOnly
      ? normalizeDeclaredCrs(rawGridRef, declaredCrs?.verticalDatum)
      : null;

  if (!baseCrs || baseCrs.Name === '') {
    warnings.push({
      code: 'AGS4_NO_CRS',
      message: isLocalGridOnly
        ? `LOCA declares local grid reference "${rawGridRef}" rather than a projected CRS; `
          + 'IfcProjectedCRS and IfcMapConversion are omitted and coordinates are written directly as authored (pass --crs / options.crs to georeference).'
        : 'No projected coordinate reference system was declared in LOCA (LOCA_GREF) or options.crs; '
          + 'IfcProjectedCRS and IfcMapConversion are omitted and coordinates are written directly as authored.',
    });
    return null;
  }

  let eastings = 0;
  let northings = 0;
  if (rebaseCoordinates && boreholes.length > 0) {
    eastings = boreholes[0].easting;
    northings = boreholes[0].northing;
    for (let i = 1; i < boreholes.length; i += 1) {
      if (boreholes[i].easting < eastings) eastings = boreholes[i].easting;
      if (boreholes[i].northing < northings) northings = boreholes[i].northing;
    }
  }

  return {
    ...baseCrs,
    Eastings: eastings,
    Northings: northings,
    OrthogonalHeight: 0,
  };
}
