/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Convert the "Baumaterialien" sheet of a KBOB workbook into the
 * `lcadata/dataset@1` document bundled under `datasets/`.
 *
 *   node scripts/kbob-to-dataset.mjs <workbook.xlsx> <version> <out.json>
 *
 * The workbook is the public file from
 * https://www.kbob.admin.ch/de/oekobilanzdaten-im-baubereich. Each bundled
 * edition is pinned in EDITIONS below by its SHA-256, so a re-run on a
 * different file fails instead of quietly changing the factors.
 *
 * Rules (the `lcadata/dataset@1` contract): Baumaterialien only; numeric
 * heading rows set the group; note rows are ignored; a row needs a unit, a
 * UUID, German and French names, a group and every factor, or it is skipped
 * and listed; `Stk` becomes `pcs`; the density column is
 * kg/m3 for kg, m3 rows and mass per area or length for m2 and m rows;
 * `1'400 - 1'500` is a range; anything else non-numeric is omitted. A group
 * heading may list a second basis (`kg/m3; kg/m2`); a kg row of that group
 * at or below AMBIGUOUS.above (kbob-cells.mjs) uses it. A name drops its trailing footnote marks (a
 * superscript `1` or `7,5`), not a unit's (`W/m2K`).
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { massPer, nameText, num, secondBasis, text } from './kbob-cells.mjs';

const EDITIONS = {
  '2009-1-2022-v9.0': {
    sha256: '9ae2dfecbbc188fa9ed839ddfd1dc62d4ef254e8e5457aa08c42730c78277a5b',
    url: 'https://www.kbob.admin.ch/dam/de/sd-web/GUOl1trUNEVH/%C3%96kobilanzdaten_im_Baubereich_V9.0.xlsx',
  },
};

// 1-based columns of the Baumaterialien sheet (identical in 8.02 and 9.0).
const COL = { code: 1, uuid: 2, nameDe: 3, density: 6, unit: 7, biogenic: 29, nameFr: 30 };
/**
 * Each indicator block: its first column (total, then production), the
 * disposal column, and the header labels that pin it. Primary energy has
 * two production splits between production total and disposal.
 */
const BLOCKS = {
  gwp: { at: 26, disposal: 28, label: [4, 'Treibhausgas'], unit: 'kg CO2-eq' },
  ubp21: { at: 8, disposal: 10, label: [4, "UBP'21"], unit: 'UBP' },
  pe: { at: 11, disposal: 15, label: [5, 'gesamt'], unit: 'kWh oil-eq' },
  peRenewable: { at: 16, disposal: 20, label: [5, 'erneuerbar'], unit: 'kWh oil-eq' },
  peNonRenewable: { at: 21, disposal: 25, label: [5, 'nicht erneuerbar'], unit: 'kWh oil-eq' },
};
const TITLE = { row: 1, col: 16 };
const PHASE_ROW = 7;
const UNIT_ROW = 9;
const FIRST_DATA_ROW = 10;
const UNIT = { kg: 'kg', m3: 'm3', m2: 'm2', m: 'm', Stk: 'pcs', 'Stk.': 'pcs' };
/** Fail loudly when an edition moves a column instead of reading the wrong factor. */
function assertLayout(ws) {
  const at = (row, col) => text(ws.getRow(row).getCell(col).value);
  const expect = (row, col, label) => {
    // Row 5 repeats "erneuerbar" inside "nicht erneuerbar"; startsWith keeps them apart.
    if (!at(row, col).startsWith(label)) throw new Error(`layout: row ${row} col ${col} is '${at(row, col)}', expected '${label}…'`);
  };
  for (const b of Object.values(BLOCKS)) {
    expect(b.label[0], b.at, b.label[1]);
    expect(PHASE_ROW, b.at, 'Total');
    expect(PHASE_ROW, b.at + 1, 'Herstellung');
    expect(PHASE_ROW, b.disposal, 'Entsorgung');
    expect(UNIT_ROW, b.at, b.unit);
  }
  expect(4, COL.code, 'ID-Nummer');
  expect(4, COL.uuid, 'UUID');
  expect(4, COL.density, 'Rohdichte');
  expect(4, COL.unit, 'Bezug');
  expect(4, COL.biogenic, 'Biogener Kohlenstoff');
}

async function main() {
  const [file, version, out] = process.argv.slice(2);
  const edition = EDITIONS[version];
  if (!file || !out || !edition) throw new Error(`usage: kbob-to-dataset.mjs <xlsx> <${Object.keys(EDITIONS).join('|')}> <out.json>`);
  const bytes = readFileSync(file);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== edition.sha256) throw new Error(`${file} has sha256 ${sha}, expected ${edition.sha256} (${edition.url})`);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const ws = wb.worksheets.find((w) => /baumat/i.test(w.name));
  if (!ws) throw new Error('no Baumaterialien sheet');
  assertLayout(ws);
  const title = text(ws.getRow(TITLE.row).getCell(TITLE.col).value);

  let group = { de: '', fr: '' };
  let second;
  const materials = [];
  const codes = new Set();
  const skipped = [];
  ws.eachRow((row, r) => {
    if (r < FIRST_DATA_ROW) return;
    const cell = (c) => row.getCell(c).value;
    const code = text(cell(COL.code));
    // Group headings carry a one- or two-digit code; note rows (calculator links) have none.
    if (/^\d{1,2}$/.test(code)) {
      group = { de: text(cell(COL.nameDe)), fr: text(cell(COL.nameFr)) };
      second = secondBasis(cell(COL.density));
      return;
    }
    if (!/^\d{2}\.\d{3}(\.\d+)?$/.test(code)) {
      // Note rows are merged across the UUID column; a real UUID with an odd code is a material we would lose.
      if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text(cell(COL.uuid)))) skipped.push(`'${code}' (unrecognised code) ${text(cell(COL.nameDe)).slice(0, 60)}`);
      return;
    }
    if (codes.has(code)) throw new Error(`duplicate code ${code}`);
    const impacts = Object.fromEntries(
      Object.entries(BLOCKS).map(([key, b]) => [key, { total: num(cell(b.at)), production: num(cell(b.at + 1)), disposal: num(cell(b.disposal)) }]),
    );
    const unit = UNIT[text(cell(COL.unit))];
    const uuid = text(cell(COL.uuid)).toLowerCase();
    const name = { de: nameText(cell(COL.nameDe)), fr: nameText(cell(COL.nameFr)) };
    const complete = Object.values(impacts).every((f) => Object.values(f).every(Number.isFinite));
    if (!unit || !uuid || !name.de || !name.fr || !group.de || !complete) {
      skipped.push(`${code} ${name.de.slice(0, 60)}`);
      return;
    }
    const mp = massPer(cell(COL.density), unit, second);
    const biogenic = num(cell(COL.biogenic));
    codes.add(code);
    materials.push({ code, uuid, group, name, unit, ...(mp && { massPer: mp }), impacts, biogenicCarbon: Number.isFinite(biogenic) ? biogenic : 0 });
  });
  materials.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  const head = {
    schema: 'lcadata/dataset@1',
    source: 'kbob',
    version,
    attribution: `KBOB, eco-bau, IPB: Ökobilanzdaten im Baubereich, ${title}. Baumaterialien only. Source: ${edition.url}`,
    materials: [],
  };
  // One material per line keeps edition diffs reviewable. `parseDataset` validates the
  // result in test/benchmark.test.ts.
  const lines = materials.map((m) => `  ${JSON.stringify(m)}`).join(',\n');
  writeFileSync(out, `${JSON.stringify(head, null, 1).replace('"materials": []', () => `"materials": [\n${lines}\n ]`)}\n`);
  console.log(`${title}: ${materials.length} materials, ${skipped.length} skipped`);
  for (const s of skipped) console.log(`  skipped ${s}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
