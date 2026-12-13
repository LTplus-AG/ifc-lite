/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Issue #4317: `ListPanel.handleExecuteList` swallowed a run failure into
 * `console.error` with no user-visible consequence — the spinner stopped, the
 * panel never advanced to `results`, and nothing on screen said why. That
 * became reachable once `compileNameMatcher` (`packages/lists/src/name-pattern.ts`)
 * started THROWING on a catastrophic-backtracking or over-length `/regex/`
 * name-pattern column, via `@ifc-lite/regex-guard` (#4262/#4292): a user
 * typing such a pattern into a property/quantity column got a silent no-op
 * that reads identically to a genuine empty result.
 *
 * This drives the real button click through the real store-backed component
 * (not `handleExecuteList`'s source in isolation) and asserts on rendered DOM
 * text and real store state, mirroring
 * `SearchModal.filter.wiring.test.tsx`'s equivalent proof for the advanced
 * filter's `runFilter`.
 */

import '@/test/setup-dom.js';

import { afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StringTable, EntityTableBuilder, IfcTypeEnum } from '@ifc-lite/data';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { render, renderCommits, cleanup, click, type, advance, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import type { ListDefinition } from '@/lib/lists';
import { PanelHostHeaderContext } from '@/components/ui/panel-host-header';
import { ListPanel } from './ListPanel.js';

// `lists.*` keys resolve straight off `en.ts`'s own registration now
// (#4918 integration pass) — no per-test catalogue merge needed.

const MODEL_ID = 'model-a';

/** One real, geometry-bearing IfcWall — enough for `getAllEntityIds` /
 *  `getEntitiesByType` to return a non-empty row set, so the column resolver
 *  actually runs (an empty source set would never reach `compileNameMatcher`
 *  and the test would pass for the wrong reason). */
function buildStore(): IfcDataStore {
  const strings = new StringTable();
  const builder = new EntityTableBuilder(1, strings);
  builder.add(42, 'IFCWALL', '1abcdefghijklmnopqrstu', 'Wall A', '', '', true, false);
  return {
    fileSize: 0,
    schemaVersion: 'IFC4',
    entityCount: 1,
    parseTime: 0,
    source: new Uint8Array(0),
    entityIndex: { byId: new Map(), byType: new Map([['IFCWALL', [42]]]) },
    strings,
    entities: builder.build(),
    // No properties/quantities on-demand map and no `.getForEntity` needed:
    // `findPropertyEntry` compiles BOTH matchers (set name, then property
    // name) before it ever looks at a pset, so the throw fires on the
    // property-name matcher regardless of whether any psets exist.
    properties: undefined,
    quantities: undefined,
    // The type-property fallback (issue #1745) calls `relationships.getRelated`
    // to find the element's IfcTypeProduct even when the instance itself has
    // no matching property — needed so `definitionWithNoMatch` resolves to a
    // clean "not found" instead of throwing on a missing stub.
    relationships: { count: 0, getRelated: () => [] },
    spatialHierarchy: undefined,
  } as unknown as IfcDataStore;
}

/** A saved list with one `property` column whose pattern the ReDoS guard
 *  rejects — the nested-quantifier catastrophic-backtracking shape, the same
 *  class covered by `packages/lists/src/name-pattern.test.ts`. */
function definitionWithBadPattern(): ListDefinition {
  return {
    id: 'list-bad-pattern',
    name: 'Bad Pattern List',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    entityTypes: [],
    groups: [],
    columns: [
      { id: 'col-1', source: 'property', psetName: 'Pset_WallCommon', propertyName: '/(a+)+$/', label: 'Bad' },
    ],
  } as unknown as ListDefinition;
}

/** A list with an ordinary, always-absent property — a genuinely empty
 *  result, which must read as an ordinary empty result, NOT as an error
 *  (the issue's "both directions" requirement). */
function definitionWithNoMatch(): ListDefinition {
  return {
    id: 'list-empty',
    name: 'Empty List',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    entityTypes: [],
    groups: [],
    columns: [
      { id: 'col-1', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'NeverThere', label: 'Missing' },
    ],
  } as unknown as ListDefinition;
}

function seedStore(definitions: ListDefinition[], store = buildStore()) {
  useViewerStore.setState({
    models: new Map([[MODEL_ID, {
      id: MODEL_ID,
      name: MODEL_ID,
      visible: true,
      idOffset: 0,
      ifcDataStore: store,
    } as never]]),
    activeModelId: MODEL_ID,
    listDefinitions: definitions,
    activeListId: null,
    listResult: null,
    listExecuting: false,
    listError: null,
    listPanelVisible: true,
    pendingListDraft: null,
    zoneSets: [],
    zoneAssignments: {} as never,
    zoneApportionment: undefined,
  } as never);
}

let initialState: ReturnType<typeof useViewerStore.getState>;

describe('ListPanel — execution failure surfaces to the user (#4317)', () => {
  before(() => {
    initialState = useViewerStore.getState();
  });

  afterEach(() => {
    cleanup();
    useViewerStore.setState(initialState, true);
  });

  it('saves an ordered material layer list from the builder', () => {
    const definition = definitionWithNoMatch();
    seedStore([definition]);
    useViewerStore.setState({ pendingListDraft: definition });
    const container = render(<ListPanel />);
    const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
    const toggle = button('One row per material layer');
    assert.ok(toggle);
    click(toggle);
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    const save = button('Save');
    assert.ok(save);
    click(save);
    const saved = useViewerStore.getState().listDefinitions[0];
    assert.equal(saved.materialLayers, true);
    assert.deepEqual(saved.columns.map(col => col.propertyName), ['NeverThere', 'Material', 'LayerIndex', 'LayerName', 'LayerThickness']);
  });

  it('switches to material components, retains the saved mode and exposes profiles and fractions', () => {
    const definition = definitionWithNoMatch();
    seedStore([definition]);
    useViewerStore.setState({ pendingListDraft: definition });
    const container = render(<ListPanel />);
    const press = (text: string) => {
      const button = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
      assert.ok(button, text);
      click(button);
    };
    press('One row per material layer');
    press('One row per material component');
    press('Save');
    const saved = useViewerStore.getState().listDefinitions[0];
    assert.equal(saved.materialLayers, 'components');
    const fields = saved.columns.map(col => col.propertyName);
    assert.equal(new Set(fields).size, fields.length);
    for (const key of ['MaterialKind', 'Material', 'LayerThickness', 'Fraction', 'ProfileType', 'ProfileName', 'ProfilePosition']) {
      assert.ok(fields.includes(key), key);
    }
  });

  it('retains component totals when the builder saves an existing list', () => {
    const definition: ListDefinition = {
      ...definitionWithNoMatch(), materialLayers: 'components',
      columns: ['LayerIndex', 'Fraction', 'LayerThickness'].map(propertyName => ({
        id: propertyName, source: 'material', propertyName,
      })),
      grouping: { columnId: '', sumColumnIds: ['LayerIndex', 'Fraction', 'LayerThickness'] },
    };
    seedStore([definition]);
    useViewerStore.setState({ pendingListDraft: definition });
    const container = render(<ListPanel />);
    const name = container.querySelector<HTMLInputElement>('input[value="Empty List"]');
    assert.ok(name);
    type(name, 'Renamed components');
    const save = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Save');
    assert.ok(save);
    click(save);
    const saved = useViewerStore.getState().listDefinitions[0];
    assert.equal(saved.name, 'Renamed components');
    assert.deepEqual(saved.grouping?.sumColumnIds, ['LayerIndex', 'Fraction', 'LayerThickness']);
  });

  for (const [id, mode, label, field] of [
    ['layer-thickness', 'layer', 'Thickness', 'LayerThickness'],
    ['component-fraction', 'component', 'Fraction', 'Fraction'],
  ] as const) {
    it(`keeps the imported quantity, grouping and sum when toggling ${label} over an occupied ID`, () => {
      const imported = {
        id, source: 'quantity' as const, psetName: 'Qto_WallBaseQuantities', propertyName: 'NetVolume', label: 'Imported volume',
      };
      const definition: ListDefinition = {
        ...definitionWithNoMatch(), columns: [{ ...imported }],
        grouping: { columnId: id, columnIds: [id], sumColumnIds: [id] },
      };
      seedStore([definition]);
      useViewerStore.setState({ pendingListDraft: definition });
      const container = render(<ListPanel />);
      const button = (text: string) => {
        const match = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
        assert.ok(match, text);
        return match;
      };
      click(button(`One row per material ${mode}`));
      // Enabling the mode adds the field. Remove it, add it again, then leave it off.
      for (const selected of [true, false, true]) {
        const chip = button(label);
        assert.equal(chip.getAttribute('aria-pressed'), String(selected));
        click(chip);
      }
      assert.equal(button(label).getAttribute('aria-pressed'), 'false');
      click(button('Save'));
      const saved = useViewerStore.getState().listDefinitions[0];
      assert.equal(saved.materialLayers, mode === 'layer' ? true : 'components');
      assert.deepEqual(saved.columns.filter(column => column.id === id), [imported]);
      assert.ok(!saved.columns.some(column => column.source === 'material' && column.propertyName === field));
      assert.deepEqual(saved.grouping, { columnId: id, columnIds: [id], sumColumnIds: [id] });
    });
  }

  it('toggles an imported thickness by field and clears its original sum without duplicating it', () => {
    const definition: ListDefinition = {
      ...definitionWithNoMatch(), materialLayers: true,
      columns: [
        { id: 'parent', source: 'attribute', propertyName: 'Name' },
        { id: 'imported', source: 'material', propertyName: 'LayerThickness', label: 'Depth' },
      ],
      grouping: { columnId: 'parent', columnIds: ['parent', 'imported'], sumColumnIds: ['imported'] },
    };
    seedStore([definition]);
    useViewerStore.setState({ pendingListDraft: definition });
    const container = render(<ListPanel />);
    const buttons = () => [...container.querySelectorAll('button')];
    const chip = buttons().find(b => b.textContent?.trim() === 'Thickness' && b.hasAttribute('aria-pressed'));
    assert.ok(chip);
    assert.equal(chip.getAttribute('aria-pressed'), 'true');
    click(chip);
    const save = buttons().find(b => b.textContent?.trim() === 'Save');
    assert.ok(save);
    click(save);
    const saved = useViewerStore.getState().listDefinitions[0];
    assert.deepEqual(saved.columns.map(col => col.id), ['parent']);
    assert.deepEqual(saved.grouping, { columnId: 'parent', columnIds: ['parent'], sumColumnIds: [] });
  });

  it('keeps an ordinary material Name column and its grouping across layer rows on and off (#13351)', () => {
    const name = { id: 'mat-name', source: 'material' as const, propertyName: 'Name', label: 'Material name' };
    const definition: ListDefinition = {
      ...definitionWithNoMatch(), columns: [{ ...name }],
      grouping: { columnId: name.id, columnIds: [name.id], sumColumnIds: [] },
    };
    seedStore([definition]);
    useViewerStore.setState({ pendingListDraft: definition });
    const container = render(<ListPanel />);
    const button = (text: string) => {
      const match = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
      assert.ok(match, text);
      return match;
    };
    click(button('One row per material layer'));
    click(button('One row per material layer'));
    click(button('Save'));
    const saved = useViewerStore.getState().listDefinitions[0];
    assert.ok(!saved.materialLayers);
    assert.deepEqual(saved.columns.filter(column => column.id === name.id), [name]);
    assert.deepEqual(saved.grouping, { columnId: name.id, columnIds: [name.id], sumColumnIds: [] });
  });

  it('counts layer rows as layers, not matched entities, for one wall with two layers (#13351)', async () => {
    const file = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Demo',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Panel',$,$,$,$,$,$);
#11=IFCMATERIAL('Board',$,$);
#12=IFCMATERIALLAYER(#11,0.025,$,'Face',$,$,$);
#13=IFCMATERIALLAYER(#11,0.1,$,'Core',$,$,$);
#14=IFCMATERIALLAYERSET((#12,#13),'Stack',$);
#15=IFCRELASSOCIATESMATERIAL('0Mat000000000000000015',$,$,$,(#10),#14);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer);
    seedStore([{
      ...definitionWithNoMatch(), id: 'Layers', name: 'Layers', entityTypes: [IfcTypeEnum.IfcWall], materialLayers: true,
      columns: [{ id: 'wall', source: 'attribute', propertyName: 'Name' }, { id: 't', source: 'material', propertyName: 'LayerThickness' }],
    }], store);
    const container = render(<ListPanel />);
    const run = container.querySelector('button[aria-label="Run list Layers"]');
    assert.ok(run);
    click(run);
    await waitFor(() => Boolean(useViewerStore.getState().listResult), 'layer results');
    const text = container.textContent ?? '';
    assert.match(text, /Layers · 2/);
    assert.doesNotMatch(text, /matched entit/);
    assert.match(text, /\d+ms/);
  });

  it('numbers workbook sheets in selection order and closes without changing the active list', () => {
    seedStore(['Walls', 'Slabs'].map(name => ({ ...definitionWithNoMatch(), name, id: name })));
    const container = render(<ListPanel />);
    const press = (text: string) => {
      const button = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
      assert.ok(button, text);
      click(button);
    };
    press('Export workbook');
    press('–Slabs');
    press('–Walls');
    assert.ok(container.textContent?.includes('2Walls'));
    press('1Slabs');
    assert.ok(container.textContent?.includes('1Walls'));
    assert.ok(container.textContent?.includes('Download XLSX (1)'));
    press('Cancel');
    assert.equal(useViewerStore.getState().activeListId, null);
    assert.ok(container.textContent?.includes('Export workbook'));
  });

  it('reruns saved lists into one workbook in click order without replacing the open result (#13351)', async (test) => {
    const blobs: Blob[] = [];
    const filenames: string[] = [];
    test.mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return 'blob:http://localhost/1'; });
    test.mock.method(HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) { filenames.push(this.download); });
    seedStore(['Walls', 'Names'].map(name => ({
      ...definitionWithNoMatch(), name, id: name,
      columns: [{ id: 'col', source: 'attribute', propertyName: name === 'Walls' ? 'Name' : 'GlobalId' }],
    })));
    const prior = {
      columns: definitionWithNoMatch().columns,
      rows: [{ modelId: MODEL_ID, entityId: 42, values: ['existing result'] }],
      totalCount: 1, executionTime: 12,
    };
    useViewerStore.setState({ listResult: prior });
    const container = render(<ListPanel />);
    for (const text of ['Export workbook', '–Names', '–Walls', 'Download XLSX (2)']) {
      const button = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === text);
      assert.ok(button, text);
      click(button);
    }
    await waitFor(() => filenames.length > 0, 'workbook download');
    assert.deepEqual(filenames, ['IFClite Lists.xlsx']);
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await blobs[0].arrayBuffer());
    assert.deepEqual(workbook.worksheets.map(ws => ws.name), ['Names', 'Walls']);
    assert.equal(workbook.worksheets[0].getCell('A5').value, '1abcdefghijklmnopqrstu');
    assert.equal(workbook.worksheets[1].getCell('A5').value, 'Wall A');
    assert.equal(useViewerStore.getState().listResult, prior);
    assert.equal(prior.rows[0].values[0], 'existing result');
  });

  it('keeps readable layers and warns on incomplete workbook schedules grouped without Kind', async test => {
    const file = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Demo',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Panel',$,$,$,$,$,$);
#11=IFCMATERIAL('Board',$,$);
#12=IFCMATERIALLAYER(#11,0.025,$,'Face',$,$,$);
#13=IFCMATERIALLAYERSET((#999,#12),'Stack',$);
#14=IFCRELASSOCIATESMATERIAL('0Mat000000000000000014',$,$,$,(#10),#13);
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer);
    const blobs: Blob[] = [];
    test.mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return 'blob:http://localhost/1'; });
    test.mock.method(HTMLAnchorElement.prototype, 'click', () => {});
    const lists: ListDefinition[] = ['Layers', 'Components'].map(name => ({
      ...definitionWithNoMatch(), id: name, name, entityTypes: [IfcTypeEnum.IfcWall], materialLayers: name === 'Layers' ? true : 'components',
      columns: [
        { id: 'wall', source: 'attribute', propertyName: 'Name' },
        { id: 't', source: 'material', propertyName: 'LayerThickness' },
      ],
      grouping: { view: 'schedule', columnId: 'wall', sumColumnIds: ['t'] },
    }));
    lists.push({
      ...lists[0], id: 'Positions', name: 'Positions',
      columns: [{ id: 'i', source: 'material', propertyName: 'LayerIndex', label: 'Layer #' }, ...lists[0].columns],
      grouping: { view: 'schedule', columnId: 'i', sumColumnIds: ['t'] },
    });
    seedStore(lists, store);
    const container = render(<ListPanel />);
    for (const label of ['Export workbook', '–Layers', '–Components', '–Positions', 'Download XLSX (3)']) {
      const button = [...container.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
      assert.ok(button, label);
      click(button);
    }
    await waitFor(() => blobs.length > 0, 'incomplete workbook');
    const ExcelJS = (await import('exceljs')).default;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await blobs[0].arrayBuffer());
    assert.deepEqual(book.worksheets.map(sheet => sheet.name), ['Layers', 'Components', 'Positions']);
    for (const sheet of book.worksheets) {
      assert.equal(sheet.getCell('A5').value, sheet.name === 'Positions' ? 2 : 'Panel');
      assert.equal(sheet.getCell('B5').value, sheet.name === 'Components' ? 2 : 1);
      assert.equal(sheet.getCell('C5').value, 0.025);
      assert.match(String(sheet.getCell('A2').value), /Some material assignments could not be read/);
    }
    const run = container.querySelector('button[aria-label="Run list Layers"]');
    assert.ok(run);
    click(run);
    await waitFor(() => Boolean(useViewerStore.getState().listResult), 'layer results');
    assert.match(container.textContent ?? '', /Some material assignments could not be read/);
  });

  it('#12041 shows the saved list editor title inside a host that labels the Lists tab', () => {
    const definition = definitionWithNoMatch();
    seedStore([definition]);
    useViewerStore.setState({ pendingListDraft: definition });
    const container = render(
      <PanelHostHeaderContext.Provider value={true}>
        <ListPanel />
      </PanelHostHeaderContext.Provider>,
    );

    const heading = () => container.querySelector('[data-panel-header] h2')?.textContent;
    assert.equal(heading(), 'Edit list');
    const cancel = [...container.querySelectorAll('button')].find(button => button.textContent === 'Cancel');
    assert.ok(cancel);
    click(cancel);
    assert.equal(heading(), undefined, 'the library uses the host tab title');
  });

  it('a rejected name-pattern column ends in a visible error, not a silent empty result', async () => {
    const definition = definitionWithBadPattern();
    seedStore([definition]);
    const container = render(<ListPanel />);

    // The whole library row's onClick runs the list (`ListItem`'s root
    // div, same as clicking the hover-revealed Play button) — click the
    // row by its rendered name rather than the icon-only Play button,
    // which only becomes clickable UI on hover in a real browser.
    const row = container.querySelector(`button[aria-label="Run list ${definition.name}"]`);
    assert.ok(row, `expected a Run button for ${JSON.stringify(definition.name)}`);
    click(row as Element);

    // handleExecuteList runs its try/catch inside a requestAnimationFrame
    // callback; drain it.
    await advance(60);

    const state = useViewerStore.getState();
    assert.equal(state.listExecuting, false, 'a thrown run must still clear the executing flag (finally)');
    assert.equal(state.listResult, null, 'a rejected run must not publish a (false-clean) empty result');
    assert.ok(state.listError, 'the rejection must be recorded in the store, not only console.error-ed');
    assert.match(state.listError!, /rejected name pattern/, 'the reason must name the pattern, not a generic failure');

    // The mutation this guards against: a caught-but-unrendered error reads
    // identically to an empty result on screen.
    assert.match(
      container.textContent ?? '',
      /List failed/,
      'the failure must actually render, not just live in unread store state',
    );
  });

  it('a genuinely empty result set reads as an empty result, not as an error (both directions)', async () => {
    const definition = definitionWithNoMatch();
    seedStore([definition]);
    const container = render(<ListPanel />);

    const row = container.querySelector(`button[aria-label="Run list ${definition.name}"]`);
    assert.ok(row, `expected a Run button for ${JSON.stringify(definition.name)}`);
    click(row as Element);

    await advance(60);

    const state = useViewerStore.getState();
    assert.equal(state.listExecuting, false);
    assert.equal(state.listError, null, 'a clean run with zero matches must not set an error');
    assert.ok(state.listResult, 'a clean run must publish a result, even with every cell null');
    assert.equal(state.listResult!.totalCount, 1, 'the one wall is still a row — its column value is null, not the row itself');

    assert.doesNotMatch(
      container.textContent ?? '',
      /List failed/,
      'an ordinary empty/null result must not render as a failure',
    );
  });

  it('#12305 hands off pendingListDraft straight to the builder on the first commit and clears the store flag', () => {
    seedStore([]);
    const ui = renderCommits(<ListPanel />, (el) => ({
      inBuilder: Boolean(el.querySelector('input[placeholder*="list name" i], input[value="Draft From Search"]')),
    }));
    assert.equal(ui.container.querySelector('input[value="Draft From Search"]'), null);

    const draft: ListDefinition = {
      ...definitionWithNoMatch(),
      id: 'list-draft-1',
      name: 'Draft From Search',
    };
    const commits = ui.during(() => {
      useViewerStore.getState().setPendingListDraft(draft);
    });
    assert.ok(commits.length > 0, 'expected at least one commit when pendingListDraft arrives');
    assert.equal(commits[0].inBuilder, true, 'first commit must already render the builder instead of flashing the library');
    assert.equal(useViewerStore.getState().pendingListDraft, null, 'consumed draft must be cleared from the store');
  });
});
