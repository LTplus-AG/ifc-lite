/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A shared pool where no single principal may hold more than `perPrincipal` slots. */
export class PrincipalSlots<K> {
  private readonly held = new Map<K, number>();
  private total = 0;
  constructor(private readonly capacity: number, private readonly perPrincipal: number) {}
  canAcquire(principal: K): boolean {
    return this.total < this.capacity && (this.held.get(principal) ?? 0) < this.perPrincipal;
  }
  /** Returns an idempotent release, or undefined when the pool or the principal is full. */
  tryAcquire(principal: K): (() => void) | undefined {
    if (!this.canAcquire(principal)) return undefined;
    const owned = this.held.get(principal) ?? 0;
    this.total++; this.held.set(principal, owned + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true; this.total--;
      const remaining = (this.held.get(principal) ?? 1) - 1;
      if (remaining === 0) this.held.delete(principal); else this.held.set(principal, remaining);
    };
  }
}
