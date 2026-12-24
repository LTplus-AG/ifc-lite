// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Counts the work of one pass. A count is the same on every machine and in
//! every run, which a time is not.
//!
//! The kernel counts its cuts and the triangles it is handed (`CsgCensus`),
//! and the decoder the points it reads for faceted B-reps. For all other work
//! the test counts what is asked of the allocator: reading a record again or
//! copying a mesh again shows there. A loop that allocates nothing does not.

use ifc_lite_geometry::csg::CsgCensus;
use ifc_lite_processing::{geometry_pool_builder, process, ProcessingRequest};
use ifc_lite_testkit::allocations::{allocated, CountingAllocator};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

/// What one pass over a file took.
#[derive(Clone, Copy, Debug)]
pub struct Work {
    pub allocations: u64,
    pub bytes: u64,
    /// Calls of the kernel.
    pub cuts: u64,
    /// Triangles of both operands, added up over all cuts.
    pub cut_triangles: u64,
    /// Points of faceted B-reps that were read from the file's text.
    pub points: u64,
}

impl Work {
    /// Everything that may not grow faster than the model.
    pub fn counts(&self) -> [(&'static str, u64); 5] {
        [
            ("allocations", self.allocations),
            ("allocated bytes", self.bytes),
            ("cuts", self.cuts),
            ("triangles handed to the kernel", self.cut_triangles),
            ("points read", self.points),
        ]
    }
}

/// The work for `text` on one thread, where every job runs on the thread that
/// counts.
pub fn work(text: &str) -> Work {
    let pool = geometry_pool_builder()
        .num_threads(1)
        .build()
        .expect("a thread pool");
    pool.install(|| {
        let census = CsgCensus::new();
        let before = allocated();
        let result = census
            .with_scope(|| process(text.as_bytes(), &ProcessingRequest::full_pass(), &mut ()));
        let asked = allocated().since(before);
        assert!(!result.meshes.is_empty(), "nothing was drawn");
        let cuts = census.take();
        Work {
            allocations: asked.calls,
            bytes: asked.bytes,
            cuts: cuts.len() as u64,
            cut_triangles: cuts
                .iter()
                .map(|cut| u64::from(cut.a_tris) + u64::from(cut.b_tris))
                .sum(),
            points: result.stats.point_cache_misses,
        }
    })
}
