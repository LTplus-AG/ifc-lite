/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { embeddedDefinitions } from './embedded-definitions.js';
import type { EmbeddedResponse } from './read-embedded.js';

self.onmessage = ({ data }: MessageEvent<Uint8Array[]>) => {
  let response: EmbeddedResponse;
  try {
    response = { definitions: embeddedDefinitions(data) };
  } catch (error) {
    response = { error: error instanceof Error ? error.message : String(error) };
  }
  self.postMessage(response);
};
