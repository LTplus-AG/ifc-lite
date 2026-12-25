/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Types for check-refusals-lazy.mjs, the viewer build's refusal-catalogue startup-graph gate. */
export declare function catalogueSignatures(source: string, shared?: string): string[];
export declare function checkRefusalsLazy(directory: string): Promise<{ eager: string[]; lazy: string[] }>;
