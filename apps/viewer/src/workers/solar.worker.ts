/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { compute, ready } from '../lib/solar-analysis/engine';
import { StudyScene } from '../lib/solar-analysis/scene';
import type { Check, Job, Update } from '../lib/solar-analysis/run';
import { isDedicatedWorkerScope, postWorkerMessage } from './workerScope';

function refusal({ site, settings, osm, ...input }: Check['check']): string | null {
  try {
    compute<null>('surroundings', { ...site, ...settings, ...input, osm: JSON.parse(osm) });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function createStudyHandler(send: (update: Update) => void, initialize = ready) {
  let staged: StudyScene | undefined;
  let pending = Promise.resolve();
  async function handle(data: Job) {
    try {
      if ('sources' in data) {
        await initialize();
        staged?.free();
        staged = undefined;
        staged = new StudyScene(data);
        send(staged.review(data.snapshot.settings));
      } else if ('check' in data) {
        await initialize();
        send({ refused: refusal(data.check) });
      } else if (!staged) {
        throw new Error('Start a solar study before changing or running it');
      } else if ('settings' in data) {
        send(staged.review(data.settings));
      } else {
        let last = -1;
        const results = staged.run(data.keys, fraction=>{
          const progress = Math.round(fraction*100);
          if (progress !== last) send({progress});
          last = progress;
        });
        staged.free();
        staged = undefined;
        send({results});
      }
    } catch (error) {
      // Keep an unreviewed scene available for a corrected settings message.
      if ('sources' in data || ('keys' in data && staged?.reviewed)) {
        staged?.free();
        staged = undefined;
      }
      send({ error: error instanceof Error ? error.message : String(error) });
    }
  }
  // Preserve arrival order while the initial WASM import is pending.
  return (data: Job) => {
    pending = pending.then(() => handle(data));
    return pending;
  };
}

if (isDedicatedWorkerScope()) {
  const receive = createStudyHandler(data => postWorkerMessage(data));
  self.onmessage = ({ data }: MessageEvent<Job>) => receive(data);
}
