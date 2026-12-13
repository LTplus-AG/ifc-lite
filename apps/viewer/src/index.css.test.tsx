/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Position chevron rotates when its section is closed (#13046).
 *
 * The closed-state rule in `index.css` must reach the chevron through the
 * wrapper `<span>` in `EntityPositionSection`, so this test renders the real
 * section under the real stylesheet (compiled by the Tailwind v4 plugin
 * chain, as in `selection-accent.test.tsx`) and asserts on the chevron's
 * computed transform — never on the stylesheet's text.
 *
 * Revert check: restoring the direct-child selector (`[data-state="closed"]
 * > .inspector-chevron`) leaves the wrapped chevron unrotated, so the
 * closed-state assertion below fails. That is the pre-fix state from #13046,
 * where the chevron pointed down whether the section was collapsed or not.
 */

import '@/test/setup-dom.js';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import { cleanup, click, render } from '@/test/render.js';
import { EntityPositionSection } from './components/viewer/properties/EntityPositionSection';

const HERE = dirname(fileURLToPath(import.meta.url));

let sheet: HTMLStyleElement | null = null;

before(async () => {
  // Tailwind scans the component source for the classes it uses, exactly as
  // the Vite build does, so a class the component stops using drops out here too.
  const input = `@import "./index.css";\n@source "./components/viewer/properties/EntityPositionSection.tsx";\n`;
  const result = await postcss([tailwindcss()]).process(input, { from: join(HERE, 'index-chevron.probe.css'), to: undefined });
  // happy-dom drops every rule inside `@layer`, so unwrap the layers in place.
  // Tailwind emits them in cascade order (theme, base, components,
  // utilities), so source order keeps the same winner for these rules.
  const root = postcss.parse(result.css);
  root.walkAtRules('layer', (layer) => {
    if (layer.nodes) layer.replaceWith(layer.nodes);
    else layer.remove();
  });
  sheet = document.createElement('style');
  sheet.textContent = root.toString();
  document.head.appendChild(sheet);
});

after(() => {
  sheet?.remove();
});

beforeEach(() => {
  // The disclosure persists its open state in localStorage; every render
  // starts from the collapsed-by-default state.
  localStorage.removeItem('ifc-lite:properties:section:coordinates');
});

afterEach(() => {
  cleanup();
});

/** The section's trigger: Radix puts `data-state` on the trigger button. */
function trigger(container: HTMLElement): Element {
  const el = container.querySelector('.inspector-kv');
  assert.ok(el, 'Position trigger rendered');
  return el;
}

/** The chevron's computed transform (happy-dom returns the specified value). */
function chevronTransform(container: HTMLElement): string {
  const chevron = container.querySelector('.inspector-chevron');
  assert.ok(chevron, 'Position chevron rendered');
  return getComputedStyle(chevron).transform.trim();
}

describe('Position chevron rotation (#13046)', () => {
  it('rotates the chevron while the section is closed', () => {
    const container = render(<EntityPositionSection coordinates={null} georefPanel={{ georef: null }} />);
    assert.equal(trigger(container).getAttribute('data-state'), 'closed');
    assert.equal(chevronTransform(container), 'rotate(-90deg)');
  });

  it('returns the chevron to its open orientation after opening', () => {
    const container = render(<EntityPositionSection coordinates={null} georefPanel={{ georef: null }} />);
    click(trigger(container));
    assert.equal(trigger(container).getAttribute('data-state'), 'open');
    const transform = chevronTransform(container);
    assert.ok(transform === 'none' || transform === '', `expected no rotation once open, got: ${transform}`);
  });
});
