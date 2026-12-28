#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the property set tables of @ifc-lite/data leave out and an IFC writer has to know: whether a set belongs on a
 * type or an occurrence, the predefined types it is for, and which properties are bounded or lists. The IFC4 table
 * also lacks a few properties of IFC4 ADD2 TC1. The source is the tables that the buildingSMART validation service
 * checks files against (buildingSMART/ifc-gherkin-rules, MIT), and only the differences are written. Its licence goes
 * into the header of the table and into THIRD_PARTY_NOTICES.txt of the package.
 *
 *   node --import tsx scripts/generate-standard-set-corrections.mjs <checkout of ifc-gherkin-rules>
 *
 * The committed file is from commit 981a20665ea362847b6e8c68d38038a32daef5ae. Needs `python3`, or the one in PYTHON.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { TAKES } from '../packages/create/src/ifcx-export/measures.ts';
import { getPropertySetsIfc4 } from '../packages/data/src/ifc-schema/generated/psets-ifc4.ts';
import { getPropertySetsIfc4x3 } from '../packages/data/src/ifc-schema/generated/psets-ifc4x3.ts';

const SOURCE_COMMIT = '981a20665ea362847b6e8c68d38038a32daef5ae';
const OUTPUT = new URL('../packages/create/src/generated/standard-set-corrections.ts', import.meta.url);
const NOTICES = new URL('../packages/create/THIRD_PARTY_NOTICES.txt', import.meta.url);
// The cells hold Python literals. Read directly from the pinned git revision so local edits or another HEAD cannot alter provenance.
const TEMPLATES = `
import ast, csv, io, json, subprocess, sys

csv.field_size_limit(1 << 30)

def rule(p):
    data = p['data_type'] if isinstance(p['data_type'], dict) else {}
    return [p['property_type'], data.get('instance'), data.get('values')]

repo, commit = sys.argv[1], sys.argv[2]
result = {}
for schema in ('IFC4', 'IFC4X3'):
    text = subprocess.check_output(
        ['git', '-C', repo, 'show', f'{commit}:features/resources/{schema}/pset_definitions.csv'],
        text=True,
    )
    result[schema] = {
        row['Name']: {
            'template': row['template_type'],
            'applies': ast.literal_eval(row['applicable_entities']),
            'properties': {p['property_name']: rule(p) for p in ast.literal_eval(row['property_definitions'])},
        }
        for row in csv.DictReader(io.StringIO(text))
    }
print(json.dumps(result))
`;

/** The templates that belong on one side of the type. Those without one, and TYPEDRIVENOVERRIDE, take both. */
const SIDES = {
  PSET_TYPEDRIVENONLY: 'type', PSET_OCCURRENCEDRIVEN: 'occurrence',
  // For IfcPerformanceHistory, and for materials and profiles.
  PSET_PERFORMANCEDRIVEN: 'none', PSET_MATERIALDRIVEN: 'none', PSET_PROFILEDRIVEN: 'none',
};
const KINDS = { IfcPropertySingleValue: 'single', IfcPropertyBoundedValue: 'bounded', IfcPropertyEnumeratedValue: 'enumeration' };
/** A property of any other type takes no value of the export, so what it is does not matter. */
const TAKEN = new Set(Object.values(TAKES).flatMap(Object.keys));

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = object => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));

/** A property as the output has it: `[kind, data type]`, `['enumeration', values]`, or `null` for one that takes no value. */
function rule(kind, type, values) {
  if (kind === 'enumeration') return values?.length ? [kind, values] : null;
  return kind && TAKEN.has(type) ? [kind, type] : null;
}
const wanted = property => (property ? rule(KINDS[property[0]], property[1], property[2]) : null);
const known = property => (property ? rule(property.kind, property.dataType, property.enumeration) : null);

function corrections(templates, table) {
  const sets = new Map(table.map(set => [set.name, set]));
  const result = {};
  for (const [name, { template, applies, properties }] of Object.entries(templates)) {
    const set = sets.get(name);
    const only = SIDES[template];
    // The rest of a set that no element has does not matter.
    if (only === 'none') {
      if (set) result[name] = { only };
      continue;
    }
    const have = new Map(set?.properties.map(property => [property.name, property]));
    const changed = {};
    for (const key of new Set([...Object.keys(properties), ...have.keys()])) {
      const target = wanted(properties[key]);
      if (!equal(target, known(have.get(key)))) changed[key] = target;
    }
    const plain = applies.map(entry => entry.split('/')[0]);
    const correction = {
      ...(only && { only }),
      ...((applies.some(entry => entry.includes('/')) || !set || !equal([...set.applicableEntities].sort(), plain.sort())) && { applies }),
      ...(Object.keys(changed).length && { properties: sorted(changed) }),
    };
    if (Object.keys(correction).length) result[name] = correction;
  }
  for (const name of sets.keys()) if (name.startsWith('Pset_') && !templates[name]) result[name] = { only: 'none' };
  return sorted(result);
}

const repo = process.argv[2];
if (!repo) {
  throw new Error('Usage: node --import tsx scripts/generate-standard-set-corrections.mjs <checkout of ifc-gherkin-rules>');
}
const templates = JSON.parse(execFileSync(process.env.PYTHON ?? 'python3', ['-c', TEMPLATES, repo, SOURCE_COMMIT], { encoding: 'utf8', maxBuffer: 1 << 28 }));
const tables = { IFC4: getPropertySetsIfc4(), IFC4X3: getPropertySetsIfc4x3() };
const lines = Object.entries(tables).flatMap(([schema, table]) => [
  `  ${schema}: {`,
  ...Object.entries(corrections(templates[schema], table)).map(([name, correction]) => `    ${name}: ${JSON.stringify(correction)},`),
  '  },',
]);
const licence = execFileSync('git', ['-C', repo, 'show', `${SOURCE_COMMIT}:LICENSE`], { encoding: 'utf8' }).trim();
writeFileSync(NOTICES, `Third-party notices of @ifc-lite/create

The package itself is available under MPL-2.0.

=== buildingSMART/ifc-gherkin-rules ===
Source: https://github.com/buildingSMART/ifc-gherkin-rules/tree/${SOURCE_COMMIT}
Scope: the table of standard property sets in dist/generated/standard-set-corrections.js, which is made from it

${licence}
`);
writeFileSync(OUTPUT, `/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Generated by scripts/generate-standard-set-corrections.mjs from buildingSMART/ifc-gherkin-rules. Do not edit by hand.

/*! The table is made from buildingSMART/ifc-gherkin-rules, which has this licence:
 *
${licence.split('\n').map(line => ` * ${line}`.trimEnd()).join('\n')}
 */

/** A property as \`[kind, data type]\` or \`['enumeration', values]\`, and \`null\` for one that takes no single value. */
export type PropertyRule = readonly ['single' | 'bounded', string] | readonly ['enumeration', readonly string[]] | null;

/** What a set has other than the table of @ifc-lite/data says. */
export interface SetCorrection {
  /** The one side of the type it belongs on. Without it, both. */
  readonly only?: 'type' | 'occurrence' | 'none';
  /** Classes, some with a predefined type after a slash. */
  readonly applies?: readonly string[];
  readonly properties?: Readonly<Record<string, PropertyRule>>;
}

export const STANDARD_SET_CORRECTIONS: Readonly<Record<'IFC4' | 'IFC4X3', Readonly<Record<string, SetCorrection>>>> = {
${lines.join('\n')}
};
`);
