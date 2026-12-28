/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Schema-only consumers need the writer's STEP rules without loading geometry or WASM.
export { effectiveReferencers } from './edit-ownership.js';
export { effectiveCreatedRecord, effectiveSourceRecord } from './effective-source-record.js';
export { serializeStepValue } from './step-serialization.js';
export { HOST_FEATURE_RELATIONS, type HostFeatureRelation } from './host-feature-relations.js';
export { unroundedPropertyValue } from './unrounded-property-value.js';
export { stepArgumentListOpenInBytes } from './step-record-frame.js';
