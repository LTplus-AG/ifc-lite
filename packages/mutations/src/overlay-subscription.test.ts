// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { trackEntityChanges } from './overlay-change-tracker.js';
import { StoreEditor } from './store-editor.js';
import { MutablePropertyView } from './mutable-property-view.js';

describe('subscribeOverlayChanges (#14246 review)', () => {
  it('fires after each write with the revision already advanced, until unsubscribed', () => {
    const view = new MutablePropertyView(null, 'm');
    const seen: number[] = [];
    const stop = view.subscribeOverlayChanges(() => { seen.push(view.getMutationRevision()); });
    const before = view.getMutationRevision();

    view.setAttribute(7, 'Name', 'first');
    expect(seen).toEqual([before + 1]);
    view.setAttribute(7, 'Name', 'second');
    expect(seen).toEqual([before + 1, before + 2]);

    stop();
    view.setAttribute(7, 'Name', 'third');
    expect(seen).toHaveLength(2);
    expect(view.getMutationRevision()).toBe(before + 3);
  });

  it('keeps one subscriber when another unsubscribes, and is per view', () => {
    const a = new MutablePropertyView(null, 'a');
    const b = new MutablePropertyView(null, 'b');
    let kept = 0, dropped = 0, other = 0;
    a.subscribeOverlayChanges(() => { kept++; });
    const stopDropped = a.subscribeOverlayChanges(() => { dropped++; });
    b.subscribeOverlayChanges(() => { other++; });
    stopDropped();

    a.setAttribute(1, 'Name', 'x');
    expect({ kept, dropped, other }).toEqual({ kept: 1, dropped: 0, other: 0 });
  });

  it('runs a listener that resubscribes itself once per write', () => {
    const view = new MutablePropertyView(null, 'm');
    let calls = 0;
    const subscribe = (): void => {
      const stop = view.subscribeOverlayChanges(() => { calls++; stop(); subscribe(); });
    };
    subscribe();

    view.setAttribute(1, 'Name', 'a');
    expect(calls).toBe(1);
    view.setAttribute(1, 'Name', 'b');
    expect(calls).toBe(2);
  });

  it('skips a listener removed by an earlier listener of the same write', () => {
    const view = new MutablePropertyView(null, 'm');
    let late = 0;
    let stopLate = (): void => {};
    view.subscribeOverlayChanges(() => stopLate());
    stopLate = view.subscribeOverlayChanges(() => { late++; });

    view.setAttribute(1, 'Name', 'a');
    expect(late).toBe(0);
  });

  it('isolates a throwing listener from the write, later listeners and entity tracking', () => {
    const view = new MutablePropertyView(null, 'm');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      view.subscribeOverlayChanges(() => { throw new Error('boom'); });
      let later = 0;
      view.subscribeOverlayChanges(() => { later++; });
      const tracker = trackEntityChanges(view);

      expect(() => view.setAttribute(9, 'Name', 'x')).not.toThrow();
      expect(view.getMutationRevision()).toBeGreaterThan(0);
      expect(later).toBe(1);
      expect(tracker.take()?.has(9)).toBe(true);
      expect(error).toHaveBeenCalledTimes(1);
      tracker.dispose();
    } finally {
      error.mockRestore();
    }
  });

  it('notifies an atomic commit only once its indexes are rebuilt, so listeners can read synchronously', () => {
    const view = new MutablePropertyView(null, 'm');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const inside: { revision: number; created: number[] }[] = [];
      view.subscribeOverlayChanges(() => {
        inside.push({
          revision: view.getMutationRevision(),
          created: view.readNewEntities().map(entity => entity.expressId),
        });
      });
      const tracker = trackEntityChanges(view);
      const before = view.getMutationRevision();

      const prepared = view.prepareAtomic(draft => new StoreEditor({ entityIndex: { byId: new Map() } }, draft)
        .addEntity('IfcImageTexture', [true, true, null, null, null, 'a.png']));
      expect(inside).toHaveLength(0);
      prepared.commit();
      const created = prepared.result;

      expect(error).not.toHaveBeenCalled();
      expect(inside.length).toBeGreaterThan(0);
      for (const seen of inside) {
        expect(seen.revision).toBeGreaterThan(before);
        expect(seen.created).toContain(created.expressId);
      }
      expect(view.readNewEntities().map(entity => entity.expressId)).toEqual([created.expressId]);
      // A prepared commit names no entities, so the tracker reports a full restoration (null).
      const changed = tracker.take();
      expect(changed === null || changed.has(created.expressId)).toBe(true);
      tracker.dispose();
    } finally {
      error.mockRestore();
    }
  });

  it('keeps detached initialization silent', () => {
    const view = new MutablePropertyView(null, 'm');
    let calls = 0;
    view.subscribeOverlayChanges(() => { calls++; });
    view.snapshotForInspection();
    expect(calls).toBe(0);
  });

  it('notifies a restored entity only once it is whole', () => {
    const view = new MutablePropertyView(null, 'm');
    const entity = view.createEntity('IfcMaterial', ['Original']);
    view.setAttribute(entity.expressId, 'Name', 'Edited');
    view.deleteEntity(entity.expressId);
    const seen: { revision: number; deleted: boolean; present: boolean; edits: unknown; indexed: number[]; next: number }[] = [];
    view.subscribeOverlayChanges(() => {
      seen.push({
        revision: view.getMutationRevision(),
        deleted: view.isDeleted(entity.expressId),
        present: view.getNewEntity(entity.expressId) !== null,
        edits: view.getAttributeMutationsForEntity(entity.expressId),
        indexed: view.getAttributeOverrideEntityIds(),
        next: view.peekNextExpressId(),
      });
    });
    const before = view.getMutationRevision();

    view.restoreNewEntity(entity);

    // One notification, after every step of the restoration, at the final revision.
    expect(view.getMutationRevision()).toBeGreaterThan(before);
    expect(seen).toEqual([{
      revision: view.getMutationRevision(),
      deleted: false,
      present: true,
      edits: [{ name: 'Name', value: 'Edited' }],
      indexed: [entity.expressId],
      next: entity.expressId + 1,
    }]);
  });
});
