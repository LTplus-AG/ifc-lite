/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyRetention, planRetention } from '../src/retention.js';

let tmpDir: string;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-retention-'));
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function touch(file: string, ageDays: number, bytes = 16) {
  const p = path.join(tmpDir, file);
  fs.writeFileSync(p, Buffer.alloc(bytes));
  const t = Date.now() - ageDays * 24 * 60 * 60 * 1000;
  fs.utimesSync(p, t / 1000, t / 1000);
}

describe('retention', () => {
  it('drops expired files before trimming by age and skips active logs in the cap pass (#13918)', () => {
    touch('active.log', 200);
    touch('expired.log.1', 150);
    touch('unknown', 80);
    for (let age = 1; age <= 64; age++) touch('snapshot-' + age + '.ifcx', age);
    const decision = planRetention(tmpDir, { maxBytesPerRoom: 3 * 16 });
    // The cap pass historically protects only active logs, even for unknown files.
    expect(decision.drop.map(file => path.basename(file))).toEqual([
      'expired.log.1', 'unknown', ...Array.from({ length: 62 }, (_, i) => 'snapshot-' + (64 - i) + '.ifcx'),
    ]);
    expect(decision.reclaimBytes).toBe(64 * 16);
  });

  it('keeps active log; drops rotated logs older than fullLogDays', async () => {
    touch('room.log', 0); // active, never dropped
    touch('room.log.2025-01-01', 95); // rotated, beyond default 90 days
    touch('room.log.2026-04-01', 30); // rotated, fresh
    touch('room.snap.2024-01-01', 95); // snapshot, well within 5y default

    const decision = planRetention(tmpDir);
    expect(decision.drop.map((p) => path.basename(p))).toEqual(['room.log.2025-01-01']);
    expect(decision.reclaimBytes).toBeGreaterThan(0);

    const freed = await applyRetention(decision);
    expect(freed).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(tmpDir, 'room.log'))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'room.log.2025-01-01'))).toBe(false);
  });

  it('respects maxBytesPerRoom by trimming oldest first', () => {
    touch('a.log.2024-01-01', 5, 1000);
    touch('a.log.2024-06-01', 4, 1000);
    touch('a.log.2025-01-01', 3, 1000);
    const decision = planRetention(tmpDir, { fullLogDays: 9999, maxBytesPerRoom: 1500 });
    // Should drop the two oldest until under 1500 bytes.
    expect(decision.drop.map((p) => path.basename(p)).sort()).toEqual([
      'a.log.2024-01-01',
      'a.log.2024-06-01',
    ]);
  });

  it('drops SnapshotWorker\'s actual on-disk snapshot files once they age out', () => {
    // `SnapshotWorker.runOnce` (src/snapshot-worker.ts) writes
    // `<safeRoomId>.<isoStamp>.ifcx` on every tick -- never `.snap.<stamp>`,
    // which is the only "snapshot" shape `defaultClassify` recognizes. A
    // deployment running the shipped worker + this retention module together
    // (exactly as documented) must still be able to reclaim those files.
    touch('myroom.2024-01-01T00-00-00-000Z.ifcx', 2000); // ancient real snapshot
    touch('myroom.2026-08-01T00-00-00-000Z.ifcx', 1); // fresh real snapshot -- control
    touch('myroom.log', 0); // active log, never dropped

    const decision = planRetention(tmpDir, { fullLogDays: 1, snapshotsDays: 30 });
    expect(decision.drop.map((p) => path.basename(p))).toEqual([
      'myroom.2024-01-01T00-00-00-000Z.ifcx',
    ]);
    // Bounding control: the fresh snapshot and the active log must survive --
    // a classifier that just deletes every .ifcx unconditionally would also
    // pass the assertion above without this.
    expect(decision.drop).not.toContain(path.join(tmpDir, 'myroom.2026-08-01T00-00-00-000Z.ifcx'));
    expect(decision.drop).not.toContain(path.join(tmpDir, 'myroom.log'));
  });
});
