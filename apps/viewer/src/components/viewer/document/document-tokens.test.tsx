/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import '@/test/content-fixture.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { render, click, type, cleanup } from '@/test/render.js';
import { clashDiscussion, seedClashResult, typedReport } from '@/test/ai-report-fixture.js';
import { useViewerStore } from '@/store/index.js';
import { resolveEnglish } from '@/i18n/registry.js';
import { newChartSpec } from '@/lib/charts/presets.js';
import { emptyManualReportBlock } from '@/lib/document/manual-report.js';
import { DOCUMENT_VERSION, type DocumentBlock, type DocumentSpec } from '@/lib/document/types.js';
import type { BindingContext } from '@/lib/document/bindings.js';
import { cancelAssistant } from '@/lib/assistant/conversation.js';
import { prepareReportDraft } from '@/lib/assistant/report-draft.js';
import { DocumentBlockList } from './DocumentBlockList.js';
import { ComposedPageFrame } from './ComposedPageFrame.js';
import { ComposedPageItems } from './ComposedPageItems.js';
import { ManualReportPreview } from './ManualReportPreview.js';
import { BlockEditor } from './BlockEditor.js';
import { TableBlockEditor } from './TableBlockEditor.js';
import { ManualReportPresentation } from './ManualReportBlockEditor.js';
import { OptionalColorPicker } from './OptionalColorPicker.js';
import { PageHeadingEditor } from './PageHeadingEditor.js';
import { DocumentMenu } from './DocumentMenu.js';
import { AiReportRefresh } from './AiReportRefresh.js';
import { DocumentPanel } from './DocumentPanel.js';

const BANNED_TOKEN_RE = /^(?:hover:)?(?:bg|text|border|ring|fill|stroke)-(?:neutral|sky|zinc|slate|amber)-|^(?:w-\[420px\]|max-w-\[190px\]|min-h-\[56px\]|accent-\[#7aa2f7\])$/;

function classTokens(element: Element): string[] {
  return (element.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean);
}

function allClassTokens(root: HTMLElement): string[] {
  const tokens: string[] = [];
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    tokens.push(...classTokens(el));
  }
  return tokens;
}

function assertNoBannedTokens(root: HTMLElement, context: string): void {
  const hits = allClassTokens(root).filter((token) => BANNED_TOKEN_RE.test(token));
  assert.deepEqual(hits, [], `${context}: unexpected legacy palette or arbitrary tokens: ${hits.join(', ')}`);
}

function assertSharedCheckbox(checkbox: HTMLInputElement | null, label: string): HTMLInputElement {
  assert.ok(checkbox !== null, `${label}: expected rendered checkbox`);
  const tokens = classTokens(checkbox);
  assert.ok(tokens.includes('border-input'), `${label}: expected border-input from shared <Checkbox>`);
  assert.ok(tokens.includes('accent-primary'), `${label}: expected accent-primary from shared <Checkbox>`);
  assert.equal(tokens.includes('accent-[#7aa2f7]'), false, `${label}: raw accent-[#7aa2f7] must not appear`);
  return checkbox;
}

function toggleCheckbox(checkbox: HTMLInputElement): void {
  act(() => {
    checkbox.click();
  });
}

const emptyBindings: BindingContext = { models: [], activeModelId: null, today: new Date(0) };

const initialStore = useViewerStore.getState();

afterEach(() => {
  cleanup();
  cancelAssistant();
  useViewerStore.setState(initialStore, true);
  localStorage.clear();
});

describe('Document panel UI token & primitive convergence', () => {
  it('converges DocumentBlockList buttons, selection ring, drop zone, and Checkbox while preserving move select', () => {
    const doc: DocumentSpec = {
      version: DOCUMENT_VERSION,
      id: 'doc-list',
      name: 'List test',
      page: { size: 'A4', orientation: 'portrait' },
      blocks: [
        { kind: 'text', id: 'b1', style: 'body', text: 'First block' },
        { kind: 'text', id: 'b2', style: 'body', text: 'Second block' },
      ],
    };
    const moved: Array<{ ids: string[]; before: string | null }> = [];
    const toggled: string[] = [];

    const ui = render(
      <DocumentBlockList
        document={doc}
        selected={new Set(['b1'])}
        onToggle={(id) => toggled.push(id)}
        onSelectOnly={() => {}}
        onMove={(ids, before) => {
          moved.push({ ids: [...ids], before });
          return true;
        }}
      >
        {(block) => <div data-child-block={block.id} />}
      </DocumentBlockList>,
    );

    const toolbar = ui.querySelector('[data-block-selection-toolbar]');
    assert.ok(toolbar !== null, 'Expected selection toolbar');
    const select = toolbar.querySelector('select');
    assert.ok(select !== null, 'Expected preserved native <select> in selection toolbar');

    const moveBottomButton = Array.from(toolbar.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Move to bottom',
    );
    assert.ok(moveBottomButton !== undefined, 'Expected move-to-bottom <Button>');
    const moveTokens = classTokens(moveBottomButton);
    assert.ok(moveTokens.includes('font-normal'), 'move-to-bottom button preserves font-normal');
    assert.ok(moveTokens.includes('border-border'), 'move-to-bottom button preserves border-border');
    assert.ok(moveTokens.includes('hover:bg-muted'), 'move-to-bottom button uses hover:bg-muted');
    assert.ok(moveTokens.includes('hover:text-foreground'), 'move-to-bottom button overrides ghost hover:text-accent-foreground');
    assert.equal(moveTokens.includes('hover:text-accent-foreground'), false, 'ghost hover:text-accent-foreground must not leak');

    click(moveBottomButton);
    assert.deepEqual(moved, [{ ids: ['b1'], before: null }]);

    const dragHandle = ui.querySelector<HTMLButtonElement>('[data-block-list-item="b1"] button[draggable="true"]');
    assert.ok(dragHandle !== null, 'Expected draggable handle <Button>');
    const dragTokens = classTokens(dragHandle);
    assert.ok(dragTokens.includes('[&_svg]:size-3.5'), 'drag handle overrides Button default icon size to 3.5');
    assert.ok(dragTokens.includes('hover:text-foreground'), 'drag handle keeps hover:text-foreground');
    assert.equal(dragTokens.includes('[&_svg]:size-4'), false, 'Button default [&_svg]:size-4 must be overridden');
    assert.equal(dragTokens.includes('hover:text-accent-foreground'), false, 'drag handle must not leak hover:text-accent-foreground');

    const selectedItem = ui.querySelector('[data-block-list-item="b1"]');
    assert.ok(selectedItem !== null, 'Expected first block list item');
    assert.ok(classTokens(selectedItem).includes('ring-primary'), 'selected block uses semantic ring-primary');
    assert.equal(classTokens(selectedItem).includes('ring-sky-500'), false, 'legacy ring-sky-500 must be gone');

    const dropEnd = ui.querySelector('[data-block-drop-end]');
    assert.ok(dropEnd !== null, 'Expected drop-end target');
    assert.ok(classTokens(dropEnd).includes('border-border'), 'idle drop-end uses border-border');

    const checkbox = assertSharedCheckbox(ui.querySelector('[data-block-list-item="b1"] input[type="checkbox"]'), 'DocumentBlockList');
    toggleCheckbox(checkbox);
    assert.deepEqual(toggled, ['b1']);

    let spaceInitialPrevented = false;
    act(() => {
      const ev = new window.KeyboardEvent('keydown', { key: ' ', repeat: false, bubbles: true, cancelable: true });
      checkbox.dispatchEvent(ev);
      spaceInitialPrevented = ev.defaultPrevented;
    });
    assert.equal(spaceInitialPrevented, true, 'initial Space keydown calls preventDefault');
    assert.deepEqual(toggled, ['b1', 'b1'], 'initial Space keydown toggles selection once');

    let spaceRepeatPrevented = false;
    act(() => {
      const ev = new window.KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true, cancelable: true });
      checkbox.dispatchEvent(ev);
      spaceRepeatPrevented = ev.defaultPrevented;
    });
    assert.equal(spaceRepeatPrevented, true, 'repeated Space keydown still prevents page scroll');
    assert.deepEqual(toggled, ['b1', 'b1'], 'repeated Space keydown does not re-toggle selection');

    assertNoBannedTokens(ui, 'DocumentBlockList');
  });

  it('converges ComposedPageFrame and ComposedPageItems preview tokens and longhand table styles', () => {
    const failedUrl = 'data:image/png;base64,bad';
    const frameUi = render(
      <ComposedPageFrame
        items={[{ kind: 'image', band: 'heading', dataUrl: failedUrl, x: 10, y: 10, w: 40, h: 20 }]}
        scale={1}
        pending={false}
        preparing="…"
        imageError="Logo error"
        failures={new Set([failedUrl])}
        onImageSize={() => {}}
        onImageError={() => {}}
      />,
    );
    const logoFallback = frameUi.querySelector('[data-page-logo="heading"]');
    assert.ok(logoFallback !== null, 'Expected failed page logo fallback');
    assert.ok(classTokens(logoFallback).includes('border-line-strong'), 'logo fallback uses border-line-strong');
    assert.ok(classTokens(logoFallback).includes('document-preview-muted'), 'logo fallback uses document-preview-muted');
    assertNoBannedTokens(frameUi, 'ComposedPageFrame');

    const blocks = new Map<string, DocumentBlock>([
      ['b-text', { kind: 'text', id: 'b-text', style: 'body', text: 'Alpha Beta' }],
      ['b-empty', { kind: 'text', id: 'b-empty', style: 'body', text: '   ' }],
      ['b-img', { kind: 'image', id: 'b-img', dataUrl: '', height: 60, align: 'left' }],
      ['b-topic', { kind: 'topic', id: 'b-topic', guid: 't1', snapshot: true }],
      [
        'b-table',
        {
          kind: 'table',
          id: 'b-table',
          source: { kind: 'validation', ruleId: undefined, rows: 'failed', columns: ['name'] },
        },
      ],
    ]);
    const selected: string[] = [];

    const itemsUi = render(
      <ComposedPageItems
        page={{
          index: 0,
          blockIds: ['b-text', 'b-img', 'b-topic', 'b-table'],
          items: [
            {
              kind: 'text',
              x: 20,
              y: 40,
              size: 10,
              bold: false,
              gray: 20,
              text: 'Alpha Beta',
              bindingMarks: [
                { start: 0, end: 5, unresolved: true, tooltip: 'Missing' },
                { start: 6, end: 10, unresolved: false, tooltip: 'Resolved' },
              ],
            },
            { kind: 'image', blockId: 'b-img', x: 20, y: 60, w: 80, h: 40 },
            { kind: 'snapshot', blockId: 'b-topic', x: 20, y: 110, w: 80, h: 40 },
            {
              kind: 'table',
              blockId: 'b-table',
              x: 20,
              y: 160,
              w: 200,
              columns: [{ label: 'Name', width: 200, align: 'left' }],
              rows: [
                { role: 'group', cells: ['Group'] },
                { role: 'row', cells: ['Wall 1'] },
              ],
            },
          ],
          emptyBlocks: [{ blockId: 'b-empty', x: 20, y: 200, w: 120, h: 20 }],
        }}
        blocks={blocks}
        aggregations={new Map()}
        chartMessages={new Map()}
        topics={new Map()}
        scale={1}
        measure={(value, size) => value.length * size * 0.5}
        labels={resolveEnglish}
        selectedBlockIds={new Set(['b-text'])}
        onSelectBlock={(id) => selected.push(id)}
        onImageSize={() => {}}
        imageFailures={new Set()}
        onImageError={() => {}}
      />,
    );

    const selectedBlock = itemsUi.querySelector('[data-preview-block="b-text"]');
    assert.ok(selectedBlock !== null, 'Expected selected preview text block');
    const previewTokens = classTokens(selectedBlock);
    assert.ok(previewTokens.includes('ring-primary'), 'selected preview block uses ring-primary');
    assert.ok(previewTokens.includes('hover:ring-primary/50'), 'preview block hover uses hover:ring-primary/50');
    assert.equal(previewTokens.includes('ring-sky-500'), false, 'legacy ring-sky-500 must be gone');
    assert.equal(previewTokens.includes('hover:ring-sky-300'), false, 'legacy hover:ring-sky-300 must be gone');

    click(selectedBlock);
    assert.deepEqual(selected, ['b-text']);

    const unresolvedMark = itemsUi.querySelector('mark[data-unresolved]');
    assert.ok(unresolvedMark !== null, 'Expected unresolved binding mark');
    const unresolvedTokens = classTokens(unresolvedMark);
    assert.ok(unresolvedTokens.includes('bg-warn-surface'), 'unresolved mark uses bg-warn-surface');
    assert.ok(unresolvedTokens.includes('text-warn'), 'unresolved mark uses text-warn');
    assert.ok(unresolvedTokens.includes('underline'), 'unresolved mark includes underline distinction');
    assert.ok(unresolvedTokens.includes('decoration-dashed'), 'unresolved mark uses dashed underline distinction');
    assert.ok(unresolvedTokens.includes('decoration-warn-border'), 'unresolved mark uses warn-border decoration color');

    const resolvedSpan = itemsUi.querySelector('span[title="Resolved"]');
    assert.ok(resolvedSpan !== null, 'Expected resolved binding span');
    assert.ok(classTokens(resolvedSpan).includes('bg-info-surface'), 'resolved binding uses bg-info-surface');

    const emptyTextSpan = itemsUi.querySelector('[data-preview-block="b-empty"] [data-block-text] > span');
    assert.ok(emptyTextSpan !== null, 'Expected empty text placeholder');
    assert.ok(classTokens(emptyTextSpan).includes('document-preview-muted'), 'empty text placeholder uses document-preview-muted');

    const emptyImageSpan = itemsUi.querySelector('[data-preview-block="b-img"] span.border-dashed');
    assert.ok(emptyImageSpan !== null, 'Expected empty image placeholder');
    assert.ok(classTokens(emptyImageSpan).includes('border-line-strong'), 'empty image uses border-line-strong');
    assert.ok(classTokens(emptyImageSpan).includes('document-preview-muted'), 'empty image uses document-preview-muted');

    const snapshotSpan = itemsUi.querySelector('[data-preview-block="b-topic"] span.border-dashed');
    assert.ok(snapshotSpan !== null, 'Expected snapshot placeholder');
    assert.ok(classTokens(snapshotSpan).includes('border-line-strong'), 'snapshot placeholder uses border-line-strong');
    assert.ok(classTokens(snapshotSpan).includes('document-preview-muted'), 'snapshot placeholder uses document-preview-muted');

    const groupRow = itemsUi.querySelector<HTMLTableRowElement>('tr[data-role="group"]');
    assert.ok(groupRow !== null, 'Expected group table row');
    assert.equal(groupRow.style.backgroundColor, 'var(--color-muted)', 'group row uses CSS var(--color-muted)');

    const cell = itemsUi.querySelector<HTMLTableCellElement>('tbody td');
    assert.ok(cell !== null, 'Expected data table cell');
    assert.equal(cell.style.borderColor, 'var(--color-border)', 'table cell border uses longhand var(--color-border)');
    assert.equal(cell.style.borderStyle, 'solid', 'table cell border keeps solid style');

    assertNoBannedTokens(itemsUi, 'ComposedPageItems');
  });

  it('converges ManualReportPreview ink, borders, and muted classes', () => {
    const emptyBlock = emptyManualReportBlock('m-empty', new Date(0));
    const emptyUi = render(<ManualReportPreview block={emptyBlock} />);
    const emptyPlaceholder = Array.from(emptyUi.querySelectorAll('div')).find((el) =>
      classTokens(el).includes('border-dashed'),
    );
    assert.ok(emptyPlaceholder !== undefined, 'Expected empty groups dashed placeholder');
    assert.ok(classTokens(emptyPlaceholder).includes('border-line-strong'), 'empty manual report uses border-line-strong');
    assert.ok(classTokens(emptyPlaceholder).includes('document-preview-muted'), 'empty manual report uses document-preview-muted');
    assertNoBannedTokens(emptyUi, 'ManualReportPreview empty');

    const populated = {
      ...emptyManualReportBlock('m-pop', new Date(0)),
      checklistName: 'Handover QA',
      summary: { total: 2, pass: 1, fail: 0, warning: 0, unanswered: 1 },
      groups: [
        { id: 'g-empty', name: 'Empty Group', counts: { total: 0, pass: 0, fail: 0, warning: 0, unanswered: 0 }, items: [] },
        {
          id: 'g-full',
          name: 'Fire doors',
          counts: { total: 1, pass: 1, fail: 0, warning: 0, unanswered: 0 },
          items: [{ id: 'i1', text: 'Check seal', description: 'Verify rating', comment: 'Inspected', status: 'pass' as const }],
        },
      ],
    };
    const ui = render(<ManualReportPreview block={populated} />);

    const benchmarks = ui.querySelector('[data-manual-report-benchmarks]');
    assert.ok(benchmarks !== null, 'Expected benchmarks summary card');
    assert.ok(classTokens(benchmarks).includes('border-border'), 'benchmarks card uses border-border');
    assert.ok(classTokens(benchmarks).includes('bg-muted'), 'benchmarks card uses bg-muted');

    const ringText = benchmarks.querySelector('svg text');
    assert.ok(ringText !== null, 'Expected ManualValidationRing SVG text');
    assert.ok(classTokens(ringText).includes('fill-foreground'), 'ring SVG text uses fill-foreground');
    assert.equal(classTokens(ringText).includes('fill-neutral-900'), false, 'legacy fill-neutral-900 must be gone');

    const groupSections = ui.querySelectorAll('section');
    assert.equal(groupSections.length, 2, 'Expected two rendered group sections');
    for (const section of groupSections) {
      assert.ok(classTokens(section).includes('border-border'), 'group section uses border-border');
    }

    const mutedNodes = ui.querySelectorAll('.document-preview-muted');
    assert.equal(mutedNodes.length, 10, 'expected exact 10 muted nodes (stamp, 4 legend items, 2 group progress, empty group, description, comment)');
    assert.ok(Array.from(mutedNodes).some((el) => el.textContent === 'Verify rating'), 'item description carries document-preview-muted');
    assert.ok(Array.from(mutedNodes).some((el) => el.textContent === 'Inspected'), 'item comment carries document-preview-muted');
    assert.ok(Array.from(mutedNodes).some((el) => el.textContent === 'No checks in this group yet.'), 'empty group placeholder carries document-preview-muted');

    assertNoBannedTokens(ui, 'ManualReportPreview populated');
  });

  it('converges BlockEditor, TableBlockEditor, ManualReportPresentation, OptionalColorPicker, PageHeadingEditor, DocumentMenu, AiReportRefresh, and DocumentPanel', () => {
    const textUi = render(
      <BlockEditor
        block={{ kind: 'text', id: 't1', style: 'body', text: 'Hello' }}
        index={0}
        count={1}
        bindings={emptyBindings}
        topics={new Map()}
        charts={[]}
        idsValidationReport={null}
        onChange={() => {}}
        onMove={() => {}}
        onCopy={() => {}}
        onRemove={() => {}}
      />,
    );
    const textarea = textUi.querySelector('textarea');
    assert.ok(textarea !== null, 'Expected shared <Textarea> in TextEditor');
    assert.ok(classTokens(textarea).includes('min-h-14'), 'Textarea uses canonical min-h-14');
    assert.ok(classTokens(textarea).includes('shadow-none'), 'Textarea clears default shadow via shadow-none');
    assert.equal(classTokens(textarea).includes('min-h-[56px]'), false, 'arbitrary min-h-[56px] must be gone');
    const pickerSelects = textUi.querySelectorAll('select');
    assert.ok(pickerSelects.length >= 2, 'Expected preserved FieldPicker and font <select> controls');
    const fieldSelect = Array.from(pickerSelects).find((s) => classTokens(s).includes('max-w-47.5'));
    assert.ok(fieldSelect !== undefined, 'FieldPicker select uses canonical max-w-47.5');
    assertNoBannedTokens(textUi, 'BlockEditor text');

    const imgUi = render(
      <BlockEditor
        block={{ kind: 'image', id: 'img1', dataUrl: '', height: 80, align: 'left' }}
        index={0}
        count={1}
        bindings={emptyBindings}
        topics={new Map()}
        charts={[]}
        idsValidationReport={null}
        onChange={() => {}}
        onMove={() => {}}
        onCopy={() => {}}
        onRemove={() => {}}
      />,
    );
    const imageFileInput = imgUi.querySelector<HTMLInputElement>('[data-image-input]');
    assert.ok(imageFileInput !== null, 'Expected HiddenFileInput [data-image-input]');
    assert.equal(imageFileInput.type, 'file', '[data-image-input] keeps type="file"');
    assert.equal(imageFileInput.className, 'hidden', '[data-image-input] keeps HiddenFileInput className="hidden"');
    const heightInput = imgUi.querySelector<HTMLInputElement>('input[type="number"][aria-label*="height" i]');
    assert.ok(heightInput !== null, 'Expected image height <Input type="number">');
    assert.ok(classTokens(heightInput).includes('shadow-none'), 'image height <Input> overrides shadow-none');
    const captionInput = imgUi.querySelector<HTMLInputElement>('input[aria-label*="caption" i]');
    assert.ok(captionInput !== null, 'Expected image caption <Input>');
    assert.ok(classTokens(captionInput).includes('w-auto'), 'flex-1 image caption <Input> overrides w-full with w-auto');
    assert.ok(classTokens(captionInput).includes('flex-1'), 'image caption <Input> keeps flex-1');
    assertNoBannedTokens(imgUi, 'BlockEditor image');

    const chartChanges: DocumentBlock[] = [];
    const chartUi = render(
      <BlockEditor
        block={{ kind: 'chart', id: 'c1', chart: newChartSpec(), snapshot: false }}
        index={0}
        count={1}
        bindings={emptyBindings}
        topics={new Map()}
        charts={[]}
        idsValidationReport={null}
        onChange={(next) => chartChanges.push(next)}
        onMove={() => {}}
        onCopy={() => {}}
        onRemove={() => {}}
      />,
    );
    const chartCheck = assertSharedCheckbox(chartUi.querySelector('input[type="checkbox"]'), 'BlockEditor chart');
    toggleCheckbox(chartCheck);
    assert.equal(chartChanges.length, 1, 'chart snapshot checkbox calls onChange');
    assert.equal(chartChanges[0].kind === 'chart' && chartChanges[0].snapshot, true, 'chart snapshot toggled true');
    assertNoBannedTokens(chartUi, 'BlockEditor chart');

    const recordedChartUi = render(
      <BlockEditor
        block={{
          kind: 'chart',
          id: 'c-rec',
          chart: { ...newChartSpec(), source: 'compare', comparisonId: 'cmp-1' },
          snapshot: true,
        }}
        index={0}
        count={1}
        bindings={emptyBindings}
        topics={new Map()}
        charts={[]}
        idsValidationReport={null}
        onChange={() => {}}
        onMove={() => {}}
        onCopy={() => {}}
        onRemove={() => {}}
      />,
    );
    const recordedCheck = assertSharedCheckbox(recordedChartUi.querySelector('input[type="checkbox"]'), 'BlockEditor recorded chart');
    assert.equal(recordedCheck.disabled, true, 'recorded chart disables snapshot Checkbox');
    assert.equal(recordedCheck.checked, false, 'recorded chart unchecks snapshot Checkbox');

    const topicChanges: DocumentBlock[] = [];
    const topicUi = render(
      <BlockEditor
        block={{ kind: 'topic', id: 'tp1', guid: 'topic-guid', snapshot: false }}
        index={0}
        count={1}
        bindings={emptyBindings}
        topics={new Map()}
        charts={[]}
        idsValidationReport={null}
        onChange={(next) => topicChanges.push(next)}
        onMove={() => {}}
        onCopy={() => {}}
        onRemove={() => {}}
      />,
    );
    const topicCheck = assertSharedCheckbox(topicUi.querySelector('input[type="checkbox"]'), 'BlockEditor topic');
    toggleCheckbox(topicCheck);
    assert.equal(topicChanges.length, 1, 'topic snapshot checkbox calls onChange');
    assert.equal(topicChanges[0].kind === 'topic' && topicChanges[0].snapshot, true, 'topic snapshot toggled true');
    assertNoBannedTokens(topicUi, 'BlockEditor topic');

    const idsChanges: DocumentBlock[] = [];
    const idsUi = render(
      <BlockEditor
        block={{
          kind: 'ids-report',
          id: 'ids1',
          sourceName: 'IDS Delivery',
          generatedAt: new Date(0).toISOString(),
          variant: 'compact',
          summary: { checked: 1, passed: 1, failed: 0, passRate: 100 },
          checks: [],
        }}
        index={0}
        count={1}
        bindings={emptyBindings}
        topics={new Map()}
        charts={[]}
        idsValidationReport={null}
        onChange={(next) => idsChanges.push(next)}
        onMove={() => {}}
        onCopy={() => {}}
        onRemove={() => {}}
      />,
    );
    const idsChecks = idsUi.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    assert.equal(idsChecks.length, 3, 'Expected three shared Checkboxes for compact ids-report');
    for (const cb of idsChecks) assertSharedCheckbox(cb, 'BlockEditor ids-report');
    toggleCheckbox(idsChecks[0]);
    assert.equal(idsChanges.length, 1, 'ids-report specificationsOnly Checkbox calls onChange');
    assert.equal(idsChanges[0].kind === 'ids-report' && idsChanges[0].specificationsOnly, true, 'specificationsOnly toggled true');
    assertNoBannedTokens(idsUi, 'BlockEditor ids-report');

    const tableChanges: DocumentBlock[] = [];
    const tableUi = render(
      <TableBlockEditor
        block={{
          kind: 'table',
          id: 'tb1',
          source: { kind: 'validation', ruleId: undefined, rows: 'failed', columns: ['name'] },
        }}
        onChange={(next) => tableChanges.push(next)}
      />,
    );
    const tableCaption = tableUi.querySelector<HTMLInputElement>('input[aria-label*="caption" i]');
    assert.ok(tableCaption !== null, 'Expected TableBlockEditor caption <Input>');
    assert.ok(classTokens(tableCaption).includes('w-auto'), 'TableBlockEditor caption uses w-auto');
    assert.ok(classTokens(tableCaption).includes('shadow-none'), 'TableBlockEditor caption uses shadow-none');
    const tableCols = tableUi.querySelectorAll<HTMLInputElement>('[data-table-columns] input[type="checkbox"]');
    assert.ok(tableCols.length > 0, 'Expected validation table column Checkboxes');
    assertSharedCheckbox(tableCols[0], 'TableBlockEditor');
    toggleCheckbox(tableCols[tableCols.length - 1]);
    assert.equal(tableChanges.length, 1, 'TableBlockEditor column checkbox toggles source columns');
    assertNoBannedTokens(tableUi, 'TableBlockEditor');

    const manualChanges: DocumentBlock[] = [];
    const manualUi = render(
      <ManualReportPresentation
        block={emptyManualReportBlock('mr1', new Date(0))}
        onChange={(next) => manualChanges.push(next)}
      />,
    );
    const manualChecks = manualUi.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    assert.equal(manualChecks.length, 2, 'Expected two shared Checkboxes in ManualReportPresentation');
    for (const cb of manualChecks) assertSharedCheckbox(cb, 'ManualReportPresentation');
    toggleCheckbox(manualChecks[0]);
    assert.equal(manualChanges.length, 1, 'ManualReportPresentation Checkbox fires onChange');

    const colorValues: Array<string | undefined> = [];
    const colorUi = render(
      <OptionalColorPicker
        label="Heading colour"
        resetLabel="Reset heading colour"
        value="#112233"
        defaultValue="#000000"
        onChange={(v) => colorValues.push(v)}
      />,
    );
    const colorInput = colorUi.querySelector<HTMLInputElement>('input[type="color"]');
    assert.ok(colorInput !== null, 'Expected shared <Input type="color">');
    assert.ok(classTokens(colorInput).includes('h-6'), 'color <Input> preserves h-6');
    assert.ok(classTokens(colorInput).includes('w-8'), 'color <Input> preserves w-8');
    assert.ok(classTokens(colorInput).includes('border-border'), 'color <Input> uses border-border');
    assert.ok(classTokens(colorInput).includes('shadow-none'), 'color <Input> clears shadow-none');
    const resetColorBtn = colorUi.querySelector<HTMLButtonElement>('button[aria-label="Reset heading colour"]');
    assert.ok(resetColorBtn !== null, 'Expected color reset Button');
    click(resetColorBtn);
    assert.deepEqual(colorValues, [undefined], 'OptionalColorPicker reset clears override');

    const baseDoc: DocumentSpec = {
      version: DOCUMENT_VERSION,
      id: 'panel-doc',
      name: 'Panel doc',
      page: { size: 'A4', orientation: 'portrait' },
      blocks: [{ kind: 'text', id: 'txt1', style: 'body', text: 'Body' }],
    };
    const headingChanges: DocumentSpec[] = [];
    const headingUi = render(<PageHeadingEditor document={baseDoc} onChange={(next) => headingChanges.push(next)} />);
    const headingText = headingUi.querySelector<HTMLInputElement>('input[aria-label="Page heading text"]');
    assert.ok(headingText !== null, 'Expected PageHeadingEditor text <Input>');
    assert.ok(classTokens(headingText).includes('shadow-none'), 'PageHeadingEditor text <Input> clears shadow-none');
    const headingLogo = headingUi.querySelector<HTMLInputElement>('input[type="file"][aria-label*="logo" i]');
    assert.ok(headingLogo !== null, 'Expected PageHeadingEditor logo <Input type="file">');
    const logoTokens = classTokens(headingLogo);
    assert.ok(logoTokens.includes('file:rounded'), 'logo <Input type="file"> rounds file button to match field');
    assert.ok(logoTokens.includes('file:text-xs'), 'logo <Input type="file"> overrides file:text-xs');
    assert.ok(logoTokens.includes('file:border'), 'logo <Input type="file"> overrides file:border');
    assert.ok(logoTokens.includes('file:border-border'), 'logo <Input type="file"> overrides file:border-border');
    assert.ok(logoTokens.includes('file:bg-muted'), 'logo <Input type="file"> overrides file:bg-muted');
    assert.ok(logoTokens.includes('file:font-normal'), 'logo <Input type="file"> overrides file:font-normal');
    assert.equal(logoTokens.includes('file:text-sm'), false, 'default Input file:text-sm must be overridden');
    assert.equal(logoTokens.includes('file:border-0'), false, 'default Input file:border-0 must be overridden');

    const headingCheckboxes = headingUi.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    assert.equal(headingCheckboxes.length, 4, 'Expected date + page-numbers Checkboxes for both heading and footer');
    for (const cb of headingCheckboxes) {
      assertSharedCheckbox(cb, 'PageHeadingEditor');
      assert.ok((cb.getAttribute('aria-label') ?? '').length > 0, 'PageHeadingEditor Checkbox preserves aria-label');
    }
    const dateCheckbox = headingCheckboxes[0];
    toggleCheckbox(dateCheckbox);
    assert.equal(headingChanges.length, 1, 'PageHeadingEditor Checkbox triggers document update');
    type(headingText, 'Updated heading');
    assert.equal(headingChanges.length, 2, 'PageHeadingEditor Input triggers document update');

    const menuUi = render(
      <DocumentMenu document={baseDoc} onUpsert={() => {}} onDelete={() => {}} onActivate={() => {}} />,
    );
    const importInput = menuUi.querySelector<HTMLInputElement>('[data-document-import]');
    assert.ok(importInput !== null, 'Expected HiddenFileInput [data-document-import]');
    assert.equal(importInput.type, 'file', '[data-document-import] keeps type="file"');
    assert.equal(importInput.className, 'hidden', '[data-document-import] keeps HiddenFileInput className="hidden"');

    // Verify AiReportRefresh conflict checkbox uses shared Checkbox and toggles replace selection.
    clashDiscussion(
      typedReport('## Summary\nConflict test [E1].', [
        { text: 'c0 overlaps.', facts: [{ citation: 'E1', field: 'distance', value: -20, unit: 'mm' }] },
        { text: 'c2 overlaps.', facts: [{ citation: 'E3', field: 'distance', value: -0.05, unit: 'm' }] },
      ]),
    );
    const aiSaved = prepareReportDraft('AI report').document;
    const editedDoc: DocumentSpec = {
      ...aiSaved,
      blocks: aiSaved.blocks.map((b) =>
        b.kind === 'text' && b.aiProvenance?.slot === 'claim-facts:C2' ? { ...b, text: 'Human edit' } : b,
      ),
    };
    seedClashResult([-0.02, -0.035, -0.06], [2, 0]);
    const aiChanges: DocumentSpec[] = [];
    const aiUi = render(<AiReportRefresh document={editedDoc} onChange={(next) => aiChanges.push(next)} />);
    const refreshBtn = aiUi.querySelector<HTMLButtonElement>('button');
    assert.ok(refreshBtn !== null, 'Expected AiReportRefresh button');
    click(refreshBtn);
    const conflictCheckbox = assertSharedCheckbox(
      aiUi.querySelector('[data-conflict] input[type="checkbox"]'),
      'AiReportRefresh conflict',
    );
    const describedById = conflictCheckbox.getAttribute('aria-describedby') ?? '';
    assert.ok(describedById.length > 0, 'AiReportRefresh conflict Checkbox preserves aria-describedby');
    const describedParagraph = aiUi.querySelector(`p[id="${describedById}"]`);
    assert.ok(describedParagraph !== null, 'aria-describedby points to conflict text paragraph');
    assert.equal(describedParagraph.textContent, 'Human edit', 'aria-describedby targets the edited conflict text');
    assert.equal(conflictCheckbox.checked, false, 'human edit kept unchecked by default');
    toggleCheckbox(conflictCheckbox);
    assert.equal(conflictCheckbox.checked, true, 'conflict Checkbox toggles checked state');
    const applyBtn = aiUi.querySelector<HTMLButtonElement>('button');
    assert.ok(applyBtn !== null, 'Expected AiReportRefresh apply Button');
    click(applyBtn);
    assert.equal(aiChanges.length, 1, 'applying refresh after Checkbox toggle calls onChange');
    const replacedBlock = aiChanges[0].blocks.find(
      (b) => b.kind === 'text' && b.aiProvenance?.slot === 'claim-facts:C2',
    );
    assert.ok(replacedBlock !== undefined && replacedBlock.kind === 'text', 'Expected refreshed claim-facts:C2 block');
    assert.notEqual(replacedBlock.text, 'Human edit', 'replace Checkbox overwrote conflicting human edit on apply');
    assert.match(replacedBlock.text, /value differs/, 'refreshed block contains regenerated claim evidence');

    useViewerStore.setState({
      documents: [baseDoc],
      activeDocumentId: baseDoc.id,
      models: new Map(),
      activeModelId: null,
      dashboards: [],
      listDefinitions: [],
      bcfProject: null,
      idsValidationReport: null,
      selectedEntityIds: new Set(),
    });
    const panelUi = render(<DocumentPanel />);
    const blocksPane = panelUi.querySelector('[data-document-blocks]');
    assert.ok(blocksPane !== null, 'Expected DocumentPanel blocks pane');
    assert.ok(classTokens(blocksPane).includes('w-105'), 'blocks pane uses canonical w-105');
    assert.equal(classTokens(blocksPane).includes('w-[420px]'), false, 'arbitrary w-[420px] must be gone');
    assertNoBannedTokens(panelUi, 'DocumentPanel');
  });
});
