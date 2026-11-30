/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite ext — extension management subcommands.
 *
 *   ifc-lite ext validate <path>   — Validate a manifest or bundle.
 *   ifc-lite ext init <dir>        — Scaffold a minimal extension bundle.
 *
 * Subcommands write data to stdout, status to stderr. Use --json on
 * `validate` to get structured error output suitable for machine
 * consumption (LLM repair loop, CI pipelines).
 *
 * Phase 0 deliverable. Activation/runtime subcommands arrive in later
 * phases.
 */

import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ExtensionRuntime,
  computeRisks,
  createMemorySandboxFactory,
  listCapabilityCatalogue,
  parseCapability,
  parseCapabilities,
  runBundleTests,
  validateManifest,
  type ValidationError,
} from '@ifc-lite/extensions';
import { loadBundleFromDirectory } from '@ifc-lite/extensions/node';
import { hasFlag, fatal, positionals } from '../output.js';
import {
  extKeygenCommand,
  extPackCommand,
  extSignCommand,
  extVerifyCommand,
} from './ext-signing.js';

export async function extCommand(args: string[]): Promise<void> {
  const sub = args[0];
  // Help wherever it appears: the subcommands do not look for it, so
  // `keygen --out k --help` used to write keys instead of answering (#12143).
  if (!sub || args.includes('--help') || args.includes('-h')) {
    printUsage();
    return;
  }
  const rest = args.slice(1);
  switch (sub) {
    case 'validate':
      await extValidateCommand(rest);
      return;
    case 'init':
      await extInitCommand(rest);
      return;
    case 'keygen':
      await extKeygenCommand(rest);
      return;
    case 'pack':
      await extPackCommand(rest);
      return;
    case 'sign':
      await extSignCommand(rest);
      return;
    case 'verify':
      await extVerifyCommand(rest);
      return;
    case 'test':
      await extTestCommand(rest);
      return;
    case 'capabilities':
      await extCapabilitiesCommand(rest);
      return;
    default:
      process.stderr.write(`Unknown ext subcommand: ${sub}\n`);
      printUsage();
      process.exit(1);
  }
}

function printUsage(): void {
  process.stdout.write(`Usage: ifc-lite ext <command> [...args]

Commands:
  validate <path>          Validate a manifest.json or a bundle directory.
                           Flags: --json (machine-readable output)
  init <directory>         Scaffold a minimal extension bundle.
                           Flags: --id <id>, --name <name>
  keygen --out <prefix>    Generate an Ed25519 keypair for signing.
                           Flags: --label <name>
  pack <bundle-dir>        Pack a bundle directory into a .iflx file.
                           Flags: --out <bundle.iflx>, --sign --key <private.iflk>
  sign <bundle>            Sign a bundle directory or unsigned .iflx.
                           Flags: --key <private.iflk>, --out <bundle.iflx>
  verify <bundle.iflx>     Inspect a .iflx file. With --key, verify the
                           signature matches an expected public key.
                           Flags: --key <public.iflk>, --json
  test <bundle-dir>        Run the manifest.tests against a bundle. Uses
                           an in-process sandbox factory; exits non-zero
                           on any failure.
                           Flags: --bail, --json
  capabilities             List every capability in the catalogue with
                           its risk tier and plain-English description.
                           Flags: --json

Run 'ifc-lite ext <command> --help' for command-specific options.
`);
}

// ---------------------------------------------------------------------------
// validate
// ---------------------------------------------------------------------------

async function extValidateCommand(args: string[]): Promise<void> {
  const json = hasFlag(args, '--json');
  const target = args.find((a) => !a.startsWith('-'));
  if (!target) fatal('Usage: ifc-lite ext validate <path> [--json]');
  const path = resolve(target);

  const errors = await runValidate(path);
  if (json) {
    process.stdout.write(`${JSON.stringify({
      target: path,
      ok: errors.length === 0,
      errors,
    }, null, 2)}\n`);
  } else if (errors.length === 0) {
    process.stderr.write(`✓ ${path} is valid.\n`);
  } else {
    process.stderr.write(`✗ ${path} failed validation:\n`);
    for (const err of errors) {
      const path = err.path || '<root>';
      const hint = err.hint ? ` — ${err.hint}` : '';
      process.stderr.write(`  ${path}: [${err.code}] ${err.message}${hint}\n`);
    }
  }
  process.exit(errors.length === 0 ? 0 : 1);
}

async function runValidate(path: string): Promise<ValidationError[]> {
  if (!existsSync(path)) {
    return [{
      path: '',
      code: 'invalid_reference',
      message: `Path does not exist: ${path}`,
    }];
  }

  // If the path is a JSON file, validate as manifest. Otherwise treat as
  // a bundle directory.
  if (path.toLowerCase().endsWith('.json')) {
    let json: unknown;
    try {
      json = JSON.parse(await readFile(path, 'utf-8'));
    } catch (err) {
      return [{
        path: '',
        code: 'invalid_format',
        message: `Could not parse JSON: ${err instanceof Error ? err.message : err}`,
      }];
    }
    const result = validateManifest(json);
    return result.ok ? [] : result.errors;
  }

  const bundle = await loadBundleFromDirectory(path);
  return bundle.ok ? [] : bundle.errors;
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

/** `ext init` flags that take a value: the value is never the directory (`init --id my.ext dir`). */
const EXT_INIT_VALUE_FLAGS = new Set(['--id', '--name']);

async function extInitCommand(args: string[]): Promise<void> {
  // A flag given with no value would make getArg and positionals disagree on
  // which token is the directory (`--id --name Foo bundle` scaffolded ./Foo).
  for (const flag of EXT_INIT_VALUE_FLAGS) {
    if (args.includes(flag) && getArg(args, flag) === undefined) fatal(`${flag} needs a value`);
  }
  const [target] = positionals(args, EXT_INIT_VALUE_FLAGS);
  if (!target) fatal('Usage: ifc-lite ext init <directory> [--id <id>] [--name <name>]');
  const dir = resolve(target);

  const id = getArg(args, '--id') ?? defaultIdFromPath(target);
  const name = getArg(args, '--name') ?? defaultNameFromPath(target);

  if (existsSync(dir)) {
    fatal(`Directory already exists: ${dir}`);
  }

  await mkdir(dir, { recursive: true });
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'src', 'commands'), { recursive: true });

  const manifest = {
    manifestVersion: 1,
    id,
    name,
    description: `${name} — a starter extension scaffolded by ifc-lite ext init.`,
    version: '0.1.0',
    engines: { ifcLiteSdk: '>=2.0.0' },
    capabilities: ['model.read'],
    activation: ['onCommand:ext.starter.hello'],
    contributes: {
      commands: [
        {
          id: 'ext.starter.hello',
          title: 'Hello from starter',
        },
      ],
    },
    entry: {
      commands: {
        'ext.starter.hello': 'src/commands/hello.js',
      },
    },
    tests: [
      {
        name: 'returns the starter greeting',
        command: 'ext.starter.hello',
        fixture: 'empty-model',
        expect: { regex: '^hello$' },
      },
    ],
  };

  await writeFile(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  await writeFile(join(dir, 'src', 'commands', 'hello.js'), STARTER_COMMAND, 'utf-8');
  await writeFile(join(dir, 'README.md'), starterReadme(name), 'utf-8');

  process.stderr.write(`Scaffolded extension at ${dir}\n`);
  process.stderr.write(`  id:   ${id}\n`);
  process.stderr.write(`  name: ${name}\n`);
  process.stderr.write(`Run 'ifc-lite ext validate ${target}' to verify.\n`);
}

// ---------------------------------------------------------------------------
// test
// ---------------------------------------------------------------------------

async function extTestCommand(args: string[]): Promise<void> {
  const json = hasFlag(args, '--json');
  const bail = hasFlag(args, '--bail');
  const target = args.find((a) => !a.startsWith('-'));
  if (!target) fatal('Usage: ifc-lite ext test <bundle-dir> [--bail] [--json]');
  const path = resolve(target);
  if (!existsSync(path)) fatal(`No bundle at ${path}`);

  const bundle = await loadBundleFromDirectory(path);
  if (!bundle.ok) {
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: false, errors: bundle.errors }, null, 2)}\n`);
    } else {
      process.stderr.write(`✗ ${path} failed to load:\n`);
      for (const err of bundle.errors) {
        process.stderr.write(`  ${err.path || '<root>'}: [${err.code}] ${err.message}\n`);
      }
    }
    process.exit(1);
  }

  const grants = parseCapabilities(bundle.value.manifest.capabilities);
  if (!grants.ok) {
    fatal(`Manifest capabilities did not parse: ${grants.errors[0]?.message ?? 'unknown'}`);
  }

  const runtime = new ExtensionRuntime({ factory: createMemorySandboxFactory() });
  const summary = await runBundleTests({
    runtime,
    bundle: bundle.value,
    grants: grants.value,
    bail,
  });

  // A bundle with zero declared tests must not read as a pass: an empty
  // `manifest.tests` (or one dropped by a bad merge) trivially satisfies
  // `failed === 0`. Mirror the `checks.length > 0 && counts.fail === 0`
  // guard used by packages/ids delivery checks/report.
  const ok = summary.results.length > 0 && summary.failed === 0;

  if (json) {
    process.stdout.write(`${JSON.stringify({ ...summary, ok }, null, 2)}\n`);
  } else {
    if (summary.results.length === 0) {
      process.stderr.write(`No tests declared in manifest.\n`);
    } else {
      for (const r of summary.results) {
        const mark = r.passed ? '✓' : '✗';
        process.stderr.write(`${mark} ${r.name} (${r.durationMs.toFixed(0)}ms)\n`);
        if (!r.passed && r.error) {
          process.stderr.write(`  ${r.error}\n`);
        }
      }
      process.stderr.write(`\n${summary.passed} passed, ${summary.failed} failed (${summary.totalDurationMs.toFixed(0)}ms total)\n`);
    }
  }
  process.exit(ok ? 0 : 1);
}

// ---------------------------------------------------------------------------
// capabilities
// ---------------------------------------------------------------------------

async function extCapabilitiesCommand(args: string[]): Promise<void> {
  const json = hasFlag(args, '--json');
  const catalogue = listCapabilityCatalogue();
  // Compute the risk tier per entry using a representative parse of
  // the capability shape — most catalogue rows are namespace-level
  // patterns like `model.read` which compute as their declared tier.
  const rows = catalogue.map((entry) => {
    // Catalogue entries store scope + action separately; the capability
    // string parsers/printers expect the joined `scope.action` form.
    const raw = `${entry.scope}.${entry.action}`;
    const parsed = parseCapability(raw);
    const risk = parsed.ok ? computeRisks([parsed.value])[0] : undefined;
    return {
      raw,
      description: entry.description,
      risk: risk?.tier ?? 'red',
    };
  });

  if (json) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }

  process.stderr.write(`Capabilities (${rows.length} total):\n\n`);
  for (const row of rows) {
    const tag = row.risk.toUpperCase().padEnd(6);
    process.stderr.write(`  [${tag}] ${row.raw}\n`);
    process.stderr.write(`           ${row.description}\n\n`);
  }
}

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const value = args[idx + 1];
  if (!value || value.startsWith('-')) return undefined;
  return value;
}

function defaultIdFromPath(rawPath: string): string {
  const last = rawPath.split(/[\\/]/).filter(Boolean).pop() ?? 'starter';
  const cleaned = last.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  return `com.example.${cleaned}`;
}

function defaultNameFromPath(rawPath: string): string {
  const last = rawPath.split(/[\\/]/).filter(Boolean).pop() ?? 'Starter';
  return last
    .split(/[-_]/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ') || 'Starter';
}

const STARTER_COMMAND = `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * "Hello from starter" command.
 *
 * \`ctx\` is the capability bundle the host installs before invoking the
 * entry function: currently \`{ bim }\`, the read-only model handle.
 * Capabilities are scoped per manifest.capabilities.
 *
 * Command entry scripts are evaluated as plain (non-module) sources —
 * \`export\` is not supported — and the host always invokes a top-level
 * function literally named \`run\`, regardless of the command id.
 */
function run(ctx) {
  return 'hello';
}
`;

function starterReadme(name: string): string {
  return `# ${name}

Starter extension scaffolded by \`ifc-lite ext init\`.

## Validate

\`\`\`bash
ifc-lite ext validate .
\`\`\`

## Next steps

- Replace the placeholder \`ext.starter.hello\` command with your real entry point. Its handler must be a plain (no \`export\`) top-level function named \`run\`.
- Declare any additional capabilities in \`manifest.json\`.
- Update the starter test in \`manifest.json\` (or add more) to cover your real commands.

See https://louistrue.github.io/ifc-lite/ for the full extension model.
`;
}
