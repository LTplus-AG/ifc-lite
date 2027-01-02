// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/// Max depth for the IFCDERIVEDUNIT -> element -> unit recursion. Real derived
/// units nest ~2 levels; a malformed file can form a reference cycle (an
/// IFCDERIVEDUNIT whose element's Unit points back to it), so cap the recursion
/// to keep it from overflowing the stack, which is an uncatchable abort.
///
/// The cap bounds one path's LENGTH only. A cycle is refused by
/// [`UnitWalk::path`] and a fan-out by [`UnitWalk::decodes`]; see AGENTS.md
/// "Bounding walks over file-supplied references". With the cap alone, a
/// cycle whose derived unit lists `k` elements costs `O(k^16)`: seconds at
/// k=3 from a file of a few hundred bytes.
pub(super) const MAX_UNIT_RESOLVE_DEPTH: usize = 16;

/// Entity decodes one unit-resolution call may spend before giving up.
/// A real derived unit (`m³/s`, `W/(m·K)`) decodes under ten entities; the
/// walk over `IfcDerivedUnit -> IfcDerivedUnitElement -> Unit` is a tree, so
/// an ACYCLIC file that fans out `k` ways per level (which the path set cannot
/// see) still costs `k^depth` without this.
///
/// Not a memo: a unit's resolution is a pure function of its id, but its
/// SYMBOL is the concatenation of its elements' symbols, so a fan-out that a
/// memo made cheap to walk would still compose an output exponential in the
/// depth (`4^12` copies of `m` from twelve small records). Bounding decodes
/// bounds the elements composed, and with them the output.
const MAX_UNIT_RESOLVE_DECODES: u32 = 256;

/// Bookkeeping for one top-level unit resolution.
#[derive(Default)]
pub(super) struct UnitWalk {
    /// Unit entity ids on the CURRENT chain, innermost last; pushed on entry,
    /// popped on exit, so its length is the recursion depth and a repeat is a
    /// cycle.
    pub(super) path: Vec<u32>,
    /// Entity decodes spent so far; past [`MAX_UNIT_RESOLVE_DECODES`] the walk
    /// refuses the rest, and the top level refuses the whole unit rather than
    /// hand back a symbol missing the elements it never reached.
    decodes: u32,
    /// A cycle, depth trip, or decode-budget trip invalidates the whole
    /// authored unit. Returning the sound siblings would fabricate a
    /// truncated symbol and SI scale.
    pub(super) refused: bool,
    /// Wire metadata must report only a scale that the file actually declares.
    pub(super) wire: bool,
}

impl UnitWalk {
    pub(super) fn for_wire() -> Self {
        Self { wire: true, ..Self::default() }
    }

    /// Charge one entity decode; `false` once the budget is spent.
    pub(super) fn charge(&mut self) -> bool {
        self.decodes += 1;
        if self.decodes > MAX_UNIT_RESOLVE_DECODES {
            self.refused = true;
            return false;
        }
        true
    }

    pub(super) fn was_refused(&self) -> bool {
        self.refused
    }
}
