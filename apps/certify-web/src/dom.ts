/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Element helper. Children are text nodes or elements, so nothing from a file is ever parsed as HTML. */

export type Child = Node | string | number | null | undefined | false;
type Attributes = Record<string, string | number | boolean | undefined | ((event: Event) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Attributes = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') element.addEventListener(name, value);
    else if (value === true) element.setAttribute(name, '');
    else if (value !== false && value !== undefined) element.setAttribute(name, String(value));
  }
  fill(element, ...children);
  return element;
}

export function fill(element: Element, ...children: Child[]): void {
  element.replaceChildren(...children.filter(child => child !== null && child !== undefined && child !== false).map(child => (child instanceof Node ? child : String(child))));
}

export function table(heads: ReadonlyArray<string | { text: string; number: true }>, rows: ReadonlyArray<readonly Child[]>, caption?: string): HTMLElement {
  const numeric = heads.map(head => typeof head !== 'string');
  return h('div', { class: 'scroll', tabindex: 0, role: 'region', 'aria-label': caption ?? 'Table' },
    h('table', { class: 'ifl-table' },
      h('thead', {}, h('tr', {}, ...heads.map((head, i) => h('th', { scope: 'col', class: numeric[i] ? 'ifl-num' : undefined }, typeof head === 'string' ? head : head.text)))),
      h('tbody', {}, ...rows.map(row => h('tr', {}, ...row.map((cell, i) => h('td', { class: numeric[i] ? 'ifl-num' : undefined }, cell)))))));
}

/** Plan-sheet title block: a grid of keys and values. */
export function titleBlock(cells: ReadonlyArray<readonly [string, Child]>): HTMLElement {
  return h('dl', { class: 'ifl-titleblock' }, ...cells.map(([key, value]) =>
    h('div', { class: 'ifl-titleblock__cell' }, h('dt', { class: 'ifl-titleblock__key' }, key), h('dd', { class: 'ifl-titleblock__value' }, value))));
}

export const code = (text: string): HTMLElement => h('code', {}, text);
export const count = (value: number): string => value.toLocaleString('en-US');

export function bytes(value: number): string {
  if (value < 1000) return `${value} bytes`;
  return value < 1e6 ? `${(value / 1e3).toFixed(1)} kB` : `${(value / 1e6).toFixed(1)} MB`;
}

export function download(name: string, content: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

let tabGroups = 0;

/** Tabs with the keyboard behaviour of the ARIA pattern. A panel is built when it is first opened. */
export function tabs(label: string, panels: ReadonlyArray<{ name: string; build: () => Node }>): HTMLElement {
  const group = `tabs-${++tabGroups}`;
  const buttons = panels.map(({ name }, i) => h('button', {
    type: 'button', role: 'tab', class: 'ifl-tab', id: `${group}-tab-${i}`, 'aria-controls': `${group}-panel-${i}`, click: () => open(i),
  }, name));
  const bodies = panels.map((_, i) => h('div', { role: 'tabpanel', id: `${group}-panel-${i}`, 'aria-labelledby': `${group}-tab-${i}`, hidden: true }));
  const open = (index: number) => {
    buttons.forEach((button, i) => { button.setAttribute('aria-selected', String(i === index)); button.tabIndex = i === index ? 0 : -1; });
    bodies.forEach((body, i) => { body.hidden = i !== index; });
    if (!bodies[index].hasChildNodes()) bodies[index].append(panels[index].build());
  };
  const list = h('div', {
    role: 'tablist', class: 'ifl-tabs', 'aria-label': label,
    keydown: event => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[(event as KeyboardEvent).key];
      if (!step) return;
      const next = (buttons.findIndex(button => button.tabIndex === 0) + step + buttons.length) % buttons.length;
      open(next);
      buttons[next].focus();
    },
  }, ...buttons);
  open(0);
  return h('div', { class: 'tabs' }, list, ...bodies);
}

/** A button-like drop target around a file input. */
export function filePicker(options: { label: string; hint: string; accept: string; pick: (file: File) => void }): HTMLElement {
  const input = h('input', { type: 'file', accept: options.accept, change: () => { if (input.files?.[0]) options.pick(input.files[0]); input.value = ''; } });
  const zone = h('label', { class: 'drop' }, input, h('strong', {}, options.label), h('span', { class: 'ifl-hint' }, options.hint));
  let depth = 0;
  zone.addEventListener('dragenter', event => { event.preventDefault(); depth++; zone.classList.add('is-over'); });
  zone.addEventListener('dragover', event => event.preventDefault());
  zone.addEventListener('dragleave', () => { if (--depth === 0) zone.classList.remove('is-over'); });
  zone.addEventListener('drop', event => {
    event.preventDefault();
    depth = 0;
    zone.classList.remove('is-over');
    const file = event.dataTransfer?.files[0];
    if (file) options.pick(file);
  });
  return zone;
}
