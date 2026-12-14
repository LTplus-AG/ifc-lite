/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import {
  FLOW_VERSION,
  NodeRegistry,
  runFlow,
  type FlowDocument,
  type NodeDef,
  type ParamDef,
} from '@ifc-lite/flow';
import { createCheckpoint } from '@ifc-lite/flow/checkpoint';
import type { CheckJob, FilenameTagRule } from '@ifc-lite/flow-nodes';
import { BimProvider } from '@/sdk/BimProvider';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render.js';
import { useFlowReview } from '@/lib/flow/review-session';
import type { PlayerField } from '@/lib/flow/player-fields';
import { FlowCodeParam } from './FlowCodeParam.js';
import { FlowExampleGallery } from './FlowExamples.js';
import { FlowFileSlotsEditor } from './FlowFileSlotsEditor.js';
import { FlowFilesField } from './FlowFilesField.js';
import { FlowInspector } from './FlowInspector.js';
import { FlowNodeView } from './FlowNodeView.js';
import { FlowPalette } from './FlowPalette.js';
import { FlowPanel } from './FlowPanel.js';
import { FlowPlayer } from './FlowPlayer.js';
import { FlowPlayerField } from './FlowPlayerField.js';
import { FlowPublishButton } from './FlowPublishButton.js';
import { FlowStartupPreference } from './FlowStartupPreference.js';
import { FlowValuePreview } from './FlowValuePreview.js';
import { CheckJobsEditor } from './automation/CheckJobsEditor.js';
import { DocumentMappingEditor } from './automation/DocumentMappingEditor.js';
import { FilenameRulesEditor } from './automation/FilenameRulesEditor.js';
import { ModelSelectorEditor } from './automation/ModelSelectorEditor.js';
import { TagBindingsEditor } from './automation/TagBindingsEditor.js';

const initialState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  localStorage.clear();
  useFlowReview.setState({ checkpoint: null, values: {}, busy: false, problem: null });
  useViewerStore.setState(initialState, true);
});

const SCALAR_PORT = { kind: 'scalar', access: 'item' } as const;

const TEST_PARAMS: readonly ParamDef[] = [
  { name: 'flag', kind: 'boolean', default: false },
  { name: 'count', kind: 'number', default: 1 },
  { name: 'label', kind: 'string', default: 'hi' },
  { name: 'mode', kind: 'enum', options: ['a', 'b'], default: 'a' },
  { name: 'payload', kind: 'json', default: {} },
];

const TEST_NODE_DEF: NodeDef<unknown> = {
  type: 'test.widget',
  title: 'Test Widget',
  category: 'Test',
  inputs: [{ name: 'inVal', type: SCALAR_PORT }],
  outputs: [{ name: 'outVal', type: SCALAR_PORT }],
  params: TEST_PARAMS,
  capabilities: [],
  tracked: true,
  run: () => ({ outVal: 1 }),
};

const TEST_REGISTRY = new NodeRegistry<unknown>().registerAll([TEST_NODE_DEF]);

function allClassTokens(root: Element): string {
  return Array.from(root.querySelectorAll('[class]')).map((el) => el.className).join(' ');
}

function sampleDoc(): FlowDocument {
  return {
    flowVersion: FLOW_VERSION,
    id: 'doc-1',
    name: 'Flow 1',
    capabilities: [],
    inputs: [{ nodeId: 'n1', param: 'files', label: 'Files', kind: 'files', fileSlots: [{ id: 'slot-1', label: 'IFC', accept: '.ifc', multiple: false, required: true }] }],
    outputs: [],
    nodes: [{ id: 'n1', type: 'test.widget', params: { flag: false, count: 2, label: 'abc', mode: 'a', payload: { k: 1 } } }],
    edges: [],
  };
}

test('FlowNodeView and FlowValuePreview use design tokens instead of hex literals or palette classes', () => {
  const container = render(
    <div>
      <ReactFlowProvider>
        <FlowNodeView
          id="n1"
          type="flow"
          selected={true}
          dragging={false}
          zIndex={0}
          selectable={true}
          deletable={true}
          draggable={true}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          data={{
            nodeId: 'n1',
            type: 'test.widget',
            title: 'Test Widget',
            category: 'Test',
            known: true,
            inputs: TEST_NODE_DEF.inputs,
            outputs: TEST_NODE_DEF.outputs,
            summary: '',
            status: 'ok',
            tracked: true,
            isInput: true,
            isOutput: true,
          }}
        />
      </ReactFlowProvider>
      <FlowValuePreview data={{ kind: 'group', branches: new Map([['branch-a', ['v1']]]) }} />
    </div>,
  );

  const nodeEl = container.querySelector<HTMLElement>('[data-flow-node="n1"]');
  assert.ok(nodeEl, 'Expected [data-flow-node="n1"]');
  assert.match(nodeEl.className, /\bmin-w-37\.5\b/);
  assert.match(nodeEl.className, /\bborder-overlay-accent\b/);
  assert.doesNotMatch(nodeEl.className, /min-w-\[150px\]|#7aa2f7/);

  assert.ok(nodeEl.querySelector('.bg-ok-surface.text-ok'), 'Expected bg-ok-surface text-ok status badge');
  assert.ok(nodeEl.querySelector('.text-overlay-accent'), 'Expected text-overlay-accent tracking badge');
  assert.ok(nodeEl.querySelector('.text-status-warn'), 'Expected text-status-warn input badge');
  assert.ok(nodeEl.querySelector('.text-status-ok'), 'Expected text-status-ok output badge');
  assert.doesNotMatch(allClassTokens(container), /\bemerald-|#7aa2f7|#bb9af7|#e0af68|#9ece6a|#7dcfff|#1a1b26|min-w-\[/);

  const handleEl = container.querySelector<HTMLElement>('.react-flow__handle');
  assert.ok(handleEl, 'Expected ReactFlow Handle');
  assert.equal(handleEl.style.borderWidth, '1px');
  assert.equal(handleEl.style.borderStyle, 'solid');
  assert.equal(handleEl.style.borderColor, 'var(--color-background)');
  assert.ok(container.querySelector('.text-status-info'), 'Expected text-status-info branch label');
});

test('FlowExampleGallery and FlowCodeParam use Button and Textarea primitives with overlay-accent hover', () => {
  let openedDocId: string | null = null;
  const container = render(
    <div>
      <FlowExampleGallery onOpen={(doc) => { openedDocId = doc.id; }} />
      <FlowCodeParam
        def={{ name: 'code', kind: 'code', default: '' }}
        value="return inputs.a;"
        nodeTitle="Script"
        inputNames={['a']}
        outputName="result"
        onChange={() => {}}
      />
    </div>,
  );

  const gallery = container.querySelector('[data-flow-examples]');
  assert.ok(gallery, 'Expected [data-flow-examples] gallery container');
  const exampleButton = gallery.querySelector<HTMLButtonElement>('button');
  assert.ok(exampleButton, 'Expected example card Button');
  const btnClasses = exampleButton.className.trim().split(/\s+/);
  assert.equal(btnClasses.includes('block'), true, 'Expected block class on example card Button');
  assert.equal(btnClasses.includes('whitespace-normal'), true, 'Expected whitespace-normal class on example card Button');
  assert.equal(btnClasses.includes('hover:border-overlay-accent'), true, 'Expected hover:border-overlay-accent on example card Button');
  assert.doesNotMatch(gallery.innerHTML, /#7aa2f7/);
  click(exampleButton);
  assert.ok(openedDocId, 'Expected clicking example card Button to invoke onOpen');

  const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
  assert.ok(textarea, 'Expected shared <Textarea> in FlowCodeParam');
  assert.match(textarea.className, /\bmin-h-0\b/);
  assert.match(textarea.className, /\bshadow-none\b/);

  const expandBtn = container.querySelector<HTMLButtonElement>('button[aria-label]');
  assert.ok(expandBtn, 'Expected expand Button in FlowCodeParam');
  const expandClasses = expandBtn.className.trim().split(/\s+/);
  assert.equal(expandClasses.includes('[&_svg]:size-3'), true, 'Expected [&_svg]:size-3 on expand Button');
  assert.equal(expandClasses.includes('[&_svg]:size-4'), false, 'Expected [&_svg]:size-4 overridden on expand Button');
});

test('FlowPanel, FlowPlayer, FlowPublishButton, and FlowReviewCheckpoint use semantic tokens and shared Buttons', async () => {
  const reviewNode: NodeDef<unknown> = {
    type: 'test.review',
    title: 'Review Node',
    category: 'Test',
    inputs: [],
    outputs: [{ name: 'outVal', type: SCALAR_PORT }],
    params: [],
    capabilities: [],
    review: 'required',
    run: () => ({ outVal: 'ok' }),
  };
  const reviewRegistry = new NodeRegistry<unknown>().registerAll([TEST_NODE_DEF, reviewNode]);
  const doc: FlowDocument = {
    ...sampleDoc(),
    nodes: [{ id: 'n1', type: 'test.review', params: {} }],
  };
  const paused = await runFlow(doc, { registry: reviewRegistry, host: {} });
  const checkpoint = createCheckpoint({
    doc,
    registry: reviewRegistry,
    result: paused,
    sourceDigest: 'src-1',
    now: 1_700_000_000_000,
  });

  useViewerStore.setState({
    savedFlows: [{ doc, updatedAt: 1_700_000_000_000 }],
    activeFlowId: doc.id,
    flowDoc: doc,
    flowView: 'player',
  });
  useFlowReview.setState({ checkpoint, values: {}, busy: false, problem: null });

  const container = render(
    <BimProvider>
      <div>
        <FlowPanel />
        <FlowPublishButton registry={reviewRegistry} lastRun={null} lastError={null} />
        <FlowPlayer registry={reviewRegistry} doc={doc} lastRun={null} lastError={null} />
      </div>
    </BimProvider>,
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

  const fileInput = container.querySelector<HTMLInputElement>('[data-flow-panel] input[type="file"]');
  assert.ok(fileInput, 'Expected <HiddenFileInput> in FlowPanel');
  assert.equal(fileInput.className, 'hidden');
  assert.ok(container.querySelector('[data-flow-panel] select'), 'Expected native <select> in FlowPanel to remain intact');

  const reviewEl = container.querySelector<HTMLElement>('[data-flow-review]');
  assert.ok(reviewEl, 'Expected [data-flow-review] section');
  assert.equal(reviewEl.style.maxHeight, '45%');
  assert.doesNotMatch(reviewEl.className, /max-h-\[45%\]/);
  const reviewButtons = Array.from(reviewEl.querySelectorAll('button'));
  assert.equal(reviewButtons.length, 2, 'Expected Approve and Reject <Button>s inside FlowReviewCheckpoint');

  assert.doesNotMatch(allClassTokens(container), /#9ece6a|#7aa2f7|#e0af68/);
  const buttons = Array.from(container.querySelectorAll('button'));
  const publishBtn = buttons.find((b) => b.className.includes('border-ok-border'));
  assert.ok(publishBtn, 'Expected FlowPublishButton <Button> with border-ok-border');
  assert.match(publishBtn.className, /\btext-ok\b/);
  assert.match(publishBtn.className, /\bdisabled:pointer-events-auto\b/);
  const publishClasses = publishBtn.className.trim().split(/\s+/);
  assert.equal(publishClasses.includes('[&_svg]:size-3'), true, 'Expected [&_svg]:size-3 on FlowPublishButton');
  assert.equal(publishClasses.includes('[&_svg]:size-4'), false, 'Expected [&_svg]:size-4 overridden on FlowPublishButton');

  const primaryButtons = buttons.filter((b) => b.className.includes('border-primary'));
  assert.ok(primaryButtons.length >= 2, 'Expected primary Flow <Button>s');
  for (const btn of primaryButtons) {
    assert.match(btn.className, /\btext-primary\b/);
    assert.match(btn.className, /\bfont-normal\b/);
  }
});

test('FlowPalette, FlowInspector, FlowPlayerField, and FlowStartupPreference use Checkbox, Input, Textarea, and preserved selects', () => {
  const doc = sampleDoc();
  let updatedDoc: FlowDocument = doc;
  let playerChanged: unknown = null;
  useViewerStore.setState({
    savedFlows: [{ doc, updatedAt: 1_700_000_000_000 }],
    activeFlowId: doc.id,
    flowDoc: doc,
  });

  const enumField: PlayerField = {
    key: 'n1.mode',
    input: { nodeId: 'n1', param: 'mode', label: 'Mode', kind: 'enum' },
    paramKind: 'enum',
    options: ['a', 'b'],
    default: 'a',
  };
  const jsonField: PlayerField = {
    key: 'n1.payload',
    input: { nodeId: 'n1', param: 'payload', label: 'Payload', kind: 'scalar' },
    paramKind: 'json',
    options: [],
    default: {},
  };
  const boolField: PlayerField = {
    key: 'n1.flag',
    input: { nodeId: 'n1', param: 'flag', label: 'Flag', kind: 'scalar' },
    paramKind: 'boolean',
    options: [],
    default: false,
  };
  const filesField: PlayerField = {
    key: 'n1.files',
    input: doc.inputs[0],
    paramKind: 'json',
    options: [],
    default: {},
  };

  const container = render(
    <div>
      <FlowPalette registry={TEST_REGISTRY} onAdd={() => {}} />
      <FlowInspector
        doc={doc}
        registry={TEST_REGISTRY}
        nodeId="n1"
        lastRun={null}
        onDocChange={(next) => { updatedDoc = next; }}
        onSelect={() => {}}
      />
      <FlowPlayerField field={enumField} value="a" error={undefined} storeys={[]} onChange={() => {}} />
      <FlowPlayerField field={jsonField} value="{}" error={undefined} storeys={[]} onChange={() => {}} />
      <div data-test-bool-field="">
        <FlowPlayerField field={boolField} value={false} error={undefined} storeys={[]} onChange={(v) => { playerChanged = v; }} />
      </div>
      <FlowFilesField field={filesField} value={{}} onChange={() => {}} />
      <div data-test-startup="">
        <FlowStartupPreference />
      </div>
    </div>,
  );

  assert.doesNotMatch(allClassTokens(container), /#7aa2f7|#e0af68|#9ece6a/);

  const palette = container.querySelector('[data-flow-palette]');
  assert.ok(palette, 'Expected [data-flow-palette] container');
  const paletteItemBtn = palette.querySelector<HTMLButtonElement>('button');
  assert.ok(paletteItemBtn, 'Expected FlowPalette item Button');
  const paletteBtnClasses = paletteItemBtn.className.trim().split(/\s+/);
  assert.equal(paletteBtnClasses.includes('flex'), true, 'Expected flex layout on FlowPalette item Button');
  assert.equal(paletteBtnClasses.includes('inline-flex'), false, 'Expected inline-flex overridden on FlowPalette item Button');

  const inspector = container.querySelector('[data-flow-inspector]');
  assert.ok(inspector, 'Expected [data-flow-inspector] container');
  assert.ok(inspector.querySelectorAll('select').length >= 3, 'Expected native <select>s preserved in FlowInspector');

  const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  assert.ok(checkboxes.length >= 4, 'Expected shared Checkbox elements');
  for (const box of checkboxes) {
    assert.match(box.className, /\bborder-input\b/);
  }
  assert.ok(inspector.querySelector('input[type="checkbox"].accent-status-warn'), 'Expected accent-status-warn on isInput Checkbox');
  assert.ok(inspector.querySelector('input[type="checkbox"].accent-status-ok'), 'Expected accent-status-ok on isOutput Checkbox');

  const paramFlagBox = inspector.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="flag"]');
  assert.ok(paramFlagBox, 'Expected boolean parameter Checkbox in FlowInspector');
  click(paramFlagBox);
  assert.equal(updatedDoc.nodes[0]?.params?.flag, true);

  const playerBoolBox = container.querySelector<HTMLInputElement>('[data-test-bool-field] input[type="checkbox"]');
  assert.ok(playerBoolBox, 'Expected boolean Checkbox in FlowPlayerField');
  click(playerBoolBox);
  assert.equal(playerChanged, true);

  const startupBox = container.querySelector<HTMLInputElement>('[data-test-startup] input[type="checkbox"]');
  assert.ok(startupBox, 'Expected startup preference Checkbox');
  click(startupBox);
  assert.equal(localStorage.length >= 1, true);

  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'));
  assert.ok(inputs.length >= 4, 'Expected shared Input elements');
  for (const inp of inputs) {
    assert.match(inp.className, /\bshadow-none\b/);
  }
  const textareas = Array.from(container.querySelectorAll<HTMLTextAreaElement>('textarea'));
  assert.ok(textareas.length >= 2, 'Expected shared Textarea elements');
  for (const ta of textareas) {
    assert.match(ta.className, /\bmin-h-0\b/);
  }
});

test('Automation editors use Button, Checkbox, Input primitives while preserving native select elements', () => {
  let currentDoc = sampleDoc();
  let jobs: readonly CheckJob[] = [{ id: 'j1', enabled: false, source: { kind: 'embedded', value: null } }];
  let rules: readonly FilenameTagRule[] = [{ operator: 'glob', pattern: '*.ifc', tags: ['Core'] }];

  const container = render(
    <div>
      <FlowFileSlotsEditor doc={currentDoc} nodeId="n1" onChange={(next) => { currentDoc = next; }} />
      <CheckJobsEditor value={jobs} onChange={(next) => { jobs = next; }} slots={['slot-1']} kind="validation" scopeKey="scope" />
      <FilenameRulesEditor value={rules} onChange={(next) => { rules = next; }} filenames={['a.ifc']} />
      <DocumentMappingEditor value={{ name: 'Doc', mappings: [{ blockId: 'b1', jobId: 'j1' }] }} onChange={() => {}} jobIds={['j1']} scopeKey="scope" />
      <ModelSelectorEditor value={{ kind: 'slot', slotId: 'slot-1' }} onChange={() => {}} slots={['slot-1']} label="Model" />
      <TagBindingsEditor referenced={['t1']} value={{ t1: 'Core' }} onChange={() => {}} />
    </div>,
  );

  assert.ok(container.querySelectorAll('select').length >= 4, 'Expected automation <select>s preserved');
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
  assert.ok(buttons.length >= 5, 'Expected at least 5 shared <Button>s in automation editors');
  for (const btn of buttons) {
    assert.match(btn.className, /\bwhitespace-normal\b/);
    assert.match(btn.className, /\bfont-normal\b/);
  }

  const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  assert.equal(checkboxes.length, 4);
  for (const box of checkboxes) {
    assert.match(box.className, /\bborder-input\b/);
  }
  click(checkboxes[0]);
  assert.equal(currentDoc.inputs[0]?.fileSlots?.[0]?.multiple, true);
  click(checkboxes[2]);
  assert.equal(jobs[0]?.enabled, true);
  click(checkboxes[3]);
  assert.equal(rules[0]?.caseSensitive, true);

  const textInputs = Array.from(container.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'));
  assert.ok(textInputs.length >= 6, 'Expected at least 6 shared <Input>s in automation editors');
  for (const inp of textInputs) {
    assert.match(inp.className, /\bshadow-none\b/);
  }
});
