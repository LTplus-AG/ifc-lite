/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OwnFacts } from '../world/levels/point/own/index.js';
import type { World } from '../world/api.js';
import { get, make } from './dom.js';
import { MESHABLE } from './engine-worker.js';
import { count, size } from './length.js';

interface Hosts {
  /** Where the answer stands at stop `point`. A live region. */
  out: HTMLElement;
  /** The file picker, where the keyboard goes back to when a button it stood on is gone. */
  picker: HTMLElement;
  world: World;
  /** Makes the triangles as well and writes the timing into an element, or why there is none. `onEnd` hears whether it worked. */
  mesh(file: File, into: HTMLElement, onEnd: (made: boolean) => void): void;
}

/** The visitor's own file in the picture: its lines at stop `point`, its bytes at stop `bits`. */
export class OwnFile {
  private readonly atBits = get('[data-own]');
  private reading: AbortController | undefined;
  /** What stood in `out` before the present reading began. It is true again if that comes to nothing. */
  private before: Node[] | undefined;
  /** Puts terrace.ifc back into the picture. Only there while a file of the visitor's is in it. */
  private close: (() => void) | undefined;

  /** A file of the visitor's is in the picture or being read. Loading the page again would lose it. */
  get held(): boolean {
    return this.close !== undefined || (this.reading !== undefined && !this.reading.signal.aborted && this.before !== undefined);
  }

  /** The page's own file is asked for: ends a reading and takes the visitor's file out of the picture. */
  leave(): void {
    this.reading?.abort();
    this.before = undefined;
    this.close?.();
  }

  async open(file: File, { out, picker, world, mesh }: Hosts): Promise<void> {
    this.reading?.abort();
    const { signal } = (this.reading = new AbortController());
    this.before ??= [...out.childNodes];
    const progress = make('p', 'fine', 'Starting');
    // Spoken once, not with every step.
    progress.setAttribute('aria-hidden', 'true');
    const cancel = make('button', 'btn', 'Cancel');
    const show = (...nodes: Node[]): void => {
      const held = document.activeElement === cancel;
      out.replaceChildren(...nodes);
      this.before = undefined;
      if (held) picker.focus();
    };
    cancel.addEventListener('click', () => {
      this.reading?.abort();
      show(...(this.before ?? []));
    });
    out.replaceChildren(make('p', 'name', file.name), make('p', 'sr', 'Reading the file.'), progress, make('p', 'more'));
    get('.more', out).append(cancel);
    try {
      const { openFile, closeFile } = await import('../world/levels/point/own/index.js');
      const facts = await openFile(file, {
        signal,
        onStep({ share, records }) {
          progress.textContent = share < 1 ? `${Math.floor(share * 100)} %, ${count(records)} lines` : `${count(records)} lines. Looking for a point.`;
        },
      });
      world.inspect(false);
      this.close = (): void => {
        this.close = undefined;
        closeFile();
        world.inspect(false);
        out.replaceChildren();
        this.atBits.replaceChildren();
      };
      const back = (): void => this.close?.();
      show(...this.point(facts, back));
      if (facts.bytes < MESHABLE) {
        const more = make('button', 'btn', 'Make the triangles too');
        const timing = make('div', 'out');
        const row = get('.more', out);
        // It stays where it is while the work runs, and in the keyboard's reach: `disabled` would take the focus away.
        more.addEventListener('click', () => {
          if (more.hasAttribute('aria-disabled')) return;
          more.setAttribute('aria-disabled', 'true');
          mesh(file, timing, (made) => {
            more.removeAttribute('aria-disabled');
            if (!made) return;
            // Only for somebody at the keyboard who is still here. A mouse leaves the focus on the button as well, and to
            // focus something on a sheet the visitor has left would travel back there.
            if (more.matches('.here :focus-visible')) get('.link', row).focus();
            more.remove();
          });
        });
        row.before(timing);
        row.prepend(more);
      }
      this.atBits.replaceChildren(...this.bits(facts, back));
    } catch (error) {
      if (signal.aborted) return;
      // A file opened earlier is still in the picture, so what is said about it stays.
      show(make('p', '', error instanceof Error ? error.message : String(error)), ...(this.close ? this.before ?? [] : []));
    }
  }

  private back(action: () => void): HTMLElement {
    const row = make('p', 'more');
    const button = make('button', 'link', 'Back to terrace.ifc');
    button.addEventListener('click', action);
    row.append(button);
    return row;
  }

  private point(facts: OwnFacts, back: () => void): HTMLElement[] {
    const parts = [
      make('p', 'name', facts.name),
      make('p', 'fine', `${facts.schema}, ${size(facts.bytes)}, ${count(facts.records)} lines.`),
      make('code', 'line', facts.point.line),
    ];
    if (!facts.complete) parts.push(make('p', 'fine', 'The file stops before its end marker.'));
    return [...parts, this.back(back)];
  }

  private bits(facts: OwnFacts, back: () => void): HTMLElement[] {
    const { element } = facts;
    const parts = [make('p', 'name', facts.name)];
    if (facts.project) parts.push(make('p', 'fine', `IfcProject ${facts.project}`));
    if (element) parts.push(make('code', 'line', `#${element.expressId} ${element.type} ${element.name}`));
    return [...parts, this.back(back)];
  }
}
