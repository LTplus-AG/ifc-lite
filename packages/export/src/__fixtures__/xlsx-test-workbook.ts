/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { zipSync } from 'fflate';

/** UTF-8 bytes of a test part. */
export const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

export interface SheetSpec {
  name: string;
  xml: string;
  state?: 'visible' | 'hidden' | 'veryHidden';
}

/** Zip a minimal `.xlsx` package around the given worksheet XML. */
export function buildWorkbook(
  sheets: SheetSpec[],
  extras: Record<string, string> = {},
  options: { date1904?: boolean } = {},
): Uint8Array {
  const sheetTags = sheets
    .map((s, idx) => {
      const stateAttr = s.state && s.state !== 'visible' ? ` state="${s.state}"` : '';
      return `<sheet name="${s.name}" sheetId="${idx + 1}"${stateAttr} r:id="rId${idx + 1}"/>`;
    })
    .join('');
  const relTags = sheets
    .map((_s, idx) => `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`)
    .join('');
  const prTag = options.date1904 ? '<workbookPr date1904="1"/>' : '';

  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': enc(
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + `${prTag}<sheets>${sheetTags}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': enc(
      `<?xml version="1.0" encoding="UTF-8"?>`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags}</Relationships>`,
    ),
  };
  sheets.forEach((s, idx) => {
    files[`xl/worksheets/sheet${idx + 1}.xml`] = enc(s.xml);
  });
  for (const [path, xml] of Object.entries(extras)) {
    files[path] = enc(xml);
  }
  return zipSync(files, { level: 6 });
}
