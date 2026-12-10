// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! # IFC-Lite Clash
//!
//! High-performance geometry kernel for clash detection. This is a faithful
//! native port of the TypeScript reference engine in `packages/clash`: the same
//! AABB/vector math, triangle-triangle intersection (SAT) and minimum-distance
//! routines, per-element triangle BVHs, broad-phase candidate generation, and —
//! crucially — the exact narrow-phase classification.
//!
//! All geometric computation is performed in `f64`, even though vertices are
//! stored in zero-clone `f32` arenas (or shared instanced prototypes).
//!
//! ## Usage
//!
//! ```
//! use ifc_lite_clash::ClashSession;
//!
//! let mut session = ClashSession::new();
//! session.ingest(&[], &[], &[], &[], &[]);
//! let result = session.run_rule(&[], None, 0, 0.0, 0.0, false);
//! assert!(result.records.is_empty());
//! ```

mod aabb;
mod broad_cursor;
mod bvh;
mod bvh_cache;
mod canonical;
mod chunk_runner;
mod depth;
mod dup_sweep;
mod generated;
mod mesh_geom;
mod narrow;
mod obb;
mod session;
mod tri_bvh;
mod tri_mesh;
mod triangle;
mod vec3;

pub use aabb::Aabb;
pub use broad_cursor::{BroadPage, BroadPhaseCursor};
pub use chunk_runner::{ChunkResult, ChunkWorker};
pub use dup_sweep::{find_duplicates_sweep, DuplicateCandidate};
pub use narrow::{ClashStatus, DistanceKind};
pub use session::{BoundedRuleResult, ClashRecord, ClashSession, RuleResult};

#[cfg(test)]
mod kernel_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod world_frame_corpus;
#[cfg(test)]
mod world_frame_tests;
