/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite convert <file> --schema IFC2X3` on an IFC4 model silently
 * destroyed every IfcDoorType/IfcWindowType: `IFC4_TO_IFC2X3` had no entry
 * for either, so `convertStepLine` treated them as having NO IFC2X3
 * representation at all and replaced each one with an IFCPROXY carrying a
 * freshly minted GlobalId — losing the door/window type's own GlobalId,
 * Name, Description and property-set associations — even though IFC2X3 has
 * a real target for both: `IfcDoorStyle`/`IfcWindowStyle`. Found round-
 * tripping `tests/models/ara3d/AC20-FZK-Haus.ifc` (IFC4 → IFC2X3 → IFC4) and
 * diffing against the source with `ifc-lite diff --by-content`: all 8
 * IfcDoorType/IfcWindowType instances came back with a different GlobalId
 * (added+deleted, not modified).
 *
 * The fix (`IFC4_TO_IFC2X3`'s two new entries, `BY_NAME_ATTR_REMAP_TYPES` in
 * `schema-converter-attr-remap.ts`) is scoped to the reviewed allowlist (plus
 * facility/facility-part targets reconciled by name); unrelated renames whose
 * lists aren't a strict positional prefix (e.g. `IFCCHIMNEY` →
 * `IFCBUILDINGELEMENTPROXY`, matching Rust `schema_convert_tests.rs`) still
 * pass through positionally for enum reconciliation rather than by-name remap.
 */
import { describe, it, expect } from 'vitest';
import { convertStepLine } from './schema-converter.js';
import { classifyEntityTypeConversion } from './schema-conversion-loss-report.js';

describe('convertStepLine maps IfcDoorType/IfcWindowType to their IFC2X3 IfcDoorStyle/IfcWindowStyle target', () => {
  it('IFCDOORTYPE keeps its GlobalId, Name and psets instead of becoming an IFCPROXY', () => {
    // IfcDoorType(IFC4): GlobalId,OwnerHistory,Name,Description,
    // ApplicableOccurrence,HasPropertySets,RepresentationMaps,Tag,
    // ElementType,PredefinedType,OperationType,ParameterTakesPrecedence,
    // UserDefinedOperationType
    const line =
      "#1=IFCDOORTYPE('1mW6gHB0W7lxCAqIKVEzia',#2,'Door Type',$,$,(#3),(#4),'tag'," +
      '$,.DOOR.,.SINGLE_SWING_LEFT.,.T.,$);';
    const out = convertStepLine(line, 'IFC4', 'IFC2X3');

    expect(out).not.toContain('IFCPROXY');
    expect(out).toContain('IFCDOORSTYLE');
    // GlobalId, Name, HasPropertySets, RepresentationMaps, Tag all survive.
    expect(out).toContain("'1mW6gHB0W7lxCAqIKVEzia'");
    expect(out).toContain("'Door Type'");
    expect(out).toContain('(#3)');
    expect(out).toContain('(#4)');
    expect(out).toContain("'tag'");
    // OperationType (name match at a different position) survives too.
    // ConstructionType and Sizeable are mandatory in IFC2X3 and have no IFC4
    // source, so they carry the schema's "not stated" value, not `$`.
    expect(out).toBe(
      "#1=IFCDOORSTYLE('1mW6gHB0W7lxCAqIKVEzia',#2,'Door Type',$,$,(#3),(#4),'tag'," +
        '.SINGLE_SWING_LEFT.,.NOTDEFINED.,.T.,.F.);',
    );
  });

  it('fills mandatory IFC2X3 style slots instead of writing $ (a strict reader rejects $ there)', () => {
    // ParameterTakesPrecedence is `$` in the IFC4 source and mandatory in IFC2X3.
    const door =
      "#1=IFCDOORTYPE('0DOORTYPE00000000000A',$,'DT',$,$,$,$,'tag',$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);";
    expect(convertStepLine(door, 'IFC4', 'IFC2X3')).toBe(
      "#1=IFCDOORSTYLE('0DOORTYPE00000000000A',$,'DT',$,$,$,$,'tag',.SINGLE_SWING_LEFT.,.NOTDEFINED.,.F.,.F.);",
    );
    // IfcWindowStyle: ...,Tag,ConstructionType,OperationType,ParameterTakesPrecedence,Sizeable.
    const window =
      "#2=IFCWINDOWTYPE('0WINDOWTYPE000000000A',$,'WT',$,$,$,$,'tag',$,.WINDOW.,.SINGLE_PANEL.,.T.,$);";
    expect(convertStepLine(window, 'IFC4', 'IFC2X3')).toBe(
      "#2=IFCWINDOWSTYLE('0WINDOWTYPE000000000A',$,'WT',$,$,$,$,'tag',.NOTDEFINED.,.NOTDEFINED.,.T.,.F.);",
    );
  });

  it('IFCWINDOWTYPE keeps its GlobalId and Name instead of becoming an IFCPROXY', () => {
    // IfcWindowType(IFC4): …,Tag,ElementType,PredefinedType,PartitioningType,
    // ParameterTakesPrecedence,UserDefinedPartitioningType
    const line =
      "#1=IFCWINDOWTYPE('3Vnz8SzMO$_GklsTTZo$zj',#2,'Window Type',$,$,$,$,'tag'," +
      '$,.WINDOW.,.SINGLE_PANEL.,.T.,$);';
    const out = convertStepLine(line, 'IFC4', 'IFC2X3');

    expect(out).not.toContain('IFCPROXY');
    expect(out).toContain('IFCWINDOWSTYLE');
    expect(out).toContain("'3Vnz8SzMO$_GklsTTZo$zj'");
    expect(out).toContain("'Window Type'");
  });

  it.each(['IFC4', 'IFC4X3'] as const)('upgrades IFC2X3 door and window style assignments for %s (#11454)', (target) => {
    const door = "#1=IFCDOORSTYLE('1mW6gHB0W7lxCAqIKVEzia',#2,'Door Style',$,$,(#3),(#4),'tag',.SINGLE_SWING_LEFT.,.WOOD.,.T.,.F.);";
    const window = "#5=IFCWINDOWSTYLE('3Vnz8SzMO$_GklsTTZo$zj',#2,'Window Style',$,$,(#3),(#4),'tag',.STEEL.,.SINGLE_PANEL.,.F.,.T.);";

    expect(classifyEntityTypeConversion('IFCDOORSTYLE', 'IFC2X3', target)).toEqual({
      targetType: 'IFCDOORTYPE', kind: 'lossy', droppedAttributes: ['ConstructionType', 'Sizeable'],
    });
    expect(classifyEntityTypeConversion('IFCWINDOWSTYLE', 'IFC2X3', target)).toEqual({
      targetType: 'IFCWINDOWTYPE', kind: 'lossy', droppedAttributes: ['ConstructionType', 'Sizeable'],
    });
    expect(convertStepLine(door, 'IFC2X3', target)).toBe(
      "#1=IFCDOORTYPE('1mW6gHB0W7lxCAqIKVEzia',#2,'Door Style',$,$,(#3),(#4),'tag',$,.NOTDEFINED.,.SINGLE_SWING_LEFT.,.T.,$);",
    );
    expect(convertStepLine(window, 'IFC2X3', target)).toBe(
      "#5=IFCWINDOWTYPE('3Vnz8SzMO$_GklsTTZo$zj',#2,'Window Style',$,$,(#3),(#4),'tag',$,.NOTDEFINED.,.SINGLE_PANEL.,.F.,$);",
    );
  });

  it('an unrelated IFC4→IFC2X3 rename outside the allowlist (IFCCHIMNEY→IFCBUILDINGELEMENTPROXY) stays positional (control: by-name remap is NOT applied outside the allowlist)', () => {
    const line = "#5=IFCCHIMNEY('g',$,'C1',$,$,#6,#7,'tag',.USERDEFINED.);";
    const result = convertStepLine(line, 'IFC4', 'IFC2X3');
    expect(result).toBe("#5=IFCBUILDINGELEMENTPROXY('g',$,'C1',$,$,#6,#7,'tag',.USERDEFINED.);");
  });
});

it('accepts wide references only when the caller supplies the merged bound (#11119)', () => {
  const source = "#1=IFCDOORTYPE('1mW6gHB0W7lxCAqIKVEzia',#4294967296,'Door Type',$,$,$,$,'tag',$,.DOOR.,.SINGLE_SWING_LEFT.,.T.,$);";
  expect(() => convertStepLine(source, 'IFC4', 'IFC2X3')).toThrow(/invalid STEP argument list/);
  expect(convertStepLine(source, 'IFC4', 'IFC2X3', undefined, undefined, undefined, undefined, undefined, Number.MAX_SAFE_INTEGER))
    .toBe("#1=IFCDOORSTYLE('1mW6gHB0W7lxCAqIKVEzia',#4294967296,'Door Type',$,$,$,$,'tag',.SINGLE_SWING_LEFT.,.NOTDEFINED.,.T.,.F.);");
});
