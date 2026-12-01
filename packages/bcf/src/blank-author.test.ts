/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The creation helpers make new BCF data, and a blank author ('' or
 * whitespace) names nobody. Reading a file is separate: a BCF 2.1 archive's
 * own blank author stays as written (`fabricated-author.test.ts`).
 */

import { describe, expect, it } from 'vitest';
import { createBCFComment, createBCFTopic, updateTopicStatus } from './index.js';

const BLANKS = ['', '   ', '\t\n'];

describe('blank authors are refused on creation', () => {
  it.each(BLANKS)('createBCFTopic refuses author %j', (author) => {
    expect(() => createBCFTopic({ title: 'Clash', author })).toThrow(/author/i);
  });

  it.each(BLANKS)('createBCFComment refuses author %j', (author) => {
    expect(() => createBCFComment({ comment: 'Fix it', author })).toThrow(/author/i);
  });

  it.each(BLANKS)('updateTopicStatus refuses modifiedAuthor %j and leaves the topic as it was', (author) => {
    const topic = createBCFTopic({ title: 'Clash', author: 'alice@example.com' });
    expect(() => updateTopicStatus(topic, 'Closed', author)).toThrow(/author/i);
    expect(topic.topicStatus).toBe('Open');
    expect(topic.modifiedAuthor).toBeUndefined();
  });

  it('keeps a named author exactly as given', () => {
    expect(createBCFTopic({ title: 'Clash', author: ' alice ' }).creationAuthor).toBe(' alice ');
    expect(createBCFComment({ comment: 'ok', author: 'bob' }).author).toBe('bob');
  });
});
