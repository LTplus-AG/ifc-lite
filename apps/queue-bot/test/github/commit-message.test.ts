/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { buildSquashMessage } from '../../src/github/commit-message.js';

describe('buildSquashMessage', () => {
  it('appends the PR number to the title', () => {
    expect(buildSquashMessage({ number: 9, title: '  fix: thing ', body: '' })).toEqual({ title: 'fix: thing (#9)', body: '' });
  });

  it('drops the trailer block at the end of the body, Co-authored-by included', () => {
    const body = 'Summary.\n\nDetails here.\n\nSigned-off-by: A <a@example.com>\nco-authored-by: B <b@example.com>\nGrok-Bot-Run: r-1';
    expect(buildSquashMessage({ number: 1, title: 't', body }).body).toBe('Summary.\n\nDetails here.');
  });

  it('credits commit authors only: Co-authored-by lines anywhere in the PR body are stripped, not copied', () => {
    const body = 'Summary.\nCo-authored-by: Agent <agent@example.com>\n\nMore text.\n  CO-AUTHORED-BY: Other <o@example.com>\nTail.';
    const msg = buildSquashMessage({ number: 1, title: 't', body, coAuthors: ['Helper <helper@example.com>'] });
    expect(msg.body).toBe('Summary.\n\nMore text.\nTail.\n\nCo-authored-by: Helper <helper@example.com>');
    expect(msg.body.match(/co-authored-by/gi)).toHaveLength(1);
  });

  it('leaves key: value lines inside the body alone when they are not a trailing block', () => {
    const body = 'Note: this is prose.\nMore prose.';
    expect(buildSquashMessage({ number: 1, title: 't', body }).body).toBe(body);
  });

  it('deduplicates commit authors by email, case-insensitively, first one wins', () => {
    const msg = buildSquashMessage({
      number: 1,
      title: 't',
      body: 'x\n\nCo-authored-by: Body <body@example.com>',
      coAuthors: ['B <B@example.com>', 'B two <b@example.com>', 'C <c@example.com>', 'C <c@example.com>'],
    });
    expect(msg.body).toBe('x\n\nCo-authored-by: B <B@example.com>\nCo-authored-by: C <c@example.com>');
  });

  it('normalises CRLF bodies and a body that is only trailers', () => {
    expect(buildSquashMessage({ number: 1, title: 't', body: 'a\r\nb\r\n' }).body).toBe('a\nb');
    expect(buildSquashMessage({ number: 1, title: 't', body: 'Signed-off-by: A <a@example.com>' }).body).toBe('');
  });
});
