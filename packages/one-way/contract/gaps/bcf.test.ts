/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { zipSync, strToU8 } from 'fflate';
import { expect } from 'vitest';
import { readBcf } from '../../src/bcf.js';
import { openGap } from '../open-gap.js';

const topic = (id: string, title: string) => strToU8(
  `<?xml version="1.0" encoding="UTF-8"?><Markup><Topic Guid="${id}"><Title>${title}</Title><CreationDate>2027-01-01T00:00:00Z</CreationDate><CreationAuthor>a</CreationAuthor></Topic></Markup>`,
);

openGap("9: a BCF file says which of its topics couldn't be read", 'readBcf', async () => {
  const good = '11111111-1111-4111-8111-111111111111';
  const bad = '22222222-2222-4222-8222-222222222222';
  const last = '33333333-3333-4333-8333-333333333333';
  const file = zipSync({
    'bcf.version': strToU8('<?xml version="1.0" encoding="UTF-8"?><Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>'),
    [`${good}/markup.bcf`]: topic(good, 'Door is missing'),
    [`${bad}/markup.bcf`]: strToU8('<Markup><Topic Guid="'),
    [`${last}/markup.bcf`]: topic(last, 'Wall too thin'),
  });
  const { topics, problems } = await readBcf(file);
  expect(topics.map(({ id, title }) => [id, title])).toEqual([[good, 'Door is missing'], [last, 'Wall too thin']]);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toMatchObject({ code: 'not-read' });
  expect(problems[0].message).toContain(bad);
});
