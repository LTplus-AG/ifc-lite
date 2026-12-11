/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Types for check-startup-chunks.mjs, the viewer build's startup-chunk count and cycle gate. */
export declare const MAX_EAGER_JS_FILES: number;
export declare function checkStartupChunks(directory: string): Promise<{ url: string; file: string }[]>;
