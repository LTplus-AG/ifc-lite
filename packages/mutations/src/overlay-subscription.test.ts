// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { trackEntityChanges } from './overlay-change-tracker.js';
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
});
