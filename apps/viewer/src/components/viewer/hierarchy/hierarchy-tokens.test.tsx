/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { TooltipProvider } from '@/components/ui/tooltip.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { CaptureModelPanel } from './CaptureModelPanel.js';
import { HierarchyNode } from './HierarchyNode.js';
import { HierarchyRowActions, type HierarchyRowAction } from './HierarchyRowActions.js';
import { ModelHeaderRow } from './ModelHeaderRow.js';
import { ModelTagChip } from './ModelTagChip.js';
import { ModelTagEditor } from './ModelTagEditor.js';
import { ModelsSectionHeader } from './ModelsSectionHeader.js';
import { StoreyDisplayControls } from './StoreyDisplayControls.js';
import type { TreeNode } from './types.js';

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  useViewerStore.setState({
    models: initialState.models,
    activeModelId: initialState.activeModelId,
    ifcDataStore: initialState.ifcDataStore,
    modelTags: initialState.modelTags,
    modelTagAssignments: initialState.modelTagAssignments,
    modelTagView: initialState.modelTagView,
    levelDisplayMode: initialState.levelDisplayMode,
    explodedGap: initialState.explodedGap,
  });
});

const TWO_STOREY_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('two-storeys.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0000000000000000000003',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'Level 0',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCBUILDINGSTOREY('0000000000000000000005',$,'Level 1',$,$,$,$,$,.ELEMENT.,3.);
#10=IFCRELAGGREGATES('0000000000000000000010',$,$,$,#1,(#2));
#11=IFCRELAGGREGATES('0000000000000000000011',$,$,$,#2,(#3));
#12=IFCRELAGGREGATES('0000000000000000000012',$,$,$,#3,(#4,#5));
ENDSEC;
END-ISO-10303-21;
`;

async function createTwoStoreyModel(id = 'm1'): Promise<FederatedModel> {
  const bytes = new TextEncoder().encode(TWO_STOREY_IFC);
  const ifcDataStore = await new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  return {
    ...fixtureModel(id),
    ifcDataStore,
    geometryResult: {
      meshes: [],
      totalTriangles: 0,
      totalVertices: 0,
      coordinateInfo: {
        originShift: { x: 0, y: 0, z: 0 },
        originalBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        shiftedBounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        hasLargeCoordinates: false,
      },
    },
  };
}

test('ModelsSectionHeader and ModelTagChip use semantic border and surface tokens', () => {
  const tag = { id: 't1', name: 'Structural', color: '#4f46e5' };
  useViewerStore.setState({
    models: new Map([['m1', fixtureModel('m1')]]),
    modelTags: new Map([['t1', tag]]),
    modelTagAssignments: new Map([['m1', new Set(['t1'])]]),
    modelTagView: { groupByTag: false, filterTagIds: ['t1'], filterUntagged: false },
  });

  const headerContainer = render(
    <TooltipProvider>
      <ModelsSectionHeader count={1} />
    </TooltipProvider>,
  );

  const controls = headerContainer.querySelector<HTMLElement>('[data-model-tag-controls]');
  assert.ok(controls, 'Expected model tag filter bar');
  assert.match(controls.className, /\bborder-border\b/);
  assert.match(controls.className, /\bbg-muted\/50\b/);
  assert.doesNotMatch(headerContainer.innerHTML, /\bzinc-/);

  const countEl = headerContainer.querySelector<HTMLElement>('[data-model-tag-filter-count]');
  assert.ok(countEl, 'Expected model tag filter count');
  assert.match(countEl.className, /\btext-muted-foreground\b/);

  let removed = 0;
  const chipContainer = render(<ModelTagChip tag={tag} onRemove={() => { removed += 1; }} />);
  const chip = chipContainer.querySelector<HTMLElement>('[data-model-tag-chip="t1"]');
  assert.ok(chip, 'Expected ModelTagChip root');
  assert.match(chip.className, /\bmax-w-36\b/);
  assert.match(chip.className, /\bbg-muted\b/);
  assert.match(chip.className, /\btext-foreground\b/);
  assert.doesNotMatch(chip.className, /max-w-\[9rem\]|\bzinc-/);

  const removeButton = chipContainer.querySelector('button');
  assert.ok(removeButton, 'Expected remove <Button>');
  assert.match(removeButton.className, /\bhover:bg-transparent\b/);
  const removeClasses = removeButton.className.trim().split(/\s+/);
  assert.ok(removeClasses.includes('font-normal'));
  assert.ok(!removeClasses.includes('font-medium'));
  click(removeButton);
  assert.equal(removed, 1);
});

test('ModelTagEditor uses shared Checkbox indeterminate state and semantic action Buttons', () => {
  const tag = { id: 't1', name: 'Core', color: '#0ea5e9' };
  useViewerStore.setState({
    models: new Map([
      ['m1', fixtureModel('m1')],
      ['m2', fixtureModel('m2')],
    ]),
    modelTags: new Map([['t1', tag]]),
    modelTagAssignments: new Map([
      ['m1', new Set(['t1'])],
      ['m2', new Set()],
    ]),
  });

  render(<ModelTagEditor modelIds={['m1', 'm2']} modelName="m1" onClose={() => {}} />);

  const dialog = document.body.querySelector<HTMLElement>('[data-model-tag-editor]');
  assert.ok(dialog, 'Expected ModelTagEditor dialog');
  const scopeButtons = Array.from(dialog.querySelectorAll('[role="group"] button'));
  assert.equal(scopeButtons.length, 2);
  for (const button of scopeButtons) {
    const classes = button.className.trim().split(/\s+/);
    assert.ok(classes.includes('whitespace-normal'));
    assert.ok(!classes.includes('whitespace-nowrap'));
  }
  assert.equal(dialog.querySelectorAll('[role="checkbox"]').length, 0, 'Custom role="checkbox" button should be replaced');
  assert.doesNotMatch(dialog.innerHTML, /\btext-zinc-400\b/);

  const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]');
  assert.ok(checkbox, 'Expected shared <Checkbox> input');
  assert.equal(checkbox.indeterminate, true);
  assert.match(checkbox.className, /\bborder-input\b/);
  assert.match(checkbox.className, /\baccent-primary\b/);

  const row = dialog.querySelector<HTMLElement>('[data-tag-row="t1"]');
  assert.ok(row, 'Expected tag row');
  const iconButtons = Array.from(row.querySelectorAll('button'));
  assert.equal(iconButtons.length, 2);
  for (const button of iconButtons) {
    const classes = button.className.trim().split(/\s+/);
    assert.ok(classes.includes('text-muted-foreground'));
    assert.ok(classes.includes('[&_svg]:size-3.5'));
    assert.ok(!classes.includes('[&_svg]:size-4'));
  }

  click(checkbox);
  const updated = useViewerStore.getState().modelTagAssignments;
  assert.equal(updated.get('m1')?.has('t1'), true);
  assert.equal(updated.get('m2')?.has('t1'), true);
});

test('HierarchyRowActions uses hover:bg-muted and icon size overrides on Buttons', () => {
  const fired: HierarchyRowAction[] = [];
  const container = render(
    <HierarchyRowActions
      name="Wall-1"
      actions={['isolate', 'filter']}
      open={false}
      onOpenChange={() => {}}
      onAction={(action) => fired.push(action)}
    />,
  );

  const buttons = Array.from(container.querySelectorAll('button'));
  assert.equal(buttons.length, 3);
  for (const button of buttons) {
    const classes = button.className.trim().split(/\s+/);
    assert.ok(classes.includes('hover:bg-muted'));
    assert.ok(classes.includes('[&_svg]:size-3.5'));
    assert.ok(!classes.includes('[&_svg]:size-4'));
  }
  assert.doesNotMatch(container.innerHTML, /\bzinc-/);

  click(buttons[0]);
  assert.deepEqual(fired, ['isolate']);
});

test('HierarchyNode and ModelHeaderRow preserve 24px spacing tokens and icon sizes on Buttons', () => {
  let expandedId: string | null = null;
  let toggledId: string | null = null;
  let visibilityToggledModel: string | null = null;

  const storeyNode: TreeNode = {
    id: 'storey-1',
    expressIds: [10],
    globalIds: [10],
    modelIds: ['m1'],
    name: 'Level 1',
    type: 'IfcBuildingStorey',
    depth: 1,
    hasChildren: true,
    isExpanded: false,
    isVisible: true,
  };

  const nodeContainer = render(
    <TooltipProvider>
      <HierarchyNode
        node={storeyNode}
        virtualRow={{ size: 32, start: 0 }}
        isSelected={false}
        nodeHidden={false}
        visibilityAction="hide"
        isMultiModel={false}
        modelsCount={1}
        onNodeClick={() => {}}
        onToggleExpand={(id) => { expandedId = id; }}
        onVisibilityToggle={(node) => { toggledId = node.id; }}
        onModelVisibilityToggle={() => {}}
        onRemoveModel={() => {}}
        onModelHeaderClick={() => {}}
      />
    </TooltipProvider>,
  );

  assert.doesNotMatch(nodeContainer.innerHTML, /p-\[5px\]|-inset-\[5px\]/);
  const nodeButtons = Array.from(nodeContainer.querySelectorAll('button'));
  assert.equal(nodeButtons.length, 2);

  const [expandButton, visibilityButton] = nodeButtons;
  const expandClasses = expandButton.className.trim().split(/\s+/);
  assert.ok(expandClasses.includes('p-1.25'));
  assert.ok(expandClasses.includes('[&_svg]:size-3.5'));
  assert.ok(!expandClasses.includes('[&_svg]:size-4'));
  assert.ok(expandClasses.includes('disabled:pointer-events-auto'));
  assert.ok(expandClasses.includes('disabled:opacity-100'));
  assert.ok(!expandClasses.includes('disabled:opacity-50'));

  const visClasses = visibilityButton.className.trim().split(/\s+/);
  assert.ok(visClasses.includes('-inset-1.25'));
  assert.ok(visClasses.includes('text-muted-foreground'));
  assert.ok(visClasses.includes('hover:text-foreground'));
  assert.ok(visClasses.includes('[&_svg]:size-3'));
  assert.ok(!visClasses.includes('[&_svg]:size-4'));
  assert.doesNotMatch(visibilityButton.querySelector('svg')?.getAttribute('class') ?? '', /hover:text-/);

  click(expandButton);
  click(visibilityButton);
  assert.equal(expandedId, 'storey-1');
  assert.equal(toggledId, 'storey-1');

  useViewerStore.setState({
    models: new Map([
      ['m1', fixtureModel('m1')],
      ['m2', fixtureModel('m2')],
    ]),
  });

  const modelNode: TreeNode = {
    id: 'model-m1',
    expressIds: [],
    globalIds: [],
    modelIds: ['m1'],
    modelId: 'm1',
    name: 'Model A',
    type: 'model-header',
    depth: 0,
    hasChildren: true,
    isExpanded: true,
    isVisible: true,
    elementCount: 5,
  };

  const headerContainer = render(
    <TooltipProvider>
      <ModelHeaderRow
        node={modelNode}
        virtualRow={{ size: 36, start: 0 }}
        modelsCount={2}
        modelVisible={true}
        sourceBacked={true}
        sourceSyncing={true}
        onModelVisibilityToggle={(id) => { visibilityToggledModel = id; }}
        onSyncSourceModel={() => {}}
        onRemoveModel={() => {}}
        onModelHeaderClick={() => {}}
      />
    </TooltipProvider>,
  );

  assert.doesNotMatch(headerContainer.innerHTML, /p-\[5px\]/);
  const headerButtons = Array.from(headerContainer.querySelectorAll('button'));
  const hideModelButton = headerButtons.find((b) => (b.getAttribute('aria-label') ?? '').includes('Hide'));
  assert.ok(hideModelButton, 'Expected Hide model Button');
  const hideClasses = hideModelButton.className.trim().split(/\s+/);
  assert.ok(hideClasses.includes('p-1.25'));
  assert.ok(hideClasses.includes('text-muted-foreground'));
  assert.ok(hideClasses.includes('hover:text-foreground'));
  assert.ok(hideClasses.includes('[&_svg]:size-3.5'));
  assert.ok(!hideClasses.includes('[&_svg]:size-4'));
  assert.doesNotMatch(hideModelButton.querySelector('svg')?.getAttribute('class') ?? '', /hover:text-/);

  const syncModelButton = headerButtons.find((b) => (b.getAttribute('aria-label') ?? '').includes('Sync'));
  assert.ok(syncModelButton, 'Expected Sync model Button');
  assert.equal(syncModelButton.disabled, true);
  const syncClasses = syncModelButton.className.trim().split(/\s+/);
  assert.ok(syncClasses.includes('text-muted-foreground'));
  assert.ok(syncClasses.includes('hover:text-foreground'));
  assert.ok(syncClasses.includes('disabled:opacity-100'));
  assert.ok(syncClasses.includes('disabled:pointer-events-auto'));
  assert.ok(!syncClasses.includes('disabled:opacity-50'));
  assert.ok(!syncClasses.includes('disabled:pointer-events-none'));
  assert.doesNotMatch(syncModelButton.querySelector('svg')?.getAttribute('class') ?? '', /hover:text-/);

  const removeModelButton = headerButtons.find((b) => (b.getAttribute('aria-label') ?? '').includes('Remove'));
  assert.ok(removeModelButton, 'Expected Remove model Button');
  const removeModelClasses = removeModelButton.className.trim().split(/\s+/);
  assert.ok(removeModelClasses.includes('text-muted-foreground'));
  assert.ok(removeModelClasses.includes('hover:text-foreground'));
  assert.doesNotMatch(removeModelButton.querySelector('svg')?.getAttribute('class') ?? '', /hover:text-/);

  click(hideModelButton);
  assert.equal(visibilityToggledModel, 'm1');
});

test('CaptureModelPanel preserves block/wrapping title button, icon sizes, and visibility toggle', () => {
  const model = { ...fixtureModel('cap1'), name: 'Site Scan' };
  useViewerStore.setState({
    models: new Map([['cap1', model]]),
    activeModelId: 'cap1',
  });

  const container = render(
    <CaptureModelPanel
      model={model}
      title="Models"
      onRemove={() => {}}
      onReload={async (modelId) => ({ ok: true, modelId })}
    />,
  );

  const buttons = Array.from(container.querySelectorAll('button'));
  assert.ok(buttons.length >= 4);

  const inspectButton = buttons[0];
  const inspectClasses = inspectButton.className.trim().split(/\s+/);
  assert.ok(inspectClasses.includes('block'));
  assert.ok(inspectClasses.includes('whitespace-normal'));
  assert.ok(inspectClasses.includes('hover:bg-transparent'));
  assert.ok(!inspectClasses.includes('whitespace-nowrap'));

  const hideButton = buttons[1];
  const hideClasses = hideButton.className.trim().split(/\s+/);
  assert.ok(hideClasses.includes('[&_svg]:size-3.5'));
  assert.ok(!hideClasses.includes('[&_svg]:size-4'));

  click(hideButton);
  assert.equal(useViewerStore.getState().models.get('cap1')?.visible, false);
});

test('StoreyDisplayControls uses shared Input primitive and updates explodedGap', async () => {
  const model = await createTwoStoreyModel('m1');
  useViewerStore.setState({
    models: new Map([['m1', model]]),
    activeModelId: 'm1',
    ifcDataStore: model.ifcDataStore,
    levelDisplayMode: 'exploded',
    explodedGap: 3.5,
  });

  const container = render(
    <TooltipProvider>
      <StoreyDisplayControls />
    </TooltipProvider>,
  );

  const input = container.querySelector<HTMLInputElement>('input[type="number"]');
  assert.ok(input, 'Expected shared <Input type="number"> in exploded mode');
  assert.match(input.className, /\bw-16\b/);
  assert.match(input.className, /\bborder-input\b/);
  assert.match(input.className, /\bfocus-visible:ring-primary\b/);
  assert.equal(input.value, '3.5');

  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, '5');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  assert.equal(useViewerStore.getState().explodedGap, 5);
});
