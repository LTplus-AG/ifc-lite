/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The parametric definitions an IFCX file embeds: the `ifcxparam::definition`
 * attribute holds each as canonical JSON text. Entity tables leave these nodes
 * out, so they are read from the file's own bytes, in a worker.
 */

import { DEFINITION_BYTE_LIMIT, exceedsDefinitionLimit } from './check.js';
import { MAX_DEPTH, scanJson } from './json-scan.js';

export interface EmbeddedDefinition {
  /** `id version`, or the node's path when the text has none. */
  label: string;
  /** As embedded. */
  canonical: string;
}

const DEFINITION = 'ifcxparam::definition';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `layers` weakest first, as a composition keeps them: a later opinion on a node wins and `null` removes it. */
export function embeddedDefinitions(layers: readonly Uint8Array[]): EmbeddedDefinition[] {
  const byPath = new Map<string, string>();
  for (const layer of layers) {
    const file: unknown = JSON.parse(new TextDecoder().decode(layer));
    const data = isRecord(file) && Array.isArray(file.data) ? file.data : [];
    for (const node of data) {
      if (!isRecord(node) || typeof node.path !== 'string' || !isRecord(node.attributes)) continue;
      const text = node.attributes[DEFINITION];
      if (typeof text === 'string') byPath.set(node.path, text);
      else if (text === null) byPath.delete(node.path);
    }
  }
  const unique = new Map([...byPath].map(([path, canonical]) => [canonical, { label: labelOf(canonical) ?? path, canonical }]));
  return [...unique.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // swallow-ok: a broken definition is still offered, as the text it is
  }
}

function labelOf(text: string): string | undefined {
  const definition = parsed(text);
  if (!isRecord(definition) || typeof definition.id !== 'string') return undefined;
  return typeof definition.version === 'string' ? `${definition.id} ${definition.version}` : definition.id;
}

/**
 * Canonical text is one line; a copy to read and edit is indented. Text that is
 * broken, too large or too deep stays as it is, for the check to report.
 */
export function editableCopy({ canonical }: EmbeddedDefinition): string {
  if (exceedsDefinitionLimit(canonical) || parsed(canonical) === undefined) return canonical;
  const copy = indented(canonical);
  return copy === undefined || exceedsDefinitionLimit(copy) ? canonical : copy;
}

/**
 * Valid JSON with its whitespace replaced by an indentation and every token as
 * written: parsing and printing would drop a repeated member and round numbers.
 */
function indented(text: string): string | undefined {
  let out = '';
  let depth = 0;
  const line = () => `\n${'  '.repeat(depth)}`;
  for (const [token] of text.matchAll(/"(?:[^"\\]+|\\.)*"|[{[]\s*[}\]]|[{}[\],:]|[^\s{}[\],:"]+/g)) {
    if (token === '{' || token === '[') {
      depth += 1;
      out += token + line();
    } else if (token === '}' || token === ']') {
      depth -= 1;
      out += line() + token;
    } else if (token === ',') out += token + line();
    else if (token === ':') out += ': ';
    else out += /^[{[]/.test(token) ? token[0] + token.at(-1) : token;
    // Indentation multiplies the text, so stop as soon as the copy is not wanted.
    if (depth > MAX_DEPTH || out.length > DEFINITION_BYTE_LIMIT) return undefined;
  }
  return `${out}\n`;
}

/**
 * The other definitions of the file, for the copy's pins. The evaluator refuses
 * the whole call on JSON it cannot load, including text `JSON.parse` accepts:
 * a repeated member, nesting past 600, an unpaired surrogate.
 */
export function pinnedDocuments(all: readonly EmbeddedDefinition[], copied: EmbeddedDefinition): string[] {
  return all.filter((other) => other !== copied && scanJson(other.canonical).ok).map((other) => other.canonical);
}
