// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Every triangle apart from the search box of a centroid is one that the scan rejects by its
//! bounds, before it charges anything. From the smallest numbers to the largest.
use super::*;
use crate::kernel::broadphase::overlap;
use crate::kernel::interval::{IvLam, RnInterval};

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 20) % n
    }
    /// Evenly in -1 to 1.
    fn part(&mut self) -> f64 {
        self.roll(1 << 40) as f64 / (1u64 << 39) as f64 - 1.0
    }
    /// A power of two with an exponent of at most `n`, either way.
    fn scale(&mut self, n: i32) -> f64 {
        2.0f64.powi(self.roll(2 * n as u64 + 1) as i32 - n)
    }
}

/// Around `v`, as wide as one of several parts of it, or not at all.
fn around(d: &mut Dice, v: f64) -> RnInterval {
    let half = v.abs() * [0.0, 1.0 / 1_125_899_906_842_624.0, 1.0 / 1_048_576.0, 0.25][d.roll(4) as usize];
    RnInterval { lo: v - half, hi: v + half }
}

#[test]
fn a_triangle_apart_from_the_search_box_is_rejected_by_its_bounds() {
    let mut d = Dice(0x9E37_79B9_7F4A_7C15);
    let (mut boxes, mut declined, mut left_out, mut near) = (0, 0, 0, 0);
    for round in 0..60_000 {
        // Coordinates as in a file, or of any size that is admitted and far below.
        let size = if round % 2 == 0 { d.scale(20) } else { d.scale(128) * d.scale(400).min(1.0) };
        let spread = size * d.scale(30).min(1.0);
        let at: [f64; 3] = std::array::from_fn(|_| size * d.part());
        let tris: Vec<Tri> = (0..6).map(|_| {
            let corner: [f64; 3] = std::array::from_fn(|k| at[k] + spread * d.part());
            std::array::from_fn(|_| std::array::from_fn(|k| corner[k] + spread * 0.25 * d.part()))
        }).collect();
        // A centroid near one of them, as `lambda / d` with any `d`.
        let target = tris[d.roll(6) as usize][0];
        let shift = spread * d.scale(45).min(1.0);
        let weight = (if round % 3 == 0 { d.scale(800) } else { d.scale(60) }) * if d.roll(2) == 0 { 1.5 } else { -1.5 };
        let c: IvLam = (
            target.map(|v| {
                let lambda = (v + shift * d.part()) * weight;
                around(&mut d, lambda)
            }),
            around(&mut d, weight),
        );
        let tree = Bvh::build(&tris);
        let Some(near_box) = search_box(&c, &tree) else { declined += 1; continue };
        boxes += 1;
        let mut hits = Vec::new();
        tree.query(&near_box, &mut hits);
        for (i, t) in tris.iter().enumerate() {
            let found = hits.contains(&(i as u32));
            assert_eq!(found, overlap(&crate::kernel::broadphase::tri_aabb(t), &near_box), "round {round}");
            if found { near += 1; continue; }
            left_out += 1;
            assert!(centroid_outside_bounds(&c, t), "round {round} {c:?} {t:?} {near_box:?}");
        }
    }
    assert!(boxes > 10_000 && declined > 20 && left_out > 1_000 && near > 1_000, "{boxes} {declined} {left_out} {near}");
}
