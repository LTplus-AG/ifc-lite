/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compact static-table emitter for `IfcType` (`#[repr(C, u16)]`).
 *
 * Replaces 1,021-arm `match` functions (`from_id`, `id`, `as_str`,
 * `known_as_str`, `name`, `parent`) with tag-indexed static tables + sorted
 * binary search, cutting ~95 KB of generated jump-table code from wasm.
 */

import type { EntityDefinition, ExpressSchema } from './generator-schema.js';
import { crc32 } from './crc32.js';
import { generateTypeNameParser } from './rust-type-name-parser.js';

export function generateCompactIfcTypeImpl(
  typeUniverse: ExpressSchema,
  orderedEntities: readonly EntityDefinition[],
  tagByName: ReadonlyMap<string, number>,
  tagByUpper: ReadonlyMap<string, number>,
): string {
  const knownCount = orderedEntities.length;
  const offsets: number[] = [0];
  let upperBlob = '';
  let nameBlob = '';
  const knownIds: number[] = [];
  const seenIds = new Set<number>();
  const idPairs: { id: number; tag: number }[] = [];
  const knownParents: number[] = [];

  for (let tag = 0; tag < orderedEntities.length; tag++) {
    const entity = orderedEntities[tag];
    const upper = entity.name.toUpperCase();
    if (upper.length !== entity.name.length) {
      throw new Error(`non-ASCII length change on ${entity.name}`);
    }
    upperBlob += upper;
    nameBlob += entity.name;
    offsets.push(upperBlob.length);
    const id = crc32(entity.name);
    knownIds.push(id);
    let parentTag = 0xffff;
    if (entity.supertype !== undefined) {
      const resolved = tagByName.get(entity.supertype);
      if (resolved === undefined) {
        throw new Error(`unresolved supertype ${entity.supertype} on ${entity.name}`);
      }
      parentTag = resolved;
    }
    knownParents.push(parentTag);
  }
  for (const entity of typeUniverse.entities) {
    const tag = tagByName.get(entity.name);
    if (tag === undefined) {
      throw new Error(`missing enum tag for ${entity.name}`);
    }
    const id = knownIds[tag];
    if (!seenIds.has(id)) {
      // Keep KNOWN_ID_KEYS strictly unique and preserve the first declaration's
      // reverse ID mapping (matching the prior `match id` arm order).
      seenIds.add(id);
      idPairs.push({ id, tag });
    }
  }
  const offsetType = upperBlob.length <= 0xffff ? 'u16' : 'u32';
  idPairs.sort((a, b) => a.id - b.id);
  const sortedIdKeys = idPairs.map((p) => p.id);
  const sortedIdTags = idPairs.map((p) => p.tag);

  return `impl IfcType {
    const KNOWN_COUNT: u16 = ${knownCount};
    const KNOWN_UPPER_BLOB: &'static str = "${upperBlob}";
    const KNOWN_NAME_BLOB: &'static str = "${nameBlob}";
    const KNOWN_NAME_OFFSETS: [${offsetType}; ${offsets.length}] = [${offsets.join(', ')}];
    const KNOWN_IDS: [u32; ${knownIds.length}] = [${knownIds.join(', ')}];
    const KNOWN_ID_KEYS: [u32; ${sortedIdKeys.length}] = [${sortedIdKeys.join(', ')}];
    const KNOWN_ID_TAGS: [u16; ${sortedIdTags.length}] = [${sortedIdTags.join(', ')}];
    const KNOWN_PARENTS: [u16; ${knownParents.length}] = [${knownParents.join(', ')}];

    #[inline]
    fn known_tag_unchecked(&self) -> u16 {
        // SAFETY: \`IfcType\` is \`#[repr(C, u16)]\`, so its discriminant sits at
        // offset 0 as a \`u16\`.
        unsafe { *(self as *const Self as *const u16) }
    }

    #[inline]
    pub(crate) fn known_tag(&self) -> Option<u16> {
        let tag = self.known_tag_unchecked();
        (tag < Self::KNOWN_COUNT).then_some(tag)
    }

    /// # Safety
    /// \`tag\` must be strictly less than \`Self::KNOWN_COUNT\`.
    #[inline]
    unsafe fn from_known_tag(tag: u16) -> Self {
        debug_assert!(tag < Self::KNOWN_COUNT);
        // SAFETY: \`IfcType\` is \`#[repr(C, u16)]\` and every discriminant in
        // \`0..KNOWN_COUNT\` is a fieldless unit variant whose representation is
        // the \`u16\` tag at offset 0.
        unsafe {
            let mut out = core::mem::MaybeUninit::<Self>::zeroed();
            out.as_mut_ptr().cast::<u16>().write(tag);
            out.assume_init()
        }
    }

    #[inline]
    fn known_upper_by_tag(tag: u16) -> &'static str {
        let i = tag as usize;
        let start = Self::KNOWN_NAME_OFFSETS[i] as usize;
        let end = Self::KNOWN_NAME_OFFSETS[i + 1] as usize;
        &Self::KNOWN_UPPER_BLOB[start..end]
    }

    #[inline]
    fn known_name_by_tag(tag: u16) -> &'static str {
        let i = tag as usize;
        let start = Self::KNOWN_NAME_OFFSETS[i] as usize;
        let end = Self::KNOWN_NAME_OFFSETS[i + 1] as usize;
        &Self::known_names()[start..end]
    }

    #[cfg(not(any(target_arch = "wasm32", test)))]
    #[inline]
    fn known_names() -> &'static str {
        Self::KNOWN_NAME_BLOB
    }

    /// The engine WASM stores the letters once, in \`KNOWN_UPPER_BLOB\`, plus one
    /// bit per letter for its case. The first call writes the names out.
    #[cfg(any(target_arch = "wasm32", test))]
    #[inline]
    fn known_names() -> &'static str {
        static NAMES: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        NAMES.get_or_init(Self::names_from_upper)
    }

    /// \`KNOWN_NAME_BLOB\`, from \`KNOWN_UPPER_BLOB\` and one bit per capital.
    #[cfg(any(target_arch = "wasm32", test))]
    #[cold]
    #[inline(never)]
    fn names_from_upper() -> String {
        static CAPITALS: [u32; IfcType::KNOWN_NAME_BLOB.len().div_ceil(32)] = {
            let names = IfcType::KNOWN_NAME_BLOB.as_bytes();
            let mut bits = [0u32; IfcType::KNOWN_NAME_BLOB.len().div_ceil(32)];
            let mut i = 0;
            while i < names.len() {
                bits[i / 32] |= (names[i].is_ascii_uppercase() as u32) << (i % 32);
                i += 1;
            }
            bits
        };
        let mut names = Self::KNOWN_UPPER_BLOB.to_ascii_lowercase();
        // SAFETY: Flipping the case bit of ASCII letters leaves ASCII.
        let letters = unsafe { names.as_bytes_mut() };
        for (run, &word) in letters.chunks_mut(32).zip(&CAPITALS) {
            let mut capitals = word;
            while capitals != 0 {
                run[capitals.trailing_zeros() as usize] ^= 0x20;
                capitals &= capitals - 1;
            }
        }
        names
    }

${generateTypeNameParser(typeUniverse, tagByUpper)}
    /// Parse a known schema type from a CRC32 type ID.
    ///
    /// Unknown keywords cannot be reconstructed from a hash.
    pub fn from_id(id: u32) -> Option<Self> {
        Self::KNOWN_ID_KEYS
            .binary_search(&id)
            .ok()
            .map(|i| {
                // SAFETY: Every tag in KNOWN_ID_TAGS is emitted in 0..KNOWN_COUNT.
                unsafe { Self::from_known_tag(Self::KNOWN_ID_TAGS[i]) }
            })
    }

    /// Get CRC32 type ID
    pub fn id(&self) -> u32 {
        match self {
            Self::Unknown(unknown) => unknown.id(),
            known => Self::KNOWN_IDS[known.known_tag_unchecked() as usize],
        }
    }

    /// Get string representation (uppercase)
    pub fn as_str(&self) -> &str {
        match self {
            Self::Unknown(unknown) => unknown.as_str(),
            known => Self::known_upper_by_tag(known.known_tag_unchecked()),
        }
    }

    /// Static schema keyword for a known type, or None for an owned unknown.
    pub fn known_as_str(&self) -> Option<&'static str> {
        self.known_tag().map(Self::known_upper_by_tag)
    }

    /// Get display name (PascalCase)
    pub fn name(&self) -> &str {
        match self {
            Self::Unknown(unknown) => unknown.as_str(),
            known => Self::known_name_by_tag(known.known_tag_unchecked()),
        }
    }

    /// Get parent type (if any)
    pub fn parent(&self) -> Option<Self> {
        let parent = Self::KNOWN_PARENTS[self.known_tag()? as usize];
        // SAFETY: Guarded by \`parent < Self::KNOWN_COUNT\`.
        (parent < Self::KNOWN_COUNT).then(|| unsafe { Self::from_known_tag(parent) })
    }

    /// Check if this type is a subtype of another
    pub fn is_subtype_of(&self, parent: Self) -> bool {
        let (Some(mut cur), Some(target)) = (self.known_tag(), parent.known_tag()) else {
            return self == &parent;
        };
        loop {
            if cur == target {
                return true;
            }
            let next = Self::KNOWN_PARENTS[cur as usize];
            if next >= Self::KNOWN_COUNT {
                return false;
            }
            cur = next;
        }
    }

`;
}
