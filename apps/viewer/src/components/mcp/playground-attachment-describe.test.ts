/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { describePlaygroundAttachment } from './playground-attachment-describe.js';

function describe(name: string, text: string) {
  return describePlaygroundAttachment({ name, text, mimeType: '', size: new Blob([text]).size, uploadedAt: 0 });
}

it('#7955 W2-02 points the agent at the original IDS filename', () => {
  const note = describe('Fire Ratings.IDS', '<ids/>');
  assert.match(note, /^\[Attached: Fire Ratings\.IDS · 6 B\]/);
  assert.match(note, /ids_validate \/ ids_explain with ids_path: "Fire Ratings\.IDS"/);
});

it('caps delimited previews at 16 lines and 2048 characters', () => {
  const rows = Array.from({ length: 17 }, (_, index) => `row-${index + 1},value`);
  const note = describe('quantities.tsv', rows.join('\n'));
  assert.match(note, /\nrow-16,value\n/);
  assert.doesNotMatch(note, /row-17,value/);
  assert.doesNotMatch(describe('wide.csv', 'x'.repeat(2048) + 'private-tail'), /private-tail/);
});

it('marks truncated JSON and text previews', () => {
  const json = describe('export.json', 'x'.repeat(2048) + 'private-tail');
  const text = describe('notes.txt', 'x'.repeat(1024) + 'private-tail');
  assert.match(json, /\n```json\nx{2048}\n…\n```$/);
  assert.match(text, /\n```\nx{1024}\n…\n```$/);
});
