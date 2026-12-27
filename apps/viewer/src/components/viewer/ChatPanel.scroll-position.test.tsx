/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import '@/test/content-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { mountNative } from '@/test/script-chat-fixture';

/** The mounted chat with a scroll area of 200 px over 1000 px of contents. */
async function mountScroller(t: Parameters<typeof mountNative>[0]) {
  globalThis.fetch = (async () => new Response('{}')) as typeof fetch;
  const native = await mountNative(t);
  if (!native) return null;
  const scroller = native.ui.querySelector<HTMLElement>('[data-chat-messages]');
  assert.ok(scroller);
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 });
  const scrollTo = (top: number) => act(() => { scroller.scrollTop = top; scroller.dispatchEvent(new Event('scroll')); });
  const ask = () => act(() => useViewerStore.setState({
    chatMessages: [{ id: 'q1', role: 'user', content: 'Count the walls', createdAt: 1 }],
  }));
  return { scroller, scrollTo, ask };
}

test('the chat follows new text and shows the example questions from the top once cleared (#15366)', async (t) => {
  const chat = await mountScroller(t);
  if (!chat) return;
  chat.ask();
  assert.equal(chat.scroller.scrollTop, 1000, 'a message is followed');
  chat.scrollTo(0);
  act(() => useViewerStore.setState({ chatStreamingContent: 'Counting' }));
  assert.equal(chat.scroller.scrollTop, 0, 'reading further up is left alone');
  chat.scrollTo(800);
  act(() => useViewerStore.setState({ chatStreamingContent: 'Counting the walls' }));
  assert.equal(chat.scroller.scrollTop, 1000, 'a running answer is followed again');
  act(() => useViewerStore.getState().clearChatMessages());
  assert.equal(chat.scroller.scrollTop, 0, 'the first example shows');
});

test('scrolling through the example questions is left alone (#15366)', async (t) => {
  const chat = await mountScroller(t);
  if (!chat) return;
  for (const top of [400, 800]) {
    chat.scrollTo(top);
    assert.equal(chat.scroller.scrollTop, top);
  }
});
