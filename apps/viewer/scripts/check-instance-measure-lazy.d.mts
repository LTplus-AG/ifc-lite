/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Types for check-instance-measure-lazy.mjs, the viewer build's startup-graph gate for measuring repeated parts. */
export declare const INSTANCE_MEASURE_GROUPS: ReadonlyArray<{ name: string; signatures: string[] }>;
export declare function checkInstanceMeasureLazy(directory: string): Promise<{ eager: string[]; lazy: string[] }>;
