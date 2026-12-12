/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beginActivity, finishActivity, updateActivity } from '@/lib/activity/activity-journal';
import { isIfcRenderApiEnabled } from './availability';
import { generateImage } from './google';
import { saveRender, type RenderRecord } from './library';
import { shotStatus, type Shot } from './capture';

type Input = Parameters<typeof generateImage>[1];
export interface Request {
  input: Input;
  shot: Shot;
  parentId?: string;
  count: number;
  allowChanged: boolean;
  save: boolean;
}

/** One explicit dispatch. Earlier successes survive cancellation, quota and storage failures. */
export async function renderBatch(
  request: Request, key: string, controller: AbortController,
  publish: (result: RenderRecord, storageFailed: boolean) => void,
) {
  const { count, input, shot, parentId } = request;
  if (!isIfcRenderApiEnabled() || !Number.isInteger(count) || count < 1 || count > 3 || !key.trim()) {
    throw new Error('Check your key and IFCRender settings.');
  }
  const { signal } = controller;
  const id = beginActivity({ kind: 'ai', title: 'ribbon.view.ifcrender', cancel: () => controller.abort() });
  let completed = 0;
  try {
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const state = shotStatus(shot);
      if (state === 'blocked' || (state === 'changed' && !request.allowChanged)) {
        throw new Error('The scene changed. Review the shot before sending more images.');
      }
      updateActivity(id, { progress: { done: i, total: count }, phase: (i + 1) + ' / ' + count });
      const image = await generateImage(key.trim(), input, signal);
      signal.throwIfAborted();
      const result: RenderRecord = {
        id: crypto.randomUUID(), image, shot, parentId, favorite: false, createdAt: Date.now(),
        prompt: input.prompt, resolution: input.resolution, model: input.model,
      };
      let storageFailed = false;
      if (request.save) {
        try { await saveRender(result); }
        catch { storageFailed = true; }
      }
      publish(result, storageFailed);
      completed++;
    }
  } finally {
    finishActivity(id, completed === count ? 'completed' : completed ? 'partial' : signal.aborted ? 'cancelled' : 'failed');
  }
}
