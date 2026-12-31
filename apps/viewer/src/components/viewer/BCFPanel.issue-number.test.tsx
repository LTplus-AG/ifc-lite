/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #15994: identically named issues are told apart, and found, by their number.
import '@/test/setup-dom.js';
import { installLayout } from '@/test/dom-layout.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { BCFTopic } from '@ifc-lite/bcf';
import { cleanup, click, render, type } from '@/test/render.js';
import { resolve } from '@/i18n/registry.js';
import { useViewerStore } from '@/store/index.js';
import { BCFPanel } from './BCFPanel.js';

installLayout();

const topic = (guid: string, day: number, fields: Partial<BCFTopic> = {}): BCFTopic => ({
  guid, title: 'Wall clash', topicStatus: 'Open', creationDate: `2026-12-0${day}T08:00:00Z`, comments: [], viewpoints: [], ...fields,
});

const samples = () => [topic('zero', 4, { index: 0 }), topic('answer', 3, { index: 42 }), topic('longer', 2, { index: 142 }), topic('none', 1)];
function mount(topics: BCFTopic[] = samples()): HTMLElement {
  useViewerStore.setState({ bcfProject: { version: '2.1', topics: new Map(topics.map(item => [item.guid, item])) }, activeTopicId: null });
  return render(<BCFPanel onClose={() => {}} />);
}
const rows = (ui: HTMLElement) => [...ui.querySelectorAll('h4')].filter(title => title.textContent === 'Wall clash');
const numbers = (ui: HTMLElement) => rows(ui).map(title => title.parentElement?.querySelector('[data-topic-number]')?.textContent ?? null);
function searchBox(ui: HTMLElement): HTMLInputElement {
  const input = ui.querySelector<HTMLInputElement>(`input[aria-label="${resolve('bcf.topicList.searchLabel')}"]`);
  assert.ok(input, 'the topic list has a search box');
  return input;
}

beforeEach(() => useViewerStore.setState({ bcfProject: null, activeTopicId: null, bcfError: null, bcfLoading: false }));
afterEach(() => {
  cleanup();
  useViewerStore.setState({ bcfProject: null, activeTopicId: null });
});

describe('BCF issue numbers in the panel (#15994)', () => {
  it('labels each identically named row with its number, zero included, and leaves an unnumbered one bare', () => {
    assert.deepEqual(numbers(mount()), ['#0', '#42', '#142', null]);
  });

  it('finds one issue by number, opens it with the number in its header, and keeps the search on the way back', () => {
    const ui = mount();
    for (const [search, found] of [['#42', ['#42']], ['42', ['#42']], ['#0', ['#0']], ['wall', ['#0', '#42', '#142', null]]] as const) {
      type(searchBox(ui), search);
      assert.deepEqual(numbers(ui), found, search);
    }
    type(searchBox(ui), '#42');
    click(rows(ui)[0]);
    assert.equal(useViewerStore.getState().activeTopicId, 'answer');
    assert.equal([...ui.querySelectorAll('h3')].find(title => title.textContent === 'Wall clash')?.parentElement?.querySelector('[data-topic-number]')?.textContent, '#42');
    const back = ui.querySelector(`button[aria-label="${resolve('bcf.topicDetail.backToTopics')}"]`);
    assert.ok(back);
    click(back);
    assert.equal(searchBox(ui).value, '#42');
    assert.deepEqual(numbers(ui), ['#42']);
  });

  it('matches a number exactly, never as part of a longer one', () => {
    const ui = mount([topic('answer', 5, { index: 42 }), topic('longer', 4, { index: 142 }), topic('other', 3, { index: 421 }), topic('none', 2)]);
    for (const search of ['42', '#42', ' #42 ']) {
      type(searchBox(ui), search);
      assert.deepEqual(numbers(ui), ['#42'], search);
    }
    type(searchBox(ui), '0');
    assert.deepEqual(numbers(ui), [], 'a missing number is not zero');
    for (const search of ['', '#']) {
      type(searchBox(ui), search);
      assert.deepEqual(numbers(ui), ['#42', '#142', '#421', null], `"${search}" filters nothing`);
    }
  });

  it('falls back to the id a BCF API 3.0 server assigned, and searches it and the description', () => {
    const ui = mount([topic('both', 5, { index: 42, serverAssignedId: 'ISSUE-00001' }), topic('id', 4, { serverAssignedId: 'ISSUE-00007', description: 'Swing is blocked' }),
      topic('digits', 3, { serverAssignedId: '9' }), topic('blank', 2, { serverAssignedId: ' ' })]);
    assert.deepEqual(numbers(ui), ['#42', 'ISSUE-00007', '#9', null]);
    for (const [search, found] of [['issue-00007', 'ISSUE-00007'], ['BLOCKED', 'ISSUE-00007'], ['issue-00001', '#42'], ['#9', '#9']] as const) {
      type(searchBox(ui), search);
      assert.deepEqual(numbers(ui), [found], search);
    }
  });

  it('orders topics of one moment by number, not as text, with unnumbered ones last', () => {
    const ui = mount([topic('9', 1, { index: 9 }), topic('none', 1), topic('0', 1, { index: 0 }), topic('10', 1, { index: 10 }), topic('later', 2, { index: 1 })]);
    assert.deepEqual(numbers(ui), ['#1', '#10', '#9', '#0', null]);
  });

  it('shows only an index BCF can store, a 32-bit whole number', () => {
    const ui = mount([topic('max', 5, { index: 2147483647 }), topic('over', 4, { index: 2147483648 }), topic('min', 3, { index: -2147483648 }),
      topic('under', 2, { index: -2147483649 }), topic('part', 1, { index: 1.5 })]);
    assert.deepEqual(numbers(ui), ['#2147483647', null, '#-2147483648', null, null]);
  });

  it('says that the search found nothing instead of blaming the status filter', () => {
    const ui = mount();
    type(searchBox(ui), '#7');
    assert.deepEqual(numbers(ui), []);
    assert.ok(ui.textContent?.includes(resolve('bcf.topicList.noMatches')));
    assert.ok(!ui.textContent?.includes(resolve('bcf.resultChrome.filtered')));
  });
});
