/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IDSInfo } from '../types.js';
import { getChildElement, getChildText } from './dom.js';
import { markTitleAuthored } from './authored-values.js';

/** Parse the <info> section */
export function parseInfo(root: Element): IDSInfo {
  const info = getChildElement(root, 'info');
  if (!info) {
    return { title: 'Untitled IDS' };
  }

  const title = getChildText(info, 'title');
  const parsed: IDSInfo = {
    title: title || 'Untitled IDS',
    copyright: getChildText(info, 'copyright'),
    version: getChildText(info, 'version'),
    author: getChildText(info, 'author'),
    date: getChildText(info, 'date'),
    purpose: getChildText(info, 'purpose'),
    milestone: getChildText(info, 'milestone'),
    description: getChildText(info, 'description'),
  };
  // An authored "Untitled IDS" is a title, not the fill-in (#10542).
  if (title) markTitleAuthored(parsed);
  return parsed;
}
