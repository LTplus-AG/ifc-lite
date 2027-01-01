/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The radii on offer, in metres. Kept out of the store: the surroundings worker checks requests against them. */
export type SiteContextRadius = 100 | 200 | 300 | 500;
export const SITE_CONTEXT_RADII: readonly SiteContextRadius[] = [100, 200, 300, 500];
