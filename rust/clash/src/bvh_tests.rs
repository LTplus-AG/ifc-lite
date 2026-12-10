// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! BVH split-order tests (#7674, EDGE-CLASH-1).
//!
//! The split sort used `partial_cmp(..).unwrap_or(Equal)`, which is not a
//! total order once a NaN centre is in the slice. Since Rust 1.81 `sort_by`
//! may panic on such a comparator, and the wasm build is `panic = abort`.
//! NaN centres are expected here: `tri_bounds` NaNs a triangle with a NaN
//! vertex on purpose (#5220). The shared vectors also pin the tree shape
//! against the TypeScript BVH (`packages/spatial/src/bvh.ts`).

use super::Bvh;
use crate::aabb::Aabb;
use crate::tri_mesh::TriMesh;

/// Read by `packages/spatial/src/bvh.parity.test.ts` too.
const PARITY: &str = include_str!("../tests/fixtures/bvh_order_parity.txt");

struct Query {
    bounds: Aabb,
    expected: Vec<u32>,
}

struct Case {
    name: String,
    items: Vec<(u32, Aabb)>,
    queries: Vec<Query>,
}

fn nums(fields: &[&str]) -> Vec<f64> {
    fields.iter().map(|s| s.parse::<f64>().unwrap_or_else(|_| panic!("bad number {s:?}"))).collect()
}

fn aabb(v: &[f64]) -> Aabb {
    Aabb::new([v[0], v[1], v[2]], [v[3], v[4], v[5]])
}

fn parse_cases() -> Vec<Case> {
    let mut cases: Vec<Case> = Vec::new();
    for line in PARITY.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        match fields[0] {
            "case" => cases.push(Case { name: fields[1].to_string(), items: Vec::new(), queries: Vec::new() }),
            "item" => {
                let id: u32 = fields[1].parse().expect("item id");
                cases.last_mut().expect("item before case").items.push((id, aabb(&nums(&fields[2..8]))));
            }
            "query" => {
                assert_eq!(fields[7], "=>", "query line: {line}");
                let expected = fields[8..].iter().map(|s| s.parse::<u32>().expect("hit id")).collect();
                let bounds = aabb(&nums(&fields[1..7]));
                cases.last_mut().expect("query before case").queries.push(Query { bounds, expected });
            }
            other => panic!("unknown record {other:?} in bvh_order_parity.txt"),
        }
    }
    cases
}

#[test]
fn bvh_query_order_matches_ts_parity_vectors_7674() {
    let cases = parse_cases();
    // Anti-vacuity: the file must still hold the shapes this test exists for.
    assert!(cases.len() >= 5, "parity file lost cases: {}", cases.len());
    assert!(
        cases.iter().any(|c| c.items.len() > 20 && c.items.iter().any(|(_, b)| b.min[0].is_nan())),
        "need a NaN case past the 20-element insertion-sort cutoff"
    );
    for case in &cases {
        let bvh = Bvh::build(&case.items);
        for (qi, q) in case.queries.iter().enumerate() {
            assert_eq!(bvh.query_aabb(&q.bounds), q.expected, "case {} query {qi}", case.name);
        }
    }
}

/// A triangle mesh where every third triangle has an all-NaN vertex, laid out
/// along X with repeated centres. 64 triangles is well past the insertion-sort
/// cutoff, so this exercises the sort path that can detect a non-total order.
fn nan_vertex_strip(count: usize) -> TriMesh {
    let mut positions = Vec::with_capacity(count * 9);
    let mut indices = Vec::with_capacity(count * 3);
    for t in 0..count {
        let x = ((t * 37) % 11) as f64;
        let first = if t.is_multiple_of(3) { [f64::NAN; 3] } else { [x, 0.0, 0.0] };
        positions.extend_from_slice(&first);
        positions.extend_from_slice(&[x + 0.5, 0.0, 0.0, x, 0.5, 0.0]);
        let o = (t * 3) as u32;
        indices.extend_from_slice(&[o, o + 1, o + 2]);
    }
    TriMesh::new(positions, indices)
}

#[test]
fn nan_vertex_mesh_past_insertion_sort_cutoff_builds_7674() {
    let mesh = nan_vertex_strip(64);
    let mut hits = mesh.query_tris(&Aabb::new([-100.0; 3], [100.0; 3]));
    hits.sort_unstable();
    // NaN leaves never intersect a query; every finite triangle is still found.
    let expected: Vec<u32> = (0..64u32).filter(|t| !t.is_multiple_of(3)).collect();
    assert_eq!(hits, expected);
}

/// Faithful copy of the ORIGINAL (boxed nodes, full sort) implementation of
/// `bvh.rs` 32.0.0. It is the oracle the flat BVH must match query for query.
mod legacy {
    use super::super::{compute_bounds, compare_centers, ray_intersects_aabb};
    use crate::aabb::Aabb;
    use crate::vec3::Vec3;

    struct Node {
        bounds: Aabb,
        left: Option<Box<Node>>,
        right: Option<Box<Node>>,
        ids: Vec<u32>,
    }

    pub struct LegacyBvh {
        root: Option<Box<Node>>,
        bounds: Vec<Aabb>,
        ids: Vec<u32>,
    }

    impl LegacyBvh {
        pub fn build(items: &[(u32, Aabb)]) -> Self {
            let bounds: Vec<Aabb> = items.iter().map(|&(_, b)| b).collect();
            let ids: Vec<u32> = items.iter().map(|&(id, _)| id).collect();
            let root = if items.is_empty() {
                None
            } else {
                let mut indices: Vec<usize> = (0..items.len()).collect();
                Some(build_node(&mut indices, &bounds))
            };
            Self { root, bounds, ids }
        }

        pub fn query_aabb(&self, query: &Aabb) -> Vec<u32> {
            let mut results = Vec::new();
            if let Some(root) = &self.root {
                self.query_node(root, query, &mut results);
            }
            results
        }

        pub fn raycast(&self, origin: Vec3, direction: Vec3) -> Vec<u32> {
            let mut results = Vec::new();
            let Some(root) = &self.root else {
                return results;
            };
            let len = (direction[0] * direction[0]
                + direction[1] * direction[1]
                + direction[2] * direction[2])
                .sqrt();
            let dir = [direction[0] / len, direction[1] / len, direction[2] / len];
            self.raycast_node(root, origin, dir, &mut results);
            results
        }

        fn raycast_node(&self, node: &Node, origin: Vec3, direction: Vec3, results: &mut Vec<u32>) {
            if !ray_intersects_aabb(origin, direction, &node.bounds) {
                return;
            }
            if !node.ids.is_empty() {
                for &idx in &node.ids {
                    if ray_intersects_aabb(origin, direction, &self.bounds[idx as usize]) {
                        results.push(self.ids[idx as usize]);
                    }
                }
            } else {
                if let Some(left) = &node.left {
                    self.raycast_node(left, origin, direction, results);
                }
                if let Some(right) = &node.right {
                    self.raycast_node(right, origin, direction, results);
                }
            }
        }

        fn query_node(&self, node: &Node, query: &Aabb, results: &mut Vec<u32>) {
            if !node.bounds.intersects(query) {
                return;
            }
            if !node.ids.is_empty() {
                for &idx in &node.ids {
                    if self.bounds[idx as usize].intersects(query) {
                        results.push(self.ids[idx as usize]);
                    }
                }
            } else {
                if let Some(left) = &node.left {
                    self.query_node(left, query, results);
                }
                if let Some(right) = &node.right {
                    self.query_node(right, query, results);
                }
            }
        }
    }

    fn build_node(indices: &mut [usize], bounds: &[Aabb]) -> Box<Node> {
        if indices.len() == 1 {
            let idx = indices[0];
            return Box::new(Node {
                bounds: bounds[idx],
                left: None,
                right: None,
                ids: vec![idx as u32],
            });
        }
        let node_bounds = compute_bounds(indices, bounds);
        let extent = [
            node_bounds.max[0] - node_bounds.min[0],
            node_bounds.max[1] - node_bounds.min[1],
            node_bounds.max[2] - node_bounds.min[2],
        ];
        let axis = if extent[0] > extent[1] && extent[0] > extent[2] {
            0
        } else if extent[1] > extent[2] {
            1
        } else {
            2
        };
        indices.sort_by(|&a, &b| compare_centers(bounds, a, b, axis));
        let mid = indices.len() / 2;
        let (left_indices, right_indices) = indices.split_at_mut(mid);
        Box::new(Node {
            bounds: node_bounds,
            left: Some(build_node(left_indices, bounds)),
            right: Some(build_node(right_indices, bounds)),
            ids: Vec::new(),
        })
    }
}

use legacy::LegacyBvh;

const RAY_DIR: [f64; 3] = [0.267_261_241_912_424_4, 0.534_522_483_824_848_8, 0.801_783_725_737_273_2];

/// Local xorshift64*, fixed seeds, no dependency.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.unit()
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

fn random_box(rng: &mut Rng) -> Aabb {
    let mut min = [0.0; 3];
    let mut max = [0.0; 3];
    for a in 0..3 {
        min[a] = rng.range(-50.0, 50.0);
        // Coarse grid on some boxes so centres collide often.
        if rng.below(4) == 0 {
            min[a] = min[a].round();
        }
        max[a] = min[a] + rng.range(0.0, 8.0);
    }
    if rng.below(100) == 0 {
        let a = rng.below(3);
        if rng.below(2) == 0 {
            min[a] = f64::NAN;
        } else {
            max[a] = f64::NAN;
        }
    }
    Aabb::new(min, max)
}

fn random_items(rng: &mut Rng) -> Vec<(u32, Aabb)> {
    // Mix of small and large sets, up to 5 000 items.
    let n = match rng.below(4) {
        0 => 1 + rng.below(8),
        1 => 1 + rng.below(60),
        2 => 1 + rng.below(600),
        _ => 1 + rng.below(5000),
    };
    let mut items: Vec<(u32, Aabb)> = Vec::with_capacity(n);
    for i in 0..n {
        let b = if i > 0 && rng.below(10) == 0 { items[rng.below(i)].1 } else { random_box(rng) };
        // Ids deliberately differ from the item index.
        items.push((i as u32 * 3 + 7, b));
    }
    items
}

fn random_query(rng: &mut Rng) -> Aabb {
    let min = [rng.range(-60.0, 60.0), rng.range(-60.0, 60.0), rng.range(-60.0, 60.0)];
    let max = [min[0] + rng.range(0.0, 30.0), min[1] + rng.range(0.0, 30.0), min[2] + rng.range(0.0, 30.0)];
    Aabb::new(min, max)
}

#[test]
fn flat_bvh_same_query_order_as_legacy() {
    let mut total_hits = 0usize;
    for seed in 1..=300u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let items = random_items(&mut rng);
        let flat = Bvh::build(&items);
        let old = LegacyBvh::build(&items);
        for q in 0..50 {
            let query = random_query(&mut rng);
            let expected = old.query_aabb(&query);
            total_hits += expected.len();
            assert_eq!(flat.query_aabb(&query), expected, "seed {seed} query {q} ({} items)", items.len());
        }
    }
    assert!(total_hits > 10_000, "queries too sparse to be meaningful: {total_hits}");
}

#[test]
fn flat_bvh_same_raycast_order_as_legacy() {
    let mut total_hits = 0usize;
    for seed in 1..=300u64 {
        let mut rng = Rng(seed.wrapping_mul(0xD1B5_4A32_D192_ED03) | 1);
        let items = random_items(&mut rng);
        let flat = Bvh::build(&items);
        let old = LegacyBvh::build(&items);
        for q in 0..50 {
            let origin = [rng.range(-70.0, 70.0), rng.range(-70.0, 70.0), rng.range(-70.0, 70.0)];
            let expected = old.raycast(origin, RAY_DIR);
            total_hits += expected.len();
            assert_eq!(flat.raycast(origin, RAY_DIR), expected, "seed {seed} ray {q} ({} items)", items.len());
        }
    }
    assert!(total_hits > 1_000, "rays too sparse to be meaningful: {total_hits}");
}

#[test]
fn flat_bvh_empty_and_single() {
    let empty = Bvh::build(&[]);
    assert!(empty.query_aabb(&Aabb::new([-1.0; 3], [1.0; 3])).is_empty());
    assert!(empty.raycast([0.0; 3], RAY_DIR).is_empty());

    let one = Bvh::build(&[(42, Aabb::new([0.0; 3], [1.0; 3]))]);
    assert_eq!(one.query_aabb(&Aabb::new([0.5; 3], [2.0; 3])), vec![42]);
    assert!(one.query_aabb(&Aabb::new([5.0; 3], [6.0; 3])).is_empty());
    assert_eq!(one.raycast([-1.0, -1.0, -1.0], [1.0, 1.0, 1.0]), vec![42]);
    assert!(one.raycast([5.0, 5.0, 5.0], [1.0, 1.0, 1.0]).is_empty());
}

#[test]
fn js_min_max_signed_zero_matches_js() {
    use super::{js_max, js_min};
    assert!(js_min(-0.0, 0.0).is_sign_negative());
    assert!(js_min(0.0, -0.0).is_sign_negative());
    assert!(js_max(-0.0, 0.0).is_sign_positive());
    assert!(js_max(0.0, -0.0).is_sign_positive());
    assert!(js_min(f64::NAN, 1.0).is_nan());
    assert!(js_max(1.0, f64::NAN).is_nan());
}
