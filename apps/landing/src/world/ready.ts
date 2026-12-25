/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Who goes first: what every picture needs, then the level the visitor is at (1), then what the way to the next one needs. */
export const RANK = { picture: 0, here: 1, merge: 2, bloom: 2.1, steady: 2.2, occlusion: 2.3, near: 3, ahead: 4, lens: 5, drawing: 6 } as const;
