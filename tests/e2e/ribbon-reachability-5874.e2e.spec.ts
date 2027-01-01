/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #5874: every desktop command remains reachable after retiring the classic bar. */
import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 900 } });

const TAB_BUTTON_COUNTS = [
  ['File', 15], // Model, Federation (Reposition + setup/tags), IFC split + everyday exports + More formats (incl. #12437, #12438). Help is in the header
  ['Home', 11], // Select #1, Walk split button, Measure/Section/Floor plan/Annotate, Home/Fit all/Show all/Color by
  ['View', 19], // Camera (Orthographic, Views menu, 2x2 zoom/rotate), Display (incl. Sun study), Site (incl. Site panel), Structural menu, Interface
  ['Elements', 14], // Selection-first (Isolate/Hide/Frame/Show all + Transparent/Opacity/Reset transparency #13179 + Copy/Actions), Visibility + Tree view menu
  ['Analyze', 20], // Browse panels + 1:1 PANEL_GROUPS shortcuts (incl. BCF Topics in Check, Lists in Quantify, IDS Studio, and Solar analysis)
  ['Author', 8], // Edit (Change sets/Changes; Undo/Redo are in the header), Surface, Definitions, Properties, Customize (Extensions + Profiles). Model stays in tab row (#9296).
] as const;

// A ribbon change edits only its tab's count above; the total follows.
const BROWSE_PANELS_TRIGGERS = 1; // Analyze content trigger, not a command (#5873)
const HEADER_COMMANDS = 1; // Settings in the persistent header (#5857)
const RIBBON_COMMAND_TOTAL = TAB_BUTTON_COUNTS.reduce((total, [, count]) => total + count, 0)
  - BROWSE_PANELS_TRIGGERS + HEADER_COMMANDS;

test(`authored IFC keeps all ${RIBBON_COMMAND_TOTAL} ribbon commands and panel browser reachable at 1280px (#5874, #5778)`, async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem('ifclite.extensions.privacy-disclosure.v2', 'e2e acknowledged');
  });
  await page.goto('/?model=/samples/building-architecture.ifc');
  await page.waitForFunction(() => {
    const store = (globalThis as typeof globalThis & {
      __ifc_lite_viewer_store__?: { getState(): {
        models: Map<string, { ifcDataStore?: unknown }>;
        loading: boolean;
        geometryStreamingActive: boolean;
      } };
    }).__ifc_lite_viewer_store__;
    const state = store?.getState();
    return state?.models.size === 1 && !state.loading && !state.geometryStreamingActive &&
      [...state.models.values()].every((model) => model.ifcDataStore);
  }, undefined, { timeout: 180_000 });

  const visited: Record<string, string[]> = {};
  for (const [tabName, expectedCount] of TAB_BUTTON_COUNTS) {
    await page.getByRole('tab', { name: tabName, exact: true }).click();
    // #5857: the Settings command stays actionable beside every active tab.
    const settings = page.locator('button[data-command-id="pref:settings"]');
    await expect(settings).toHaveCount(1);
    await expect(settings).toHaveAccessibleName('Settings');
    await expect(settings).toBeVisible();
    await settings.click({ trial: true });
    // #9296: Model left the Author band for the tab row; it stays reachable beside every tab.
    const model = page.locator('[data-command-id="tool:edit-mode"]');
    await expect(model).toHaveCount(1);
    await expect(model).toBeVisible();
    await model.click({ trial: true });
    const band = page.getByRole('tabpanel', { name: tabName, exact: true });
    await expect(band).toBeVisible();
    const buttons = band.locator('button');
    await expect(buttons).toHaveCount(expectedCount);
    if (tabName === 'Author') {
      // #15935: the definition editor must be available even with an ordinary IFC open.
      await expect(band.getByRole('button', { name: 'Parametric', exact: true })).toBeEnabled();
    }
    const names: string[] = [];

    for (let index = 0; index < expectedCount; index++) {
      const button = buttons.nth(index);
      await button.scrollIntoViewIfNeeded();
      await expect(button).toHaveAccessibleName(/\S/);
      const name = (await button.getAttribute('aria-label')) ?? (await button.textContent())?.trim() ?? '';
      names.push(name);

      const bounds = await button.boundingBox();
      const bandBounds = await band.boundingBox();
      expect(bounds, `${tabName} control ${index} has a layout box`).not.toBeNull();
      expect(bandBounds, `${tabName} ribbon band has a layout box`).not.toBeNull();
      expect(bounds!.x, `${tabName}: ${name} starts inside the scrollable band`).toBeGreaterThanOrEqual(bandBounds!.x - 1);
      expect(bounds!.x + bounds!.width, `${tabName}: ${name} ends inside the scrollable band`)
        .toBeLessThanOrEqual(bandBounds!.x + bandBounds!.width + 1);

      // Trial click checks real pointer actionability without running export,
      // edit, or another state-changing command. Dismiss the previous hover
      // tooltip first so it cannot intercept the next adjacent button.
      if (await button.isEnabled()) {
        await page.mouse.move(5, 5);
        await page.keyboard.press('Escape');
        await button.click({ trial: true, timeout: 5_000 });
      }
    }
    visited[tabName] = names;
    await testInfo.attach(`${tabName.toLowerCase()}-ribbon-last-command.png`, {
      body: await band.screenshot(),
      contentType: 'image/png',
    });
    const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(pageWidth, `${tabName} must not force a page-wide horizontal scrollbar`).toBeLessThanOrEqual(1281);
  }

  const settings = page.locator('button[data-command-id="pref:settings"]');
  visited.Header = [await settings.getAttribute('aria-label') ?? ''];
  const browserCount = visited.Analyze.filter((name) => name === 'Browse panels').length;
  expect(visited.View, 'View includes the selected-source centreline command (#5778)').toContain('Centreline');
  expect(visited.View, 'View includes the Sun study command').toContain('Sun study');
  expect(visited.View, 'View includes the Site panel command').toContain('Site');
  expect(browserCount, 'Analyze has one panel-browser content trigger').toBe(BROWSE_PANELS_TRIGGERS);
  expect(Object.values(visited).reduce((total, names) => total + names.length, 0) - browserCount).toBe(RIBBON_COMMAND_TOTAL);
  // #7619: Presentation layers stays reachable from Elements via Tree view and
  // switches the live sidebar grouping.
  const presentationLayerCommandName = 'Presentation layers';
  await page.getByRole('tab', { name: 'Elements', exact: true }).click();
  await page.getByRole('tabpanel', { name: 'Elements', exact: true })
    .getByRole('button', { name: 'Tree view', exact: true }).click();
  await page.getByRole('menuitemradio', { name: presentationLayerCommandName, exact: true }).click();
  await page.waitForFunction(() => (globalThis as typeof globalThis & {
    __ifc_lite_viewer_store__?: { getState(): { hierarchyMode: string } };
  }).__ifc_lite_viewer_store__?.getState().hierarchyMode === 'presentation-layers');
  await expect(page.locator('[data-tour="hierarchy-panel"]')
    .getByText('Presentation layers', { exact: true })).toBeVisible();
  await testInfo.attach('presentation-layer-ribbon-command.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  // Lists remains directly reachable in Analyze -> Quantify beside the right-rail pin.
  expect(visited.Analyze.filter((name) => name === 'Lists')).toHaveLength(1);
  // #13298: BCF Topics stays directly reachable in Analyze -> Check beside the right-rail pin.
  expect(visited.Analyze.filter((name) => name === 'Issues')).toHaveLength(1);
  // Solar analysis stays directly reachable in Analyze -> Quantify.
  expect(visited.Analyze.filter((name) => name === 'Solar analysis')).toHaveLength(1);
  // #6643: the new command is unique and opens the actual linked-records panel.
  expect(visited.Analyze.filter((name) => name === 'Linked records')).toHaveLength(1);
  await page.getByRole('tab', { name: 'Analyze', exact: true }).click();
  await page.getByRole('tabpanel', { name: 'Analyze', exact: true })
    .getByRole('button', { name: 'Linked records', exact: true }).click();
  const linkedRecords = page.getByRole('region', { name: 'Linked records', exact: true });
  await expect(linkedRecords).toBeVisible();
  await expect(linkedRecords.getByRole('button', { name: 'Use example records', exact: true })).toBeVisible();
  await testInfo.attach('linked-records-panel.png', {
    body: await linkedRecords.screenshot(),
    contentType: 'image/png',
  });
  // #6587: Upload to Cesium ion stays reachable via File -> More formats and
  // dispatches to the real selected-model upload dialog via the outside dialog host,
  // returning keyboard focus to the More formats launcher on Escape.
  await page.getByRole('tab', { name: 'File', exact: true }).click();
  const moreFormatsButton = page.getByRole('tabpanel', { name: 'File', exact: true })
    .getByRole('button', { name: 'More formats', exact: true });
  await moreFormatsButton.click();
  await page.getByRole('menuitem', { name: 'Upload to Cesium ion', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Upload to Cesium ion', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox')).toContainText('building-architecture.ifc');
  await expect(dialog.getByLabel('Cesium ion token (assets:write)', { exact: true })).toHaveAttribute('type', 'password');
  await expect(dialog.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled();
  await testInfo.attach('cesium-ion-upload-dialog.png', {
    body: await dialog.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(moreFormatsButton).toBeFocused();
  // Verify menu-grouped Walk from point (#12224), Views, and Structural (#10604) commands stay reachable.
  await page.getByRole('tab', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Walk navigation options', exact: true }).click();
  await expect(page.locator('[data-command-id="tool:walkFromPoint"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'View', exact: true }).click();
  await page.getByRole('button', { name: 'Views', exact: true }).click();
  await expect(page.locator('[data-command-id="view:top"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Structural', exact: true }).click();
  await expect(page.locator('[data-command-id="model:derive-structural"]')).toBeVisible();
  await expect(page.locator('[data-command-id="vis:structural-both"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await testInfo.attach('reachable-ribbon-commands.json', {
    body: JSON.stringify(visited, null, 2),
    contentType: 'application/json',
  });
});
