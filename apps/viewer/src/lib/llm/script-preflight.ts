/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { NAMESPACE_SCHEMAS } from '@ifc-lite/sandbox/schema';
import {
  createPreflightDiagnostic,
  formatDiagnosticsForDisplay,
  type PreflightScriptDiagnostic,
} from './script-diagnostics.js';
import { getMethodCalls } from './script-call-extraction.js';
import { validateBareIdentifierTraps, validateCreateContracts } from './script-create-contracts.js';
import { validateDetachedSnippetScope } from './script-detached-scope.js';
import { validateStoreyElevationDoubling } from './script-storey-elevation.js';

function nearestMethodName(method: string, options: string[]): string | null {
  const lower = method.toLowerCase();
  const hit = options.find((m) => m.toLowerCase() === lower);
  if (hit) return hit;
  const close = options.find((m) => m.toLowerCase().includes(lower) || lower.includes(m.toLowerCase()));
  return close ?? null;
}

function validateKnownBimMethods(code: string): string[] {
  const errors: string[] = [];
  const byNamespace = new Map<string, Set<string>>();
  for (const schema of NAMESPACE_SCHEMAS) {
    byNamespace.set(schema.name, new Set(schema.methods.map((m) => m.name)));
  }

  const regex = /\bbim\.(\w+)\.(\w+)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(code)) !== null) {
    const namespace = match[1];
    const method = match[2];
    const knownMethods = byNamespace.get(namespace);
    if (!knownMethods) {
      errors.push(`Unknown namespace \`bim.${namespace}\`.`);
      continue;
    }
    if (!knownMethods.has(method)) {
      const suggestion = nearestMethodName(method, Array.from(knownMethods));
      errors.push(
        suggestion
          ? `Unknown method \`bim.${namespace}.${method}()\`. Did you mean \`bim.${namespace}.${suggestion}()\`?`
          : `Unknown method \`bim.${namespace}.${method}()\`.`,
      );
    }
  }
  return errors;
}

function validateWallHostedOpeningDiagnostics(code: string): PreflightScriptDiagnostic[] {
  const hasWallCalls = code.includes('bim.create.addIfcWall(');
  if (!hasWallCalls) return [];

  const hasWallOpenings = /\bOpenings\s*:/.test(code);
  if (hasWallOpenings) return [];

  const diagnostics: PreflightScriptDiagnostic[] = [];
  const methodMessages = {
    addIfcWindow: 'Suspicious pattern: `bim.create.addIfcWindow(...)` is being used alongside walls, but no wall `Openings` are defined. `addIfcWindow(...)` creates a standalone axis-aligned window and will not auto-align or host into a wall. For wall-hosted inserts, use `bim.create.addIfcWallWindow(...)` or `Openings` on `bim.create.addIfcWall(...)`.',
    addIfcDoor: 'Suspicious pattern: `bim.create.addIfcDoor(...)` is being used alongside walls, but no wall `Openings` are defined. `addIfcDoor(...)` creates a standalone axis-aligned door and will not auto-align or host into a wall. For wall-hosted inserts, use `bim.create.addIfcWallDoor(...)` or `Openings` on `bim.create.addIfcWall(...)`.',
  } satisfies Record<'addIfcWindow' | 'addIfcDoor', string>;

  for (const methodName of Object.keys(methodMessages) as Array<'addIfcWindow' | 'addIfcDoor'>) {
    for (const match of getMethodCalls(code, methodName)) {
      diagnostics.push(createPreflightDiagnostic(
        'wall_hosted_opening_pattern',
        methodMessages[methodName],
        'error',
        {
          methodName,
          symbol: 'Openings',
          failureKind: 'standalone_opening',
          range: match.range,
          line: match.line,
          column: match.column,
          snippet: match.snippet,
          fixHint: `Replace this ${methodName === 'addIfcDoor' ? 'door' : 'window'} call with a wall-hosted insert or add it through the host wall's \`Openings\` payload.`,
          unterminated: match.unterminated,
        },
      ));
    }
  }

  return diagnostics;
}

function validateMetadataQueryPatterns(code: string): string[] {
  const errors: string[] = [];

  if (/bim\.query\.property\(\s*[^,]+,\s*["'`]Pset_MaterialCommon["'`]/.test(code) || /bim\.query\.property\(\s*[^,]+,\s*["'`]Material["'`]\s*,\s*["'`]Name["'`]/.test(code)) {
    errors.push('Suspicious material lookup: materials are usually not stored as ordinary property-set values. Prefer `bim.query.materials(entity)` over querying `Pset_MaterialCommon` or `Material.Name` as a property set.');
  }

  return errors;
}

export function validateScriptPreflightDetailed(code: string): PreflightScriptDiagnostic[] {
  return [
    ...validateKnownBimMethods(code).map((message) => createPreflightDiagnostic(
      message.startsWith('Unknown namespace') ? 'unknown_namespace' : 'unknown_method',
      message,
      'error',
      buildDiagnosticData(message),
    )),
    ...validateCreateContracts(code).map((message) => createPreflightDiagnostic('create_contract', message, 'error', buildDiagnosticData(message))),
    ...validateBareIdentifierTraps(code).map((message) => createPreflightDiagnostic('bare_identifier', message, 'error', buildDiagnosticData(message))),
    ...validateWallHostedOpeningDiagnostics(code),
    ...validateMetadataQueryPatterns(code).map((message) => createPreflightDiagnostic('metadata_query_pattern', message, 'error', buildDiagnosticData(message))),
    ...validateStoreyElevationDoubling(code),
    ...validateDetachedSnippetScope(code),
  ];
}

export function validateScriptPreflight(code: string): string[] {
  return formatDiagnosticsForDisplay(validateScriptPreflightDetailed(code));
}

function buildDiagnosticData(message: string): Record<string, unknown> | undefined {
  const data: Record<string, unknown> = {};
  const methodMatch = /`bim\.\w+\.([A-Za-z0-9_]+)\([^`]*`/.exec(message);
  const symbolMatch = /`([A-Za-z_]\w*)`/.exec(message);

  if (methodMatch) data.methodName = methodMatch[1];
  if (symbolMatch) data.symbol = symbolMatch[1];

  return Object.keys(data).length > 0 ? data : undefined;
}
