/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { record } from './definition.js';

/**
 * A second copy of a definition in which `ui.enabled` and `ui.visible` are derived values, because `flex` of
 * ifcx-param 0.5.0 does not return them. The next release does, and then this file goes.
 *
 * The copy is for the panel only: it has the id of the real definition and other content, so neither it, its
 * digest nor anything evaluated from it may reach a file or a cache key.
 */
export function uiExpressionCopy(json: string): UiExpressionCopy | undefined {
  const doc = record(JSON.parse(json));
  const inputs = Object.entries(record(doc?.inputs) ?? {});
  const taken = [...inputs.map(([id]) => id), ...['derived', 'tables', 'context'].flatMap((member) => Object.keys(record(doc?.[member]) ?? {}))];
  let prefix = 'ui';
  while (taken.some((name) => name.startsWith(prefix))) prefix += 'X';
  const derived: Record<string, unknown> = {};
  const outputs: UiExpressionCopy['outputs'] = {};
  for (const [id, input] of inputs) {
    const ui = record(record(input)?.ui);
    for (const member of ['enabled', 'visible'] as const) {
      if (!record(ui?.[member])) continue;
      const name = `${prefix}_${member}_${id}`;
      derived[name] = { type: 'boolean', expr: ui![member] };
      outputs[name] = { input: id, member };
    }
  }
  if (!doc || !Object.keys(derived).length) return undefined;
  const { form, kind, id, version, language, enums, inputs: declared, tables, context } = doc;
  const copy = { form, kind, id, version, language, enums, inputs: declared, tables, context, derived: { ...record(doc.derived), ...derived } };
  return { json: JSON.stringify(copy), outputs };
}

export interface UiExpressionCopy {
  json: string;
  outputs: Record<string, { input: string; member: 'enabled' | 'visible' }>;
}
