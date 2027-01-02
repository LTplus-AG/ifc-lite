/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite ids <file.ifc> <rules.ids> [options]
 * ifc-lite ids <audit|lint|fmt|diff> …
 *
 * Validate an IFC file against IDS (Information Delivery Specification)
 * rules, or run one of the IDS authoring subcommands on an IDS file.
 */

import { readFile } from 'node:fs/promises';
import { printJson, hasFlag, getFlag, fatal } from '../output.js';
import { IfcInputError } from '@ifc-lite/parser/step-input';
import { auditIDSStructure, type IDSValidationReport } from '@ifc-lite/ids';
import { createDataAccessor } from '@ifc-lite/ids/bridge';
import { idsAuditCommand, idsLintCommand } from './ids-audit-lint.js';
import { idsDiffCommand } from './ids-diff.js';
import { idsExplainCommand } from './ids-explain.js';
import { idsFmtCommand } from './ids-fmt.js';

/**
 * Authoring subcommands. A first argument with one of these names is the
 * subcommand, never a model path: validation needs a model file AND an IDS
 * file, and a model file named `lint` (no extension) is not a real input.
 */
const SUBCOMMANDS: Record<string, (args: string[]) => Promise<void>> = {
  audit: idsAuditCommand,
  lint: idsLintCommand,
  fmt: idsFmtCommand,
  diff: idsDiffCommand,
  explain: idsExplainCommand,
};

/** Flags that consume the following argument, so it is never mistaken for a
 *  positional file path. `--locale de file.ifc rules.ids` would otherwise
 *  have the naive `args.filter(a => !a.startsWith('-'))` idiom swallow `de`
 *  as `ifcPath` (see diff.ts's `VALUE_FLAGS` / mcp.ts's `MCP_VALUE_FLAGS`
 *  for the same fix applied elsewhere in this package). */
const VALUE_FLAGS = new Set(['--locale']);

function idsPositionals(args: string[]): string[] {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('-')) {
      if (VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    positional.push(arg);
  }
  return positional;
}

export async function idsCommand(args: string[]): Promise<void> {
  const sub = Object.hasOwn(SUBCOMMANDS, args[0] ?? '') ? SUBCOMMANDS[args[0]] : undefined;
  if (sub) return sub(args.slice(1));
  const positional = idsPositionals(args);
  if (positional.length < 2) fatal('Usage: ifc-lite ids <file.ifc> <rules.ids> [--json]');

  const [ifcPath, idsPath] = positional;
  const jsonOutput = hasFlag(args, '--json');
  const locale = (getFlag(args, '--locale') ?? 'en') as 'en' | 'de' | 'fr';

  // Loaded on demand: the model loader pulls in the geometry/wasm stack,
  // which the IDS-only subcommands above never need.
  const { createHeadlessContext } = await import('../loader.js');
  let bim: Awaited<ReturnType<typeof createHeadlessContext>>['bim'];
  let report: IDSValidationReport;
  try {
    const context = await createHeadlessContext(ifcPath, { throwOnInputError: true });
    bim = context.bim;
    const { store } = context;

    // Read IDS file
    const idsContent = await readFile(idsPath, 'utf-8');

    // Parse and validate
    const idsDoc = await bim.ids.parse(idsContent);

    // The shared bridge accessor is the canonical IfcDataStore →
    // IFCDataAccessor projection (same one the viewer and MCP server use).
    const accessor = createDataAccessor(store);

    report = (await bim.ids.validate(idsDoc, {
      accessor,
      modelInfo: { schemaVersion: store.schemaVersion },
      locale,
      // For human-readable output only the failures matter; dropping
      // passing entity results keeps the report bounded on large models.
      includePassingEntities: jsonOutput,
      onProgress: (p) => {
        if (!jsonOutput && p.phase !== 'complete') {
          const spec = Math.min(p.specificationIndex + 1, p.totalSpecifications);
          process.stderr.write(`\r  Validating: spec ${spec}/${p.totalSpecifications} (${p.percentage}%)`);
        }
      },
    })) as IDSValidationReport;
  } catch (error: unknown) {
    if (!(error instanceof IfcInputError)) throw error;
    const message = error.message.startsWith('NOT EVALUATED:') ? error.message : `NOT EVALUATED: ${error.message}`;
    if (jsonOutput) printJson({ error: message });
    else process.stdout.write(`${message}\n`);
    process.exitCode = 2;
    return;
  }

  if (!jsonOutput) process.stderr.write('\n');
  const { summary } = report;
  const uncertain = summary.notEvaluatedSpecifications ?? 0;
  const definite = summary.failedSpecifications - uncertain;
  const emptyRuleset = summary.totalSpecifications === 0;
  const exitCode = emptyRuleset || definite > 0 ? 1 : uncertain > 0 ? 2 : 0;
  const audit = await auditIDSStructure(report.source.document, { xsdValidation: false, coherenceChecks: false });
  const warnings = audit.issues.filter(issue =>
    issue.code === 'E_IFC_ENTITY_UNKNOWN' || issue.code === 'E_IFC_PROP_NOT_IN_PSET' || issue.code === 'W_IFC_PSET_RESERVED_PREFIX'
  ).map(issue => issue.message);

  if (jsonOutput) {
    printJson({
      summary: { ...bim.ids.summarize(report), notEvaluatedSpecifications: uncertain },
      report,
      ...(warnings.length > 0 && { warnings }),
      ...(emptyRuleset && { error: 'declares zero specifications' }),
    });
  } else {
    process.stdout.write('\n  IDS Validation Results\n  ─────────────────────\n');
    process.stdout.write(`  Specifications: ${summary.passedSpecifications}/${summary.totalSpecifications} passed, ${uncertain} not evaluated\n`);
    process.stdout.write(`  Entities:       ${summary.totalEntitiesPassed}/${summary.totalEntitiesChecked} passed\n`);
    process.stdout.write(`  Failed:         ${definite} specs\n`);
    for (const warning of warnings) process.stdout.write(`  Warning: ${warning}\n`);
    for (const spec of report.specificationResults) {
      for (const gap of spec.notEvaluated ?? []) {
        const target = gap.expressId === null ? '' : ` #${gap.expressId}`;
        process.stdout.write(`  ${spec.specification.name}${target}: ${gap.reason}\n`);
      }
    }
    const verdict = emptyRuleset ? 'ERROR (declares zero specifications)'
      : exitCode === 2 ? 'NOT EVALUATED' : exitCode === 1 ? 'FAIL' : 'PASS';
    process.stdout.write(`\n  Result: ${verdict}\n\n`);
  }
  process.exitCode = exitCode;
}
