/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { WorldState } from '../world/api.js';
import { STOPS } from '../world/journey.js';
import { get, make } from './dom.js';
import { DEPTHS, type Depth } from './places.js';

/** How far from its rest, in t, a stop's text stays. It is there on the plateau only, never in flight. */
const PLATEAU = 0.11;

/** One stop's text: a headline on the picture and, on the title block, a note with three depths behind buttons. */
class Sheet {
  readonly section: HTMLElement;
  readonly headline: HTMLElement;
  readonly note: HTMLElement;
  /** Whether the picture is made from data whose owner must be named on it. */
  readonly sourced: boolean;
  private readonly hold: HTMLElement;
  private readonly buttons: Record<Depth, HTMLElement>;
  private readonly panels: Record<Depth, HTMLElement>;

  constructor(index: number, onPress: (depth: Depth) => void, onFound: (depth: Depth) => void) {
    this.section = get(`[data-stop="${index}"]`);
    this.sourced = this.section.dataset.sourced !== undefined;
    this.headline = get('h1, h2', this.section);
    this.hold = get('.hold', this.section);
    this.note = get('.note', this.section);
    // On phones an open note carries the headline itself, and the picture stays free. See `.title` in world.css.
    const title = make('p', 'title', this.headline.textContent ?? '');
    title.setAttribute('aria-hidden', 'true');
    this.note.prepend(title);
    const find = (kind: string): Record<Depth, HTMLElement> => ({
      what: get(`${kind}[data-depth="what"]`, this.note),
      how: get(`${kind}[data-depth="how"]`, this.note),
      proof: get(`${kind}[data-depth="proof"]`, this.note),
    });
    this.buttons = find('button');
    this.panels = find('.depth');
    for (const depth of DEPTHS) {
      this.buttons[depth].addEventListener('click', () => onPress(depth));
      // Find-in-page looks into closed panels and opens the one it needs.
      this.panels[depth].addEventListener('beforematch', () => onFound(depth));
    }
    this.note.addEventListener('scroll', this.edge, { passive: true });
    const sizes = new ResizeObserver(this.edge);
    for (const part of [this.note, ...this.note.children]) sizes.observe(part);
  }

  /** Marks a note that goes on below its lower edge, so that the edge can fade instead of cutting a line. */
  private readonly edge = (): void => {
    const { scrollHeight, clientHeight, scrollTop } = this.note;
    this.note.toggleAttribute('data-more', scrollHeight - clientHeight - scrollTop > 4);
  };

  show(open: Depth | null): void {
    this.note.dataset.open = open ?? '';
    for (const depth of DEPTHS) {
      this.buttons[depth].setAttribute('aria-expanded', String(depth === open));
      if (depth === open) this.panels[depth].removeAttribute('hidden');
      else this.panels[depth].setAttribute('hidden', 'until-found');
    }
    this.note.scrollTop = 0;
    this.edge();
  }

  /** Back to the plain document, where everything is open. */
  release(): void {
    for (const depth of DEPTHS) this.panels[depth].removeAttribute('hidden');
    this.hold.removeAttribute('style');
    this.section.removeAttribute('style');
  }

  frame(t: number): void {
    this.holdStill();
    this.section.classList.add('near');
    this.section.classList.toggle('here', Math.abs(t) < PLATEAU);
  }

  leave(): void {
    this.section.classList.remove('here', 'near');
  }

  /** The sticky child would slide off with its section as it leaves. This takes that slide out again. */
  private holdStill(): void {
    const from = scrollY - Number.parseFloat(this.section.style.top);
    const slack = Number.parseFloat(this.section.style.height) - this.hold.offsetHeight;
    const slide = from < 0 ? from : Math.max(0, from - slack);
    this.hold.style.transform = Number.isFinite(slide) && Math.abs(slide) >= 0.5 ? `translateY(${slide.toFixed(1)}px)` : '';
  }
}

export class Sheets {
  private readonly all = STOPS.map((_, index) => new Sheet(index, (depth) => this.press(depth), (depth) => this.open(depth)));
  /** The same depth is open on every sheet, so whoever opens one once keeps reading. */
  private depth: Depth | null = null;
  /** Lap on which the first depth was opened. Going round leads one further, unless the visitor picked a deeper one. */
  private openedOn: number | null = null;
  private lap = 0;
  private stop = -1;
  private readonly source = get('#source');

  /** On phones the scale bar stands on the note, whatever its height. */
  private readonly heights = new ResizeObserver(() => this.measure());

  /** `onDepth` hears of every depth that opens or closes, however it came to that. */
  constructor(private readonly onDepth: () => void) {
    for (const { note } of this.all) this.heights.observe(note);
  }

  /** Without the borders: the lower one is the paper behind the title block. See `--slack` in world.css. */
  private measure(): void {
    const shown = this.all[this.stop] ?? this.all.find(({ note }) => note.clientHeight > 0);
    document.documentElement.style.setProperty('--note', `${shown?.note.clientHeight ?? 0}px`);
  }

  get sections(): HTMLElement[] {
    return this.all.map(({ section }) => section);
  }

  /** The address of a sheet as it is read now, with the depth that is open. */
  addressOf(stop: number): string {
    return `#${STOPS[stop].id}${this.depth ? `-${this.depth}` : ''}`;
  }

  /** Over the picture the depths start closed. */
  close(): void {
    this.show(null);
  }

  release(): void {
    for (const sheet of this.all) sheet.release();
  }

  open(depth: Depth): void {
    this.openedOn = depth === 'what' ? this.lap : null;
    this.show(depth);
  }

  private press(depth: Depth): void {
    if (depth === this.depth) this.close();
    else this.open(depth);
  }

  private show(depth: Depth | null): void {
    this.depth = depth;
    for (const sheet of this.all) sheet.show(depth);
    this.onDepth();
  }

  /** One lap on, one depth further. Not while the keyboard is in the text. */
  private round(lap: number): void {
    this.lap = lap;
    if (!this.depth || this.openedOn === null || this.all.some(({ section }) => section.contains(document.activeElement))) return;
    const depth = DEPTHS[Math.max(0, lap - this.openedOn) % DEPTHS.length];
    if (depth !== this.depth) this.show(depth);
  }

  frame(state: Readonly<WorldState>): void {
    if (state.lap !== this.lap) this.round(state.lap);
    const here = this.all[state.stop];
    if (state.stop !== this.stop) {
      this.all[this.stop]?.leave();
      this.stop = state.stop;
      this.measure();
      this.source.hidden = !here.sourced;
    }
    here.frame(state.t);
    // Every rendered picture and the mesh view are dark enough behind the headline for white, scripts/headline.mjs
    // measures it. A drawing is on paper. So the ink is known before any picture is.
    document.documentElement.dataset.ink = state.shown === 'drawing' ? 'dark' : 'light';
  }
}
