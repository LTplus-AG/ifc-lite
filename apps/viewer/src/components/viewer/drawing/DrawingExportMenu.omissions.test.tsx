/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dimensionGraphics } from '@/lib/drawing2d-markup/dimension-graphics';
import { act } from 'react';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { loadDialogs } from '@/test/dialog-host.js';
import type { DrawingSheet } from '@ifc-lite/drawing-2d';
import { DrawingExportMenu, type DrawingExportMenuProps } from './DrawingExportMenu.js';

afterEach(() => cleanup());

const emptyCounts = { measurements: 0, areas: 0, texts: 0, clouds: 0 };

function props(overrides: Partial<DrawingExportMenuProps> = {}): DrawingExportMenuProps {
  return {
    hasDrawing: true, compact: false,
    onExportSvg: () => {}, onExportDxf: () => {}, onExportPdf: () => {}, onPrint: () => {},
    displayedScale: 100, sheetEnabled: false, activeSheet: null,
    markupCounts: emptyCounts, visibleUnderlayCount: 0,
    ...overrides,
  };
}

function openMenu(): void {
  const trigger = document.body.querySelector<HTMLElement>('button[aria-label="Export"]');
  assert.ok(trigger);
  act(() => { trigger.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
  click(trigger);
}

function selectItem(label: string): void {
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((element) => element.textContent?.includes(label));
  assert.ok(item, `${label} is available from the drawing export menu`);
  click(item);
}

function sheet(): DrawingSheet {
  return {
    id: 'sheet', name: 'Test sheet',
    paper: { id: 'A3', name: 'A3', category: 'ISO', widthMm: 420, heightMm: 297, orientation: 'landscape', defaultMarginMm: 15 },
    frame: {} as DrawingSheet['frame'], titleBlock: {} as DrawingSheet['titleBlock'],
    scaleBar: {} as DrawingSheet['scaleBar'], northArrow: {} as DrawingSheet['northArrow'],
    scale: { name: '1:50', factor: 50, useCase: '' },
    viewportBounds: { x: 0, y: 0, width: 100, height: 100 }, revisions: [],
  };
}

describe('drawing export notices (#5850)', () => {
  it('lists omitted markups while including vector/raster underlays in PDF (#6615)', () => {
    const scales: Array<number | undefined> = [];
    render(<DrawingExportMenu {...props({
      markupCounts: { ...emptyCounts, texts: 1 }, visibleUnderlayCount: 1, visibleRasterReferenceCount: 1,
      onExportPdf: (scale) => scales.push(scale),
    })} />);
    openMenu();
    selectItem('Download PDF');
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? '', /drawing markups/);
    assert.doesNotMatch(dialog.textContent ?? '', /reference underlays/);
    const exportButton = [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Export');
    assert.ok(exportButton);
    click(exportButton);
    assert.deepEqual(scales, [undefined]);
  });

  it('does not claim sheet PDF omits underlays it embeds; the sheet scale stays fixed', () => {
    render(<DrawingExportMenu {...props({ sheetEnabled: true, activeSheet: sheet(), visibleUnderlayCount: 1 })} />);
    openMenu();
    selectItem('Download PDF');
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.doesNotMatch(dialog.textContent ?? '', /will leave out/i);
    assert.match(dialog.textContent ?? '', /Fixed by the active sheet \(1:50\)/);
    assert.equal(dialog.querySelector('[role="combobox"]'), null, 'the sheet cannot offer an ignored scale control');
  });

  it('asks before DXF drops content, and cancellation leaves the exporter untouched', async () => {
    const { ConfirmDialogHost } = await loadDialogs();
    let exports = 0;
    render(<>
      <DrawingExportMenu {...props({
        markupCounts: { ...emptyCounts, texts: 1 }, visibleUnderlayCount: 1, visibleRasterReferenceCount: 1,
        onExportDxf: () => { exports++; },
      })} />
      <ConfirmDialogHost />
    </>);
    openMenu();
    selectItem('Download DXF');
    const first = document.body.querySelector('[role="alertdialog"]');
    assert.ok(first, 'DXF notice is shown before download');
    assert.doesNotMatch(first.textContent ?? '', /drawing markups/);
    assert.match(first.textContent ?? '', /visible PDF\/image reference underlays/);
    assert.equal(exports, 0);
    const cancel = [...first.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Cancel');
    assert.ok(cancel);
    click(cancel);
    assert.equal(exports, 0);

    openMenu();
    selectItem('Download DXF');
    const second = document.body.querySelector('[role="alertdialog"]');
    assert.ok(second);
    const confirm = [...second.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Export anyway');
    assert.ok(confirm);
    click(confirm);
    await waitFor(() => exports === 1, 'confirming exports exactly once');
  });

  it('names dimensions drawn on another cut in the PDF and DXF notices', async () => {
    const { ConfirmDialogHost } = await loadDialogs();
    render(<>
      <DrawingExportMenu {...props({ otherCutDimensionCount: 2 })} />
      <ConfirmDialogHost />
    </>);
    openMenu();
    selectItem('Download PDF');
    const pdfDialog = document.body.querySelector('[role="dialog"]');
    assert.ok(pdfDialog);
    assert.match(pdfDialog.textContent ?? '', /dimensions drawn on another cut/);
    assert.doesNotMatch(pdfDialog.textContent ?? '', /drawing markups/);
    cleanup();

    let exports = 0;
    render(<>
      <DrawingExportMenu {...props({ otherCutDimensionCount: 1, onExportDxf: () => { exports++; } })} />
      <ConfirmDialogHost />
    </>);
    openMenu();
    selectItem('Download DXF');
    const dxfDialog = document.body.querySelector('[role="alertdialog"]');
    assert.ok(dxfDialog, 'DXF asks before leaving out other-cut dimensions');
    assert.match(dxfDialog.textContent ?? '', /leave out dimensions drawn on another cut/);
    assert.equal(exports, 0);
  });

  it('warns before DXF skips a zero-length Distance through the shared graphics path (#10020)', async () => {
    const { ConfirmDialogHost } = await loadDialogs();
    let exports = 0;
    render(<>
      <DrawingExportMenu {...props({
        markupCounts: { ...emptyCounts, measurements: 1 },
        dimensionGraphicsAt: paperScale => [dimensionGraphics({ id: 'zero', a: { x: 2, y: 3 }, b: { x: 2, y: 3 },
          offset: 0, orientation: 'aligned' }, { paperScale, format: () => '0 m' })],
        onExportDxf: () => { exports++; },
      })} />
      <ConfirmDialogHost />
    </>);
    openMenu();
    selectItem('Download DXF');
    const dialog = document.body.querySelector('[role="alertdialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? '', /drawing markups/);
    assert.equal(exports, 0);
    const cancel = [...dialog.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Cancel');
    assert.ok(cancel);
    click(cancel);
    assert.equal(exports, 0);
  });

  for (const item of ['Download SVG', 'Print']) {
    it(`${item} leaves the other-cut notice to the successful handler, with no duplicate prompt (#10020, #10167)`, async () => {
      const { ConfirmDialogHost } = await loadDialogs();
      let exports = 0;
      render(<>
        <DrawingExportMenu {...props({ otherCutDimensionCount: 1,
          markupCounts: { ...emptyCounts, dimensions: 1 }, dimensionGraphicsAt: () => [],
          onExportSvg: () => { exports++; }, onPrint: () => { exports++; },
        })} />
        <ConfirmDialogHost />
      </>);
      openMenu();
      selectItem(item);
      assert.equal(document.body.querySelector('[role="alertdialog"]'), null, 'the handler supplies the single counted other-cut notice');
      assert.equal(exports, 1);
    });
  }

  for (const item of ['Download SVG', 'Print']) {
    it(`${item} warns before the shared rule drops a zero-length dimension (#10020)`, async () => {
      const { ConfirmDialogHost } = await loadDialogs();
      let exports = 0;
      render(<>
        <DrawingExportMenu {...props({
          markupCounts: { ...emptyCounts, measurements: 1 },
          dimensionGraphicsAt: paperScale => [dimensionGraphics({ id: 'zero', a: { x: 0, y: 0 }, b: { x: 0, y: 0 },
            offset: 0, orientation: 'aligned' }, { paperScale, format: () => '0 m' })],
          onExportSvg: () => { exports++; }, onPrint: () => { exports++; },
        })} />
        <ConfirmDialogHost />
      </>);
      openMenu();
      selectItem(item);
      const dialog = document.body.querySelector('[role="alertdialog"]');
      assert.ok(dialog);
      assert.match(dialog.textContent ?? '', /drawing markups/);
      assert.equal(exports, 0);
      const confirm = [...dialog.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Export anyway');
      assert.ok(confirm);
      click(confirm);
      await waitFor(() => exports === 1, 'confirmation invokes the selected output once');
    });
  }

  it('exports immediately when the DXF writer has nothing to omit', () => {
    let exports = 0;
    render(<DrawingExportMenu {...props({ visibleUnderlayCount: 1, onExportDxf: () => { exports++; } })} />);
    openMenu();
    selectItem('Download DXF');
    assert.equal(exports, 1);
    assert.equal(document.body.querySelector('[role="alertdialog"]'), null);
  });
});
