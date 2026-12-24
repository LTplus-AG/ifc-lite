/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What this needs of the document. */
export interface Page {
  readonly hidden: boolean;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * How long a visitor waits for something, such as the first picture or an answer from the engine. It runs out when
 * nothing new came for `limit` milliseconds. Time does not count while nobody waits: in a hidden tab, or for another
 * reason that `hold` names, such as the index over the picture.
 */
export class Patience {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private arrived = 0;
  private readonly held = new Set<string>();
  private ended = false;

  constructor(
    private readonly limit: number,
    private readonly progress: () => number,
    private readonly onEnd: () => void,
    private readonly page: Page = document,
  ) {
    page.addEventListener('visibilitychange', this.look);
    this.look();
  }

  private readonly look = (): void => this.hold('hidden', this.page.hidden);

  /** Stops the clock for this reason, or takes the reason away. Then the full time runs again. */
  hold(reason: string, on: boolean): void {
    if (on) this.held.add(reason);
    else this.held.delete(reason);
    this.renew();
  }

  /** There was news: the full time runs again. */
  renew(): void {
    clearTimeout(this.timer);
    if (this.ended || this.held.size) return;
    this.timer = setTimeout(() => {
      const progress = this.progress();
      if (progress > this.arrived) {
        this.arrived = progress;
        this.renew();
        return;
      }
      this.end();
      this.onEnd();
    }, this.limit);
  }

  /** What was waited for is there, or will not come. */
  end(): void {
    this.ended = true;
    clearTimeout(this.timer);
    this.page.removeEventListener('visibilitychange', this.look);
  }
}
