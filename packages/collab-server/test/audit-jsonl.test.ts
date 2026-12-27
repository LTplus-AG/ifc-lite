/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonlFileAuditSink } from '../src/audit-log.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-audit-'));
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('JsonlFileAuditSink', () => {
  it('appends one line per entry, parseable as NDJSON', async () => {
    const sink = new JsonlFileAuditSink({ filePath: path.join(tmpDir, 'audit.log') });
    await sink.append({
      timestamp: new Date().toISOString(),
      userId: 'louis',
      role: 'editor',
      roomId: 'room',
      opType: 'connect',
      opHash: '',
    });
    await sink.append({
      timestamp: new Date().toISOString(),
      userId: 'anna',
      role: 'editor',
      roomId: 'room',
      opType: 'update',
      opHash: 'deadbeef',
    });
    await sink.flush();

    const contents = fs.readFileSync(path.join(tmpDir, 'audit.log'), 'utf-8');
    const lines = contents.trim().split('\n');
    expect(lines).toHaveLength(2);
    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed[0].userId).toBe('louis');
    expect(parsed[1].opType).toBe('update');
  });

  it('rotates the active file once it exceeds rotateAtBytes', async () => {
    const filePath = path.join(tmpDir, 'audit.log');
    const sink = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });
    for (let i = 0; i < 10; i++) {
      await sink.append({
        timestamp: '2026-05-01T00:00:00Z',
        userId: `u${i}`,
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: 'aaaaaaaa',
      });
    }
    await sink.flush();
    const files = fs.readdirSync(tmpDir).sort();
    expect(files.length).toBeGreaterThan(1);
    expect(files).toContain('audit.log');
  });

  it('preserves every rotated file when two rotations occur within the same millisecond (#15282)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-01T12:00:00.000Z'));
    try {
      const filePath = path.join(tmpDir, 'audit.log');
      const sink = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });
      for (const userId of ['u0', 'u1', 'u2']) {
        await sink.append({
          timestamp: '2026-05-01T12:00:00.000Z',
          userId,
          role: 'editor',
          roomId: 'r',
          opType: 'update',
          opHash: 'aaaaaaaa',
        });
      }
      await sink.flush();

      const files = fs.readdirSync(tmpDir).sort();
      expect(files).toContain('audit.log');
      // 3 entries > 80B each => 2 rotations at the exact same ms + 1 active file.
      expect(files).toHaveLength(3);

      const seenUsers = files
        .flatMap((name) =>
          fs
            .readFileSync(path.join(tmpDir, name), 'utf-8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => (JSON.parse(line) as { userId: string }).userId),
        )
        .sort();
      expect(seenUsers).toEqual(['u0', 'u1', 'u2']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves every rotated file when two sinks rotate the same log within the same millisecond (#15282)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-01T12:00:00.000Z'));
    try {
      const filePath = path.join(tmpDir, 'audit.log');
      const sinkA = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });
      await sinkA.append({
        timestamp: '2026-05-01T12:00:00.000Z',
        userId: 'procA-1',
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: 'aaaaaaaa',
      });
      await sinkA.append({
        timestamp: '2026-05-01T12:00:00.000Z',
        userId: 'procA-2',
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: 'bbbbbbbb',
      });
      await sinkA.flush();

      // Second sink simulates another process or restart at the exact same millisecond.
      const sinkB = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });
      await sinkB.append({
        timestamp: '2026-05-01T12:00:00.000Z',
        userId: 'procB-1',
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: 'cccccccc',
      });
      await sinkB.flush();

      const files = fs.readdirSync(tmpDir).sort();
      expect(files).toContain('audit.log');
      expect(files).toHaveLength(3);

      const seenUsers = files
        .flatMap((name) =>
          fs
            .readFileSync(path.join(tmpDir, name), 'utf-8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => (JSON.parse(line) as { userId: string }).userId),
        )
        .sort();
      expect(seenUsers).toEqual(['procA-1', 'procA-2', 'procB-1']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not delete a newly appended entry when another process rotates concurrently (#15282)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-01T12:00:00.000Z'));
    const realRename = fs.promises.rename.bind(fs.promises);
    let p2EnteredRename!: () => void;
    const p2AtRename = new Promise<void>((resolve) => { p2EnteredRename = resolve; });
    let releaseP2!: () => void;
    const holdP2 = new Promise<void>((resolve) => { releaseP2 = resolve; });
    let renameCalls = 0;

    const renameSpy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (oldPath, newPath) => {
      renameCalls++;
      // Hold the first sink (P2) right after it claimed its rotated placeholder
      // and before its rename runs, while P1 finishes rotating and appends E.
      if (renameCalls === 1) {
        p2EnteredRename();
        await holdP2;
      }
      return realRename(oldPath, newPath);
    });

    try {
      const filePath = path.join(tmpDir, 'audit.log');
      const seed = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });
      await seed.append({
        timestamp: '2026-05-01T12:00:00.000Z',
        userId: 'seed',
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: '11111111',
      });
      await seed.flush();

      const sinkP2 = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });
      const sinkP1 = new JsonlFileAuditSink({ filePath, rotateAtBytes: 80 });

      const p2Run = sinkP2.append({
        timestamp: '2026-05-01T12:00:00.000Z',
        userId: 'from-p2',
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: '22222222',
      });
      await p2AtRename;

      // While P2 is paused between claiming its placeholder and renaming,
      // P1 rotates the active file to a distinct slot and appends entry E.
      await sinkP1.append({
        timestamp: '2026-05-01T12:00:00.000Z',
        userId: 'entry-E',
        role: 'editor',
        roomId: 'r',
        opType: 'update',
        opHash: '33333333',
      });
      await sinkP1.flush();

      releaseP2();
      await p2Run;
      await sinkP2.flush();

      const files = fs.readdirSync(tmpDir).sort();
      const seenUsers = files
        .flatMap((name) =>
          fs
            .readFileSync(path.join(tmpDir, name), 'utf-8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => (JSON.parse(line) as { userId: string }).userId),
        )
        .sort();
      expect(seenUsers).toEqual(['entry-E', 'from-p2', 'seed']);
    } finally {
      renameSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
