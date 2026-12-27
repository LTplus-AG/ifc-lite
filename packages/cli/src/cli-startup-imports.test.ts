/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * PR #15324: clock-free regression tests for CLI startup module loading and
 * read-command equivalence across edge cases.
 *
 * Runs the CLI entry point (`src/index.ts`) in a Node child process with a
 * `--import` hook (`node:module` `registerHooks`) that maps relative `.js`
 * specifiers inside `src/` to `.ts` and streams every loaded module URL over
 * fd 3. A static import that pulls the authoring, export, geometry or registry
 * packages back into a read command makes it fail.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(__dirname, 'index.ts');

// Each test spawns a fresh Node process with --experimental-transform-types and
// a module-load hook. Under heavy CPU contention on a busy runner, a single
// startup (especially `validate` on a structural model loading @ifc-lite/create)
// can exceed Vitest's 5 s default (~5.6–8.5 s measured on 4 contended cores).
// Give every single-command test one explicit per-file timeout with headroom.
const CLI_SUBPROCESS_TIMEOUT_MS = 20_000;

const HOOK_SOURCE = `
import { registerHooks } from 'node:module';
import { existsSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const urls = [];
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
        const tsSpec = specifier.slice(0, -3) + '.ts';
        const candidate = new URL(tsSpec, context.parentURL);
        if (existsSync(fileURLToPath(candidate))) {
          return nextResolve(tsSpec, context);
        }
      }
      throw err;
    }
  },
  load(url, context, nextLoad) {
    urls.push(url);
    return nextLoad(url, context);
  },
});

process.on('exit', () => {
  writeSync(3, JSON.stringify(urls));
});
`;

const BASE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('base.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPERSON($,$,'',$,$,$,$,$);
#2=IFCORGANIZATION($,'',$,$,$);
#3=IFCPERSONANDORGANIZATION(#1,#2,$);
#4=IFCAPPLICATION(#2,'1','t','t');
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,0);
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#12=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#13=IFCUNITASSIGNMENT((#10,#11,#12));
#20=IFCPROJECT('0000000000000000000001',#5,'Proj',$,$,$,$,$,#13);
#21=IFCSITE('0000000000000000000002',#5,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#22=IFCBUILDING('0000000000000000000003',#5,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#23=IFCBUILDINGSTOREY('0000000000000000000004',#5,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#24=IFCRELAGGREGATES('0000000000000000000005',#5,$,$,#20,(#21));
#25=IFCRELAGGREGATES('0000000000000000000006',#5,$,$,#21,(#22));
#26=IFCRELAGGREGATES('0000000000000000000007',#5,$,$,#22,(#23));
#30=IFCWALL('0000000000000000000010',#5,'Wall A',$,$,$,$,$,.STANDARD.);
#31=IFCWALLTYPE('0000000000000000000011',#5,'WallType 1',$,$,(#32),$,$,$,.STANDARD.);
#32=IFCPROPERTYSET('0000000000000000000012',#5,'Pset_WallCommon',$,(#33,#34));
#33=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#34=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);
#35=IFCRELDEFINESBYTYPE('0000000000000000000013',#5,$,$,(#30),#31);
#36=IFCQUANTITYAREA('GrossSideArea',$,$,12.5,$);
#37=IFCQUANTITYVOLUME('GrossVolume',$,$,2.5,$);
#38=IFCELEMENTQUANTITY('0000000000000000000014',#5,'Qto_WallBaseQuantities',$,$,(#36,#37));
#39=IFCRELDEFINESBYPROPERTIES('0000000000000000000015',#5,$,$,(#30),#38);
#40=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000016',#5,$,$,(#30),#23);
ENDSEC;
END-ISO-10303-21;
`;

const GEOREF_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');
FILE_NAME('georef.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCUNITASSIGNMENT((#10));
#12=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#12,$,$);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT('3D','Model',3,1.E-5,#13,$);
#15=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+','LN02','Swiss Oblique Cylindrical',$,#10);
#16=IFCMAPCONVERSION(#14,#15,2600000.,1200000.,400.,1.,0.,1.);
#20=IFCPROJECT('0000000000000000000020',$,'GeoProj',$,$,$,$,(#14),#11);
#21=IFCSITE('0000000000000000000021',$,'GeoSite',$,$,$,$,$,.ELEMENT.,(47,22,0,0),(8,32,0,0),400.,$,$);
#22=IFCBUILDING('0000000000000000000022',$,'GeoBldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#23=IFCRELAGGREGATES('0000000000000000000023',$,$,$,#20,(#21));
#24=IFCRELAGGREGATES('0000000000000000000024',$,$,$,#21,(#22));
ENDSEC;
END-ISO-10303-21;
`;

/** A CRS without a name and without a conversion: `hasGeoreference` is false, yet the text output names it. */
const UNNAMED_CRS_IFC = BASE_IFC.replace("#20=IFCPROJECT(", "#19=IFCPROJECTEDCRS($,$,$,$,$,$,$);\n#20=IFCPROJECT(");

const INVALID_AND_DUPLICATES_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('bad.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCPROJECT('0000000000000000000099',$,'P',$,$,$,$,$,$);
#20=IFCWALL('0000000000000000000099',$,$,$,$,#9999,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;

const STRUCTURAL_CURVE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [StructuralAnalysisView]'),'2;1');
FILE_NAME('struct.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCUNITASSIGNMENT((#10));
#20=IFCPROJECT('0000000000000000000030',$,'StructProj',$,$,$,$,$,#11);
#21=IFCSITE('0000000000000000000031',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#22=IFCBUILDING('0000000000000000000032',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#23=IFCRELAGGREGATES('0000000000000000000033',$,$,$,#20,(#21));
#24=IFCRELAGGREGATES('0000000000000000000034',$,$,$,#21,(#22));
#30=IFCSTRUCTURALCURVEMEMBER('0000000000000000000035',$,'On slab',$,$,$,$,.RIGID_JOINED_MEMBER.,$);
#31=IFCSLAB('0000000000000000000036',$,'S',$,$,$,$,$,$);
#32=IFCRELASSIGNSTOPRODUCT('0000000000000000000037',$,$,$,(#30),$,#31);
ENDSEC;
END-ISO-10303-21;
`;

const FORBIDDEN_PACKAGES = [
  'create',
  'export',
  'geometry',
  'ids',
  'mutations',
  'rules',
  'clash',
  'lists',
  'oci',
  'cache',
  'rhino3dm',
  'geo',
  'georef-check',
  'lens',
  'viewer',
];

let workDir = '';
let hookPath = '';
let basePath = '';
let georefPath = '';
let badPath = '';
let unnamedCrsPath = '';
let structPath = '';
let emptyPath = '';
let damagedPath = '';

function packagesFromUrls(urls: string[]): Set<string> {
  const pkgs = new Set<string>();
  for (const url of urls) {
    const m = url.match(/\/packages\/([^/]+)\//);
    if (m) pkgs.add(m[1]);
  }
  return pkgs;
}

function loadedPackageRoots(urls: string[]): Set<string> {
  const roots = new Set<string>();
  for (const url of urls) {
    const m = url.match(/\/packages\/([^/]+)\/dist\/index\.js$/);
    if (m) roots.add(m[1]);
  }
  return roots;
}

function runTraced(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
  urls: string[];
  packages: Set<string>;
  roots: Set<string>;
} {
  const res = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--disable-warning=ExperimentalWarning', '--import', hookPath, CLI_ENTRY, ...args],
    {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
    },
  );
  const rawTrace = res.output[3] ?? '';
  const urls: string[] = rawTrace ? JSON.parse(rawTrace) : [];
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    urls,
    packages: packagesFromUrls(urls),
    roots: loadedPackageRoots(urls),
  };
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'ifc-cli-start-'));
  hookPath = join(workDir, 'hook.mjs');
  basePath = join(workDir, 'base.ifc');
  georefPath = join(workDir, 'georef.ifc');
  badPath = join(workDir, 'bad.ifc');
  unnamedCrsPath = join(workDir, 'unnamed-crs.ifc');
  structPath = join(workDir, 'struct.ifc');
  emptyPath = join(workDir, 'empty.ifc');
  damagedPath = join(workDir, 'damaged.ifc');
  await Promise.all([
    writeFile(hookPath, HOOK_SOURCE),
    writeFile(basePath, BASE_IFC),
    writeFile(georefPath, GEOREF_IFC),
    writeFile(badPath, INVALID_AND_DUPLICATES_IFC),
    writeFile(unnamedCrsPath, UNNAMED_CRS_IFC),
    writeFile(structPath, STRUCTURAL_CURVE_IFC),
    writeFile(emptyPath, ''),
    writeFile(damagedPath, 'NOT AN IFC FILE AT ALL\n'),
  ]);
});

afterAll(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

describe('CLI startup module budget (clock-free)', { timeout: CLI_SUBPROCESS_TIMEOUT_MS }, () => {
  it('info on a plain IFC does not load heavy packages or sdk', () => {
    const res = runTraced(['info', basePath, '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.schema).toBe('IFC4');
    expect(parsed.storeys).toEqual(['Level 1']);
    expect(parsed.georeferencing).toBeNull();

    for (const pkg of [...FORBIDDEN_PACKAGES, 'sdk']) {
      expect(res.packages.has(pkg), `info unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
  });

  it('info on a georeferenced IFC reads CRS/MapConversion without loading sdk root or heavy packages', () => {
    const res = runTraced(['info', georefPath, '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.georeferencing?.hasGeoreference).toBe(true);
    expect(parsed.georeferencing?.ProjectedCRS?.Name).toBe('EPSG:2056');
    expect(parsed.georeferencing?.MapConversion?.Eastings).toBe(2600000);

    for (const pkg of FORBIDDEN_PACKAGES) {
      expect(res.packages.has(pkg), `info (georef) unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(res.roots.has('sdk')).toBe(false);
  });

  it('props avoids heavy packages and sdk root while preserving type-inherited properties', () => {
    const res = runTraced(['props', basePath, '--id', '30']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.name).toBe('Wall A');
    const pset = parsed.properties.find((p: { name: string }) => p.name === 'Pset_WallCommon');
    expect(pset.properties.find((p: { name: string }) => p.name === 'FireRating')?.value).toBe('REI60');

    for (const pkg of FORBIDDEN_PACKAGES) {
      expect(res.packages.has(pkg), `props unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(res.roots.has('sdk')).toBe(false);
  });

  it('query avoids heavy packages and sdk root with --type and --where', () => {
    const res = runTraced(['query', basePath, '--type', 'IfcWall', '--where', 'Pset_WallCommon.FireRating=REI60', '--json']);
    expect(res.status).toBe(0);
    const rows = JSON.parse(res.stdout);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Wall A');

    for (const pkg of FORBIDDEN_PACKAGES) {
      expect(res.packages.has(pkg), `query unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(res.roots.has('sdk')).toBe(false);
  });

  it('query avoids heavy packages and sdk root with --type and --sum', () => {
    const sum = runTraced(['query', basePath, '--type', 'IfcWall', '--sum', 'GrossVolume', '--json']);
    expect(sum.status).toBe(0);
    expect(JSON.parse(sum.stdout).total).toBe(2.5);

    for (const pkg of FORBIDDEN_PACKAGES) {
      expect(sum.packages.has(pkg), `query unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(sum.roots.has('sdk')).toBe(false);
  });

  it('ask avoids heavy packages and sdk root while answering a question', () => {
    const res = runTraced(['ask', basePath, 'how many walls', '--json']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('1');

    for (const pkg of FORBIDDEN_PACKAGES) {
      expect(res.packages.has(pkg), `ask unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(res.roots.has('sdk')).toBe(false);
  });

  it('stats avoids heavy packages and sdk root while computing building KPIs', () => {
    const res = runTraced(['stats', basePath, '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.building).toBe('Bldg');
    expect(parsed.elements.IfcWall).toBe(1);
    expect(parsed.quantities.totalWallArea).toBe(12.5);
    expect(parsed.quantities.totalVolume).toBe(2.5);

    for (const pkg of FORBIDDEN_PACKAGES) {
      expect(res.packages.has(pkg), `stats unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(res.roots.has('sdk')).toBe(false);
  });

  it('validate on a non-structural model avoids create, geometry, ids, rules, mutations, and sdk/export roots', () => {
    const res = runTraced(['validate', basePath, '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.valid).toBe(true);
    expect(parsed.errors).toBe(0);

    for (const pkg of FORBIDDEN_PACKAGES.filter(p => p !== 'export')) {
      expect(res.packages.has(pkg), `validate unexpectedly loaded @ifc-lite/${pkg}`).toBe(false);
    }
    expect(res.roots.has('export')).toBe(false);
    expect(res.roots.has('sdk')).toBe(false);
  });
});

describe('CLI edge-case and error equivalence', { timeout: CLI_SUBPROCESS_TIMEOUT_MS }, () => {
  it('info names a CRS that has neither a name nor a conversion', () => {
    const res = runTraced(['info', unnamedCrsPath]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Georef:   (unnamed CRS) (IfcProjectedCRS)');
  });

  it('validate reports duplicate GlobalIds, dangling refs, missing required entities, and unnamed elements', () => {
    const res = runTraced(['validate', badPath, '--json']);
    expect(res.status).toBe(1);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.valid).toBe(false);
    const rules = new Set(parsed.issues.map((i: { rule: string }) => i.rule));
    expect(rules.has('required-entity')).toBe(true);
    expect(rules.has('unique-globalid')).toBe(true);
    expect(rules.has('reference-integrity')).toBe(true);
    expect(rules.has('named-elements')).toBe(true);
  });

  it('validate still loads structural physical-axes check on demand for structural curve models', () => {
    const res = runTraced(['validate', structPath, '--json']);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.issues.some((i: { rule: string }) => i.rule === 'structural-class-mismatch')).toBe(true);
    expect(res.packages.has('create')).toBe(true);
  });

  it.each([
    ['info on empty file', () => ['info', emptyPath]],
    ['info on damaged file', () => ['info', damagedPath]],
    ['info on missing file', () => ['info', join(workDir, 'missing.ifc')]],
    ['props on damaged file', () => ['props', damagedPath, '--id', '1']],
    ['validate on empty file', () => ['validate', emptyPath]],
  ] as const)('rejects %s with exit 1 and error on stderr', (_label, buildCmd) => {
    const cmd = buildCmd();
    const res = runTraced(cmd);
    expect(res.status, `expected exit 1 for ${cmd.join(' ')}`).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('Error');
  });

  it.each([
    ['unknown command', () => ['no-such-cmd'], 'Unknown command: no-such-cmd'],
    ['non-numeric props --id', () => ['props', basePath, '--id', 'not-an-id'], '--id must be an express ID'],
    ['unknown export --format', () => ['export', basePath, '--format', 'bogus'], 'Unknown format: bogus'],
  ] as const)('rejects %s with exit 1', (_label, buildCmd, expectedStderr) => {
    const res = runTraced(buildCmd());
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(expectedStderr);
  });
});
