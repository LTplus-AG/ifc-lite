/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14869: an IFCX export that leaves something of the elements out says what, and reports no plain success. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { act } from 'react';
import { buildIfcxDataStore, parseIfcx } from '@ifc-lite/parser';
import { clearDownloads } from '@/test/download-capture';
import { cleanup, click, render, waitFor } from '@/test/render';
import { model, parseStep, seed, viewerHost } from '@/test/agent-tools-fixture';
import { resolve } from '@/i18n/registry.js';
import { dispatchMainViewerTool } from '@/lib/agent-tools/main-viewer-dispatch';
import { ifcxElementNotes } from '@/lib/export/changed-model-export';
import { resetFeaturesForTest } from '@/lib/features';
import { toast } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useViewerStore } from '@/store';
import { ExportChangesButton } from './ExportChangesButton.js';
import { ExportDialog } from './ExportDialog.js';
import { ExportChangesWarningsHost } from './ViewerLayoutLazyHosts.js';

const guid = (n: number): string => String(n).padStart(22, '0');
/** A project, a wall outside every storey, a wall type and `count` openings, the first without a name. */
const source = (count: number): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('walls.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);
#50=IFCWALL('${guid(50)}',$,'Loose wall',$,$,$,$,$,.SOLIDWALL.);
#51=IFCWALLTYPE('${guid(51)}',$,'Type W',$,$,$,$,$,$,.SOLIDWALL.);
${Array.from({ length: count }, (_, i) => `#${60 + i}=IFCOPENINGELEMENT('${guid(60 + i)}',$,${i ? `'Hole ${i}'` : '$'},$,$,$,$,$,.OPENING.);`).join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
const initial = useViewerStore.getState();
const createObjectURL = URL.createObjectURL;
let written: Blob[] = [];
let said: string[] = [];

beforeEach(() => {
  resetFeaturesForTest();
  written = [];
  said = [];
  URL.createObjectURL = (blob: Blob): string => { written.push(blob); return createObjectURL(blob); };
  for (const kind of ['success', 'info', 'error'] as const) mock.method(toast, kind, (message: string) => { said.push(`${kind}: ${message}`); });
});
afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  URL.createObjectURL = createObjectURL;
  useViewerStore.setState(initial);
  resetFeaturesForTest();
});

const open = async (...openings: number[]): Promise<void> => seed(await Promise.all(openings.map(async (count, i) =>
  model('ABC'[i], await parseStep(new TextEncoder().encode(source(count))), { schemaVersion: 'IFC5' }))));
const edit = (id: number, modelId = 'A'): void => act(() => { useViewerStore.getState().setProperty(modelId, id, 'Pset_X', 'TypeName', 'edited'); });
const shell = (): string => document.querySelector('[data-export-dialog-shell]')?.textContent ?? '';
function button(text: string): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')];
  const found = all.find(node => node.textContent?.trim() === text) ?? all.find(node => node.textContent?.trim().startsWith(text));
  assert.ok(found, `the button "${text}" renders`);
  return found;
}
/** Export from the dialog; the names in the file. */
async function run(changesOnly = false): Promise<unknown[]> {
  render(<ExportDialog surface="ribbon" initialChangesOnly={changesOnly} />);
  click(button(resolve('exportDialog.trigger')));
  click(button(resolve('exportDialog.exportButton')));
  await waitFor(() => said.length > 0, 'no result was shown');
  return names();
}
async function names(): Promise<unknown[]> {
  const { data } = JSON.parse(await written[0].text()) as { data: Array<{ attributes?: Record<string, unknown> }> };
  return data.map(node => node.attributes?.['bsi::ifc::prop::Name']).filter(Boolean);
}

describe('IFCX export names the elements it leaves out (#14869)', () => {
  it('nothing left out: a plain success, with the wall that hangs nowhere', async () => {
    await open(0);
    assert.deepEqual(await run(), ['P', 'Loose wall']);
    assert.match(said[0], /^success: /);
  });

  it('full export: gives the number of openings and five of their names', async () => {
    await open(7);
    assert.deepEqual(await run(), ['P', 'Loose wall']);
    assert.match(said[0], /^info: .*1 warning/);
    await waitFor(() => shell().includes('7 openings are not written as elements of their own: #60, Hole 1, Hole 2, Hole 3, Hole 4 and 2 more'), 'the dialog does not name the openings');
  });

  it('changes only: names the changed opening and type, and only those', async () => {
    await open(3);
    edit(50); edit(51); edit(61);
    assert.deepEqual(await run(true), ['Loose wall']);
    assert.match(said[0], /^info: /);
    await waitFor(() => shell().includes('1 opening is not written as an element of its own: Hole 1'), 'the opening is missing');
    assert.ok(shell().includes('1 changed type is not in the file, which holds only the elements themselves: Type W'));
  });

  it('param-slice.ifcx: names the edited element, which has no parametric data any more, but not for changes only', async () => {
    const bytes = await readFile(new URL('../../../public/samples/param-slice.ifcx', import.meta.url));
    const buffer = new Uint8Array(bytes).buffer;
    const load = async (): Promise<void> => seed([model('A', buildIfcxDataStore(await parseIfcx(buffer), buffer), { schemaVersion: 'IFC5' })]);
    await load();
    assert.deepEqual((await run()).sort(), ['basin', 'handle']);
    assert.match(said[0], /^success: /);
    cleanup();
    written = []; said = [];
    const { entities } = useViewerStore.getState().models.get('A')!.ifcDataStore!;
    edit(Array.from(entities.expressId).find(id => entities.getName(id) === 'handle')!);
    assert.deepEqual((await run()).sort(), ['basin', 'handle']);
    assert.match(said[0], /^info: /);
    await waitFor(() => shell().includes('1 element is in the file without its parametric data: handle'), 'the parametric data is not mentioned');
    cleanup();
    written = []; said = [];
    assert.deepEqual(await run(true), ['handle']);
    assert.match(said[0], /^success: /);
  });

  it('Export modified IFC: the result and the operation name them, by file when there are several', async () => {
    await open(1, 2);
    edit(50, 'A'); edit(50, 'B');
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /></TooltipProvider>);
    click(button(resolve('exportChangesButton.buttonLabel')));
    click([...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')].find(node => node.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'))!);
    await waitFor(() => said.length > 0, 'no result was shown');
    assert.match(said[0], /^info: .* — A: 1 opening is not written .*: #60 — B: 2 openings are not written .*: #60, Hole 1$/);
    const result = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });
    const { result: { files } } = result.structured as { result: { files: Array<{ elements_left_out: string[] }> } };
    assert.deepEqual(files.map(file => file.elements_left_out.map(note => note.split(' ')[0])), [['1'], ['2']]);
  });

  it('Export modified IFC with only a type edited: names it, in the result and in the operation', async () => {
    await open(0);
    edit(51);
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /></TooltipProvider>);
    click(button(resolve('exportChangesButton.buttonLabel')));
    click([...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')].find(node => node.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'))!);
    await waitFor(() => said.length > 0, 'no result was shown');
    const note = '1 changed type is not in the file, which holds only the elements themselves: Type W';
    assert.ok(said[0].startsWith('info: ') && said[0].endsWith(` — ${note}`), said[0]);
    const result = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });
    assert.deepEqual((result.structured as { result: { files: Array<{ elements_left_out: string[] }> } }).result.files.map(file => file.elements_left_out), [[note]]);
  });

  it('a PredefinedType the new class cannot hold is named, in the dialog, after Export modified IFC and in the operation (#15380)', async () => {
    const warning = /#50: attribute PredefinedType not written - "ROOF" is not a PredefinedType of IfcColumn/;
    const change = (): void => act(() => {
      const { setAttribute, setEntityType } = useViewerStore.getState();
      setAttribute('A', 50, 'PredefinedType', 'ROOF');
      setEntityType('A', 50, 'IfcColumn');
    });
    await open(0);
    change();
    await run();
    assert.match(said[0], /^info: .*1 warning/);
    await waitFor(() => warning.test(shell()), 'the dialog does not name the value');
    assert.equal((await written[0].text()).includes('ROOF'), false);
    cleanup();
    written = []; said = [];
    render(<TooltipProvider><ExportChangesButton surface="ribbon" /><ExportChangesWarningsHost /></TooltipProvider>);
    click(button(resolve('exportChangesButton.buttonLabel')));
    click([...document.querySelectorAll<HTMLButtonElement>('[data-export-dialog-shell] button')].find(node => node.textContent?.trim() === resolve('exportChangesReviewDialog.exportButton'))!);
    await waitFor(() => said.length > 0, 'no result was shown');
    assert.match(said[0], /^info: /);
    await waitFor(() => warning.test(document.body.textContent ?? ''), 'the list of warnings does not name the value');
    const result = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });
    const { result: { files } } = result.structured as { result: { files: Array<{ warnings: string[] }> } };
    assert.equal(files.length, 1);
    assert.equal(files[0].warnings.length, 1);
    assert.match(files[0].warnings[0], warning);
  });

  it('exports.changedModels names the quantities and properties whose unit cannot be read (#14987, #14990)', async () => {
    const records = `#3=IFCUNITASSIGNMENT((#4));\n#4=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ell');\n#80=IFCQUANTITYLENGTH('Reach',$,$,3.,$);\n`
      + `#81=IFCELEMENTQUANTITY('${guid(81)}',$,'Qto_Mine',$,$,(#80));\n#82=IFCRELDEFINESBYPROPERTIES('${guid(82)}',$,$,$,(#50),#81);\n`
      + `#83=IFCPROPERTYSINGLEVALUE('Gap',$,IFCLENGTHMEASURE(3.),$);\n#84=IFCPROPERTYSET('${guid(84)}',$,'Pset_Mine',$,(#83));\n`
      + `#85=IFCRELDEFINESBYPROPERTIES('${guid(85)}',$,$,$,(#50),#84);\nENDSEC;\nEND-ISO`;
    const text = source(0).replace("'P',$,$,$,$,$,$);", "'P',$,$,$,$,$,#3);").replace('ENDSEC;\nEND-ISO', records);
    seed([model('A', await parseStep(new TextEncoder().encode(text)), { schemaVersion: 'IFC5' })]);
    edit(50);
    const result = await dispatchMainViewerTool(viewerHost(), 'viewer_operation_execute', { operation_id: 'exports.changedModels', input: {} }, { canEdit: () => true });
    assert.deepEqual((result.structured as { result: { files: Array<{ elements_left_out: string[] }> } }).result.files.map(file => file.elements_left_out),
      [['1 quantity could not be written (Reach): the unit is not known', '1 property could not be written because of its unit or value (Gap)']]);
  });

  it('a type that was not edited is not called changed', () => {
    const type = { entityId: 51, type: 'IFCWALLTYPE', name: 'Type W', reason: 'type' as const };
    assert.deepEqual(ifcxElementNotes({ leftOutElements: [type], parametricDataLeftOut: [], globalIdsLeftOut: [], groupMembersLeftOut: [], quantitiesLeftOut: [], georeferencingLeftOut: [], propertiesLeftOut: [] }, false),
      ['1 type is not in the file, which holds only the elements themselves: Type W']);
  });

  it('a group that is no system is named, as IFCX cannot say what belongs to it (#14922)', async () => {
    const records = `#70=IFCGROUP('${guid(70)}',$,'Lot 1',$,$);\n#71=IFCRELASSIGNSTOGROUP('${guid(71)}',$,$,$,(#50),$,#70);\n`
      + `#72=IFCSYSTEM('${guid(72)}',$,'Air',$,$);\n#73=IFCRELASSIGNSTOGROUP('${guid(73)}',$,$,$,(#50),$,#72);\nENDSEC;\nEND-ISO`;
    seed([model('A', await parseStep(new TextEncoder().encode(source(0).replace('ENDSEC;\nEND-ISO', records))), { schemaVersion: 'IFC5' })]);
    await run();
    assert.match(said[0], /^info: /);
    await waitFor(() => shell().includes('The file does not say what belongs to 1 group, because IFCX can only state the members of systems: Lot 1'), 'the group is not named');
    assert.match(await written[0].text(), /partofsystem/);
  });

  it('changes only: an edited GlobalId is named, as the file keeps the old one; a full export has it', async () => {
    const rename = (): void => act(() => { useViewerStore.getState().setAttribute('A', 50, 'GlobalId', guid(99)); });
    await open(0);
    rename();
    await run(true);
    assert.match(said[0], /^info: /);
    await waitFor(() => shell().includes('The new GlobalId of 1 element is not in the file, which keeps the old one to match its source: Loose wall'), 'the GlobalId is not mentioned');
    assert.equal((await written[0].text()).includes(guid(99)), false);
    cleanup();
    written = []; said = [];
    await run();
    assert.match(said[0], /^success: /);
    assert.equal((await written[0].text()).includes(guid(99)), true);
  });

  it('changes only: an edited wall gets no entry in the tree of the source', async () => {
    await open(0);
    edit(50);
    await run(true);
    assert.equal((await written[0].text()).includes('"children"'), false);
  });

  it('names selected hosted features omitted with their host in both IFCX and IFC exports (#15096)', async () => {
    const one = { entityId: 42, type: 'IFCSURFACEFEATURE', name: 'Marking 1', reason: 'host-excluded' as const };
    const two = { entityId: 41, type: 'IFCPROJECTIONELEMENT', name: 'Corbel 1', reason: 'host-excluded' as const };
    const empty = { parametricDataLeftOut: [], globalIdsLeftOut: [], groupMembersLeftOut: [], quantitiesLeftOut: [], georeferencingLeftOut: [], propertiesLeftOut: [] };
    assert.deepEqual(ifcxElementNotes({ leftOutElements: [one], ...empty }, false),
      ['1 feature is not in the file because its host element is not in the export: Marking 1']);
    assert.deepEqual(ifcxElementNotes({ leftOutElements: [one, two], ...empty }, false),
      ['2 features are not in the file because their host element is not in the export: Marking 1, Corbel 1']);

    const hostedModel = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('hosted.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'P',$,$,$,$,$,$);
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'S',$,$,$,$,$,$,0.);
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#1,(#10));
#30=IFCWALL('${guid(30)}',$,'Host Wall',$,$,$,$,$,$);
#31=IFCWALL('${guid(31)}',$,'Other Wall',$,$,$,$,$,$);
#42=IFCSURFACEFEATURE('${guid(42)}',$,'Marking 1',$,$,$,$,$,$);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(50)}',$,$,$,(#30,#31,#42),#10);
#62=IFCRELADHERESTOELEMENT('${guid(62)}',$,$,$,#30,(#42));
ENDSEC;
END-ISO-10303-21;
`;
    const runVisibleOnly = async (schemaVersion: 'IFC5' | 'IFC4X3'): Promise<void> => {
      cleanup();
      written = []; said = [];
      seed([model('A', await parseStep(new TextEncoder().encode(hostedModel)), { schemaVersion })]);
      act(() => { useViewerStore.setState({ isolatedEntities: new Set([31, 42]) }); });
      render(<ExportDialog surface="ribbon" />);
      click(button(resolve('exportDialog.trigger')));
      const visibleSwitch = document.querySelector('[role="switch"]');
      assert.ok(visibleSwitch, 'visible-only switch renders');
      click(visibleSwitch);
      click(button(resolve('exportDialog.exportButton')));
      await waitFor(() => said.length > 0, 'no export result was shown');
    };

    await runVisibleOnly('IFC5');
    assert.match(said[0], /^info: /);
    await waitFor(
      () => shell().includes('1 feature is not in the file because its host element is not in the export: Marking 1'),
      `IFCX dialog did not show hosted feature notice: ${shell()}`,
    );

    await runVisibleOnly('IFC4X3');
    assert.match(said[0], /^info: /);
    await waitFor(
      () => shell().includes("IfcSurfaceFeature #42 'Marking 1' was left out of the export because its host element is not in the export."),
      `IFC dialog did not show hosted feature warning: ${shell()}`,
    );
  });
});
