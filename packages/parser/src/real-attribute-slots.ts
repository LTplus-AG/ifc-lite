/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which attribute slots read a plain number, answered from the schema
 * registry every parser bundle already carries.
 *
 * `getAttributeXsdTypes` in `@ifc-lite/data` knows this too, but its table is
 * about 333 KB, and the parser worker carried all of it for this one question.
 * `real-attribute-slots.test.ts` compares the two for every slot of every
 * bundled schema, so a schema update that changes an answer fails there.
 */

import type { SchemaRegistry, SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';
import { getSchemaRegistryForVersion } from './generated/schema-registry-by-version.js';
import { getCanonicalEntityName } from './schema-entity-name.js';

/** Slots both IFC4 and IFC4X3 list as numbers without a REAL type: lists, point lists. */
const IFC4_AND_LATER = [
  'IFCBLOBTEXTURE.PARAMETER', 'IFCIMAGETEXTURE.PARAMETER', 'IFCPIXELTEXTURE.PARAMETER', 'IFCSURFACETEXTURE.PARAMETER',
  'IFCCARTESIANPOINTLIST2D.COORDLIST', 'IFCCARTESIANPOINTLIST3D.COORDLIST', 'IFCCOLOURRGBLIST.COLOURLIST',
  'IFCOFFSETCURVEBYDISTANCES.OFFSETVALUES', 'IFCPOLYGONALFACESET.COORDINATES',
  'IFCRATIONALBSPLINESURFACEWITHKNOTS.WEIGHTSDATA', 'IFCSTRUCTURALLOADCONFIGURATION.LOCATIONS',
  'IFCTESSELLATEDFACESET.COORDINATES', 'IFCTEXTUREVERTEXLIST.TEXCOORDSLIST',
  'IFCTRIANGULATEDFACESET.COORDINATES', 'IFCTRIANGULATEDFACESET.NORMALS',
  'IFCTRIANGULATEDIRREGULARNETWORK.COORDINATES', 'IFCTRIANGULATEDIRREGULARNETWORK.NORMALS',
];

/** Number slots the registry does not declare as REAL, as `TYPE.ATTRIBUTE`. */
const OTHER_NUMBER_SLOTS: Record<SchemaVersionWithRegistry, ReadonlySet<string>> = {
  IFC2X3: new Set(),
  // Mostly the alignment classes, which the IFC4 registry does not have.
  IFC4: new Set([
    ...IFC4_AND_LATER,
    'IFCALIGNMENT2DHORIZONTAL.STARTDISTALONG',
    'IFCALIGNMENT2DVERSEGCIRCULARARC.HORIZONTALLENGTH', 'IFCALIGNMENT2DVERSEGCIRCULARARC.RADIUS',
    'IFCALIGNMENT2DVERSEGCIRCULARARC.STARTDISTALONG', 'IFCALIGNMENT2DVERSEGCIRCULARARC.STARTGRADIENT',
    'IFCALIGNMENT2DVERSEGCIRCULARARC.STARTHEIGHT',
    'IFCALIGNMENT2DVERSEGLINE.HORIZONTALLENGTH', 'IFCALIGNMENT2DVERSEGLINE.STARTDISTALONG',
    'IFCALIGNMENT2DVERSEGLINE.STARTGRADIENT', 'IFCALIGNMENT2DVERSEGLINE.STARTHEIGHT',
    'IFCALIGNMENT2DVERSEGPARABOLICARC.HORIZONTALLENGTH', 'IFCALIGNMENT2DVERSEGPARABOLICARC.PARABOLACONSTANT',
    'IFCALIGNMENT2DVERSEGPARABOLICARC.STARTDISTALONG', 'IFCALIGNMENT2DVERSEGPARABOLICARC.STARTGRADIENT',
    'IFCALIGNMENT2DVERSEGPARABOLICARC.STARTHEIGHT',
    'IFCALIGNMENT2DVERTICALSEGMENT.HORIZONTALLENGTH', 'IFCALIGNMENT2DVERTICALSEGMENT.STARTDISTALONG',
    'IFCALIGNMENT2DVERTICALSEGMENT.STARTGRADIENT', 'IFCALIGNMENT2DVERTICALSEGMENT.STARTHEIGHT',
    'IFCCIRCULARARCSEGMENT2D.RADIUS', 'IFCCIRCULARARCSEGMENT2D.SEGMENTLENGTH', 'IFCCIRCULARARCSEGMENT2D.STARTDIRECTION',
    'IFCCURVESEGMENT2D.SEGMENTLENGTH', 'IFCCURVESEGMENT2D.STARTDIRECTION',
    'IFCDISTANCEEXPRESSION.DISTANCEALONG', 'IFCDISTANCEEXPRESSION.OFFSETLATERAL',
    'IFCDISTANCEEXPRESSION.OFFSETLONGITUDINAL', 'IFCDISTANCEEXPRESSION.OFFSETVERTICAL',
    'IFCLINEARPLACEMENT.DISTANCE', 'IFCLINESEGMENT2D.SEGMENTLENGTH', 'IFCLINESEGMENT2D.STARTDIRECTION',
    'IFCREFERENT.RESTARTDISTANCE',
    'IFCTRANSITIONCURVESEGMENT2D.ENDRADIUS', 'IFCTRANSITIONCURVESEGMENT2D.SEGMENTLENGTH',
    'IFCTRANSITIONCURVESEGMENT2D.STARTDIRECTION', 'IFCTRANSITIONCURVESEGMENT2D.STARTRADIUS',
  ]),
  // Curve measures are a SELECT of REAL types; NumberValue is a NUMBER.
  IFC4X3: new Set([
    ...IFC4_AND_LATER,
    'IFCCURVESEGMENT.SEGMENTLENGTH', 'IFCQUANTITYNUMBER.NUMBERVALUE',
    'IFCDIRECTRIXCURVESWEPTAREASOLID.STARTPARAM', 'IFCDIRECTRIXCURVESWEPTAREASOLID.ENDPARAM',
    'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID.STARTPARAM', 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID.ENDPARAM',
    'IFCFIXEDREFERENCESWEPTAREASOLID.STARTPARAM', 'IFCFIXEDREFERENCESWEPTAREASOLID.ENDPARAM',
    'IFCSURFACECURVESWEPTAREASOLID.STARTPARAM', 'IFCSURFACECURVESWEPTAREASOLID.ENDPARAM',
  ]),
};

/** Whether `registry` declares `type` as a REAL, such as `IfcPositiveLengthMeasure`. */
function isRealType(type: string | undefined, registry: SchemaRegistry): boolean {
  const seen = new Set<string>();
  for (let cursor = type; cursor !== undefined && !seen.has(cursor); cursor = Object.hasOwn(registry.types, cursor) ? registry.types[cursor] : undefined) {
    if (cursor.trim().toUpperCase() === 'REAL') return true;
    seen.add(cursor);
  }
  return false;
}

/** Whether a number given as text for this attribute is read as a number. Ignores letter case. */
export function isNumberSlot(version: SchemaVersionWithRegistry, type: string, name: string): boolean {
  if (OTHER_NUMBER_SLOTS[version].has(`${type}.${name}`.toUpperCase())) return true;
  const registry = getSchemaRegistryForVersion(version);
  const entity = getCanonicalEntityName(registry, type);
  if (entity === undefined) return false;
  const wanted = name.toLowerCase();
  const declared = registry.entities[entity]?.allAttributes?.find(attribute => attribute.name.toLowerCase() === wanted);
  return isRealType(declared?.type, registry);
}
