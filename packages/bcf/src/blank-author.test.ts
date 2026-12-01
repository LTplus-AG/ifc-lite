/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The creation helpers make new BCF data, and a blank author ('' or
 * whitespace) names nobody, so they record the default author instead of
 * throwing (PR #12203). Reading a file is separate: a BCF 2.1 archive's own
 * blank author stays as written (`fabricated-author.test.ts`).
 */

import { describe, expect, it } from 'vitest';
import { createBCFComment, createBCFTopic, updateTopicStatus } from './index.js';

const BLANKS = ['', '   ', '\t\n'];

describe('blank authors fall back to the default author on creation', () => {
  it.each(BLANKS)('createBCFTopic records the default for author %j', (author) => {
    expect(createBCFTopic({ title: 'Clash', author }).creationAuthor).toBe('ifc-lite');
  });

  it.each(BLANKS)('createBCFComment records the default for author %j', (author) => {
    expect(createBCFComment({ comment: 'Fix it', author }).author).toBe('ifc-lite');
  });

  it.each(BLANKS)('updateTopicStatus records the default for modifiedAuthor %j', (author) => {
    const topic = createBCFTopic({ title: 'Clash', author: 'alice@example.com' });
    updateTopicStatus(topic, 'Closed', author);
    expect(topic.topicStatus).toBe('Closed');
    expect(topic.modifiedAuthor).toBe('ifc-lite');
  });

  it('keeps a named author exactly as given', () => {
    expect(createBCFTopic({ title: 'Clash', author: ' alice ' }).creationAuthor).toBe(' alice ');
    expect(createBCFComment({ comment: 'ok', author: 'bob' }).author).toBe('bob');
  });
});
