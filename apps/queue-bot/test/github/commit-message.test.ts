/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { buildSquashMessage } from '../../src/github/commit-message.js';

describe('buildSquashMessage', () => {
  it('appends the PR number to the title', () => {
    expect(buildSquashMessage({ number: 9, title: '  fix: thing ', body: '' })).toEqual({ title: 'fix: thing (#9)', body: '' });
  });

  it('keeps Co-authored-by trailers from the body and drops every other trailer', () => {
    const body = 'Summary.\n\nDetails here.\n\nSigned-off-by: A <a@example.com>\nco-authored-by: B <b@example.com>\nGrok-Bot-Run: r-1';
    expect(buildSquashMessage({ number: 1, title: 't', body }).body).toBe('Summary.\n\nDetails here.\n\nCo-authored-by: B <b@example.com>');
  });

  it('leaves key: value lines inside the body alone when they are not a trailing block', () => {
    const body = 'Note: this is prose.\nMore prose.';
    expect(buildSquashMessage({ number: 1, title: 't', body }).body).toBe(body);
  });

  it('deduplicates co-authors by email, case-insensitively, body trailers first', () => {
    const msg = buildSquashMessage({
      number: 1,
      title: 't',
      body: 'x\n\nCo-authored-by: B <B@example.com>',
      coAuthors: ['B two <b@example.com>', 'C <c@example.com>', 'C <c@example.com>'],
    });
    expect(msg.body).toBe('x\n\nCo-authored-by: B <B@example.com>\nCo-authored-by: C <c@example.com>');
  });

  it('normalises CRLF bodies and a body that is only trailers', () => {
    expect(buildSquashMessage({ number: 1, title: 't', body: 'a\r\nb\r\n' }).body).toBe('a\nb');
    expect(buildSquashMessage({ number: 1, title: 't', body: 'Signed-off-by: A <a@example.com>' }).body).toBe('');
  });
});
