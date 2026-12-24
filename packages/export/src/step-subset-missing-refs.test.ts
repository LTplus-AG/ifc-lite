/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15018: a subset of a damaged file repeated the references to missing records
 * of the relations between a host and its parts, openings and features. #888
 * and #999 are never defined here.
 */

import { describe, expect, it } from 'vitest';
import { buildSubset, parseStep, selectSubsetSeeds, serializeSubset } from './step-subset.js';

const guid = (id: number) => `'${String(id).padStart(22, '0')}'`;

const model = (host: string, member: string, relation: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT(${guid(1)},$,'P',$,$,$,$,$,$);
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#30=${host}(${guid(30)},$,'Host',$,$,$,$,$,$);
#40=${member}(${guid(40)},$,'Member',$,$,$,$,$,$);
#41=${member}(${guid(41)},$,'Other',$,$,$,$,$,$);
${relation}
ENDSEC;
END-ISO-10303-21;
`;

/** The members of the subset for these products, and its relation #60 as it is written. Fails on a dangling reference. */
function subset(step: string, products = ['#30']) {
  const parsed = parseStep(step);
  const written = serializeSubset(buildSubset(selectSubsetSeeds(parsed, { products }), parsed), parsed);
  const defined = new Set([...written.matchAll(/^#(\d+)\s*=/gm)].map((m) => m[1]));
  const dangling = [...written.matchAll(/#(\d+)/g)].map((m) => m[1]).filter((id) => !defined.has(id));
  expect(dangling).toEqual([]);
  return { members: ['30', '40', '41'].filter((id) => defined.has(id)), relation: /^#60=.*$/m.exec(written)?.[0] };
}

const SETS = [
  ['IFCRELAGGREGATES', 'IFCELEMENTASSEMBLY', 'IFCBEAM'],
  ['IFCRELNESTS', 'IFCELEMENTASSEMBLY', 'IFCBEAM'],
  ['IFCRELADHERESTOELEMENT', 'IFCSLAB', 'IFCSURFACEFEATURE'],
] as const;
const SINGLE = [
  ['IFCRELVOIDSELEMENT', 'IFCWALL', 'IFCOPENINGELEMENT'],
  ['IFCRELPROJECTSELEMENT', 'IFCWALL', 'IFCPROJECTIONELEMENT'],
  ['IFCRELFILLSELEMENT', 'IFCOPENINGELEMENT', 'IFCDOOR'],
] as const;

describe('a subset of a file with missing records (#15018)', () => {
  it.each(SETS)('%s keeps the members that are there', (type, host, member) => {
    const written = (owner: string, members: string) => subset(model(host, member, `#60=${type}(${guid(60)},${owner},$,$,#30,${members});`));
    const line = (owner: string, members: string) => `#60=${type}(${guid(60)},${owner},$,$,#30,${members});`;
    expect(written('#888', '(#40,#999)')).toEqual({ members: ['30', '40'], relation: line('$', '(#40)') });
    expect(written('$', '(#999,#40,#41)')).toEqual({ members: ['30', '40', '41'], relation: line('$', '(#40,#41)') });
    expect(written('#888', '(#40,#41)')).toEqual({ members: ['30', '40', '41'], relation: line('$', '(#40,#41)') });
    expect(written('#5', '(#40,#999)')).toEqual({ members: ['30', '40'], relation: line('#5', '(#40)') });
    expect(written('#888', '(#999)')).toEqual({ members: ['30'], relation: undefined });
  });

  it.each(SINGLE)('%s keeps its member without the missing OwnerHistory', (type, host, member) => {
    const written = (owner: string, feature: string) => subset(model(host, member, `#60=${type}(${guid(60)},${owner},$,$,#30,${feature});`));
    expect(written('#888', '#40')).toEqual({ members: ['30', '40'], relation: `#60=${type}(${guid(60)},$,$,$,#30,#40);` });
    expect(written('#888', '#999')).toEqual({ members: ['30'], relation: undefined });
    expect(written('$', '#999')).toEqual({ members: ['30'], relation: undefined });
  });

  it('keeps an assembly and the one part selected with it together', () => {
    const step = model('IFCELEMENTASSEMBLY', 'IFCBEAM', `#60=IFCRELAGGREGATES(${guid(60)},#888,$,$,#30,(#41,#999,#40));`);
    expect(subset(step, ['#30', '#40'])).toEqual({ members: ['30', '40'], relation: `#60=IFCRELAGGREGATES(${guid(60)},$,$,$,#30,(#40));` });
  });

  it('leaves out a relation with a missing reference that nothing can stand for', () => {
    expect(subset(model('IFCWALL', 'IFCOPENINGELEMENT', `#60=IFCRELVOIDSELEMENT(${guid(60)},$,#999,$,#30,#40);`)))
      .toEqual({ members: ['30'], relation: undefined });
  });

  it('writes a relation without a missing reference as it is, also with such a number in its name', () => {
    const relation = `#60=IFCRELADHERESTOELEMENT( ${guid(60)}, #5 /* #888 */, 'Mark #999', $, #30, ( #40 , #41 ) );`;
    expect(subset(model('IFCSLAB', 'IFCSURFACEFEATURE', relation.replace('#999', 'no. 999').replace('#888', 'old'))).members).toEqual(['30', '40', '41']);
    const parsed = parseStep(model('IFCSLAB', 'IFCSURFACEFEATURE', relation));
    expect(serializeSubset(buildSubset(new Set([30]), parsed), parsed)).toContain(relation);
  });
});

describe('the OwnerHistory that IFC2X3 requires (#15018)', () => {
  const RELATION = `#60=IFCRELAGGREGATES(${guid(60)},#888,$,$,#30,(#40,#41));`;
  const ifc2x3 = (step: string) => step.replace('IFC4X3_ADD2', 'IFC2X3');
  /** The relation #60 of the subset for these products, and the warnings with it. */
  const extract = (step: string, products = ['#30']) => {
    const parsed = parseStep(step);
    const result = buildSubset(selectSubsetSeeds(parsed, { products }), parsed);
    const text = serializeSubset(result, parsed);
    const relation = /^#60=.*$/m.exec(text)?.[0];
    const owner = /^#60=\w+\('[^']*',([^,]*),/m.exec(text)?.[1];
    if (owner?.startsWith('#')) expect(text).toMatch(new RegExp(`^${owner}=IFCOWNERHISTORY\\(`, 'm'));
    return { relation, owner, warnings: result.warnings };
  };
  const ownedHost = (step: string, owner = '#5') => step.replace(`(${guid(30)},$,`, `(${guid(30)},${owner},`);
  const file = ifc2x3(model('IFCELEMENTASSEMBLY', 'IFCBEAM', RELATION));

  it('is the one of the host, with a warning', () => {
    expect(extract(ownedHost(file))).toEqual({
      relation: RELATION.replace('#888', '#5'), owner: '#5', warnings: [expect.stringMatching(/^1 relation.*OwnerHistory of their host/)],
    });
    expect(extract(ownedHost(file), ['#30', '#40'])).toMatchObject({ relation: RELATION.replace('#888', '#5').replace(',#41', ''), owner: '#5' });
  });

  it('is not made up when the host has none: the slot stays empty, with a warning', () => {
    const warnings = [expect.stringMatching(/^1 relation.*not valid IFC2X3/)];
    expect(extract(file)).toEqual({ relation: RELATION.replace('#888', '$'), owner: '$', warnings });
    // #1 is there, but it is the project.
    expect(extract(ownedHost(file, '#1'))).toMatchObject({ owner: '$', warnings });
  });

  it('is left alone where the file has it, and in a schema that does not require it', () => {
    expect(extract(ownedHost(file).replace('#888', '#5'))).toMatchObject({ owner: '#5', warnings: undefined });
    expect(extract(ownedHost(model('IFCELEMENTASSEMBLY', 'IFCBEAM', RELATION)))).toMatchObject({ owner: '$', warnings: undefined });
  });

  it('warns about the relations of the extract, not about those of the rest of the file', () => {
    const damagedElsewhere = file.replace('ENDSEC;\nEND-ISO', `#31=IFCWALL(${guid(31)},#5,'W',$,$,$,$,$);\nENDSEC;\nEND-ISO`);
    expect(extract(damagedElsewhere, ['#31'])).toMatchObject({ relation: undefined, warnings: undefined });
  });
});
