/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The script language of `CodeEditor`: JavaScript/TypeScript with autocomplete
 * for the bim.* API. Completions are auto-generated from the bridge-schema so
 * they stay in sync with the sandbox API automatically.
 */

import { javascript } from '@codemirror/lang-javascript';
import { autocompletion, type CompletionContext, type CompletionResult, type Completion } from '@codemirror/autocomplete';
import type { Extension } from '@codemirror/state';
import { NAMESPACE_SCHEMAS } from '@ifc-lite/sandbox/schema';

/** Namespace → method completions derived from NAMESPACE_SCHEMAS */
interface NamespaceCompletions {
  namespace: string;
  detail: string;
  methods: Completion[];
}

/**
 * Build completions for bim.* SDK methods from the bridge schema.
 * Lazily initialized once, then cached for all CodeEditor instances.
 */
let cachedCompletionMap: Map<string, NamespaceCompletions> | null = null;

function getCompletionMap(): Map<string, NamespaceCompletions> {
  if (cachedCompletionMap) return cachedCompletionMap;

  const map = new Map<string, NamespaceCompletions>();

  for (const ns of NAMESPACE_SCHEMAS) {
    const methods: Completion[] = ns.methods.map(m => ({
      label: m.args.length === 0
        ? `bim.${ns.name}.${m.name}()`   // no-arg methods get ()
        : `bim.${ns.name}.${m.name}(`,    // methods with args get (
      type: 'function',
      detail: m.doc,
    }));
    map.set(ns.name, { namespace: ns.name, detail: ns.doc, methods });
  }

  cachedCompletionMap = map;
  return map;
}

/** bim.* API completions — generated from node registry */
function bimCompletions(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/[\w.]*$/);
  if (!word || (word.from === word.to && !context.explicit)) return null;

  const text = word.text;
  const completionMap = getCompletionMap();

  // Top-level bim completions
  if (text === 'bim' || text === 'bim.') {
    return {
      from: word.from,
      options: Array.from(completionMap.values()).map(ns => ({
        label: `bim.${ns.namespace}`,
        type: 'variable',
        detail: ns.detail,
      })),
    };
  }

  // Namespace method completions
  for (const [ns, data] of completionMap) {
    if (text.startsWith(`bim.${ns}`)) {
      return {
        from: word.from,
        options: data.methods,
      };
    }
  }

  // Entity data field completions — IFC attribute names (both PascalCase and camelCase work)
  if (text.endsWith('.Name') || text.endsWith('.Type') || text.endsWith('.GlobalId')
    || text.endsWith('.name') || text.endsWith('.type') || text.endsWith('.ref')) {
    return {
      from: word.from + text.lastIndexOf('.') + 1,
      options: [
        { label: 'Name', type: 'property', detail: 'IFC Name attribute (IfcLabel)' },
        { label: 'Type', type: 'property', detail: 'IFC entity type (e.g. IfcWall)' },
        { label: 'GlobalId', type: 'property', detail: 'IFC GlobalId (IfcGloballyUniqueId)' },
        { label: 'Description', type: 'property', detail: 'IFC Description attribute (IfcText)' },
        { label: 'ObjectType', type: 'property', detail: 'IFC ObjectType attribute (IfcLabel)' },
        { label: 'ref', type: 'property', detail: 'Entity reference { modelId, expressId }' },
        { label: 'name', type: 'property', detail: 'IFC Name (camelCase alias)' },
        { label: 'type', type: 'property', detail: 'IFC type (camelCase alias)' },
        { label: 'globalId', type: 'property', detail: 'IFC GlobalId (camelCase alias)' },
      ],
    };
  }

  return null;
}

export function scriptLanguage(): Extension {
  return [
    javascript({ typescript: true }),
    autocompletion({
      override: [bimCompletions],
      activateOnTyping: true,
      maxRenderedOptions: 15,
    }),
  ];
}
