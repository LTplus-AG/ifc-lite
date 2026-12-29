// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The shell split is made once per mesh, changes no answer, and is counted by
//! the mesh cache.

use std::rc::Rc;

use super::*;
use crate::bvh_cache::BvhLruCache;
use crate::tests::fixtures::box_mesh;
use crate::tri_mesh::TriMeshScratch;

/// One mesh of separate boxes, each given as `(centre, half extents)`.
fn boxes(parts: &[([f32; 3], [f32; 3])]) -> (TriMesh, Aabb) {
    let mut positions: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    for &(centre, half) in parts {
        let base = (positions.len() / 3) as u32;
        let (p, i, _) = box_mesh(centre, half);
        positions.extend(p);
        indices.extend(i.iter().map(|v| v + base));
    }
    let wide: Vec<f64> = positions.iter().copied().map(f64::from).collect();
    let bounds = Aabb::from_positions(&wide);
    let (pos_len, idx_len) = (positions.len(), indices.len());
    let mesh = TriMesh::from_flat_f32(
        Rc::new(positions), 0, pos_len, Rc::new(indices), 0, idx_len, &mut TriMeshScratch::default(),
    );
    (mesh, bounds)
}

fn host() -> (TriMesh, Aabb) {
    boxes(&[([2.0; 3], [2.0; 3])])
}

/// One box buried in [`host`], one box far outside it.
fn buried_and_far() -> (TriMesh, Aabb) {
    boxes(&[([1.5; 3], [0.5; 3]), ([6.5, 1.5, 1.5], [0.5; 3])])
}

fn find(inner: &(TriMesh, Aabb), outer: &(TriMesh, Aabb)) -> Option<Aabb> {
    find_buried_shell_bounds(&inner.0, &outer.0, &outer.1, &inner.1, &outer.1)
}

#[test]
fn repeated_checks_reuse_one_shell_split() {
    let (host, multi) = (host(), buried_and_far());
    let expected = Some(Aabb::new([1.0; 3], [2.0; 3]));

    assert_eq!(multi.0.shells.mem_bytes(), 0);
    assert_eq!(find(&multi, &host), expected);
    let first = multi.0.shells.0.get().expect("the first check splits the mesh");
    assert_eq!(first.len(), 2);

    // A host that misses the mesh in between must not change the kept split.
    let missed = boxes(&[([50.0; 3], [2.0; 3])]);
    assert_eq!(find(&multi, &missed), None);
    assert_eq!(find(&multi, &host), expected);
    let second = multi.0.shells.0.get().expect("the split is kept");
    assert!(std::ptr::eq(first, second));
}

#[test]
fn one_shell_mesh_is_split_once_and_only_near_the_host() {
    let host = host();

    // No vertex in the host box: no split at all.
    let far = boxes(&[([50.0; 3], [0.5; 3])]);
    assert_eq!(find(&far, &host), None);
    assert!(far.0.shells.0.get().is_none());

    // Partly in the host box: one shell, not contained, so never buried.
    let straddling = boxes(&[([4.0, 2.0, 2.0], [0.5; 3])]);
    assert_eq!(find(&straddling, &host), None);
    assert_eq!(straddling.0.shells.0.get().map(Vec::len), Some(1));
    assert_eq!(find(&straddling, &host), None);
}

#[test]
fn mesh_cache_counts_the_shell_split_against_its_budget() {
    // Room for exactly these three meshes, without any shell split.
    let ((multi, multi_box), (host, host_box)) = (buried_and_far(), host());
    let budget = multi.mem_bytes() + host.mem_bytes() + TriMesh::empty().mem_bytes();
    let mut cache = BvhLruCache::new(budget);
    cache.insert(0, multi, 1);
    cache.insert(1, host, 0);

    let (a, b) = cache.get_pair(0, 1);
    assert!(find_buried_shell_bounds(a, b, &host_box, &multi_box, &host_box).is_some());
    cache.count_shells(0, 1);
    cache.count_shells(0, 1); // Counted once, however often the pair is tested.
    assert_eq!(cache.len(), 2);

    cache.insert(2, TriMesh::empty(), 1);
    assert!(!cache.touch(0), "the split pushed the oldest mesh over the budget");
    assert!(cache.touch(1) && cache.touch(2));
}
