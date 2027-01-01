/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readTopics } from './bcf/read-topics.js';
import { writeTopics } from './bcf/write-topics.js';
import type { Topic } from './types/bcf.js';
import type { Problem, Source } from './types/model.js';

/** `problems`: what couldn't be read. Nothing usable: an error. */
export function readBcf(source: Source): Promise<{ topics: Topic[]; problems: readonly Problem[] }> {
  return readTopics(source);
}

/** Takes the topics as they are at the moment of the call. */
export function writeBcf(topics: readonly Topic[]): Promise<Blob> {
  return writeTopics(topics);
}

export type { Topic, View } from './types/bcf.js';
