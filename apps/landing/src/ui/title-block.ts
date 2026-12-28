/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { World } from '../world/api.js';
import type { Mode } from '../world/contract.js';
import { STOPS } from '../world/journey.js';
import { get, make } from './dom.js';
import { scale } from './length.js';
import type { Reading } from './margin.js';
import { tick } from './tick.js';

/** What is said while a level, or the way it is to be drawn, is still on its way. */
const WAITS: Record<Mode, string> = { render: 'Model loading', drawing: 'Drawing loading', mesh: 'Mesh loading' };

const MODES: readonly Mode[] = ['render', 'drawing', 'mesh'];

/** The scale as an odometer: each figure is a strip of ten that rolls to its place. The style sheet draws them, so the page's text stays free of figures nobody reads. */
class Odometer {
  private shown = '';
  private cells: HTMLElement[] = [];

  constructor(private readonly host: HTMLElement) {}

  show(text: string): void {
    if (text === this.shown) return;
    const shape = (value: string): string => value.replace(/\d/g, '0');
    if (shape(text) !== shape(this.shown)) this.build(text);
    this.shown = text;
    [...text].forEach((char, index) => {
      if (/\d/.test(char)) this.cells[index].style.transform = `translateY(${-10 * Number(char)}%)`;
    });
  }

  private build(text: string): void {
    this.cells = [...text].map((char) => {
      const cell = make('span', /\d/.test(char) ? 'd' : 'c');
      if (cell.className === 'c') cell.dataset.char = char;
      return cell;
    });
    this.host.replaceChildren(...this.cells);
  }
}

export class TitleBlock {
  private readonly odometer = new Odometer(get('#odo'));
  private readonly scale = get('#scale');
  private readonly entity = get('#entity');
  private readonly sheet = get('#sheet-no');
  private readonly where = get('#where');
  private readonly wait = get('#wait');
  private readonly modes = document.querySelectorAll<HTMLInputElement>('.modes input');
  private stop = -1;
  private told = -1;

  constructor(private readonly travel: (steps: number) => void) {
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-step]')) {
      button.addEventListener('click', () => this.travel(Number(button.dataset.step)));
    }
    this.setUpFold();
  }

  /** On a phone the block folds to one row, and the picture has the screen. */
  private setUpFold(): void {
    const button = get<HTMLButtonElement>('#fold');
    button.addEventListener('click', () => {
      const folded = document.documentElement.classList.toggle('folded');
      button.setAttribute('aria-expanded', String(!folded));
    });
  }

  connect(world: World): void {
    for (const input of this.modes) {
      const mode = MODES.find((name) => name === input.value);
      if (!mode) throw new Error(`Unknown drawing mode ${input.value}`);
      // A reload keeps the ticked box in some browsers.
      if (input.checked) world.setMode(mode);
      input.addEventListener('change', () => world.setMode(mode));
    }
  }

  /** The button follows what the world says: a mode that cannot be had is taken back. */
  drawnAs(mode: Mode): void {
    tick(this.modes, mode);
  }

  /** What is still coming, beside the number of the sheet, and the bar under the button is broken until then. */
  waitsFor(mode: Mode | null): void {
    this.wait.textContent = mode ? WAITS[mode] : '';
    document.documentElement.toggleAttribute('data-waits', mode !== null);
    // What was read out goes with it, or changes with it. Something else may stand there by now.
    if (Object.values(WAITS).includes(this.where.textContent)) this.where.textContent = this.wait.textContent;
  }

  /** The same for those who listen. */
  say(mode: Mode): void {
    this.where.textContent = WAITS[mode];
  }

  frame(state: Reading): void {
    if (state.scaleDenominator > 0) this.odometer.show(scale(state.scaleDenominator));
    if (state.stop !== this.stop) {
      this.stop = state.stop;
      this.entity.textContent = STOPS[state.stop].ifc;
      this.sheet.textContent = `${String(state.stop + 1).padStart(2, '0')}/${STOPS.length}`;
    }
    // Screen readers hear where the journey came to rest, not every sheet it passed.
    if (Math.abs(state.t) >= 0.02) return;
    const reading = scale(state.scaleDenominator);
    if (state.scaleDenominator > 0 && this.scale.textContent !== reading) this.scale.textContent = reading;
    if (this.told !== state.stop) {
      if (this.told >= 0) this.where.textContent = `Sheet ${state.stop + 1} of ${STOPS.length}, ${STOPS[state.stop].ifc}, scale ${reading}`;
      this.told = state.stop;
    }
  }
}
