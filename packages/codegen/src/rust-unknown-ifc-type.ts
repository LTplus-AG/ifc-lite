/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Render the generated owned representation for unsupported IFC keywords. */
export function generateUnknownIfcType(visibility: 'pub' | 'pub(crate)'): string {
  return `#[derive(Clone, PartialEq, Eq, Hash)]
struct UnknownIfcTypeInner {
    name: Box<str>,
    id: u32,
}

/// A normalized IFC keyword not declared by the supported schema universe.
///
/// Boxed behind a thin pointer so \`#[repr(C, u16)] enum IfcType\` stays two
/// pointer words (16 B on 64-bit, 8 B on wasm32) instead of paying inline
/// \`String\` storage on every known variant.
#[derive(Clone, PartialEq, Eq, Hash)]
${visibility} struct UnknownIfcType {
    inner: Box<UnknownIfcTypeInner>,
}

impl fmt::Debug for UnknownIfcType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UnknownIfcType")
            .field("name", &self.inner.name)
            .field("id", &self.inner.id)
            .finish()
    }
}

impl UnknownIfcType {
    fn new(name: String) -> Self {
        let id = crc32_hash(&name);
        Self {
            inner: Box::new(UnknownIfcTypeInner {
                name: name.into_boxed_str(),
                id,
            }),
        }
    }

    /// Normalized uppercase STEP keyword.
    ${visibility} fn as_str(&self) -> &str {
        &self.inner.name
    }

    /// CRC32 identifier of the normalized keyword.
    ${visibility} fn id(&self) -> u32 {
        self.inner.id
    }
}

`;
}
