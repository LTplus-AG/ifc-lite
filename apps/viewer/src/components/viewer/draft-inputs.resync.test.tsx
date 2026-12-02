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
import assert from 'node:assert/strict';
import { cleanup, renderCommits } from '@/test/render.js';
import { ClampedNumberInput } from './document/BlockEditor.parts.js';
import { CommitField } from './model-inspector/InspectorControls.js';
import { CommitInput } from './ids-studio/CommitInput.js';
import { MemberPathInput } from './MemberPathInput.js';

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
