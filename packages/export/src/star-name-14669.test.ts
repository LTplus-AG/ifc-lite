/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14669: `*` stands for a derived attribute in STEP. No text attribute is derived, so a name `*` is text. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';

const source = (schema: string, tail: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'t','t','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'Wall',$,$,$,$,$${tail});
ENDSEC;
END-ISO-10303-21;
`;

describe.each([['IFC2X3', ''], ['IFC4', ',$'], ['IFC4X3', ',$']] as const)('an element renamed in %s (#14669)', (schema, tail) => {
  const saved = async (name: string) => {
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source(schema, tail)).buffer, { disableWorkerScan: true });
    const view = new MutablePropertyView(null, 'm');
    const created = new StoreEditor(store, view).addEntity('IfcWall', ['1AAAAAAAAAAAAAAAAAAAA2', null, 'New', null, null, null, null, null, ...(tail ? [null] : [])]).expressId;
    view.setAttribute(1, 'Name', name);
    view.setAttribute(created, 'Name', name);
    const text = new TextDecoder().decode(new StepExporter(store, view).export({ schema, applyMutations: true }).content);
    return [...text.matchAll(/=IFCWALL\('[^']*',[^,]*,([^,]*),/g)].map((match) => match[1]);
  };

  it('keeps the name * as text, in the file and on a new element', async () => {
    expect(await saved('*')).toEqual(["'*'", "'*'"]);
  });

  it('still clears the name with $ and writes other names as before', async () => {
    expect(await saved('$')).toEqual(['$', '$']);
    expect(await saved('#12')).toEqual(["'#12'", "'#12'"]);
    expect(await saved('101')).toEqual(["'101'", "'101'"]);
  });
});
