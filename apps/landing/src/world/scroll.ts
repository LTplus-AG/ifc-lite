/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Binds the page's own scrolling to the journey. The browser scrolls a tall track as it always does, so wheel,
 * touch, keyboard, scrollbar and find-in-page all work. When scrolling pauses the offset moves back to the middle
 * lap by whole laps; the picture and the text at both places are the same, so nobody can tell.
 */
import { COUNT } from './route.js';
import { ScrollMap } from './scroll-map.js';

/** Quiet time that counts as a pause where `scrollend` is missing. */
const PAUSE = 160;

export interface ScrollEvents {
  /** The visitor scrolled, touched or pressed a key. */
  onInput(): void;
  /** The offset moved by whole laps: take `laps` laps off every position you hold. */
  onRelocate(laps: number): void;
  onScroll(): void;
  /** The browser jumped here for something in the text of `stop`: find-in-page, a focused link, an anchor. */
  onJump(stop: number): void;
}

export class ScrollDriver {
  private map: ScrollMap;
  private top = 0;
  private width = 0;
  private touching = false;
  private timer = 0;
  private last = 0;
  private lastY = 0;
  private lastInput = Number.NEGATIVE_INFINITY;
  private jumped = false;
  private held = false;
  /** Until the page has loaded or the visitor does something, the browser may still go to the address's anchor by itself. */
  private settling = true;
  private readonly listening = new AbortController();
  private readonly placed: number[] = [];
  private readonly restoration = history.scrollRestoration;

  constructor(
    private readonly track: HTMLElement,
    private readonly sections: readonly HTMLElement[],
    start: number,
    private readonly events: ScrollEvents,
  ) {
    history.scrollRestoration = 'manual';
    track.style.overflowAnchor = 'none';
    for (const section of sections) {
      section.style.position = 'absolute';
      section.style.insetInline = '0';
    }
    this.map = new ScrollMap(innerHeight);
    this.layout(start);
    const options = { passive: true, signal: this.listening.signal } as const;
    addEventListener('scroll', () => this.scrolled(), options);
    addEventListener('scrollend', () => this.paused(), options);
    const input = (): void => {
      this.lastInput = performance.now();
      this.settling = false;
      this.jumped = false;
      events.onInput();
    };
    addEventListener('touchstart', () => { this.touching = true; input(); }, options);
    const lifted = (event: TouchEvent): void => {
      this.touching = event.touches.length > 0;
      this.wait();
    };
    addEventListener('touchend', lifted, options);
    addEventListener('touchcancel', lifted, options);
    addEventListener('wheel', input, options);
    addEventListener('keydown', input, options);
    addEventListener('resize', () => this.resized(), options);
  }

  /** Journey position under the visitor's scroll offset, 0 at the first stop of the middle lap. */
  get p(): number {
    return this.map.toP(scrollY - this.top);
  }

  /** Milliseconds since the offset last changed. */
  quiet(now: number): number {
    return this.touching ? 0 : now - this.last;
  }

  scrollTo(p: number): void {
    this.go(this.top + this.map.toY(p));
  }

  private go(y: number): void {
    scrollTo({ top: y, behavior: 'instant' });
    this.lastY = scrollY;
  }

  /**
   * While a flight drives the offset, pauses in it are not pauses of the visitor. A link's own jump may have moved the
   * page just before, with its event still to come: the flight starts from there, and that event is not a hand.
   */
  hold(held: boolean): void {
    this.held = held;
    if (held) this.lastY = scrollY;
    else this.wait();
  }

  /** Keeps each stop's text at the lap nearest to what is on screen. */
  place(p: number): void {
    this.sections.forEach((section, k) => {
      const { top, height } = this.map.section(k, p);
      if (this.placed[k] === top) return;
      this.placed[k] = top;
      section.style.top = `${top}px`;
      section.style.height = `${height}px`;
    });
  }

  /**
   * WebKit repeats its own jump to the anchor in the address while the page loads, after this has put the page where that
   * anchor's stop is. The text would stand between two stops, where none of it shows. Undone within one task, so nobody
   * sees it. Any other scroll is somebody's wish: a dragged scrollbar, find-in-page, a screen reader.
   */
  private jumpedToAnchor(): boolean {
    if (!this.settling || this.held || Math.abs(scrollY - this.lastY) <= 2) return false;
    const anchor = document.readyState === 'complete' ? null : document.querySelector(':target');
    const [to, from] = [scrollY, this.lastY];
    if (anchor) {
      // The text sticks to the screen on the way, so where the jump leads can only be measured from where it began.
      this.go(from);
      const lands = scrollY + anchor.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(anchor).scrollMarginTop);
      if (Math.abs(to - lands) <= 2) return true;
      this.go(to);
      this.lastY = from;
    }
    this.settling = false;
    return false;
  }

  private scrolled(): void {
    if (this.jumpedToAnchor()) return;
    const now = performance.now();
    const far = Math.abs(scrollY - this.lastY) > this.map.screen * 0.4;
    // A flight keeps `lastY` in step with itself, so a difference means somebody else wants to go elsewhere.
    if (this.held && Math.abs(scrollY - this.lastY) > 2) this.events.onInput();
    // One long step out of stillness that no hand made is the browser looking for something in the text.
    if (far && !this.held && now - this.lastInput > 400 && now - this.last > PAUSE) this.jumped = true;
    this.lastY = scrollY;
    this.last = now;
    this.events.onScroll();
    if (this.map.nearEnd(scrollY - this.top)) this.relocate();
    else this.wait();
  }

  private wait(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.paused(), PAUSE);
  }

  private paused(): void {
    if (this.touching || this.held || performance.now() - this.last < PAUSE * 0.5) {
      if (!this.held) this.wait();
      return;
    }
    this.relocate();
    if (!this.jumped) return;
    this.jumped = false;
    this.events.onJump(Math.round(this.p));
  }

  private relocate(): void {
    const laps = this.map.lapsAway(scrollY - this.top);
    if (laps === 0) return;
    const y = scrollY - laps * this.map.lap;
    this.events.onRelocate(laps);
    // Text first, then the offset, in one task: the browser paints only the result.
    this.place(this.map.toP(y - this.top));
    this.go(y);
    this.events.onScroll();
  }

  /** Phones change the height whenever their toolbar slides away; only a real change of shape lays out again. */
  private resized(): void {
    const same = innerWidth === this.width && Math.abs(innerHeight - this.map.screen) < this.map.screen * 0.25;
    if (!same) this.layout(this.p);
  }

  private layout(p: number): void {
    this.width = innerWidth;
    this.map = new ScrollMap(innerHeight);
    this.track.style.height = `${this.map.height}px`;
    this.top = this.track.getBoundingClientRect().top + scrollY;
    this.placed.length = 0;
    this.place(p);
    this.scrollTo(p);
    this.last = performance.now();
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.listening.abort();
    history.scrollRestoration = this.restoration;
    this.track.style.height = '';
    for (const section of this.sections) section.removeAttribute('style');
  }
}

/** Shortest signed way from p to a stop, or the way round that was asked for. */
export function wayTo(p: number, stop: number, way: 'near' | 'deeper' | 'back'): number {
  const ahead = (((stop - p) % COUNT) + COUNT) % COUNT;
  if (way === 'deeper') return ahead < 1e-3 ? ahead + COUNT : ahead;
  if (way === 'back') return ahead < 1e-3 ? -COUNT : ahead - COUNT;
  return ahead > COUNT / 2 ? ahead - COUNT : ahead;
}
