/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// <reference types="node" />
/**
 * The credits on the page are the rows of world/CREDITS.md. Naming swisstopo, and one of its references word for
 * word, is a condition of use, so the text is copied and never retyped.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(new URL('../../world/CREDITS.md', import.meta.url));

interface Credit { used: string; source: string; licence: string }

function read(): { rows: Credit[]; changes: string } {
  const source = readFileSync(file, 'utf8');
  const rows = source.split('\n').filter((line) => line.startsWith('| ')).slice(1).map((line) => {
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 3) throw new Error(`[credits] a row of CREDITS.md does not have three cells: ${line.slice(0, 60)}`);
    const [used, what, licence] = cells;
    return { used, source: what, licence };
  });
  const changes = /^Colours were changed:.*$/m.exec(source)?.[0];
  if (!changes || !rows.some((row) => row.source.includes('© swisstopo'))) throw new Error('[credits] CREDITS.md changed format');
  // The link that leads here says swisstopo.
  const first = (row: Credit): number => Number(row.source.includes('swisstopo'));
  return { rows: rows.sort((a, b) => first(b) - first(a)), changes };
}

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function html(text: string): string {
  return escape(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/https:\/\/[^\s;<]*[^\s;<.,]/g, (url) => `<a href="${url}">${url}</a>`);
}

export function creditRows(): string {
  const { rows, changes } = read();
  const list = rows.map(({ used, source, licence }) => `<div><dt>${html(used)}</dt><dd>${html(source)}. <span>${html(licence)}.</span></dd></div>`);
  return `<dl>${list.join('\n')}</dl>\n<p>${html(changes)}</p>`;
}

/** Whether a stop shows swisstopo data. The face of the lit bit is packed from the terrain and lamps of `site`. */
export function fromSwisstopo(stop: string): boolean {
  return stop === 'bits' || read().rows.some(({ used, source }) => source.includes('swisstopo') && new RegExp(`\\b${stop}\\b`).test(used));
}
