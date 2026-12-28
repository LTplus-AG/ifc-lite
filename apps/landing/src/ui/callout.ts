/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { HoverPoint } from '../world/api.js';
import type { IfcFact } from '../world/contract.js';
import { get, make } from './dom.js';
import { lay, type Box } from './lay.js';

/** The title block and the note that stands on it, as one box. */
function panelBox(): Box {
  const boxes = [...document.querySelectorAll('.block, .here .note')].map((part) => part.getBoundingClientRect());
  return {
    left: Math.min(...boxes.map(({ left }) => left)), top: Math.min(...boxes.map(({ top }) => top)),
    right: Math.max(...boxes.map(({ right }) => right)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)),
  };
}

/** The element under the pointer, on a leader line, with what the IFC file says about it. */
export class Callout {
  private readonly host = get('#callout');
  private readonly card = make('div', 'card');
  private shown: IfcFact | null = null;
  /** The pointer is on the text or the controls, so what lies behind them is not meant. */
  private away = false;

  constructor() {
    this.host.append(make('span', 'leader'), this.card);
    document.addEventListener('pointerover', ({ target }) => {
      this.away = target instanceof Element && target.closest('.block, .note, .ruler') !== null;
      if (this.away) this.host.hidden = true;
    });
    // Enter names what is in the middle of the picture, wherever the pointer was left.
    document.addEventListener('keydown', () => { this.away = false; });
  }

  show(fact: IfcFact | null, at: HoverPoint | null): void {
    this.host.hidden = !fact || !at || this.away;
    if (!fact || !at || this.away) {
      this.shown = null;
      return;
    }
    if (fact !== this.shown) this.fill(fact);
    this.shown = fact;
    const { offsetWidth: width, offsetHeight: height } = this.host;
    const { side, left, top } = lay(at, { width, height }, { width: innerWidth, height: innerHeight }, panelBox());
    this.host.dataset.side = side;
    this.host.style.setProperty('--point', `${Math.round(at.x - left)}px`);
    this.host.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  private fill(fact: IfcFact): void {
    const properties = make('dl');
    for (const { name, value } of (fact.properties ?? []).slice(0, 3)) properties.append(make('dt', '', name), make('dd', '', value));
    const head = make('code', '', `${fact.type} `);
    head.append(make('span', 'id', `#${fact.expressId}`));
    this.card.replaceChildren(head, make('b', '', fact.name), make('code', 'id', fact.globalId));
    if (properties.childElementCount) this.card.append(properties);
  }
}

/** The same in one sentence, for a screen reader. */
export function spoken({ type, name, properties = [] }: IfcFact): string {
  return [`${type}, ${name}`, ...properties.slice(0, 3).map((property) => `${property.name} ${property.value}`)].join('. ');
}
