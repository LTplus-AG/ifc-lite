/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { buildCommandHelp, buildHelp } from './help.js';

const help = buildHelp('0.0.0');

/** The rows under a two-space `Title:` heading, up to the next such heading. */
function section(title: string): string[] {
  const lines = help.split('\n');
  const start = lines.indexOf(`  ${title}:`);
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}\S/.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).filter((line) => line.trim() !== '');
}

/** Command names the rows call, at the start of a row or after a pipe. */
function calledCommands(rows: string[]): string[] {
  return rows.flatMap((row) => [...row.matchAll(/(?:^\s*|\|\s*)ifc-lite\s+(\S+)/g)].map((match) => match[1]));
}

describe('ifc-lite --help examples and footer (#14727)', () => {
  it.each(['Examples', 'Pipe-friendly'])('shows runnable commands under "%s", all of them documented', (title) => {
    const commands = calledCommands(section(title));
    expect(commands.length).toBeGreaterThan(0);
    const undocumented = commands.filter((command) => buildCommandHelp('0.0.0', command) === null);
    expect(undocumented).toEqual([]);
  });

  it('ends with a link to learn more', () => {
    expect(help.trimEnd().split('\n').at(-1)).toMatch(/^ {2}Learn more: https:\/\/\S+$/);
  });
});
