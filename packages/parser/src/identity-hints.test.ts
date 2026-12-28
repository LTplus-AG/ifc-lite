/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The two store queries the diff adapters share (issue #4955): the spatial
 * container as a NAME path, and an authored key (`Tag` or `Pset.Prop`).
 */

import { describe, expect, it } from 'vitest';
import { IfcParser } from './index.js';
import { authoredKeyValue, parseAuthoredKeySpec, spatialContainerPath } from './identity-hints.js';

const MODEL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m','2026',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1= IFCPROJECT('0000000000000000000000',$,'Proj',$,$,$,$,(#20),#30);
#20= IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#21,$);
#21= IFCAXIS2PLACEMENT3D(#22,$,$);
#22= IFCCARTESIANPOINT((0.,0.,0.));
#30= IFCUNITASSIGNMENT((#31));
#31= IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40= IFCLOCALPLACEMENT($,#21);
#41= IFCSITE('1000000000000000000000',$,'Site ',$,$,#40,$,$,.ELEMENT.,$,$,$,$,$);
#42= IFCBUILDING('2000000000000000000000',$,$,$,$,#40,$,$,.ELEMENT.,$,$,$);
#43= IFCBUILDINGSTOREY('3000000000000000000000',$,'Level 2',$,$,#40,$,$,.ELEMENT.,0.);
#44= IFCSPACE('4000000000000000000000',$,'Room 204',$,$,#40,$,$,.ELEMENT.,.INTERNAL.,$);
#45= IFCRELAGGREGATES('5000000000000000000000',$,$,$,#1,(#41));
#46= IFCRELAGGREGATES('6000000000000000000000',$,$,$,#41,(#42));
#47= IFCRELAGGREGATES('7000000000000000000000',$,$,$,#42,(#43));
#48= IFCRELAGGREGATES('8000000000000000000000',$,$,$,#43,(#44));
#70= IFCWALL('A000000000000000000000',$,'Wall A',$,$,#40,$,'tagA',$);
#71= IFCFURNISHINGELEMENT('B000000000000000000000',$,'Chair',$,$,#40,$,'  ',$);
#72= IFCWALL('C000000000000000000000',$,'Loose wall',$,$,#40,$,$,$);
#80= IFCRELCONTAINEDINSPATIALSTRUCTURE('9000000000000000000000',$,$,$,(#70),#43);
#81= IFCRELCONTAINEDINSPATIALSTRUCTURE('D000000000000000000000',$,$,$,(#71),#44);
#90= IFCPROPERTYSET('E000000000000000000000',$,'Pset_Asset',$,(#91,#92));
#91= IFCPROPERTYSINGLEVALUE('AssetId',$,IFCLABEL('AST-0042'),$);
#92= IFCPROPERTYSINGLEVALUE('Blank',$,IFCLABEL(''),$);
#93= IFCRELDEFINESBYPROPERTIES('F000000000000000000000',$,$,$,(#70),#90);
#94= IFCPROPERTYSINGLEVALUE('SecondOnly',$,IFCLABEL('SECOND'),$);
#95= IFCPROPERTYSET('G000000000000000000000',$,'Pset_Asset',$,(#94));
#96= IFCRELDEFINESBYPROPERTIES('H000000000000000000000',$,$,$,(#70),#95);
ENDSEC;
END-ISO-10303-21;
`;

async function load() {
  const bytes = new TextEncoder().encode(MODEL);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new IfcParser().parseColumnar(buffer, {});
}

/** A type and its wall list the same set; the type also has one by relationship. */
async function loadSharedTypeSet(relationship: boolean) {
  const rows = [
    "#73= IFCWALLTYPE('I000000000000000000000',$,'Type',$,$,(#90),$,'T',$,.STANDARD.);",
    "#97= IFCPROPERTYSINGLEVALUE('AssetId',$,IFCLABEL('TYPE-REL'),$);",
    "#98= IFCPROPERTYSET('J000000000000000000000',$,'Pset_Asset',$,(#97));",
    ...(relationship ? ["#99= IFCRELDEFINESBYPROPERTIES('K000000000000000000000',$,$,$,(#73),#98);"] : []),
  ].join('\n');
  const step = MODEL.replace('ENDSEC;\nEND-ISO', `${rows}\nENDSEC;\nEND-ISO`);
  return new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, {});
}

describe('spatialContainerPath', () => {
  it('names the path from the project to the finest container; an unnamed node is its class, never its express id', async () => {
    // The building carries no Name: an express id there would change on every
    // export and no two revisions would ever agree (xmatch finding F4).
    const store = await load();
    expect(spatialContainerPath(store, 70)).toBe('Proj/Site/IfcBuilding/Level 2');
    expect(spatialContainerPath(store, 71)).toBe('Proj/Site/IfcBuilding/Level 2/Room 204');
  });

  it('survives a cyclic or very deep transported hierarchy', () => {
    // A hierarchy is file-supplied or transported from a worker; the walk
    // must neither recurse into a cycle nor overflow on a long chain.
    const node = (expressId: number, name: string): any => ({ expressId, type: 0, name, children: [], elements: [] });
    const project = node(1, 'P');
    const a = node(2, 'A');
    const b = node(3, 'B');
    project.children.push(a);
    a.children.push(b);
    b.children.push(a); // cycle
    let deep = b;
    for (let i = 0; i < 20000; i++) {
      const next = node(100 + i, `D${i}`);
      deep.children.push(next);
      deep = next;
    }
    const hierarchy: any = {
      project,
      byStorey: new Map(), byBuilding: new Map(), bySite: new Map(), bySpace: new Map(),
      storeyElevations: new Map(), storeyHeights: new Map(),
      elementToStorey: new Map([[7, 3], [8, deep.expressId]]),
    };
    const store: any = { spatialHierarchy: hierarchy };
    expect(spatialContainerPath(store, 7)).toBe('P/A/B');
    expect(spatialContainerPath(store, 8)?.endsWith('/D19999')).toBe(true);
  });

  it('answers undefined for an element contained nowhere', async () => {
    const store = await load();
    expect(spatialContainerPath(store, 72)).toBeUndefined();
  });
});

describe('authoredKeyValue', () => {
  it('parses Tag and Pset.Prop specs, and rejects the rest', () => {
    expect(parseAuthoredKeySpec('tag')).toEqual({ kind: 'tag' });
    expect(parseAuthoredKeySpec(' Pset_Asset.AssetId ')).toEqual({
      kind: 'property',
      pset: 'Pset_Asset',
      property: 'AssetId',
    });
    expect(parseAuthoredKeySpec('AssetId')).toBeUndefined();
    expect(parseAuthoredKeySpec('.x')).toBeUndefined();
    expect(parseAuthoredKeySpec('x.')).toBeUndefined();
  });

  it('reads Tag, treating blank as absent', async () => {
    const store = await load();
    const tag = parseAuthoredKeySpec('Tag')!;
    expect(authoredKeyValue(store, 70, tag)).toBe('tagA');
    expect(authoredKeyValue(store, 71, tag)).toBeUndefined();
    expect(authoredKeyValue(store, 72, tag)).toBeUndefined();
  });

  it('reads a property by set and name, treating blank as absent', async () => {
    const store = await load();
    expect(authoredKeyValue(store, 70, parseAuthoredKeySpec('Pset_Asset.AssetId')!)).toBe('AST-0042');
    expect(authoredKeyValue(store, 70, parseAuthoredKeySpec('Pset_Asset.Blank')!)).toBeUndefined();
    expect(authoredKeyValue(store, 70, parseAuthoredKeySpec('Pset_Asset.Missing')!)).toBeUndefined();
    expect(authoredKeyValue(store, 71, parseAuthoredKeySpec('Pset_Asset.AssetId')!)).toBeUndefined();
  });

  it('does not key a type object on its own HasPropertySets (#15360)', async () => {
    const spec = parseAuthoredKeySpec('Pset_Asset.AssetId')!;
    const own = await loadSharedTypeSet(false);
    expect(authoredKeyValue(own, 73, spec), 'the wall alone owns the shared value').toBeUndefined();
    expect(authoredKeyValue(own, 70, spec)).toBe('AST-0042');
    expect(authoredKeyValue(await loadSharedTypeSet(true), 73, spec), 'a related set still names the type').toBe('TYPE-REL');
  });

  it('reads from the second of two same-named property sets (#5005 review)', async () => {
    const store = await load();
    expect(authoredKeyValue(store, 70, parseAuthoredKeySpec('Pset_Asset.SecondOnly')!)).toBe('SECOND');
  });
});
