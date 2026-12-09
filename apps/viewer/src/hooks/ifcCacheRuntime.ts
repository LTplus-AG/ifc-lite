/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Cache I/O begins after a lookup returns an entry or a settled scene schedules a write. */
export { BinaryCacheReader, BinaryCacheWriter, openGeometryChunksV13, SectionType, toCacheDataStore } from '@ifc-lite/cache';
export { createCacheChunkInflater } from './cacheChunkInflater.js';
export { decodeCachedMetadata, loadFederatedCacheHit, readCachedInstancedShards } from './ifcCacheDecode.js';
export { makeColdGeometryProvider } from '../utils/coldGeometryProvider.js';
