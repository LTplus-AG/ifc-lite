/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Text fields that keep a local draft and follow their `value` prop when it
 * changes from outside (undo, another panel). #12305: the draft was copied in
 * an effect, so each outside change committed once with the old text first.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import { act, useState } from 'react';
import type { ResourceUriIdentityConfig } from '@ifc-lite/semantic';
import assert from 'node:assert/strict';
import { click, cleanup, render, renderCommits, type } from '@/test/render.js';
import { ClampedNumberInput } from './document/BlockEditor.parts.js';
import { CommitField } from './model-inspector/InspectorControls.js';
import { CommitInput } from './ids-studio/CommitInput.js';
import { MemberPathInput } from './MemberPathInput.js';
import { ValueEditor } from './ids-studio/ValueEditor.js';
import { SemanticIdentityControls } from './SemanticIdentityControls.js';

afterEach(cleanup);

const fieldText = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input')?.value;
const ignore = () => {};

it('#12305 ClampedNumberInput shows a new value on its first commit', () => {
  const field = (value: number) => <ClampedNumberInput value={value} min={0} max={500} ariaLabel="Scale" onCommit={ignore} />;
  const ui = renderCommits(field(100), fieldText);
  assert.deepEqual(ui.rerender(field(250)), ['250']);
});

it('#12305 CommitField shows a new value on its first commit', () => {
  const ui = renderCommits(<CommitField value="Wall A" onCommit={ignore} />, fieldText);
  assert.deepEqual(ui.rerender(<CommitField value="Wall B" onCommit={ignore} />), ['Wall B']);
});

it('#12305 CommitInput shows a new value on its first commit', () => {
  const ui = renderCommits(<CommitInput label="Name" value="Spec A" onCommit={ignore} />, fieldText);
  assert.deepEqual(ui.rerender(<CommitInput label="Name" value="Spec B" onCommit={ignore} />), ['Spec B']);
});

it('#12305 MemberPathInput shows a new path on its first commit', () => {
  const ui = renderCommits(<MemberPathInput value={['Pset_A', 'Width']} onChange={ignore} />, fieldText);
  assert.deepEqual(ui.rerender(<MemberPathInput value={['Pset_B', 'Height']} onChange={ignore} />), ['Pset_B / Height']);
});

it('#12305 ValueEditor shows a new stored constraint on its first commit', () => {
  const editor = (value: string) => <ValueEditor label="Value" constraint={{ type: 'simpleValue', value }} onCommit={ignore} />;
  const ui = renderCommits(editor('Concrete'), fieldText);
  assert.deepEqual(ui.rerender(editor('Steel')), ['Steel']);
});

it('#12305 SemanticIdentityControls shows new resource links on its first commit', () => {
  const links = (GlobalId: string) => [{ resourceId: 'r1', modelRevision: 'rev', GlobalId }];
  const controls = (GlobalId: string) => <SemanticIdentityControls strategy="resource-links" onStrategy={ignore}
    links={links(GlobalId)} onLinks={ignore} profile={{ id: 'p', version: '1', vocabulary: 'v', fields: {}, types: {} }} onError={ignore} />;
  const ui = renderCommits(controls('A'), (container) => container.querySelector('textarea')?.value);
  assert.deepEqual(ui.rerender(controls('B')), [JSON.stringify(links('B'), null, 2)]);
});

it('#12305 SemanticIdentityControls shows a new URI template on its first commit', () => {
  const controls = (template: string) => <SemanticIdentityControls strategy="resource-uri" onStrategy={ignore}
    uriConfig={{ mode: 'template', template }} links={[]} onLinks={ignore}
    profile={{ id: 'p', version: '1', vocabulary: 'v', fields: {}, types: {} }} onError={ignore} />;
  const ui = renderCommits(controls('https://a.example/{GlobalId}'), fieldText);
  assert.deepEqual(ui.rerender(controls('https://b.example/{GlobalId}')), ['https://b.example/{GlobalId}']);
});

it('#12305 SemanticIdentityControls brings back the last applied template after a mode round trip', () => {
  const sent: ResourceUriIdentityConfig[] = [];
  const errors: string[] = [];
  function Host() {
    const [uriConfig, setUriConfig] = useState<ResourceUriIdentityConfig>({ mode: 'template', template: 'https://a.example/{GlobalId}' });
    return <SemanticIdentityControls strategy="resource-uri" onStrategy={ignore} uriConfig={uriConfig}
      onUriConfig={(next) => { sent.push(next); setUriConfig(next); }} links={[]} onLinks={ignore}
      profile={{ id: 'p', version: '1', vocabulary: 'v', fields: {}, types: {} }} onError={(message) => errors.push(message)} />;
  }
  const container = render(<Host />);
  const chooseMode = (mode: string) => {
    const select = container.querySelector('option[value="last-path-segment"]')!.closest('select')!;
    act(() => { select.value = mode; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
  };
  const applied = { mode: 'template', template: 'https://b.example/{GlobalId}' };
  type(container.querySelector('input')!, applied.template);
  click(container.querySelector('button')!);
  type(container.querySelector('input')!, 'https://c.example/{GlobalId}'); // typed, never applied
  chooseMode('last-path-segment');
  chooseMode('template');
  assert.deepEqual(sent, [applied, { mode: 'last-path-segment' }, applied]);
  assert.deepEqual(errors, []);
  assert.equal(fieldText(container), applied.template);
});
