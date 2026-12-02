/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The runtime is written against the structural interfaces in
 * `src/runtime/cf.ts` so tests can pass doubles. These assignments prove, at
 * typecheck time, that the real `@cloudflare/workers-types` objects satisfy
 * them: if a Workers type drifts, `pnpm typecheck` fails here.
 *
 * Not covered: `DoNamespace`. Its stub's `fetch` takes Cloudflare's own
 * `Request`/`RequestInit`, which differ from the Node/DOM ones this package
 * compiles against, so no structural interface can name both. `wrangler
 * deploy --dry-run` bundles the Worker against the real runtime instead.
 */

import type * as CF from '@cloudflare/workers-types/index.js';
import { describe, expect, it } from 'vitest';

import type { D1Like, DoState, DoStorage, QueueBatch, QueueProducer } from '../../src/runtime/cf.js';

type Note = { n: number };

const storage = (s: CF.DurableObjectStorage): DoStorage => s;
const state = (s: CF.DurableObjectState): DoState => s;
const d1 = (db: CF.D1Database): D1Like => db;
const producer = (q: CF.Queue<Note>): QueueProducer<Note> => q;
const batch = (b: CF.MessageBatch<Note>): QueueBatch<Note> => b;

describe('Cloudflare type compatibility', () => {
  it('real Workers types satisfy the runtime interfaces (checked by tsc)', () => {
    expect([storage, state, d1, producer, batch].every((f) => typeof f === 'function')).toBe(true);
  });
});
