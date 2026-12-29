/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BinaryCacheReader - reads .ifc-lite binary cache files
 */

import {
  HEADER_SIZE,
  SECTION_ENTRY_SIZE,
  SectionFlags,
  SectionType,
  type CacheHeaderInfo,
  type CacheReadOptions,
  type CacheReadResult,
  type CacheDataStore,
  type SectionEntry,
} from './types.js';
import { BufferReader } from './utils/buffer-utils.js';
import { xxhash64 } from './utils/hash.js';
import { readHeader } from './sections/header.js';
import { readStrings } from './sections/strings.js';
import { readEntities } from './sections/entities.js';
import { readProperties } from './sections/properties.js';
import { readQuantities } from './sections/quantities.js';
import { readRelationships } from './sections/relationships.js';
import { readGeometryV13, type ChunkDecodeOptions } from './sections/geometry-chunks.js';
import { readInstancedShards } from './sections/instanced-shards.js';
import { readSelectionRelationships } from './sections/selection-relationships.js';
import { readEntityIndex } from './sections/entity-index.js';

export class BinaryCacheReader {
  /**
   * Read only the header (fast validation)
   */
  readHeader(buffer: ArrayBuffer): CacheHeaderInfo {
    const reader = new BufferReader(buffer);
    return readHeader(reader);
  }

  /**
   * Validate cache against source file.
   *
   * Throws when the entry was written with {@link HeaderFlags.SourceHashUnset}
   * (its `sourceHash` is not a real full-file hash), so the caller cannot
   * accidentally read this as a mismatch and silently discard a valid cache —
   * it must validate the source another way (see the header note).
   */
  validate(cacheBuffer: ArrayBuffer, sourceBuffer: ArrayBuffer): boolean {
    const header = this.readHeader(cacheBuffer);
    if (!header.hasSourceHash) {
      throw new Error(
        'Cache entry has no full-file source hash (SourceHashUnset); validate the source at the application layer instead of reader.validate().',
      );
    }
    const sourceHash = xxhash64(sourceBuffer);
    return header.sourceHash === sourceHash;
  }

  /**
   * Read complete cache file.
   *
   * Geometry requires format v13+ (the chunked section): pre-v13 geometry is
   * no longer readable and read() THROWS for it — the writer stopped
   * producing it and version-suffixed cache keys never hit old entries, so
   * callers should treat the throw as "discard and rebuild the entry".
   */
  async read(
    buffer: ArrayBuffer,
    /** `sharedArena`: decode geometry into shared arena blocks (see `ChunkDecodeOptions`); default: owned buffers. */
    options: CacheReadOptions & Pick<ChunkDecodeOptions, 'sharedArena'> = {}
  ): Promise<CacheReadResult> {
    const { skipGeometry = false, sourceBuffer } = options;

    const reader = new BufferReader(buffer);
    const header = readHeader(reader);

    // Validate source if provided AND this entry actually carries a full-file
    // hash. Entries written with SourceHashUnset (their `sourceHash` is 0n)
    // are validated by the application layer — skip here so a provided
    // `sourceBuffer` can't spuriously fail-close a valid cache.
    if (sourceBuffer && header.hasSourceHash) {
      const sourceHash = xxhash64(sourceBuffer);
      if (header.sourceHash !== sourceHash) {
        throw new Error('Cache validation failed: source file has changed');
      }
    }

    // Validate section table before reading any section payload
    const minOffset = HEADER_SIZE + header.sections.length * SECTION_ENTRY_SIZE;
    const sectionMap = new Map<SectionType, SectionEntry>();
    for (const s of header.sections) {
      if (sectionMap.has(s.type)) {
        throw new Error(`Invalid cache: duplicate section type ${s.type}`);
      }
      if (s.flags !== SectionFlags.None) {
        throw new Error(`Invalid cache: unsupported section flags 0x${s.flags.toString(16)} on section ${s.type}`);
      }
      if (s.offset < minOffset || s.offset + s.size > buffer.byteLength) {
        throw new Error(`Invalid cache: section ${s.type} range [${s.offset}, ${s.offset + s.size}) out of bounds`);
      }
      sectionMap.set(s.type, s);
    }
    const readSection = <T>(section: SectionEntry, fn: (sr: BufferReader) => T): T => {
      const sr = new BufferReader(buffer, section.offset, section.size);
      const out = fn(sr);
      if (sr.remaining !== 0) {
        throw new Error(`Invalid cache: section ${section.type} has ${sr.remaining} unconsumed byte(s)`);
      }
      return out;
    };

    // Read strings first (required by other sections)
    const stringsSection = sectionMap.get(SectionType.Strings);
    if (!stringsSection) {
      throw new Error('Missing required Strings section');
    }
    const strings = readSection(stringsSection, (sr) => readStrings(sr));

    // Read entities
    const entitiesSection = sectionMap.get(SectionType.Entities);
    if (!entitiesSection) {
      throw new Error('Missing required Entities section');
    }
    const entities = readSection(entitiesSection, (sr) => readEntities(sr, strings, header.version));

    // Read properties
    const propertiesSection = sectionMap.get(SectionType.Properties);
    if (!propertiesSection) {
      throw new Error('Missing required Properties section');
    }
    const properties = readSection(propertiesSection, (sr) => readProperties(sr, strings));

    // Read quantities
    const quantitiesSection = sectionMap.get(SectionType.Quantities);
    if (!quantitiesSection) {
      throw new Error('Missing required Quantities section');
    }
    const quantities = readSection(quantitiesSection, (sr) => readQuantities(sr, strings));

    // Read relationships
    const relationshipsSection = sectionMap.get(SectionType.Relationships);
    if (!relationshipsSection) {
      throw new Error('Missing required Relationships section');
    }
    const relationships = readSection(relationshipsSection, (sr) => readRelationships(sr, header.version));

    const dataStore: CacheDataStore = {
      schema: header.schema,
      entityCount: header.entityCount,
      strings,
      entities,
      properties,
      quantities,
      relationships,
    };

    const result: CacheReadResult = { dataStore };

    const entityIndexSection = sectionMap.get(SectionType.EntityIndex);
    if (entityIndexSection) {
      readSection(entityIndexSection, (sr) => {
        result.entityIndex = readEntityIndex(sr);
        if (header.version >= 28) dataStore.selectionRelationshipIndex = readSelectionRelationships(sr);
      });
    }

    // Read geometry (optional)
    if (!skipGeometry && header.hasGeometry) {
      const geometrySection = sectionMap.get(SectionType.Geometry);
      if (geometrySection) {
        if (header.version < 13) {
          // Pre-v13 geometry cannot be produced anymore and the app's
          // version-suffixed cache keys never hit old entries; the legacy
          // sequential reader was removed. Fail loudly so callers discard
          // the entry and rebuild it (the viewer's catch path does).
          throw new Error(
            `Cache format v${header.version} geometry is no longer readable (v13+ only); discard and rebuild the entry.`,
          );
        }
        // v13: chunked section — decode every chunk sequentially. Streamed
        // consumers use openGeometryChunksV13 instead of this full read.
        result.geometry = await readGeometryV13(
          buffer,
          geometrySection.offset,
          header.version,
          { sharedArena: options.sharedArena === true },
          geometrySection.size,
        );
      }
      // GPU-instancing shards (cache v10+): opaque repeated occurrences that were
      // partitioned off the flat geometry section. Restored via the instanced path.
      const shardsSection = sectionMap.get(SectionType.InstancedShards);
      if (shardsSection && result.geometry) {
        result.geometry.instancedShards = readSection(shardsSection, (sr) => readInstancedShards(sr));
      }
    }

    return result;
  }
}
