/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCollabDoc, createEntity, setAttribute } from '@ifc-lite/collab';
import { MemoryPersistence } from '../src/persistence.js';
import { RoomManager } from '../src/room-manager.js';
import { SnapshotWorker } from '../src/snapshot-worker.js';

let tmpDir: string;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collab-snap-'));
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('SnapshotWorker', () => {
  it('writes one .ifcx file per active room and skips idle rooms', async () => {
    const mgr = new RoomManager({ persistence: new MemoryPersistence() });
    const active = await mgr.getOrCreate('room-active');
    // Force at least one peer count > 0 by inserting a stub conn so
    // includeIdle=false picks this room.
    active.addConnection({
      ws: {
        readyState: 1,
        OPEN: 1,
        send: () => {},
        close: () => {},
        terminate: () => {},
      } as unknown as import('ws').WebSocket,
      principal: { userId: 'u', role: 'editor' },
      awarenessClients: new Set<number>(),
    });
    await mgr.getOrCreate('room-idle');

    // Seed something tangible into the active room's doc.
    const ents = active.doc.getMap('entities');
    active.doc.transact(() => {
      const seedDoc = createCollabDoc();
      // We just want a non-empty entities map on the actual room doc.
      ents.set('wall', new (active.doc.getMap('entities').constructor as new () => unknown)() as never);
      void seedDoc;
    });
    // Easier: directly set a primitive value to make the doc non-empty.
    const meta = active.doc.getMap('meta');
    active.doc.transact(() => meta.set('seed', 1));

    const worker = new SnapshotWorker({
      roomManager: mgr,
      outputDir: tmpDir,
      intervalMs: 60_000,
    });
    const results = await worker.runOnce();
    expect(results.length).toBe(1);
    expect(results[0].roomId).toBe('room-active');
    expect(fs.existsSync(results[0].filePath)).toBe(true);
    const content = JSON.parse(fs.readFileSync(results[0].filePath, 'utf-8'));
    expect(content.header.ifcxVersion).toBeDefined();

    await mgr.unloadAll();
  });

  it('runs idle rooms when includeIdle is set', async () => {
    const mgr = new RoomManager({ persistence: new MemoryPersistence() });
    await mgr.getOrCreate('room-x');
    const worker = new SnapshotWorker({
      roomManager: mgr,
      outputDir: tmpDir,
      intervalMs: 60_000,
      includeIdle: true,
    });
    const results = await worker.runOnce();
    expect(results.length).toBe(1);
    await mgr.unloadAll();
  });

  it('writes a name held as { literal } as plain text (#14568)', async () => {
    const mgr = new RoomManager({ persistence: new MemoryPersistence() });
    const room = await mgr.getOrCreate('room-x');
    createEntity(room.doc, '/m0/0wall', { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::prop::Name': { literal: '#12' } } });
    const worker = new SnapshotWorker({ roomManager: mgr, outputDir: tmpDir, intervalMs: 60_000, includeIdle: true });
    const [{ filePath }] = await worker.runOnce();
    const file = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as { data: { path: string; attributes: Record<string, unknown> }[] };
    expect(file.data.find((node) => node.path === '/m0/0wall')?.attributes['bsi::ifc::prop::Name']).toBe('#12');
    await mgr.unloadAll();
  });

  it('gives rooms that differ only in unsafe characters distinct snapshot files', async () => {
    // `FilePersistence.logPath` deliberately encodes room ids rather than
    // replacing unsafe characters, because a lossy `[^a-zA-Z0-9._-] -> _`
    // map collapses distinct rooms onto one path (see persistence.ts).
    // The snapshot worker writes to the same kind of durable per-room path,
    // so it must not collapse them either: with a fixed clock (or two rooms
    // snapshotted in the same millisecond) the second write would silently
    // overwrite the first while `runOnce` reported both as successful.
    const mgr = new RoomManager({ persistence: new MemoryPersistence() });
    const a = await mgr.getOrCreate('proj/alpha');
    const b = await mgr.getOrCreate('proj:alpha');
    a.doc.transact(() => a.doc.getMap('meta').set('which', 'slash'));
    b.doc.transact(() => b.doc.getMap('meta').set('which', 'colon'));

    const worker = new SnapshotWorker({
      roomManager: mgr,
      outputDir: tmpDir,
      intervalMs: 60_000,
      includeIdle: true,
      now: () => 1_700_000_000_000,
    });
    const results = await worker.runOnce();
    expect(results.length).toBe(2);

    const paths = new Set(results.map((r) => r.filePath));
    expect(paths.size).toBe(2);
    // Every reported path must still exist: a reported write that another
    // room's write clobbered is a success report for work that is gone.
    for (const r of results) expect(fs.existsSync(r.filePath)).toBe(true);
    expect(fs.readdirSync(tmpDir).length).toBe(2);

    await mgr.unloadAll();
  });

  it('writes an edit an older viewer sent where a reader looks for it (#14822)', async () => {
    const mgr = new RoomManager({ persistence: new MemoryPersistence() });
    const { doc } = await mgr.getOrCreate('renamed');
    createEntity(doc, 'wall', { ifcClass: 'IfcWall', attributes: { 'bsi::ifc::class': { code: 'IfcWall' }, 'bsi::ifc::prop::Name': 'Wall' } });
    setAttribute(doc, 'wall', 'Name', 'Renamed');
    const [{ filePath }] = await new SnapshotWorker({ roomManager: mgr, outputDir: tmpDir, includeIdle: true }).runOnce();
    const { attributes } = JSON.parse(fs.readFileSync(filePath, 'utf8')).data.find((node: { path: string }) => node.path === 'wall');
    expect(attributes['bsi::ifc::prop::Name']).toBe('Renamed');
    expect(attributes).not.toHaveProperty('Name');
    setAttribute(doc, 'wall', 'bsi::ifc::prop::Name', 'Current');
    const [{ filePath: nextFile }] = await new SnapshotWorker({ roomManager: mgr, outputDir: tmpDir, includeIdle: true }).runOnce();
    const { attributes: nextAttrs } = JSON.parse(fs.readFileSync(nextFile, 'utf8')).data.find((node: { path: string }) => node.path === 'wall');
    expect(nextAttrs['bsi::ifc::prop::Name']).toBe('Current');
    expect(nextAttrs).not.toHaveProperty('Name');
    await mgr.unloadAll();
  });

  it('puts an element added after sharing under its storey (#14791)', async () => {
    const mgr = new RoomManager({ persistence: new MemoryPersistence() });
    const { doc } = await mgr.getOrCreate('added');
    const create = (path: string, code: string, props: Record<string, unknown> = {}) => createEntity(doc, path, { attributes: { 'bsi::ifc::class': { code }, ...props } });
    create('storey', 'IfcBuildingStorey');
    create('wall', 'IfcWall');
    create('relation', 'IfcRelContainedInSpatialStructure', {
      'bsi::ifc::prop::RelatingStructure': { 'ifc-lite::entityPath': 'storey' }, 'bsi::ifc::prop::RelatedElements': [{ 'ifc-lite::entityPath': 'wall' }],
    });
    const [{ filePath }] = await new SnapshotWorker({ roomManager: mgr, outputDir: tmpDir, includeIdle: true }).runOnce();
    const { data } = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { data: Array<{ path: string; children?: Record<string, string> }> };
    expect(data.filter(({ path, children }) => path === 'storey' && children).map(({ children }) => children)).toEqual([{ wall: 'wall' }]);
    await mgr.unloadAll();
  });
});
