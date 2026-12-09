/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Emit compact implementations for the public entity type, backed by its `#[repr(C, u16)]` tag. */
export function generateTypeTraits(_entityNames?: readonly string[]): string {
  return `impl Clone for IfcType {
    #[inline]
    fn clone(&self) -> Self {
        match self {
            Self::Unknown(keyword) => Self::Unknown(keyword.clone()),
            // SAFETY: Non-Unknown variants always carry a tag in 0..KNOWN_COUNT.
            known => unsafe { Self::from_known_tag(known.known_tag_unchecked()) },
        }
    }
}

impl fmt::Debug for IfcType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unknown(keyword) => f.debug_tuple("Unknown").field(keyword).finish(),
            known => f.write_str(known.name()),
        }
    }
}
`;
}
