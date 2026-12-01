/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lengths in code points, as the schemas count them, so the schema and the viewer accept the same strings (#12110). */

import { describe, expect, it } from 'vitest';
import { codePointLength, MAX_DECISION_COMMENT_LENGTH, MAX_DECISION_KEY_LENGTH, MAX_VIEW_REF_LENGTH, VIEWER_TAG, withinCodePoints } from '../src/index.js';
import { schemaErrors } from './helpers.js';

const EMOJI = '\u{1F600}';
const camera = { projection: 'perspective', position: [0, 0, 10], direction: [0, 0, -1], up: [0, 1, 0] };
const applyView = (globalId: string) => ({ target: VIEWER_TAG, id: 1, type: 'apply-view', payload: { version: 1, camera, hidden: [{ model: 'm', globalId }] } });
const decisions = (legacyKey: string, comment?: string) => ({ target: VIEWER_TAG, id: 1, type: 'apply-clash-decisions', payload: [{ legacyKey, status: 'resolved', ...(comment === undefined ? {} : { comment }) }] });

describe('lengths in code points', () => {
  it('count a surrogate pair once and a lone surrogate once, as JSON Schema validators do', () => {
    expect(codePointLength('')).toBe(0);
    expect(codePointLength('abc')).toBe(3);
    expect(codePointLength(EMOJI.repeat(3))).toBe(3);
    expect(codePointLength('\ud800x\udc00')).toBe(3);
    expect(codePointLength(`a${EMOJI}\ud83d`)).toBe(3);
    expect(withinCodePoints(EMOJI.repeat(5), 5)).toBe(true);
    expect(withinCodePoints(EMOJI.repeat(6), 5)).toBe(false);
  });

  it('the schema takes exactly the lengths the viewer takes, at each limit, in both versions', () => {
    for (const version of [1, 2] as const) {
      const strip = (message: object) => (version === 2 ? Object.fromEntries(Object.entries(message).filter(([k]) => k !== 'target')) : message);
      expect(schemaErrors(version, 'host', strip(applyView(EMOJI.repeat(MAX_VIEW_REF_LENGTH))))).toBeNull();
      expect(schemaErrors(version, 'host', strip(applyView(EMOJI.repeat(MAX_VIEW_REF_LENGTH + 1))))).not.toBeNull();
      expect(schemaErrors(version, 'host', strip(decisions(EMOJI.repeat(MAX_DECISION_KEY_LENGTH), EMOJI.repeat(MAX_DECISION_COMMENT_LENGTH))))).toBeNull();
      expect(schemaErrors(version, 'host', strip(decisions(EMOJI.repeat(MAX_DECISION_KEY_LENGTH + 1))))).not.toBeNull();
      expect(schemaErrors(version, 'host', strip(decisions('r a b', EMOJI.repeat(MAX_DECISION_COMMENT_LENGTH + 1))))).not.toBeNull();
    }
    // The viewer's side of each limit is tested in the viewer (host-view-roundtrip, host-decisions); both use withinCodePoints.
    expect(withinCodePoints(EMOJI.repeat(MAX_VIEW_REF_LENGTH), MAX_VIEW_REF_LENGTH)).toBe(true);
    expect(withinCodePoints(EMOJI.repeat(MAX_VIEW_REF_LENGTH + 1), MAX_VIEW_REF_LENGTH)).toBe(false);
  });
});
