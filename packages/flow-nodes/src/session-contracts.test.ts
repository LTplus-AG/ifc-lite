/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parsers return freshly built contract objects: only the declared fields
 * of each rule, job and source survive, so stray persisted keys never leak
 * into the host boundary.
 */

import { describe, expect, it } from 'vitest';
import { parseCheckJobs, parseTagRules } from './session-contracts.js';

describe('parseTagRules output shape (#13375)', () => {
  it('keeps a valid rule unchanged as a fresh object', () => {
    const input = { operator: 'glob', pattern: '*-ARC-*.ifc', caseSensitive: true, tags: ['Architecture'] };
    const [rule] = parseTagRules([input]);
    expect(rule).toEqual(input);
    expect(rule).not.toBe(input);
  });

  it('drops unknown keys and leaves caseSensitive absent when it was not given', () => {
    const [rule] = parseTagRules([{ operator: 'contains', pattern: 'STR', tags: ['Structure'], note: 'legacy', id: 7 }]);
    expect(rule).toEqual({ operator: 'contains', pattern: 'STR', tags: ['Structure'] });
    expect(Object.keys(rule)).toEqual(['operator', 'pattern', 'tags']);
  });
});

describe('parseCheckJobs output shape (#13375)', () => {
  const slotJob = { id: 'quality', enabled: true, source: { kind: 'slot', slotId: 'ids' } };

  it('keeps a valid job unchanged as a fresh object', () => {
    const input = {
      id: 'quality', enabled: true,
      source: { kind: 'slot', slotId: 'ids', filename: 'rules.ids' },
      targets: [{ kind: 'tagName', tagName: 'Architecture' }],
      tagBindings: { discipline: 'Architecture' },
    };
    const [job] = parseCheckJobs([input]);
    expect(job).toEqual(input);
    expect(job).not.toBe(input);
    expect(job.source).not.toBe(input.source);
  });

  it('drops unknown job keys and source keys that do not belong to the source kind', () => {
    const [job] = parseCheckJobs([{ ...slotJob, label: 'Legacy label', source: { ...slotJob.source, name: '', extra: 1 } }]);
    expect(job).toEqual({ id: 'quality', enabled: true, source: { kind: 'slot', slotId: 'ids' } });
    expect(Object.keys(job)).toEqual(['id', 'enabled', 'source']);
  });

  it('omits an absent filename on a slot source and an absent name on an embedded source', () => {
    const [slot, embedded] = parseCheckJobs([
      { ...slotJob, source: { kind: 'slot', slotId: 'ids', filename: undefined } },
      { id: 'embedded', enabled: false, source: { kind: 'embedded', value: { ids: true }, name: undefined, filename: 'rules.ids' } },
    ]);
    expect(slot.source).toEqual({ kind: 'slot', slotId: 'ids' });
    expect('filename' in slot.source).toBe(false);
    expect(embedded.source).toEqual({ kind: 'embedded', value: { ids: true } });
    expect('name' in embedded.source).toBe(false);
    expect('filename' in embedded.source).toBe(false);
  });

  it('still refuses an empty name or filename rather than omitting it', () => {
    expect(() => parseCheckJobs([{ ...slotJob, source: { ...slotJob.source, filename: '' } }])).toThrow(/filename/);
    expect(() => parseCheckJobs([{ id: 'e', enabled: true, source: { kind: 'embedded', value: 1, name: '' } }])).toThrow(/name/);
  });
});
