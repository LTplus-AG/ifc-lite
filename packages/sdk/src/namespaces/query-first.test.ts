/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import type { BimBackend, EntityData, QueryDescriptor } from '../types.js';
import { QueryBuilder } from './query.js';

it('keeps the caller’s page when first() fails and the query is retried', () => {
  const seen: QueryDescriptor[] = [];
  const backend = {
    entities(descriptor: QueryDescriptor): EntityData[] {
      seen.push({ ...descriptor });
      if (seen.length === 1) throw new Error('model unavailable');
      return [];
    },
  } as BimBackend['query'];
  const query = new QueryBuilder({ query: backend }).offset(2).limit(5);
  expect(() => query.first()).toThrow('model unavailable');
  expect(query.toArray()).toEqual([]);
  expect(seen).toEqual([{ offset: 2, limit: 1 }, { offset: 2, limit: 5 }]);
});
