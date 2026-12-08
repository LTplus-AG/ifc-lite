/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { useLayoutEffect } from 'react';
import type { IDSAuditIssue } from '@ifc-lite/ids';
import { cleanup, renderCommits, waitFor } from '@/test/render';
import { json, SAMPLE_IDS_PROPOSAL } from '@/test/check-authoring-fixture';
import { parseIdsProposal } from '@/lib/check-authoring/ids-proposal';
import { IdsDraftReview } from './IdsDraftReview';

afterEach(cleanup);

test('#12954 a superseded audit cannot enable export when the current audit fails', async ({ mock }) => {
  const initial = parseIdsProposal(json(SAMPLE_IDS_PROPOSAL));
  let deliverEarlierResult: (() => void) | undefined;
  const earlier = new Promise<IDSAuditIssue[]>(() => {});
  const interceptCompletion: typeof earlier.then = (onSuccess) => {
    deliverEarlierResult = () => { onSuccess?.([]); };
    return new Promise(() => {});
  };
  mock.method(earlier, 'then', interceptCompletion);
  const firstAudit = () => earlier;
  const failingAudit = async () => { throw new Error('audit service unavailable'); };

  function Review({ changed }: { changed: boolean }) {
    useLayoutEffect(() => {
      // Deliver the earlier completion during commit, before passive cleanup.
      if (changed) deliverEarlierResult?.();
    }, [changed]);
    return <IdsDraftReview initial={initial} audit={changed ? failingAudit : firstAudit} />;
  }

  const review = renderCommits(<Review changed={false} />, () => null);
  assert.ok(deliverEarlierResult);
  review.rerender(<Review changed />);
  await waitFor(() => review.container.textContent?.includes('audit service unavailable') === true, 'the current audit failure is shown');
  const button = Array.from(review.container.querySelectorAll('button')).find(item => item.textContent?.trim() === 'Export .ids');
  assert.ok(button?.disabled);
});
