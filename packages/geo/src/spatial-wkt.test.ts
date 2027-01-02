/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractWktBoundingBox, extractWktHorizontalCrs, extractWktSpatialMetadata } from './spatial-wkt.js';

describe('WKT spatial metadata (#5048)', () => {
  it('retains native projected axes and foot units from WKT2', () => {
    const wkt = 'COMPOUNDCRS["county",PROJCRS["grid",BASEGEOGCRS["base",ID["EPSG",4326]],AXIS["Northing",north,ORDER[1]],AXIS["Easting",east,ORDER[2]],LENGTHUNIT["US survey foot",0.3048006096012192],ID["EPSG",2236]],VERTCRS["height",AXIS["Gravity-related height",up],LENGTHUNIT["foot",0.3048],ID["EPSG",6360]]]';
    assert.deepEqual(extractWktSpatialMetadata(wkt), {
      horizontalId: 'EPSG:2236', verticalId: 'EPSG:6360',
      axes: ['north', 'east', 'up'],
      horizontalUnitToMetres: 0.3048006096012192,
      verticalUnitToMetres: 0.3048,
    });
  });

  it('reads WKT2 unit ownership from individual projected and vertical axes (#5048)', () => {
    const wkt = 'COMPOUNDCRS["county",PROJCRS["grid",AXIS["Northing",north,ORDER[1],LENGTHUNIT["US survey foot",0.3048006096012192]],AXIS["Easting",east,ORDER[2],LENGTHUNIT["US survey foot",0.3048006096012192]],ID["EPSG",2236]],VERTCRS["height",AXIS["H",up,ORDER[1],LENGTHUNIT["US survey foot",0.3048006096012192]],ID["EPSG",6360]]]';
    assert.deepEqual(extractWktSpatialMetadata(wkt), {
      horizontalId: 'EPSG:2236', verticalId: 'EPSG:6360',
      axes: ['north', 'east', 'up'],
      horizontalUnitToMetres: 0.3048006096012192,
      verticalUnitToMetres: 0.3048006096012192,
    });
  });

  it('refuses conflicting AXIS-owned units instead of defaulting to metres (#5048)', () => {
    const wkt = 'COMPOUNDCRS["county",PROJCRS["grid",AXIS["Northing",north,LENGTHUNIT["foot",0.3048]],AXIS["Easting",east,LENGTHUNIT["US survey foot",0.3048006096012192]],ID["EPSG",2236]],VERTCRS["height",AXIS["H",up,LENGTHUNIT["foot",0.3048]],ID["EPSG",6360]]]';
    assert.deepEqual(extractWktSpatialMetadata(wkt), {
      horizontalId: 'EPSG:2236', verticalId: 'EPSG:6360', axes: ['north', 'east', 'up'],
      verticalUnitToMetres: 0.3048,
    });
  });

  it('does not fabricate axes or units when WKT leaves them absent', () => {
    assert.deepEqual(extractWktSpatialMetadata('PROJCS["grid",AUTHORITY["EPSG","2056"]]'), { horizontalId: 'EPSG:2056' });
    assert.deepEqual(extractWktSpatialMetadata('PROJCS["grid",LENGTHUNIT["foot",0.3048],AUTHORITY["EPSG","2236"]]'), { horizontalId: 'EPSG:2236', horizontalUnitToMetres: 0.3048 });
  });

  it('does not borrow nested base CRS authorities, units, or axes (#5048)', () => {
    const custom = 'PROJCS["custom",GEOGCS["base",AUTHORITY["EPSG",4326],UNIT["degree",0.0174532925199433]],AXIS["E",EAST],AXIS["N",NORTH],UNIT["metre",1]]';
    assert.deepEqual(extractWktSpatialMetadata(custom), {
      axes: ['east', 'north', 'up'], horizontalUnitToMetres: 1,
    });
  });

  it('does not treat a WKT1 geographic angular UNIT as metres (#5048)', () => {
    const geographic = 'GEOGCS["WGS 84",DATUM["WGS_1984"],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433],AUTHORITY["EPSG","4326"]]';
    assert.deepEqual(extractWktSpatialMetadata(geographic), { horizontalId: 'EPSG:4326' });
  });

  it('parses WKT axis directions after commas and escaped quotes in quoted labels and omits non-cardinal axes', () => {
    const westComma = 'PROJCRS["NAD83",CS[Cartesian,2],AXIS["Westing, local (W)",west],AXIS["N",north],LENGTHUNIT["metre",1],ID["EPSG",26918]]';
    assert.deepEqual(extractWktSpatialMetadata(westComma), {
      horizontalId: 'EPSG:26918',
      axes: ['west', 'north', 'up'],
      horizontalUnitToMetres: 1,
    });
    const eastEscaped = 'PROJCRS["NAD83",CS[Cartesian,2],AXIS["Easting, ""local"" (E)",east],AXIS["Northing, local (N)",north],LENGTHUNIT["metre",1],ID["EPSG",26918]]';
    assert.deepEqual(extractWktSpatialMetadata(eastEscaped), {
      horizontalId: 'EPSG:26918',
      axes: ['east', 'north', 'up'],
      horizontalUnitToMetres: 1,
    });
    const intercardinal = 'PROJCRS["NAD83",CS[Cartesian,2],AXIS["NE",northEast],AXIS["NW",northWest],LENGTHUNIT["metre",1],ID["EPSG",26918]]';
    assert.deepEqual(extractWktSpatialMetadata(intercardinal), {
      horizontalId: 'EPSG:26918',
      horizontalUnitToMetres: 1,
    });
  });

  it('parses parenthesis-delimited WKT1, long-form WKT2 synonyms, and BOUNDCRS-wrapped vertical CRS metadata', () => {
    const parenWest = 'PROJCS("NAD83 / UTM zone 18N (W)",GEOGCS("NAD83",DATUM("North_American_Datum_1983",'
      + 'SPHEROID("GRS 1980",6378137,298.257222101)),PRIMEM("Greenwich",0),UNIT("degree",0.0174532925199433)),'
      + 'PROJECTION("Transverse_Mercator"),PARAMETER("latitude_of_origin",0),PARAMETER("central_meridian",-75),'
      + 'PARAMETER("scale_factor",0.9996),PARAMETER("false_easting",500000),PARAMETER("false_northing",0),'
      + 'UNIT("metre",1),AXIS("W",WEST),AXIS("N",NORTH),AUTHORITY("EPSG","26918"))';
    assert.deepEqual(extractWktSpatialMetadata(parenWest), {
      horizontalId: 'EPSG:26918',
      axes: ['west', 'north', 'up'],
      horizontalUnitToMetres: 1,
    });
    assert.equal(extractWktHorizontalCrs(parenWest), parenWest);

    const parenEast = parenWest.replace('AXIS("W",WEST)', 'AXIS("E",EAST)');
    assert.deepEqual(extractWktSpatialMetadata(parenEast), {
      horizontalId: 'EPSG:26918',
      axes: ['east', 'north', 'up'],
      horizontalUnitToMetres: 1,
    });

    // WKT2 long-form CRS synonyms (VERTICALCRS, PROJECTEDCRS, GEOGRAPHICCRS, GEODETICCRS)
    // and independently BOUNDCRS-wrapped vertical components.
    const compoundLongVertDown = 'COMPOUNDCRS["c",PROJECTEDCRS["p",AXIS["E",east],AXIS["N",north],ID["EPSG",26918]],VERTICALCRS["v",AXIS["Depth",down],ID["EPSG",5703]]]';
    assert.deepEqual(extractWktSpatialMetadata(compoundLongVertDown), {
      horizontalId: 'EPSG:26918',
      verticalId: 'EPSG:5703',
      axes: ['east', 'north', 'down'],
    });

    const compoundBoundVertDown = 'COMPOUNDCRS["c",PROJCRS["p",AXIS["E",east],AXIS["N",north],ID["EPSG",26918]],'
      + 'BOUNDCRS[SOURCECRS[VERTCRS["v",AXIS["Depth",down],ID["EPSG",5703]]],TARGETCRS[VERTCRS["t"]],'
      + 'ABRIDGEDTRANSFORMATION["s",METHOD["Vertical Offset"]]]]';
    assert.deepEqual(extractWktSpatialMetadata(compoundBoundVertDown), {
      horizontalId: 'EPSG:26918',
      verticalId: 'EPSG:5703',
      axes: ['east', 'north', 'down'],
    });

    const compoundBoundVerticalLongDown = compoundBoundVertDown.replace('SOURCECRS[VERTCRS[', 'SOURCECRS[VERTICALCRS[');
    assert.deepEqual(extractWktSpatialMetadata(compoundBoundVerticalLongDown), {
      horizontalId: 'EPSG:26918',
      verticalId: 'EPSG:5703',
      axes: ['east', 'north', 'down'],
    });

    const geogLong = 'GEOGRAPHICCRS["WGS 84",DATUM["World Geodetic System 1984"],UNIT["degree",0.0174532925199433],ID["EPSG",4326]]';
    assert.deepEqual(extractWktSpatialMetadata(geogLong), { horizontalId: 'EPSG:4326' });
    assert.equal(extractWktHorizontalCrs(geogLong), geogLong);
    const geodLong = 'GEODETICCRS["WGS 84",DATUM["World Geodetic System 1984"],UNIT["degree",0.0174532925199433],ID["EPSG",4326]]';
    assert.deepEqual(extractWktSpatialMetadata(geodLong), { horizontalId: 'EPSG:4326' });
    assert.equal(extractWktHorizontalCrs(geodLong), geodLong);

    // Parenthesized COMPD_CS with vertical down axis.
    const parenCompoundVertDown = `COMPD_CS("c",${parenEast},VERT_CS("Depth",VERT_DATUM("NAVD88",2005),UNIT("metre",1),AXIS("Depth",DOWN),AUTHORITY("EPSG","5703")))`;
    assert.deepEqual(extractWktSpatialMetadata(parenCompoundVertDown), {
      horizontalId: 'EPSG:26918',
      verticalId: 'EPSG:5703',
      axes: ['east', 'north', 'down'],
      horizontalUnitToMetres: 1,
      verticalUnitToMetres: 1,
    });
  });
});

describe('WKT horizontal CRS and extent', () => {
  const compound = 'COMPOUNDCRS["c",PROJCRS["Local TM",BASEGEOGCRS["DB_REF",ID["EPSG",5681]],CONVERSION["x",METHOD["Transverse_Mercator"]]],VERTCRS["h",ID["EPSG",9927]],USAGE[SCOPE["s"],AREA["Example area"],BBOX[51.18,10.30,51.37,10.60]]]';

  it('takes the PROJCRS out of a COMPOUNDCRS and keeps a single CRS as-is', () => {
    assert.equal(extractWktHorizontalCrs(compound), 'PROJCRS["Local TM",BASEGEOGCRS["DB_REF",ID["EPSG",5681]],CONVERSION["x",METHOD["Transverse_Mercator"]]]');
    assert.equal(extractWktHorizontalCrs('PROJCS["grid",AUTHORITY["EPSG","2056"]]'), 'PROJCS["grid",AUTHORITY["EPSG","2056"]]');
    assert.equal(extractWktHorizontalCrs('VERTCRS["h"]'), undefined);
  });

  it('reads the root USAGE BBOX, not a nested one, and refuses malformed boxes', () => {
    assert.deepEqual(extractWktBoundingBox(compound), { south: 51.18, west: 10.3, north: 51.37, east: 10.6 });
    assert.deepEqual(extractWktBoundingBox('PROJCRS["p",BBOX[1,2,3,4]]'), { south: 1, west: 2, north: 3, east: 4 });
    assert.equal(extractWktBoundingBox('COMPOUNDCRS["c",PROJCRS["p",USAGE[BBOX[1,2,3,4]]]]'), undefined);
    assert.equal(extractWktBoundingBox('PROJCRS["p",BBOX[3,2,1,4]]'), undefined);
    assert.equal(extractWktBoundingBox('PROJCRS["p",BBOX[1,2,3]]'), undefined);
  });
});
