/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The number people quote for a BCF topic (#15994). BIMcollab publishes its
 * issue number as the topic `index`; a BCF API 3.0 server may send only a
 * `server_assigned_id`. The server owns both, so the viewer shows and searches
 * them and never invents one. Zero is a number like any other.
 */

import type { BCFTopic } from '@ifc-lite/bcf';

interface NumberedTopic {
  index?: number | null;
  serverAssignedId?: string | null;
}

/** Whether a value is a topic index BCF can store: a 32-bit whole number (`xs:int`), zero included. */
export function isBcfTopicIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

/** `#42`, a 3.0 server's own id ("ISSUE-00001"), or undefined for a topic without either. */
export function bcfTopicNumber({ index, serverAssignedId }: NumberedTopic): string | undefined {
  if (isBcfTopicIndex(index)) return `#${index}`;
  const id = serverAssignedId?.trim();
  if (!id) return undefined;
  return /^\d+$/.test(id) ? `#${id}` : id;
}

/** Same topic with the same edits. A number adopted from the server replaces the topic object but is no edit (#15994). */
export function sameBcfTopicContent(left: BCFTopic, right: BCFTopic): boolean {
  const { index: _leftIndex, serverAssignedId: _leftId, ...a } = left;
  const { index: _rightIndex, serverAssignedId: _rightId, ...b } = right;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => Reflect.get(a, key) === Reflect.get(b, key));
}

/**
 * Whether a topic matches the list's search text. `42` and `#42` find issue 42
 * exactly, not 142 or 421; any text also matches inside the title, the
 * description and a server-assigned id. A lone `#` is a number being typed.
 */
export function matchesBcfTopicSearch(topic: BCFTopic, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (query === '' || query === '#') return true;
  const number = /^#?(-?\d+)$/.exec(query);
  const label = bcfTopicNumber(topic)?.toLowerCase();
  if (label !== undefined && (label === query || number && label === `#${Number(number[1])}`)) return true;
  return [topic.title, topic.description, topic.serverAssignedId].some(text => text?.toLowerCase().includes(query));
}

/**
 * Newest first. Topics created at the same moment (a bulk import) go by issue
 * number, highest first. A missing or unreadable date sorts as oldest, a
 * missing number after the numbered topics.
 */
export function compareBcfTopics(a: BCFTopic, b: BCFTopic): number {
  const time = (topic: BCFTopic) => (topic.creationDate && Date.parse(topic.creationDate)) || 0;
  const byDate = time(b) - time(a);
  if (byDate !== 0) return byDate;
  if (!isBcfTopicIndex(a.index)) return isBcfTopicIndex(b.index) ? 1 : 0;
  return isBcfTopicIndex(b.index) ? b.index - a.index : -1;
}
