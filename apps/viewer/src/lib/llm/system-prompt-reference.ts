/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  NAMESPACE_SCHEMAS,
  type LlmTaskIntent,
  type MethodPlacementKind,
  type MethodSchema,
} from '@ifc-lite/sandbox/schema';
import type { PromptTaskContext } from './system-prompt.js';

interface NamespacedMethod {
  namespace: string;
  method: MethodSchema;
}

function getAllNamespacedMethods(): NamespacedMethod[] {
  return NAMESPACE_SCHEMAS.flatMap((namespace) => namespace.methods.map((method) => ({
    namespace: namespace.name,
    method,
  })));
}

export function inferPromptIntent(task?: PromptTaskContext): LlmTaskIntent {
  if (task?.diagnostics && task.diagnostics.length > 0) return 'repair';

  const text = task?.userPrompt?.toLowerCase() ?? '';
  if (!text) return 'create';
  if (/\bfix|error|failed|repair|debug|why\b/.test(text)) return 'repair';
  if (/\bcolor|hide|show|isolate|highlight|visuali[sz]e|fly to\b/.test(text)) return 'visualize';
  if (/\bquery|inspect|analy[sz]e|material|classification|property|quantity|metadata|what is|list\b/.test(text)) return 'inspect';
  if (/\bmodify|update|change|edit|rename|delete|set property\b/.test(text)) return 'modify';
  if (/\bexport|csv|json|download\b/.test(text)) return 'export';
  return 'create';
}

function formatKeys(keys: string[]): string {
  return keys.map((key) => `\`${key}\``).join(', ');
}

export function buildIntentMethodSection(intent: LlmTaskIntent): string {
  const matches = getAllNamespacedMethods()
    .filter(({ method }) => method.llmSemantics?.taskTags?.includes(intent))
    .slice(0, 12);

  if (matches.length === 0) return '';

  const lines = ['## CURRENT TASK FOCUS', `- Primary intent: \`${intent}\``];
  for (const { namespace, method } of matches) {
    const synopsis = method.llmSemantics?.useWhen ?? method.doc;
    lines.push(`- \`bim.${namespace}.${method.name}(...)\`: ${synopsis}`);
  }
  return lines.join('\n');
}

export function buildCreateContractCheatSheet(): string {
  const createNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'create');
  if (!createNamespace) return '## BIM.CREATE CONTRACT CHEAT SHEET';

  const lines = ['## BIM.CREATE CONTRACT CHEAT SHEET'];
  for (const method of createNamespace.methods) {
    const semantics = method.llmSemantics;
    if (!semantics?.requiredKeys?.length && !semantics?.anyOfKeys?.length) continue;

    const clauses: string[] = [];
    if (semantics.requiredKeys?.length) {
      clauses.push(`use ${formatKeys(semantics.requiredKeys)}`);
    }
    if (semantics.anyOfKeys?.length) {
      clauses.push(`plus one of ${semantics.anyOfKeys.map((group) => group.map((key) => `\`${key}\``).join(' + ')).join(' OR ')}`);
    }
    if (semantics.useWhen) {
      clauses.push(semantics.useWhen);
    }
    if (semantics.cautions?.length) {
      clauses.push(semantics.cautions.join(' '));
    }
    if (method.name === 'addIfcRoof') {
      clauses.push('Do NOT use `Profile`, `Height`, or `ExtrusionHeight` with `addIfcRoof`.');
    }
    if (method.name === 'addIfcSlab') {
      clauses.push('Here `Profile` means a 2D point array, not a generic IFC profile object.');
    }
    if (method.name === 'addIfcWallDoor' || method.name === 'addIfcWallWindow') {
      clauses.push('Use wall-local `Position` relative to the host wall, typically `[alongWall, 0, baseOrSillHeight]`.');
    }
    lines.push(`- \`${method.name}\`: ${clauses.join('. ')}`);
  }

  lines.push('- Wall-hosted openings: use `Openings` inside `addIfcWall(...)` when you only need a void.');
  lines.push('- If the user asks for a house roof, pitched roof, or gable roof, default to `addIfcGableRoof`.');
  lines.push('- `addIfcDoor` and `addIfcWindow`: these create standalone axis-aligned elements, not wall-hosted inserts.');
  lines.push('- `addElement`: Use `IfcType`, `Placement: { Location: [...] }`, `Profile`, and `Depth`. Use `IfcType` not `Type`; use `Placement` not `Position`.');
  return lines.join('\n');
}

export function buildPlacementSemanticsSection(): string {
  const createNamespace = NAMESPACE_SCHEMAS.find((schema) => schema.name === 'create');
  if (!createNamespace) return '## PLACEMENT SEMANTICS';

  const groups = new Map<MethodPlacementKind, string[]>();
  for (const method of createNamespace.methods) {
    const placement = method.llmSemantics?.placement;
    if (!placement) continue;
    groups.set(placement, [...(groups.get(placement) ?? []), method.name]);
  }

  const formatGroup = (placement: MethodPlacementKind, label: string) => {
    const methods = groups.get(placement) ?? [];
    return methods.length > 0 ? `- ${label}: ${methods.map((name) => `\`${name}\``).join(', ')}.` : null;
  };

  return [
    '## PLACEMENT SEMANTICS',
    formatGroup('storey-relative', 'Common storey-relative methods'),
    formatGroup('wall-local', 'Hosted wall insert methods'),
    formatGroup('world', 'World-placement methods'),
    formatGroup('explicit-placement', 'Explicit-placement generic methods'),
    '- EVERY coordinate passed to `bim.create.addIfc*(h, storey, ...)` is relative to that storey. The storey placement carries `Elevation`, and the builder applies it exactly once.',
    '- So do NOT add the storey elevation to an element Z inside a storey loop: adding it again puts the element at 2x the elevation.',
    '- `Z = 0` means floor level of the storey you passed, whatever that storey\'s elevation is.',
  ].filter((line): line is string => Boolean(line)).join('\n');
}

export function buildInspectionGuidance(): string {
  const preferredOrder = [
    'query.selection',
    'query.storeys',
    'query.path',
    'query.storey',
    'query.attributes',
    'query.properties',
    'query.property',
    'query.quantities',
    'query.materials',
    'query.classifications',
    'query.documents',
    'query.typeProperties',
    'query.relationships',
    'query.related',
  ];

  const lookup = new Map<string, string>();
  for (const { namespace, method } of getAllNamespacedMethods().filter(({ method }) => method.llmSemantics?.inspectFirst)) {
    let args = '';
    if (['path', 'storey', 'attributes', 'properties', 'property', 'quantities', 'materials', 'classifications', 'documents', 'typeProperties', 'relationships'].includes(method.name)) {
      args = 'entity';
    } else if (method.name === 'related') {
      args = 'entity, relType, direction';
    }
    lookup.set(`${namespace}.${method.name}`, `\`bim.${namespace}.${method.name}(${args})\``);
  }

  const methods = preferredOrder
    .map((key) => lookup.get(key))
    .filter((value): value is string => Boolean(value));
  return methods.join(', ');
}

/** Map ArgType → TypeScript type string for prompt */
function argTypeToTS(argType: string, tsOverride?: string): string {
  if (tsOverride) return tsOverride;
  switch (argType) {
    case 'string': return 'string';
    case 'number': return 'number';
    case 'dump': return 'object';
    case 'entityRefs': return 'BimEntity[]';
    case '...strings': return '...string[]';
    default: return 'unknown';
  }
}

/** Map ReturnType → TypeScript type string */
function returnTypeToTS(returnType: string, tsOverride?: string): string {
  if (tsOverride) return tsOverride;
  switch (returnType) {
    case 'void': return 'void';
    case 'string': return 'string';
    case 'value': return 'unknown';
    default: return 'unknown';
  }
}

/** Generate the full API reference from NAMESPACE_SCHEMAS */
function buildApiReference(): string {
  const sections: string[] = [];

  for (const ns of NAMESPACE_SCHEMAS) {
    const lines: string[] = [`### bim.${ns.name} — ${ns.doc}`];

    for (const method of ns.methods) {
      const params = method.args.map((argType, i) => {
        const name = method.paramNames?.[i] ?? `arg${i}`;
        const tsType = argTypeToTS(argType, method.tsParamTypes?.[i]);
        return `${name}: ${tsType}`;
      }).join(', ');

      const ret = returnTypeToTS(method.returns, method.tsReturn);
      lines.push(`- \`bim.${ns.name}.${method.name}(${params})\` → \`${ret}\``);
      lines.push(`  ${method.doc}`);
    }

    sections.push(lines.join('\n'));
  }

  return sections.join('\n\n');
}

export function listNamespaces(): string {
  return NAMESPACE_SCHEMAS.map((ns) => ns.name).join(', ');
}

// Cache the API reference — it never changes at runtime
let _cachedApiRef: string | null = null;
export function getApiReference(): string {
  if (!_cachedApiRef) {
    _cachedApiRef = buildApiReference();
  }
  return _cachedApiRef;
}
