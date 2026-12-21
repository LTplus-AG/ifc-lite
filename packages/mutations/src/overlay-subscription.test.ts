// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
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
});
