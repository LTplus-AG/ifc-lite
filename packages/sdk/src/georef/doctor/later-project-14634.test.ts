/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14634: no site position is derived from a georeference the check cannot judge. */

import { describe, expect, it } from 'vitest';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { collectGeorefFacts } from '@ifc-lite/georef-check';
import { file, project } from '../../../../parser/test/support/georef-projects.js';
import { checkGeorefFacts } from './check.js';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });

describe('site derivation of a later project in another unit (#14634)', () => {
  it('is blocked with the reason the check gives', async () => {
    const facts = collectGeorefFacts(await parse(file(project(0, 'm'), project(1, 'mm', 'conversion'))))!;
    const report = await checkGeorefFacts(facts);
    expect(report.notJudged).toBeDefined();
    expect(report.siteDerivation).toEqual({ blockedBy: [{ reason: 'unavailable', detail: report.notJudged }] });
  });
});
