/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The ribbon export group, live tabs and class-visibility menu read the i18n catalogue
 * (#4918, #5874): `RibbonExportGroup`, the live View/Analyze ribbon
 * tabs, the Render activity-rail item, and `ClassVisibilityMenuContent`.
 *
 * The oracle is a pseudo-locale that maps every `shared-commands.en.ts` key
 * to a marked copy of its English text. Each surface is mounted (in the
 * menu-open shell it needs to be visible), the visible/focusable strings
 * are read off in English, the locale is switched live, and every marked
 * string that was readable in English must reappear marked. A label left
 * hardcoded, or a consumer that does not re-render on a locale switch,
 * fails here by name.
 *
 * The export and camera tables carry translation keys for export labels and
 * camera tooltips; registered View commands own the camera button names.
 * This test exercises the keys through their real renderers.
 */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cleanup, render } from '@/test/render.js';
import { registerLocale, setLocale, type Catalogue } from '@/i18n';
import { sharedCommandsEn } from '@/i18n/catalogues/shared-commands.en';
import { WORKSPACE_PANELS } from '@/lib/panels/registry';
import { useViewerStore } from '@/store';
import { seedArtifactModels } from '@/test/artifact-models-fixture';
import { RibbonExportGroup } from '../ribbon/tabs/RibbonExportGroup.js';
import { ViewTab } from '../ribbon/tabs/ViewTab.js';
import { AnalyzeTab } from '../ribbon/tabs/AnalyzeTab.js';
import { ActivityBarItem } from '../sidebar/ActivityBarItem.js';
import { EXPORT_COMMANDS, EXPORT_COMMAND_IDS, type ExportIconSet } from './export-commands.js';
import { ClassVisibilityMenuContent } from './ClassVisibilityMenu.js';

/**
 * The ribbon's real icons come from `@/icons`, a Vite-only virtual module
 * (see `export-ui-ribbon.test.tsx`); this stub keeps `RibbonExportGroup`
 * renderable here, the same way that file does.
 */
function StubIcon(props: React.SVGProps<SVGSVGElement>) {
  return <svg {...props} />;
}
const STUB_EXPORT_ICONS = Object.fromEntries(
  EXPORT_COMMAND_IDS.map((id) => [id, StubIcon]),
) as ExportIconSet;

type SharedKey = keyof typeof sharedCommandsEn;
const KEYS = Object.keys(sharedCommandsEn) as SharedKey[];
const STATIC_KEYS = KEYS.filter((key) => !sharedCommandsEn[key].includes('{'));
// Palette/mobile use these menu labels; the ribbon renders labelKey and tooltipKey.
const MENU_LABEL_KEYS = new Set<string>(EXPORT_COMMANDS.map((command) => command.menuLabelKey));

/** Key-specific pseudo translation; keeps every `{placeholder}` of the English text. */
const mark = (key: SharedKey) => `⟦${key}|${sharedCommandsEn[key]}⟧`;
const PSEUDO: Catalogue = Object.fromEntries(KEYS.map((key) => [key, mark(key)]));

function addReadable(root: ParentNode, out: Set<string>): void {
  root.querySelectorAll('*').forEach((element) => {
    const label = element.getAttribute('aria-label');
    if (label) out.add(label);
    const ownText = [...element.childNodes]
      .filter((node) => node.nodeType === node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('')
      .trim();
    if (ownText) out.add(ownText);
  });
}

/** aria-labels, plain text, and every reachable Radix `TooltipContent` string. */
function readableStrings(container: HTMLElement): Set<string> {
  const out = new Set<string>();
  addReadable(document.body, out);
  for (const button of container.querySelectorAll('button')) {
    act(() => button.focus());
    addReadable(document.body, out);
    act(() => button.blur());
  }
  return out;
}

const STATE = {
  typeVisibility: {
    spaces: true,
    spatialZones: true,
    openings: true,
    virtualElements: true,
    site: true,
    ifcAnnotations: true,
    ifcGrid: true,
  },
  hasTypeGeometry: true,
  mergeLayers: true,
  geometryMode: 'fast',
  geomTierOverride: 'high',
  // A first load in flight: the export cluster shows every gated format
  // instead of its folded empty-viewer control (#8802 R1).
  loading: true,
} as unknown as Partial<ReturnType<typeof useViewerStore.getState>>;

const RESET = {
  typeVisibility: {
    spaces: false,
    spatialZones: false,
    openings: false,
    virtualElements: false,
    site: false,
    ifcAnnotations: false,
    ifcGrid: false,
  },
  hasTypeGeometry: false,
  mergeLayers: false,
  geomTierOverride: undefined,
  loading: false,
} as unknown as Partial<ReturnType<typeof useViewerStore.getState>>;

/**
 * Keys this render cannot show, each for a stated reason:
 *  - the two fast/exact geometry-mode descriptions and the two
 *    pinned-detail descriptions are each one branch of a mutually
 *    exclusive ternary; this render's state (`geometryMode: 'fast'`)
 *    picks the other branch of each pair.
 *  - `pinnedDetail.label` interpolates `{tier}`, covered by
 *    `shared-commands.locale.i18n.test.tsx` instead.
 *  - the CSV table-menu's four item labels live in a Radix
 *    `DropdownMenuSub`, which opens on hover/keyboard rather than with its
 *    parent menu's `open` prop — not reachable without driving that
 *    interaction; the ribbon export test covers presence. This oracle proves
 *    the *mechanism* (`t(item.labelKey)`) is wired, via the header keys
 *    (`exportCommands.csv.label` / `.menuLabel` / `.tooltip`) instead.
 */
const NOT_RENDERED_IN_THIS_STATE: SharedKey[] = [
  // Collaboration is unavailable in this fixture; its registry title
  // is covered by panel registry and ribbon File-tab tests.
  'workspacePanels.panel.collab',
  // #8947: loading-only fixture has no eligible STEP model; the real
  // loaded-model tooltip is exercised separately below.
  'exportCommands.ion.tooltip',
  // #8947: transient screenshot outcomes are exercised through the actual
  // palette in CommandPalette.export-child-access and the GPU browser case.
  'exportCommands.screenshot.saved',
  'exportCommands.screenshot.notReady',
  'exportCommands.screenshot.failed',
  'classVisibility.pinnedDetail.descriptionIgnored',
  'classVisibility.structuralGlyphs.maskedHint', // the structural view is not Physical-only
  'classVisibility.fastGeometry.descriptionExact',
  'exportCommands.csv.item.entities',
  'exportCommands.csv.item.properties',
  'exportCommands.csv.item.quantities',
  'exportCommands.csv.item.spatial',
];

function renderAllSurfaces(): HTMLElement {
  // The panel title and ribbon command share their English text. Mount the
  // rail item so its independent translation key is visible to the oracle.
  const renderPanel = WORKSPACE_PANELS.find((panel) => panel.titleKey === 'workspacePanels.panel.render');
  const noop = () => {};
  return render(
    <div>
      <RibbonExportGroup icons={STUB_EXPORT_ICONS} />
      <ViewTab />
      <AnalyzeTab />
      {renderPanel && (
        <ActivityBarItem
          id={renderPanel.id}
          location="closed"
          open={false}
          active={false}
          quiet={false}
          customizing={false}
          dragging={false}
          dropTarget={false}
          onActivate={noop}
          onDragStart={noop}
          onDragEnd={noop}
          onDragOver={noop}
          onDrop={noop}
        />
      )}
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Visibility</DropdownMenuTrigger>
        <ClassVisibilityMenuContent align="start" />
      </DropdownMenu>
    </div>,
  );
}

beforeEach(() => {
  setLocale('en');
  useViewerStore.setState(STATE);
});

afterEach(() => {
  cleanup();
  setLocale('en');
  useViewerStore.setState(RESET);
});

describe('shared command surfaces localization (#4918 slice 2)', () => {
  it('#8947 translates the ion tooltip when an actual STEP model is eligible', async () => {
    const initial = useViewerStore.getState();
    try {
      await seedArtifactModels();
      const container = render(<RibbonExportGroup icons={STUB_EXPORT_ICONS} />);
      const key = 'exportCommands.ion.tooltip';
      assert.ok(readableStrings(container).has(sharedCommandsEn[key]));
      registerLocale('shared-commands-pseudo', PSEUDO);
      act(() => setLocale('shared-commands-pseudo'));
      assert.ok(readableStrings(container).has(mark(key)));
    } finally {
      cleanup();
      useViewerStore.setState(initial, true);
    }
  });

  it('translates every static key rendered across the shared ribbon surfaces', () => {
    const container = renderAllSurfaces();
    const english = readableStrings(container);

    registerLocale('shared-commands-pseudo', PSEUDO);
    act(() => setLocale('shared-commands-pseudo'));
    const after = readableStrings(container);

    const covered = new Set<SharedKey>();
    for (const key of STATIC_KEYS) {
      if (MENU_LABEL_KEYS.has(key)) continue;
      const text = sharedCommandsEn[key];
      if (!english.has(text)) continue; // not on screen in this render; checked below
      assert.ok(after.has(mark(key)), `${key}: "${text}" must be translated, marked text not found`);
      covered.add(key);
    }

    for (const key of covered) {
      assert.ok(
        !NOT_RENDERED_IN_THIS_STATE.includes(key),
        `${key}: covered by this render, drop it from NOT_RENDERED_IN_THIS_STATE`,
      );
    }
  });

  it('accounts for every static key: rendered here, or in NOT_RENDERED_IN_THIS_STATE', () => {
    const container = renderAllSurfaces();
    const english = readableStrings(container);

    const seen = STATIC_KEYS.filter((key) => !MENU_LABEL_KEYS.has(key) && english.has(sharedCommandsEn[key]));
    const unaccounted = STATIC_KEYS.filter(
      (key) => !seen.includes(key) && !NOT_RENDERED_IN_THIS_STATE.includes(key) && !MENU_LABEL_KEYS.has(key),
    );
    assert.deepEqual(unaccounted, [], 'key neither rendered nor listed in NOT_RENDERED_IN_THIS_STATE');

    const stale = NOT_RENDERED_IN_THIS_STATE.filter((key) => seen.includes(key));
    assert.deepEqual(stale, [], 'key listed as not-rendered but is actually on screen in this render');
  });
});
