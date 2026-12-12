/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { parseFilterBlock, splitJobs } from './ci-path-coverage.mjs';

// All four dependency-free readers must select the same producer. Read only
// direct mapping keys, leaving nested YAML and shell bodies attached to them.
const depth = (line) => line.search(/\S/);
const remedy = 'Use a single dorny/paths-filter step with a block with: mapping and a literal filters: | input.';

function fields(lines) {
  const result = new Map();
  for (let i = 0; i < lines.length;) {
    const start = i++;
    while (i < lines.length && depth(lines[i]) > depth(lines[start])) i++;
    const match = lines[start].trim().match(/^(['"]?)([\w-]+)\1\s*:\s*(.*)$/);
    if (!match) continue;
    const [, , key, raw] = match;
    if (result.has(key)) throw new Error(`changes has duplicate ${key} keys. ${remedy}`);
    const value = raw.replace(/(?:^|\s+)#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
    result.set(key, { value, body: lines.slice(start + 1, i) });
  }
  return result;
}

export function changesFilters(text) {
  const changes = splitJobs(text).filter(job => job.id === 'changes');
  if (changes.length !== 1) throw new Error(`Expected one changes job. ${remedy}`);
  const steps = fields(changes[0].text.split('\n').filter(line => line.trim())).get('steps');
  if (!steps?.body.length || steps.value) throw new Error(`Cannot read changes.steps. ${remedy}`);
  const actions = [];
  const lines = steps.body;
  for (let i = 0; i < lines.length;) {
    const start = i++;
    while (i < lines.length && depth(lines[i]) > depth(lines[start])) i++;
    const step = lines.slice(start, i);
    if (!/^\s*-\s+[^\s{]/.test(step[0])) throw new Error(`Unsupported changes step. ${remedy}`);
    step[0] = step[0].replace('-', ' ');
    const action = fields(step);
    if (action.get('uses')?.value.toLowerCase().startsWith('dorny/paths-filter@')) actions.push(action);
  }
  if (actions.length > 1) throw new Error(`changes has multiple filters producers (dorny/paths-filter). ${remedy}`);
  const inputs = actions[0]?.get('with');
  if (!inputs || inputs.value) throw new Error(`Unsupported changes paths-filter with: input. ${remedy}`);
  const args = fields(inputs.body);
  const block = args.get('filters');
  if (block?.value !== '|') throw new Error(`Unsupported changes paths-filter filters input. ${remedy}`);
  const mode = args.get('predicate-quantifier')?.value ?? 'some';
  if (mode !== 'every' && mode !== 'some') throw new Error('Set changes predicate-quantifier to a literal some or every.');
  return { filters: parseFilterBlock(['filters: |', ...block.body].join('\n')), every: mode === 'every' };
}

// These callers flatten patterns into a union. Refuse intersections they
// cannot represent rather than crediting a path matched by only one arm.
export function unionFilters(text) {
  const { filters, every } = changesFilters(text);
  if (every && [...filters.values()].some(paths => paths.length > 1)) {
    throw new Error('Cannot flatten predicate-quantifier: every. Use one complete pattern per filter.');
  }
  return filters;
}
