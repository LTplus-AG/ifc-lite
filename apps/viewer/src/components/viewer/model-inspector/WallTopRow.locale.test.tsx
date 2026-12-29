/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The inspector's wall top names its target ("To L1 (+3.00 m)") in the
 * active language (#13381). The text is translated while the model is read,
 * inside a memo, and `t` is the same function in every locale: keyed on `t`,
 * the row kept the old language after a switch until the next edit.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it } from 'node:test';
import { act } from 'react';
import { PropertyValueType } from '@ifc-lite/data';
import { STOREY_ATTACHMENT_PSET } from '@ifc-lite/create';
import { registerLocale, setLocale } from '@/i18n/registry';
import { setRequestRemesh } from '@/lib/commands/modeling/transaction';
import { useViewerStore } from '@/store';
import { MODEL_ID, STOREY, seedModelingSession } from '@/test/modeling-session-fixture';
import { cleanup, render, settle } from '@/test/render.js';
import { WallTopRow } from './WallTopRow.js';

/** The GlobalId of the fixture's upper storey, L1. */
const UPPER_STOREY_GUID = '2hQBAVPOr5VxhS3Jl0O47i';
const s = () => useViewerStore.getState();

let restoreRemesh: () => void;
beforeEach(async () => {
  await seedModelingSession();
  restoreRemesh = setRequestRemesh(() => {});
});
afterEach(() => {
  cleanup();
  act(() => setLocale('en'));
  restoreRemesh();
});

it('#13381 the wall top target follows a language switch without an edit', async () => {
  registerLocale('qa', { 'storeyManager.wallTarget': 'QA {storey} / {elevation}' });
  const added = s().addWall(MODEL_ID, STOREY, { Start: [0, 0, 0], End: [4, 0, 0], Thickness: 0.2, Height: 3 });
  assert.ok('expressId' in added);
  assert.ok(s().setProperty(MODEL_ID, added.expressId, STOREY_ATTACHMENT_PSET, 'TopConstraint', UPPER_STOREY_GUID, PropertyValueType.Label));

  const root = render(<WallTopRow modelId={MODEL_ID} wallId={added.expressId} />);
  // Let the edits above reach the panel first, so only the switch can change the text.
  await settle();
  const target = () => root.querySelector(`span[title="${UPPER_STOREY_GUID}"]`)?.textContent;
  assert.match(target() ?? '', /L1/, 'the row names the storey the wall reaches');
  assert.doesNotMatch(target() ?? '', /^QA/);

  const version = s().mutationVersion;
  act(() => setLocale('qa'));
  assert.equal(target(), 'QA L1 / +3.00');
  assert.equal(s().mutationVersion, version, 'nothing was edited');
});
