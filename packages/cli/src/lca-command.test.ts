/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end CLI tests for `ifc-lite lca <file>` (#13585).
 *
 * Runs the CLI entrypoint directly through `tsx` (mirroring
 * `structural-command.test.ts` and `out-flag-main.test.ts`) with no static
 * imports of new modules so the CI revert oracle cleanly observes failure when
 * the production change is reverted.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
const preload = createRequire(import.meta.url).resolve('tsx');
const SAMPLE_ARCH = fileURLToPath(new URL('../../../apps/viewer/public/samples/building-architecture.ifc', import.meta.url));
// Invented factors used through both --dataset and the fake lcadata.ch endpoint (#13682).
const TEST_EDITION = fileURLToPath(new URL('../test/fixtures/synthetic-lca-edition.json', import.meta.url));
// Nothing listens on port 9 (discard), so a test that reaches lcadata.ch fails fast instead of using the network.
const OFFLINE_LCADATA = 'http://127.0.0.1:9';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = 'ifc-lite-lca-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCli(args: string[], cwd?: string, env: Record<string, string> = {}) {
  const workDir = cwd ?? makeTempDir();
  const config = join(workDir, 'tsconfig.test-run.json');
  writeFileSync(
    config,
    JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} } }),
  );
  return spawnSync(process.execPath, ['--import', preload, entry, ...args], {
    cwd: workDir,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: config,
      XDG_CACHE_HOME: join(workDir, 'cache'),
      IFC_LITE_LCADATA_URL: OFFLINE_LCADATA,
      ...env,
    },
  });
}

/** `ifc-lite lca` on the synthetic test edition. */
function runLca(args: string[], cwd?: string) {
  return runCli(['lca', '--dataset', TEST_EDITION, ...args], cwd);
}

function buildIfc(dataLines: string[], units = '#3,#4'): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
    "FILE_NAME('lca.ifc','2026-12-14T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,#2);",
    `#2=IFCUNITASSIGNMENT((${units}));`,
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    '#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
    ...dataLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

describe('ifc-lite lca command (#13585)', () => {
  it('discloses equal shares without making totals partial (#16154)', () => {
    const dir = makeTempDir();
    const path = join(dir, 'materials.ifc');
    writeFileSync(path, buildIfc([
      "#10=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,$);",
      "#11=IFCMATERIAL('Beton Testmischung',$,$);",
      "#12=IFCMATERIAL('Backstein Testbrand',$,$);",
      '#13=IFCMATERIALLIST((#11,#12));',
      "#17=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#13);",
      "#20=IFCQUANTITYVOLUME('NetVolume',$,$,1.,$);",
      "#21=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#20));",
      "#22=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10),#21);",
    ]));
    const json = runLca([path, '--json'], dir);
    expect(json.status, json.stderr).toBe(0);
    const report = JSON.parse(json.stdout);
    expect(report.summary).toMatchObject({ assumedEqualShares: 2, partial: false, uncalculatedShares: 0 });
    expect(report.totals.gwp.total).toBe(282); // 0.5 × (2200 × 0.12 + 1000 × 0.3)
    expect(runLca([path], dir).stdout).toContain('2 calculated material shares use an equal split');
    const csv = runLca([path, '--csv'], dir);
    expect(csv.status, csv.stderr).toBe(0);
    const [header, ...records] = csv.stdout.trim().split('\n').map(line => parseCsvLine(line, ','));
    const fields = Object.fromEntries(header.map((label, i) => [label, i]));
    const totals = records.find(record => record[fields.RowType] === 'total');
    expect(totals?.[fields.AssumedEqualShares]).toBe('2');
  }, 60_000);

  it('computes per-material and total KBOB impacts for single-material and layered elements', () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'layered.ifc');
    writeFileSync(
      modelPath,
      buildIfc([
        // Wall #10: 3 m3 multi-layer wall (2 m3 Beton Testmischung 01.901 + 1 m3 Backstein Testbrand 02.901)
        "#10=IFCWALL('0Wall00000000000000001',$,'LayeredWall',$,$,$,$,$,$);",
        "#11=IFCMATERIAL('Beton Testmischung',$,$);",
        "#12=IFCMATERIAL('Backstein Testbrand',$,$);",
        "#13=IFCMATERIALLAYER(#11,0.2,$,'Core',$,$,$);",
        "#14=IFCMATERIALLAYER(#12,0.1,$,'Finish',$,$,$);",
        "#15=IFCMATERIALLAYERSET((#13,#14),'WallLayers',$);",
        '#16=IFCMATERIALLAYERSETUSAGE(#15,.AXIS2.,.POSITIVE.,0.,$);',
        "#17=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#16);",
        "#20=IFCQUANTITYVOLUME('NetVolume',$,$,3.,$);",
        "#21=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#20));",
        "#22=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10),#21);",
      ]),
    );

    const res = runLca([modelPath, '--json'], dir);
    expect(res.status, res.stderr).toBe(0);
    const report = JSON.parse(res.stdout);

    expect(report.dataset.source).toBe('kbob');
    expect(report.dataset.version).toBe('synthetic-test-1');
    expect(report.dataset.attribution).toContain('Synthetic LCA fixture');
    expect(report.summary).toEqual({
      physicalElements: 1,
      totalShares: 2,
      calculatedShares: 2,
      uncalculatedShares: 0,
      partial: false,
      assumedEqualShares: 0,
      autoMatchedMaterials: 2,
    });
    expect(report.uncalculatedByReason).toEqual([]);

    // 01.901: 2 m3 * 2200 kg/m3 = 4400 kg -> GWP 4400 * 0.12 = 528, UBP 4400 * 160 = 704000, PE 4400 * 0.25 = 1100
    // 02.901: 1 m3 * 1000 kg/m3 = 1000 kg -> GWP 1000 * 0.30 = 300, UBP 1000 * 400 = 400000, PE 1000 * 0.8 = 800
    const concrete = report.materials.find((m: { code: string }) => m.code === '01.901');
    const brick = report.materials.find((m: { code: string }) => m.code === '02.901');
    expect(concrete).toBeDefined();
    expect(brick).toBeDefined();
    expect(concrete.kbobName).toBe('Beton Testmischung');
    expect(concrete.matchSource).toBe('auto');
    expect(concrete.matchScore).toBeGreaterThan(0.5);
    expect(concrete.quantity).toEqual({ value: 4400, unit: 'kg' });
    expect(concrete.impacts.gwp.total).toBeCloseTo(528, 6);
    expect(concrete.impacts.gwp.production).toBeCloseTo(396, 6);
    expect(concrete.impacts.gwp.disposal).toBeCloseTo(132, 6);
    expect(concrete.impacts.ubp21.total).toBeCloseTo(704000, 6);
    expect(concrete.impacts.pe.total).toBeCloseTo(1100, 6);

    expect(brick.quantity).toEqual({ value: 1000, unit: 'kg' });
    expect(brick.impacts.gwp.total).toBeCloseTo(300, 6);
    expect(brick.impacts.ubp21.total).toBeCloseTo(400000, 6);
    expect(brick.impacts.pe.total).toBeCloseTo(800, 6);

    expect(report.totals.gwp.total).toBeCloseTo(828, 6);
    expect(report.totals.ubp21.total).toBeCloseTo(1104000, 6);
    expect(report.totals.pe.total).toBeCloseTo(1900, 6);

    // Zero measured volume is a calculated 0, distinct from an uncalculated null quantity
    const zeroPath = join(dir, 'zero-volume.ifc');
    writeFileSync(
      zeroPath,
      buildIfc([
        "#10=IFCWALL('0Wall00000000000000001',$,'ZeroWall',$,$,$,$,$,$);",
        "#11=IFCMATERIAL('Beton Testmischung',$,$);",
        "#12=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#11);",
        "#20=IFCQUANTITYVOLUME('NetVolume',$,$,0.,$);",
        "#21=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#20));",
        "#22=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10),#21);",
      ]),
    );
    const zeroRes = runLca([zeroPath, '--json'], dir);
    expect(zeroRes.status, zeroRes.stderr).toBe(0);
    const zeroReport = JSON.parse(zeroRes.stdout);
    expect(zeroReport.summary).toEqual({
      physicalElements: 1,
      totalShares: 1,
      calculatedShares: 1,
      uncalculatedShares: 0,
      partial: false,
      assumedEqualShares: 0,
      autoMatchedMaterials: 1,
    });
    expect(zeroReport.materials[0].quantity).toEqual({ value: 0, unit: 'kg' });
    expect(zeroReport.materials[0].impacts.gwp.total).toBe(0);
  }, 60_000);

  it('excludes non-physical entities (openings, spaces, virtual elements, storeys, types)', () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'physical-filter.ifc');
    writeFileSync(
      modelPath,
      buildIfc([
        "#10=IFCWALL('0Wall00000000000000001',$,'PhysicalWall',$,$,$,$,$,$);",
        "#11=IFCOPENINGELEMENT('0Open00000000000000001',$,'Opening',$,$,$,$,$,$);",
        "#12=IFCSPACE('0Space0000000000000001',$,'Room',$,$,$,$,$,$,$,$);",
        "#13=IFCVIRTUALELEMENT('0Virt00000000000000001',$,'Boundary',$,$,$,$,$);",
        "#14=IFCBUILDINGSTOREY('0Storey000000000000001',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);",
        "#15=IFCWALLTYPE('0WallType0000000000001',$,'WallType',$,$,$,$,$,$,.STANDARD.);",
        "#20=IFCMATERIAL('Beton Testmischung',$,$);",
        "#21=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10,#11,#12,#13,#14),#20);",
        "#30=IFCQUANTITYVOLUME('NetVolume',$,$,1.,$);",
        "#31=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#30));",
        "#32=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10,#11,#12,#13),#31);",
      ]),
    );

    const res = runLca([modelPath, '--json'], dir);
    expect(res.status, res.stderr).toBe(0);
    const report = JSON.parse(res.stdout);
    expect(report.summary.physicalElements).toBe(1);
    expect(report.summary.totalShares).toBe(1);
    expect(report.materials).toHaveLength(1);
    expect(report.materials[0].elementIds).toEqual([10]);
  }, 60_000);

  it('converts non-SI project volume units to m3 before calculating KBOB impacts', () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'imperial.ifc');
    const cubicFootUnits = [
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#4=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);",
      '#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
      '#6=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(0.028316846592),#5);',
      "#7=IFCCONVERSIONBASEDUNIT(#4,.VOLUMEUNIT.,'cubic foot',#6);",
    ];
    writeFileSync(
      modelPath,
      [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
        "FILE_NAME('imperial.ifc','2026-12-14T00:00:00',(''),(''),'','','');",
        "FILE_SCHEMA(('IFC4'));",
        'ENDSEC;',
        'DATA;',
        "#1=IFCPROJECT('0Project00000000000001',$,'Project',$,$,$,$,$,#2);",
        '#2=IFCUNITASSIGNMENT((#3,#7));',
        ...cubicFootUnits,
        "#10=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,$);",
        "#11=IFCMATERIAL('Beton Testmischung',$,$);",
        "#12=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#11);",
        "#20=IFCQUANTITYVOLUME('NetVolume',$,$,100.,$);",
        "#21=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#20));",
        "#22=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10),#21);",
        'ENDSEC;',
        'END-ISO-10303-21;',
        '',
      ].join('\n'),
    );

    const res = runLca([modelPath, '--json'], dir);
    expect(res.status, res.stderr).toBe(0);
    const report = JSON.parse(res.stdout);
    const expectedKg = 100 * 0.028316846592 * 2200;
    expect(report.materials[0].quantity.value).toBeCloseTo(expectedKg, 4);
    expect(report.totals.gwp.total).toBeCloseTo(expectedKg * 0.12, 4);
  }, 60_000);

  it('lists uncalculated shares by reason and resolves mass-range with --mass-range', () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'gaps.ifc');
    writeFileSync(
      modelPath,
      buildIfc([
        // #10: calculated concrete wall (1 m3 -> 2200 kg)
        "#10=IFCWALL('0Wall00000000000000001',$,'ConcreteWall',$,$,$,$,$,$);",
        // #11: matched concrete wall with no volume -> no-quantity
        "#11=IFCWALL('0Wall00000000000000002',$,'NoVolConcreteWall',$,$,$,$,$,$);",
        // #12: unmatchable material with volume -> unassigned
        "#12=IFCWALL('0Wall00000000000000003',$,'UnknownMatWall',$,$,$,$,$,$);",
        // #13: no material at all with volume -> unassigned
        "#13=IFCWALL('0Wall00000000000000004',$,'BareWall',$,$,$,$,$,$);",
        // #14: Steinwolle Testplatte (10.901, density range 40..120 kg/m3) with 1 m3 -> mass-range unless --mass-range given
        "#14=IFCWALL('0Wall00000000000000005',$,'WoolWall',$,$,$,$,$,$);",

        "#20=IFCMATERIAL('Beton Testmischung',$,$);",
        "#21=IFCMATERIAL('XyzUnobtainium9999',$,$);",
        "#22=IFCMATERIAL('Steinwolle Testplatte',$,$);",
        "#30=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10,#11),#20);",
        "#31=IFCRELASSOCIATESMATERIAL('0RelMat000000000000002',$,$,$,(#12),#21);",
        "#32=IFCRELASSOCIATESMATERIAL('0RelMat000000000000003',$,$,$,(#14),#22);",

        "#40=IFCQUANTITYVOLUME('NetVolume',$,$,1.,$);",
        "#41=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#40));",
        "#42=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10,#12,#13,#14),#41);",
      ]),
    );

    const baseline = runLca([modelPath, '--json'], dir);
    expect(baseline.status, baseline.stderr).toBe(0);
    const report = JSON.parse(baseline.stdout);

    expect(report.summary).toEqual({
      physicalElements: 5,
      totalShares: 5,
      calculatedShares: 1,
      uncalculatedShares: 4,
      partial: true,
      assumedEqualShares: 0,
      autoMatchedMaterials: 1,
    });
    expect(report.uncalculatedByReason).toEqual([
      { reason: 'unassigned', label: 'No KBOB match', count: 2 },
      { reason: 'mass-range', label: 'KBOB gives a density range', count: 1 },
      { reason: 'no-quantity', label: 'No volume', count: 1 },
    ]);

    const wool = report.materials.find((m: { materialName: string | null }) => m.materialName === 'Steinwolle Testplatte');
    expect(wool.code).toBe('10.901');
    expect(wool.quantity).toBeNull();
    expect(wool.impacts).toBeNull();
    expect(wool.issues).toEqual([{ reason: 'mass-range', label: 'KBOB gives a density range', count: 1 }]);

    const bare = report.materials.find((m: { materialName: string | null }) => m.materialName === null);
    expect(bare.impacts).toBeNull();
    expect(bare.issues).toEqual([{ reason: 'unassigned', label: 'No KBOB match', count: 1 }]);

    // Default text output renders dataset, table, totals, partial note, and gap reasons
    const text = runLca([modelPath], dir);
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain('KBOB synthetic-test-1');
    expect(text.stdout).toContain('Totals:');
    expect(text.stdout).toContain('kg CO2-eq');
    expect(text.stdout).toContain('kWh oil-eq');
    expect(text.stdout).toContain('totals are partial');
    expect(text.stdout).toContain('Uncalculated shares by reason:');
    expect(text.stdout).toContain('KBOB gives a density range (mass-range): 1');

    // Re-running with --mass-range mean calculates Steinwolle Testplatte at (40+120)/2 = 80 kg/m3
    const withMean = runLca([modelPath, '--mass-range=mean', '--json'], dir);
    expect(withMean.status, withMean.stderr).toBe(0);
    const meanReport = JSON.parse(withMean.stdout);
    expect(meanReport.summary).toEqual({
      physicalElements: 5,
      totalShares: 5,
      calculatedShares: 2,
      uncalculatedShares: 3,
      partial: true,
      assumedEqualShares: 0,
      autoMatchedMaterials: 2,
    });
    expect(meanReport.uncalculatedByReason.some((g: { reason: string }) => g.reason === 'mass-range')).toBe(false);
    const woolMean = meanReport.materials.find((m: { materialName: string | null }) => m.materialName === 'Steinwolle Testplatte');
    expect(woolMean.quantity).toEqual({ value: 80, unit: 'kg' });
    expect(woolMean.impacts.gwp.total).toBeCloseTo(80 * 0.75, 6);
    expect(meanReport.totals.gwp.total).toBeCloseTo(2200 * 0.12 + 80 * 0.75, 6);
  }, 60_000);

  it('supports CSV output (--csv / --format csv), custom separator, formula guard, and --out', () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'csv-test.ifc');
    writeFileSync(
      modelPath,
      buildIfc([
        "#10=IFCWALL('0Wall00000000000000001',$,'WallA',$,$,$,$,$,$);",
        "#11=IFCWALL('0Wall00000000000000002',$,'WallB',$,$,$,$,$,$);",
        "#12=IFCWALL('0Wall00000000000000003',$,'WallC',$,$,$,$,$,$);",
        "#20=IFCMATERIAL('Beton Testmischung',$,$);",
        "#21=IFCMATERIAL('=SUM(A1:A2)',$,$);",
        "#22=IFCMATERIAL('Special, \"Mat\";1',$,$);",
        "#30=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#20);",
        "#31=IFCRELASSOCIATESMATERIAL('0RelMat000000000000002',$,$,$,(#11),#21);",
        "#32=IFCRELASSOCIATESMATERIAL('0RelMat000000000000003',$,$,$,(#12),#22);",
        "#40=IFCQUANTITYVOLUME('NetVolume',$,$,1.,$);",
        "#41=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#40));",
        "#42=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10,#11,#12),#41);",
      ]),
    );

    const viaCsvFlag = runLca([modelPath, '--csv'], dir);
    const viaFormatCsv = runLca([modelPath, '--format', 'CSV'], dir);
    expect(viaCsvFlag.status, viaCsvFlag.stderr).toBe(0);
    expect(viaFormatCsv.status, viaFormatCsv.stderr).toBe(0);
    expect(viaCsvFlag.stdout).toBe(viaFormatCsv.stdout);

    const lines = viaCsvFlag.stdout.trimEnd().split('\n');
    expect(lines[0]).toBe(
      'RowType,Material,Code,KBOBName,MatchSource,MatchScore,Elements,Quantity,Unit,GWP_kgCO2eq,UBP,PE_kWhOilEq,UncalculatedShares,UncalculatedReasons,AssumedEqualShares',
    );
    // 1 header + 3 materials + 1 total + 1 uncalculated reason row + 1 dataset row
    expect(lines).toHaveLength(7);
    const parsedRows = lines.slice(1).map((csvLine) => parseCsvLine(csvLine, ','));
    const col = Object.fromEntries(parseCsvLine(lines[0], ',').map((name, i) => [name, i]));
    const formulaRow = parsedRows.find((cols) => cols[1] === "'=SUM(A1:A2)");
    expect(formulaRow?.[0]).toBe('material');
    expect(formulaRow?.[col.UncalculatedShares]).toBe('1');
    expect(formulaRow?.[col.UncalculatedReasons]).toBe('unassigned:1');
    const quotedRow = parsedRows.find((cols) => cols[1] === 'Special, "Mat";1');
    expect(quotedRow?.[0]).toBe('material');
    expect(quotedRow?.[col.UncalculatedReasons]).toBe('unassigned:1');
    // The automatic match is marked, with its score
    const concreteRow = parsedRows.find((cols) => cols[col.Code] === '01.901');
    expect(concreteRow?.[col.MatchSource]).toBe('auto');
    expect(Number(concreteRow?.[col.MatchScore])).toBeGreaterThan(0.5);
    const totalRow = parsedRows.find((cols) => cols[0] === 'total');
    expect(totalRow?.[1]).toBe('Total');
    expect(totalRow?.[col.MatchSource]).toBe('auto:1');
    expect(totalRow?.[col.Elements]).toBe('3');
    expect(totalRow?.[col.UncalculatedShares]).toBe('2');
    expect(totalRow?.[col.UncalculatedReasons]).toBe('partial');
    const uncalcRow = parsedRows.find((cols) => cols[0] === 'uncalculated');
    // Code is reserved for KBOB codes; the reason goes in UncalculatedReasons.
    expect(uncalcRow?.slice(0, 3)).toEqual(['uncalculated', 'No KBOB match', '']);
    expect(uncalcRow?.[col.UncalculatedReasons]).toBe('unassigned');
    expect(uncalcRow?.[col.UncalculatedShares]).toBe('2');
    const datasetRow = parsedRows.find((cols) => cols[0] === 'dataset');
    expect(datasetRow?.[1]).toBe('KBOB synthetic-test-1');
    expect(datasetRow?.[col.KBOBName]).toBe('Synthetic LCA fixture. Codes and factors are invented.');

    // Custom semicolon separator and --out file write
    const outCsv = join(dir, 'out.csv');
    const written = runLca([modelPath, '--format', 'csv', '--separator', ';', '--out', outCsv], dir);
    expect(written.status, written.stderr).toBe(0);
    expect(written.stdout).toBe('');
    const diskLines = readFileSync(outCsv, 'utf8').trimEnd().split('\n');
    expect(diskLines).toHaveLength(lines.length);
    expect(parseCsvLine(diskLines[0], ';')).toEqual(parseCsvLine(lines[0], ','));
    expect(diskLines.slice(1).map((diskLine) => parseCsvLine(diskLine, ';'))).toEqual(parsedRows);

    // Refuses overwriting the input IFC file
    const before = readFileSync(modelPath, 'utf8');
    const clobber = runLca([modelPath, '--csv', '--out', modelPath], dir);
    expect(clobber.status).toBe(1);
    expect(clobber.stderr).toContain('input model');
    expect(readFileSync(modelPath, 'utf8')).toEqual(before);

    // ...also through a symlink or hard link to it (same device + inode)
    for (const [kind, makeLink] of [['symlink', symlinkSync], ['hardlink', linkSync]] as const) {
      const alias = join(dir, `${kind}.csv`);
      makeLink(modelPath, alias);
      const viaLink = runLca([modelPath, '--csv', '--out', alias], dir);
      expect(viaLink.status, kind).toBe(1);
      expect(viaLink.stderr, kind).toContain('input model');
      expect(readFileSync(modelPath, 'utf8'), kind).toEqual(before);
    }
  }, 60_000);

  it('marks automatic matches as unreviewed, and --assign / --min-score override them', () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'auto-match.ifc');
    writeFileSync(
      modelPath,
      buildIfc([
        "#10=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,$);",
        "#20=IFCMATERIAL('sand_bed_layer',$,$);",
        "#30=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#20);",
        "#40=IFCQUANTITYVOLUME('NetVolume',$,$,1.,$);",
        "#41=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#40));",
        "#42=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10),#41);",
      ]),
    );

    // A weak 0.6 match (03.901 Sand) the report must flag: an unreviewed guess, not a known product.
    const auto = runLca([modelPath, '--format=json'], dir);
    expect(auto.status, auto.stderr).toBe(0);
    const autoReport = JSON.parse(auto.stdout);
    const autoMat = autoReport.materials[0];
    expect(autoMat.code).toBe('03.901');
    expect(autoMat.matchSource).toBe('auto');
    expect(autoMat.matchScore).toBeCloseTo(0.6, 2);
    expect(autoReport.summary.autoMatchedMaterials).toBe(1);

    const autoText = runLca([modelPath], dir);
    expect(autoText.status, autoText.stderr).toBe(0);
    expect(autoText.stdout).toContain('auto 0.60');
    expect(autoText.stdout).toContain('totals use 1 automatic KBOB match(es) nobody has reviewed');

    // --assign replaces it: 1 m3 * 1500 kg/m3 Kalksandstein Testblock = 1500 kg -> GWP 1500 * 0.2 = 300
    const assigned = runLca([modelPath, '--json', '--assign=sand_bed_layer=02.902'], dir);
    expect(assigned.status, assigned.stderr).toBe(0);
    const assignedReport = JSON.parse(assigned.stdout);
    expect(assignedReport.materials[0]).toMatchObject({
      code: '02.902',
      kbobName: 'Kalksandstein Testblock',
      matchSource: 'assigned',
      matchScore: null,
      quantity: { value: 1500, unit: 'kg' },
    });
    expect(assignedReport.totals.gwp.total).toBeCloseTo(300, 6);
    expect(assignedReport.summary.autoMatchedMaterials).toBe(0);
    // A spreadsheet shows 02.902 as 2.902; pasted back, it resolves to the same code.
    const deZeroed = runLca([modelPath, '--json', '--assign', 'sand_bed_layer=2.902'], dir);
    expect(deZeroed.status, deZeroed.stderr).toBe(0);
    expect(JSON.parse(deZeroed.stdout).materials[0]).toMatchObject({ code: '02.902', matchSource: 'assigned' });
    expect(deZeroed.stderr).toContain('read as 02.902 (Kalksandstein Testblock)');

    // A stricter --min-score leaves the weak match unassigned, so nothing is calculated.
    const strict = runLca([modelPath, '--json', '--min-score=0.7'], dir);
    expect(strict.status, strict.stderr).toBe(0);
    const strictReport = JSON.parse(strict.stdout);
    expect(strictReport.materials[0]).toMatchObject({ code: null, matchSource: null, impacts: null });
    expect(strictReport.uncalculatedByReason).toEqual([{ reason: 'unassigned', label: 'No KBOB match', count: 1 }]);

    // --assign refuses a code the edition lacks, a material the model lacks, and two codes for one material.
    for (const [assign, message] of [
      [['sand_bed_layer=99.999'], 'is not in the loaded KBOB'],
      // Only the text a spreadsheet shows for 02.902 resolves, not every spelling of its value.
      [['sand_bed_layer=02.9020'], 'is not in the loaded KBOB'],
      [['granite=02.902'], 'no material named "granite"'],
      [['sand_bed_layer=02.902', 'sand_bed_layer=03.901'], 'given twice'],
    ] as const) {
      const bad = runLca([modelPath, '--json', ...assign.flatMap((a) => ['--assign', a])], dir);
      expect(bad.status, message).toBe(1);
      expect(bad.stdout, message).toBe('');
      expect(bad.stderr, message).toContain(message);
    }
  }, 60_000);

  it('fetches the KBOB dataset from lcadata.ch once, caches it, and fails clearly offline', async () => {
    const dir = makeTempDir();
    const modelPath = join(dir, 'fetch.ifc');
    writeFileSync(
      modelPath,
      buildIfc([
        "#10=IFCWALL('0Wall00000000000000001',$,'Wall',$,$,$,$,$,$);",
        "#20=IFCMATERIAL('Beton Testmischung',$,$);",
        "#30=IFCRELASSOCIATESMATERIAL('0RelMat000000000000001',$,$,$,(#10),#20);",
        "#40=IFCQUANTITYVOLUME('NetVolume',$,$,1.,$);",
        "#41=IFCELEMENTQUANTITY('0Qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#40));",
        "#42=IFCRELDEFINESBYPROPERTIES('0RelProp00000000000001',$,$,$,(#10),#41);",
      ]),
    );
    const edition = join(dir, 'synthetic-edition.json');
    const body = JSON.parse(readFileSync(TEST_EDITION, 'utf8'));
    writeFileSync(edition, JSON.stringify({ ...body, version: '2009-1-2022-v9.0' }));
    const lcaCache = join(dir, 'cache', 'ifc-lite', 'lca');
    // The default is KBOB 2009/1:2022 v9.0, as #13585 asks: results do not move when KBOB publishes.
    const cached = join(lcaCache, 'kbob-2009-1-2022-v9.0.json');

    // Offline with nothing cached: exit 1, naming the cache and --dataset.
    const offline = runCli(['lca', modelPath, '--json'], dir);
    expect(offline.status).toBe(1);
    expect(offline.stdout).toBe('');
    expect(offline.stderr).toContain(
      'could not load KBOB 2009-1-2022-v9.0 from IFC_LITE_LCADATA_URL (http://127.0.0.1:9) (could not reach http://127.0.0.1:9/api/kbob/datasets/2009-1-2022-v9.0: fetch failed',
    );
    expect(offline.stderr).toContain('--dataset <file>');
    expect(existsSync(cached)).toBe(false);

    // A stand-in lcadata.ch in its own process (spawnSync blocks this one) serves the edition once.
    const server = spawn(process.execPath, [
      '-e',
      `const body = require('fs').readFileSync(${JSON.stringify(edition)});
       // Editions served under another recommendation's key, which a full-key pin (the default included) must refuse.
       const foreign = Object.fromEntries(
         [['/api/kbob/datasets/2009-1-2022-v8.02', '2030-1-2030-v8.02'], ['/other/api/kbob/datasets/2009-1-2022-v9.0', '2030-1-2030-v9.0']]
           .map(([url, version]) => [url, JSON.stringify({ ...JSON.parse(body), version })]),
       );
       const s = require('http').createServer((req, res) => {
         process.stderr.write(req.url + '\\n');
         if (foreign[req.url]) { res.writeHead(200); res.end(foreign[req.url]); return; }
         if (req.url.startsWith('/moved')) { res.writeHead(302, { Location: '/' }); res.end(); return; }
         // Only under its full key, so a fallback to the label would 404.
         if (req.url !== '/api/kbob/datasets/2009-1-2022-v9.0') { res.writeHead(404); res.end(); return; }
         res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(body);
       });
       s.listen(0, '127.0.0.1', () => console.log(s.address().port));`,
    ]);
    try {
      const port = await new Promise<string>((done, fail) => {
        server.stdout.once('data', (chunk: Buffer) => done(chunk.toString().trim()));
        server.once('error', fail);
      });
      const fetched = runCli(['lca', modelPath, '--json'], dir, { IFC_LITE_LCADATA_URL: `http://127.0.0.1:${port}` });
      expect(fetched.status, fetched.stderr).toBe(0);
      expect(JSON.parse(fetched.stdout).dataset).toMatchObject({
        version: '2009-1-2022-v9.0',
        attribution: 'Synthetic LCA fixture. Codes and factors are invented.',
      });
      expect(existsSync(cached)).toBe(true);
      const wrongKey = runCli(['lca', modelPath, '--json', '--edition', '2009-1-2022-v8.02'], dir, {
        IFC_LITE_LCADATA_URL: `http://127.0.0.1:${port}`,
      });
      expect(wrongKey.status).toBe(1);
      expect(wrongKey.stderr).toContain("asked lcadata.ch for '2009-1-2022-v8.02', got another edition");
      expect(existsSync(join(lcaCache, 'kbob-2009-1-2022-v8.02.json'))).toBe(false);
      // The host answered 404: the edition does not exist, so do not suggest retrying.
      const unknown = runCli(['lca', modelPath, '--json', '--edition', '7.0'], dir, {
        IFC_LITE_LCADATA_URL: `http://127.0.0.1:${port}`,
      });
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain("--edition 7.0: lcadata.ch has no KBOB edition '7.0'");
      expect(unknown.stderr).not.toContain('retry');
      // Without --edition, the message names the default rather than a flag the user never typed.
      const noDefault = runCli(['lca', modelPath, '--json'], dir, {
        IFC_LITE_LCADATA_URL: `http://127.0.0.1:${port}/gone`,
        XDG_CACHE_HOME: join(dir, 'empty-cache'),
      });
      expect(noDefault.status).toBe(1);
      expect(noDefault.stderr).toContain(
        "KBOB 2009-1-2022-v9.0 (the default edition): lcadata.ch has no KBOB edition '2009-1-2022-v9.0'",
      );
      // The default pins KBOB 2009/1:2022 v9.0, not whichever v9.0 the host serves.
      const otherNine = runCli(['lca', modelPath, '--json'], dir, {
        IFC_LITE_LCADATA_URL: `http://127.0.0.1:${port}/other`,
        XDG_CACHE_HOME: join(dir, 'empty-cache'),
      });
      expect(otherNine.status).toBe(1);
      expect(otherNine.stderr).toContain("asked lcadata.ch for '2009-1-2022-v9.0', got another edition");
      // A refused redirect names the host it came from, without a token, and keeps fetch's cause.
      const moved = runCli(['lca', modelPath, '--json'], dir, {
        IFC_LITE_LCADATA_URL: `http://127.0.0.1:${port}/moved?token=hunter2`,
        XDG_CACHE_HOME: join(dir, 'empty-cache'),
      });
      expect(moved.status).toBe(1);
      expect(moved.stderr).toContain(`(could not reach http://127.0.0.1:${port}/moved/api/kbob/datasets/2009-1-2022-v9.0: fetch failed: unexpected redirect)`);
      expect(moved.stderr).not.toContain('hunter2');
    } finally {
      server.kill();
    }

    // Offline again: the cached edition is used.
    const fromCache = runCli(['lca', modelPath, '--json'], dir);
    expect(fromCache.status, fromCache.stderr).toBe(0);
    expect(JSON.parse(fromCache.stdout).totals.gwp.total).toBeCloseTo(2200 * 0.12, 6);
    // `current` is opt-in, cached on its own, and says which edition it is.
    copyFileSync(edition, join(lcaCache, 'kbob-current.json'));
    const current = runCli(['lca', modelPath, '--json', '--edition', 'current'], dir);
    expect(current.status, current.stderr).toBe(0);
    expect(current.stderr).toContain('Note: using KBOB 2009-1-2022-v9.0, cached as current on');

    // --refresh skips the cache, so offline it fails; another edition has its own cache entry.
    for (const args of [['--refresh'], ['--edition', '8.02']]) {
      const miss = runCli(['lca', modelPath, '--json', ...args], dir);
      expect(miss.status, args.join(' ')).toBe(1);
      expect(miss.stderr, args.join(' ')).toContain('could not load KBOB');
    }
    const pinned = runCli(['lca', modelPath, '--json', '--edition=2009-1-2022-v9.0'], dir);
    expect(pinned.status, pinned.stderr).toBe(0);
    // A cache file holding another edition is not used for a pin.
    copyFileSync(edition, join(dir, 'cache', 'ifc-lite', 'lca', 'kbob-8.02.json'));
    const wrongCache = runCli(['lca', modelPath, '--json', '--edition', '8.02'], dir);
    expect(wrongCache.status).toBe(1);
    expect(wrongCache.stderr).toContain('it holds 2009-1-2022-v9.0, not 8.02');
    // A bad IFC_LITE_LCADATA_URL is a setting to fix, not an outage to wait out.
    const plainHttp = runCli(['lca', modelPath, '--json', '--refresh'], dir, { IFC_LITE_LCADATA_URL: 'http://mirror.example' });
    expect(plainHttp.status).toBe(1);
    expect(plainHttp.stderr).toContain('IFC_LITE_LCADATA_URL: lcadata base URL must be https');
    expect(plainHttp.stderr).not.toContain('retry');
    // An edition that is not a KBOB label never becomes a path.
    const escape = runCli(['lca', modelPath, '--json', '--edition', '../../escape'], dir);
    expect(escape.status).toBe(1);
    expect(escape.stderr).toContain('is not a KBOB edition');
    // A missing model is reported before any dataset download.
    const missing = runCli(['lca', join(dir, 'missing.ifc'), '--json'], dir);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('File not found');

    // --dataset reads only the file it names, and refuses a bad one or a combination with --edition.
    const badDataset = join(dir, 'bad.json');
    writeFileSync(badDataset, '{"schema":"other"}');
    // A valid document with no materials would report zero impacts as complete.
    const emptyDataset = join(dir, 'empty.json');
    writeFileSync(emptyDataset, JSON.stringify({ ...JSON.parse(readFileSync(edition, 'utf8')), materials: [] }));
    for (const [args, message] of [
      [['--dataset', badDataset], `--dataset ${badDataset}`],
      [['--dataset', emptyDataset], 'materials is empty'],
      [['--dataset', edition, '--edition', '9.0'], 'cannot be combined'],
    ] as const) {
      const bad = runCli(['lca', modelPath, '--json', ...args], dir);
      expect(bad.status, message).toBe(1);
      expect(bad.stderr, message).toContain(message);
    }

    // The label takes any v9.0 edition, from its own cache file, which the pinned default never reads.
    const otherNineJson = JSON.stringify({ ...JSON.parse(readFileSync(edition, 'utf8')), version: '2030-1-2030-v9.0' });
    writeFileSync(join(lcaCache, 'kbob-9.0.json'), otherNineJson);
    const anyNine = runCli(['lca', modelPath, '--json', '--edition', '9.0'], dir);
    expect(anyNine.status, anyNine.stderr).toBe(0);
    expect(JSON.parse(anyNine.stdout).dataset.version).toBe('2030-1-2030-v9.0');
    const stillPinned = runCli(['lca', modelPath, '--json'], dir);
    expect(stillPinned.status, stillPinned.stderr).toBe(0);
    expect(JSON.parse(stillPinned.stdout).dataset.version).toBe('2009-1-2022-v9.0');
    // A cached full-key pin, the default included, must match the whole key, not only its label.
    writeFileSync(cached, otherNineJson);
    const staleKey = runCli(['lca', modelPath, '--json'], dir);
    expect(staleKey.status).toBe(1);
    expect(staleKey.stderr).toContain('it holds 2030-1-2030-v9.0, not 2009-1-2022-v9.0');

    // --out never overwrites the --dataset file, directly or through a link.
    const factors = join(dir, 'factors.json');
    copyFileSync(edition, factors);
    const before = readFileSync(factors, 'utf8');
    symlinkSync(factors, join(dir, 'factors-link.csv'));
    for (const out of [factors, join(dir, 'factors-link.csv')]) {
      const clobber = runCli(['lca', modelPath, '--csv', '--dataset', factors, '--out', out], dir);
      expect(clobber.status, out).toBe(1);
      expect(clobber.stderr, out).toContain('is the --dataset file');
      expect(readFileSync(factors, 'utf8'), out).toBe(before);
    }
  }, 180_000);

  it('handles --help, empty models, invalid flags, and the committed sample model cleanly', () => {
    const help = runCli(['lca', '--help']);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain('ifc-lite lca');
    expect(help.stdout).toContain('--mass-range');
    expect(help.stdout).toContain('--csv');

    const dir = makeTempDir();
    const emptyPath = join(dir, 'empty.ifc');
    writeFileSync(emptyPath, buildIfc([]));
    const emptyJson = runLca([emptyPath, '--json'], dir);
    expect(emptyJson.status, emptyJson.stderr).toBe(0);
    const emptyParsed = JSON.parse(emptyJson.stdout);
    expect(emptyParsed.summary).toEqual({
      physicalElements: 0,
      totalShares: 0,
      calculatedShares: 0,
      uncalculatedShares: 0,
      partial: false,
      assumedEqualShares: 0,
      autoMatchedMaterials: 0,
    });

    const emptyText = runLca([emptyPath], dir);
    expect(emptyText.status, emptyText.stderr).toBe(0);
    expect(emptyText.stdout).toContain('No physical elements found to assess.');

    // Usage / flag validation errors keep stdout clean and exit 1
    for (const badArgs of [
      ['lca'],
      ['lca', join(dir, 'missing.ifc'), '--json'],
      ['lca', emptyPath, '--json', '--csv'],
      ['lca', emptyPath, '--format', 'yaml'],
      ['lca', emptyPath, '--mass-range', 'median'],
      ['lca', emptyPath, '--min-score', '2'],
      ['lca', emptyPath, '--min-score', ''],
      ['lca', emptyPath, '--assign', 'no-code'],
      ['lca', emptyPath, '--csv', '--separator', 'ab'],
      ['lca', emptyPath, '--unknown-flag'],
    ]) {
      const bad = runCli(badArgs, dir);
      expect(bad.status, `expected exit 1 for ${badArgs.join(' ')}`).toBe(1);
      expect(bad.stdout).toBe('');
      expect(bad.stderr).toContain('Error');
    }

    // Committed sample IFC model runs cleanly with pure JSON on stdout
    const sample = runLca([SAMPLE_ARCH, '--json'], dir);
    expect(sample.status, sample.stderr).toBe(0);
    const sampleReport = JSON.parse(sample.stdout);
    expect(sampleReport.dataset.version).toBe('synthetic-test-1');
    expect(sampleReport.summary.physicalElements).toBeGreaterThan(0);
    expect(sampleReport.summary.totalShares).toBeGreaterThan(0);
  }, 90_000);
});
