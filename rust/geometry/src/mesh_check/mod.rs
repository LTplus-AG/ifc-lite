// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `mesh_check`: the one home for "is this triangle soup closed, paired,
//! manifold, how much does it enclose, and how thin are its triangles".
//!
//! Before this module each gate hand-rolled its own edge-pairing hash walk, with
//! its own vertex key and its own degenerate rule. [`EdgeLedger`] is that walk
//! once; every verdict here is a named query on it. **No gate changed its key or
//! its rule**: the spellings are arguments ([`VertexKey`], [`Degenerate`]), so a
//! gate that welds at 0.1 mm still does, and one that needs exact bits still
//! does. Keys are exact or grid-quantised, and the answers are independent of
//! triangle order.
//!
//! # "Watertight"
//!
//! New code and tests mean one thing by it ([`is_watertight`]): vertices on the
//! 0.1 mm grid (`GridDiv(1e-4)`), triangles that collapse on the grid skipped,
//! every remaining edge used exactly once in each direction, and at least one
//! edge. The existing gate verdicts are deliberately different questions:
//!
//! | Verdict | Key | Degenerate | Rule |
//! |---|---|---|---|
//! | [`directed_closed`] | `GridDiv(1e-4)` | skip triangle | every edge nets to zero |
//! | [`closed_or_hairline`] | `GridDiv(1e-4)` | skip triangle | zero net, or a bounded T-junction chain |
//! | [`edge_multiplicity_defects`] | `BitsZeroFolded` | skip triangle | uses per undirected edge |
//! | `unpaired_edges` | `BitsZeroFolded` | skip triangle | undirected edges without exactly two uses |
//! | `directed_closed_exact` | `Bits` | reject | every edge nets to zero |
//! | `undirected_defect_count` | `GridDiv(1e-4)` | skip triangle | uses per undirected edge |
//! | `strictly_paired_at(k)` | `GridMul(k)` | skip triangle | exactly one use each way |
//! | [`closed_enough_to_emit`] | `GridDiv(1e-4)` | skip triangle | the emit name of `closed_or_hairline` |
//! | [`ClosureVerdict`] | `GridDiv(1e-4)` in the mesh unit | skip triangle | one walk, both directed verdicts |
//! | [`is_watertight`] | `GridDiv(1e-4)` | skip triangle | exactly one use each way, at least one edge |
//!
//! Unifying those is a policy change, not a refactor, and is not done here.
//!
//! # Measures
//!
//! | Measure | Reads |
//! |---|---|
//! | [`signed_volume`], [`signed_volume_about`] | divergence-theorem volume about [`volume_reference`] or a given point |
//! | [`volume_reference`] | centre of the bounds of the referenced vertices |
//! | `surface_area` | total triangle area, `None` for invalid geometry |
//! | [`triangle_shape`] | the census's sliver count and worst aspect |
//!
//! The module is `pub(crate)`, and `pub` under the `test-support` feature so
//! the shared test oracles can delegate to it.

mod apart;
mod area;
mod shell_contact;
mod shell_winding;
mod closure;
mod connected;
mod hairline;
mod ledger;
mod sealed;
mod shape;
mod volume;

#[cfg(test)]
pub(crate) mod closure_tests;

pub(crate) use closure::{closure_pitch_in_units, validated_length_unit_scale};
#[cfg(test)]
pub(crate) use closure::CLOSURE_PITCH;
pub use closure::{
    closed_enough_to_emit, directed_closed, directed_closed_exact, is_watertight, strictly_paired_at,
    undirected_defect_count, ClosureVerdict,
};
// Named only by tests and the shared test oracles.
#[cfg_attr(not(any(test, feature = "test-support")), allow(unused_imports))]
pub use closure::{closed_or_hairline, EdgeMultiplicityDefects};
pub use closure::edge_multiplicity_defects;
pub(crate) use closure::unpaired_edges;
pub(crate) use area::surface_area;
pub(crate) use connected::edge_connected;
pub(crate) use hairline::MAX_UNMATCHED;
pub(crate) use ledger::{bits_zero_folded, NumberedEdgeLedger};
pub use ledger::{Degenerate, EdgeLedger, Key3, VertexKey};
pub use shape::triangle_shape;
#[cfg(feature = "test-support")]
pub use shape::TriangleShape;
pub use volume::{signed_volume, signed_volume_about, volume_reference};
// The opening-volume check (#14997).
pub(crate) use area::{cut_measures, triangle_balance, CutMeasures};
pub(crate) use apart::keep_apart;
pub(crate) use sealed::is_sealed;
pub(crate) use shell_winding::{has_conflicting_shell_winding, winding};
pub(crate) use volume::referenced_bounds;
