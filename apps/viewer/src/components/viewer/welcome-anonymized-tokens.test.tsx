/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import type { RelatedEntities } from '@ifc-lite/export';
import { getLocale, registerLocale, setLocale } from '@/i18n';
import { cleanup, click, render } from '@/test/render.js';
import type { RecentFileEntry } from '@/lib/recent-files.js';
import { EVENT_SHOW_SHORTCUTS } from '@/lib/tours/events.js';
import {
  AnonymizationOptionsPanel,
  DEFAULT_ANONYMIZE_TOGGLES,
} from './anonymized-export/AnonymizationOptionsPanel.js';
import { RelatedEntityList } from './anonymized-export/RelatedEntityList.js';
import { TypeCategoryBar } from './anonymized-export/TypeCategoryBar.js';
import type { TypeCategory } from './anonymized-export/useAnonymizedExportSet.js';
import { WelcomeFooterChips } from './WelcomeFooterChips.js';
import { ViewportWelcomeCard } from './ViewportWelcomeCard.js';
import { WelcomeRecentFiles } from './welcome/WelcomeRecentFiles.js';

let savedLocale = getLocale();

afterEach(() => {
  setLocale(savedLocale);
  cleanup();
});

test('WelcomeRecentFiles uses semantic surface tokens and opens a clicked recent entry', () => {
  const opened: RecentFileEntry[] = [];
  const files: RecentFileEntry[] = [
    { name: 'Office.ifc', size: 2_048_576, timestamp: Date.UTC(2026, 0, 15) },
  ];

  const container = render(
    <WelcomeRecentFiles files={files} disabled={false} onOpen={(file) => opened.push(file)} />,
  );

  const html = container.innerHTML;
  assert.match(html, /\bbg-card\/70\b/);
  assert.match(html, /\bborder-border\b/);
  assert.match(html, /\bmax-h-54\b/);
  assert.match(html, /\bscrollbar-thin\b/);
  assert.doesNotMatch(html, /\bbg-white\/70\b|\bzinc-|#16161e|max-h-\[13\.5rem\]|\[scrollbar-width:thin\]/);

  const button = container.querySelector('button');
  assert.ok(button, 'Expected a <Button> element for the recent file entry');
  click(button);

  assert.equal(opened.length, 1);
  assert.equal(opened[0].name, 'Office.ifc');
});

test('AnonymizationOptionsPanel renders semantic ok/danger status tokens and notifies on toggle', () => {
  let changeCount = 0;

  function OptionsHarness() {
    const [toggles, setToggles] = useState(DEFAULT_ANONYMIZE_TOGGLES);
    return (
      <AnonymizationOptionsPanel
        toggles={toggles}
        onTogglesChange={(next) => {
          changeCount += 1;
          setToggles(next);
        }}
      />
    );
  }

  const container = render(<OptionsHarness />);

  assert.doesNotMatch(container.innerHTML, /\b(?:emerald|red)-\d+/);
  assert.match(container.innerHTML, /\btext-danger\b/);
  assert.match(container.innerHTML, /\btext-ok\/70\b/);
  assert.match(container.innerHTML, /\bdata-\[state=checked\]:bg-danger-solid\b/);
  assert.match(container.innerHTML, /\bdata-\[state=unchecked\]:bg-ok-solid\/40\b/);

  const switches = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'));
  assert.equal(switches.length, 7, 'Expected 7 <Switch> controls in AnonymizationOptionsPanel');
  assert.equal(switches[0].getAttribute('aria-checked'), 'true');

  const firstRow = switches[0].parentElement;
  assert.ok(firstRow, 'Expected switch row wrapper');
  assert.match(firstRow.innerHTML, /\btext-danger\b/);
  assert.doesNotMatch(firstRow.innerHTML, /\btext-ok\/70\b/);

  click(switches[0]);

  assert.equal(changeCount, 1);
  assert.equal(switches[0].getAttribute('aria-checked'), 'false');
  assert.match(firstRow.innerHTML, /\btext-ok\/70\b/);
  assert.doesNotMatch(firstRow.innerHTML, /\btext-danger\b/);
  assert.doesNotMatch(container.innerHTML, /\b(?:emerald|red)-\d+/);
});

test('TypeCategoryBar renders semantic ok/danger chip classes without palette overrides', () => {
  const toggled: Array<{ typeName: string; excluded: boolean }> = [];
  const categories: ReadonlyArray<TypeCategory> = [
    { typeName: 'IfcWall', count: 12, excluded: false, locked: false },
    { typeName: 'IfcSpace', count: 3, excluded: true, locked: false },
  ];

  const container = render(
    <TypeCategoryBar
      categories={categories}
      onToggle={(typeName, excluded) => toggled.push({ typeName, excluded })}
    />,
  );

  assert.doesNotMatch(container.innerHTML, /\b(?:emerald|red)-\d+/);

  const buttons = Array.from(container.querySelectorAll('button'));
  assert.equal(buttons.length, 2);

  const wallButton = buttons.find((button) => button.textContent?.includes('IfcWall'));
  const spaceButton = buttons.find((button) => button.textContent?.includes('IfcSpace'));
  assert.ok(wallButton && spaceButton, 'Expected category chip buttons');

  assert.match(wallButton.className, /\bborder-ok-border\b/);
  assert.match(wallButton.className, /\bbg-ok-surface\b/);
  assert.match(wallButton.className, /\btext-ok\b/);

  assert.match(spaceButton.className, /\bborder-danger-border\b/);
  assert.match(spaceButton.className, /\bbg-danger-surface\b/);
  assert.match(spaceButton.className, /\btext-danger\b/);

  click(wallButton);
  click(spaceButton);

  assert.deepEqual(toggled, [
    { typeName: 'IfcWall', excluded: true },
    { typeName: 'IfcSpace', excluded: false },
  ]);
});

test('RelatedEntityList uses Checkbox indeterminate state, emits exclusions, and updates headers on locale change', () => {
  savedLocale = getLocale();
  const locale = 'en-x-related-locale-test';
  registerLocale(locale, {
    'anonymizedExport.relatedList.seedsLabel': 'Seed Anchors (DE)',
  });
  setLocale('en');

  const related: RelatedEntities = {
    seeds: [10],
    groups: [
      {
        relationship: 'IfcRelContainedInSpatialStructure',
        role: 'contained',
        expressIds: [20, 21],
        relationshipIds: [30],
      },
    ],
    all: new Set([10, 20, 21, 30]),
    truncated: false,
  };
  const exclusionCalls: Array<{ id: number; excluded: boolean }> = [];

  const container = render(
    <RelatedEntityList
      dataStore={null}
      seeds={[10]}
      related={related}
      excludedIds={new Set([20])}
      lockedIds={new Set([10])}
      onSetExcluded={(id, excluded) => exclusionCalls.push({ id, excluded })}
    />,
  );

  const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  assert.equal(checkboxes.length, 5);

  const [seedsHeader, seedItem, groupHeader, , includedGroupItem] = checkboxes;
  assert.match(seedsHeader.className, /\bborder-input\b/);
  assert.match(seedsHeader.className, /\baccent-primary\b/);
  assert.equal(seedsHeader.disabled, true);
  assert.equal(seedItem.disabled, true);
  assert.equal(groupHeader.indeterminate, true);

  click(includedGroupItem);
  assert.deepEqual(exclusionCalls, [{ id: 21, excluded: true }]);

  const initialText = container.textContent ?? '';
  assert.doesNotMatch(initialText, /Seed Anchors \(DE\)/);

  act(() => {
    setLocale(locale);
  });

  assert.match(container.textContent ?? '', /Seed Anchors \(DE\)/);
});

test('WelcomeFooterChips preserves mobile hidden and md:inline-flex after Button twMerge and opens shortcuts', () => {
  const details: Array<{ tab?: string }> = [];
  const onShowShortcuts = (event: Event) => {
    details.push((event as CustomEvent<{ tab?: string }>).detail ?? {});
  };
  window.addEventListener(EVENT_SHOW_SHORTCUTS, onShowShortcuts);

  try {
    const container = render(<WelcomeFooterChips tourAvailable={false} />);
    const button = container.querySelector('button');
    assert.ok(button, 'Expected shortcuts <Button> in WelcomeFooterChips');

    const classes = button.className.trim().split(/\s+/);
    assert.ok(classes.includes('hidden'), 'Expected unprefixed hidden for mobile viewports');
    assert.ok(classes.includes('md:inline-flex'), 'Expected md:inline-flex for desktop viewports');
    assert.ok(!classes.includes('inline-flex'), 'Unprefixed inline-flex must not override hidden via twMerge');
    assert.ok(classes.includes('hover:bg-transparent'));
    assert.ok(classes.includes('hover:text-primary'));
    assert.ok(classes.includes('[&_svg]:size-3'));
    assert.ok(!classes.includes('[&_svg]:size-4'));

    click(button);
    assert.deepEqual(details, [{ tab: 'shortcuts' }]);
  } finally {
    window.removeEventListener(EVENT_SHOW_SHORTCUTS, onShowShortcuts);
  }
});

test('ViewportWelcomeCard preserves semantic layout tokens, icon sizes, and wrapping on converted Buttons', () => {
  const details: Array<{ tab?: string }> = [];
  const onShowShortcuts = (event: Event) => {
    details.push((event as CustomEvent<{ tab?: string }>).detail ?? {});
  };
  window.addEventListener(EVENT_SHOW_SHORTCUTS, onShowShortcuts);

  try {
    const container = render(
      <ViewportWelcomeCard
        webgpu={{ supported: true, checking: false }}
        onOpenClick={() => {}}
        onStartBlank={() => {}}
        recentFiles={[]}
        loadFile={async () => {}}
      />,
    );

    const html = container.innerHTML;
    assert.match(html, /\bmax-w-125\b/);
    assert.doesNotMatch(html, /max-w-\[500px\]|leading-\[1\.05\]/);

    const heading = container.querySelector('h2');
    assert.ok(heading, 'Expected welcome heading');
    assert.equal(heading.style.lineHeight, '1.05');

    const buttons = Array.from(container.querySelectorAll('button'));
    const layersButton = buttons.find((button) => button.className.split(/\s+/).includes('md:flex'));
    assert.ok(layersButton, 'Expected layers demo <Button>');
    const layersClasses = layersButton.className.trim().split(/\s+/);
    assert.ok(layersClasses.includes('hidden'), 'Expected hidden on phone viewports');
    assert.ok(layersClasses.includes('md:flex'), 'Expected md:flex on desktop viewports');
    assert.ok(!layersClasses.includes('flex'), 'Unprefixed flex must not override hidden via twMerge');
    assert.ok(layersClasses.includes('[&_svg]:size-3.5'));
    assert.ok(!layersClasses.includes('[&_svg]:size-4'));
    assert.ok(layersClasses.includes('whitespace-normal'));
    assert.ok(!layersClasses.includes('whitespace-nowrap'));

    const privacyButton = buttons.find((button) => button.className.split(/\s+/).includes('mt-8'));
    assert.ok(privacyButton, 'Expected privacy footnote <Button>');
    const privacyClasses = privacyButton.className.trim().split(/\s+/);
    assert.ok(privacyClasses.includes('[&_svg]:size-3.5'));
    assert.ok(!privacyClasses.includes('[&_svg]:size-4'));
    assert.ok(privacyClasses.includes('whitespace-normal'));
    assert.ok(!privacyClasses.includes('whitespace-nowrap'));

    click(privacyButton);
    assert.deepEqual(details, [{ tab: 'about' }]);
  } finally {
    window.removeEventListener(EVENT_SHOW_SHORTCUTS, onShowShortcuts);
  }
});
