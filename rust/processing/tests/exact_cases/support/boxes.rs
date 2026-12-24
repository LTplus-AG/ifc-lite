// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What is left of a box when boxes are cut out of it, worked out cell by
//! cell: all faces together divide the space into cells, and each cell is
//! either full or empty. Nothing is rounded but the sums.

use super::case::{Closure, Expected};
use super::P3;

/// From the lowest corner to the highest.
pub type Block = (P3, P3);

pub struct Boxes {
    /// Every x, y and z at which a box begins or ends, within the host.
    pub planes: [Vec<f64>; 3],
    /// Whether each cell is full, x running fastest.
    full: Vec<bool>,
}

impl Boxes {
    /// `host` less all of `cuts`, which may overlap and reach out of it.
    pub fn new(host: P3, cuts: &[Block]) -> Self {
        let planes = [0, 1, 2].map(|k| {
            let ends = cuts.iter().flat_map(|(low, high)| [low[k], high[k]]);
            let mut planes: Vec<f64> = ends
                .filter(|&v| v > 0.0 && v < host[k])
                .chain([0.0, host[k]])
                .collect();
            planes.sort_by(f64::total_cmp);
            planes.dedup();
            planes
        });
        let [nx, ny, nz] = [0, 1, 2].map(|k| planes[k].len() - 1);
        let full = (0..nx * ny * nz)
            .map(|i| {
                let cell = [i % nx, i / nx % ny, i / nx / ny];
                let middle = [0, 1, 2].map(|k| (planes[k][cell[k]] + planes[k][cell[k] + 1]) / 2.0);
                !cuts
                    .iter()
                    .any(|(low, high)| (0..3).all(|k| low[k] < middle[k] && middle[k] < high[k]))
            })
            .collect();
        Self { planes, full }
    }

    fn cells(&self) -> [i64; 3] {
        [0, 1, 2].map(|k| self.planes[k].len() as i64 - 1)
    }

    /// Whether the cell is full; outside of the host all are empty.
    fn is_full(&self, cell: [i64; 3]) -> bool {
        let [nx, ny, nz] = self.cells();
        let [x, y, z] = cell;
        let inside = (0..nx).contains(&x) && (0..ny).contains(&y) && (0..nz).contains(&z);
        inside && self.full[(x + nx * (y + ny * z)) as usize]
    }

    /// The eight cells around the point where three planes meet; bit `k` of a
    /// cell's number says that it lies on the upper side of plane `k`.
    fn around(&self, point: [i64; 3]) -> [bool; 8] {
        [0, 1, 2, 3, 4, 5, 6, 7]
            .map(|c: i64| self.is_full([0, 1, 2].map(|k| point[k] - 1 + ((c >> k) & 1))))
    }

    /// Everything about the solid.
    ///
    /// Euler number: a point, edge, face or cell belongs to the solid if a
    /// full cell touches it. Counted with alternating signs they give that of
    /// the solid, and its surface has twice as much. Every point where the
    /// surface turns in more than one direction is a corner; a surface with
    /// `v` corners and the Euler number `e` has `2 v - 2 e` triangles.
    pub fn expected(&self) -> Expected {
        let n = self.cells();
        let width = |k: usize, i: i64| {
            let i = i as usize;
            self.planes[k][i + 1] - self.planes[k][i]
        };
        let (mut volume, mut area, mut euler) = (0.0, 0.0, 0i64);
        let mut corners = Vec::new();
        for z in 0..=n[2] {
            for y in 0..=n[1] {
                for x in 0..=n[0] {
                    let point = [x, y, z];
                    let around = self.around(point);
                    // This point, and what begins at it in the direction of
                    // the axes in `axes`: edges, faces and a cell.
                    for axes in 0..8usize {
                        let has = |k: usize| (axes >> k) & 1 == 1;
                        if (0..3).any(|k| has(k) && point[k] == n[k]) {
                            continue;
                        }
                        let touched = (0..8).any(|c| (c & axes) == axes && around[c]);
                        euler += i64::from(touched)
                            * if axes.count_ones().is_multiple_of(2) {
                                1
                            } else {
                                -1
                            };
                        let size: f64 = (0..3)
                            .filter(|&k| has(k))
                            .map(|k| width(k, point[k]))
                            .product();
                        match axes.count_ones() {
                            // The two cells on both sides of a face.
                            2 if around[7] != around[axes] => area += size,
                            3 if around[7] => volume += size,
                            _ => {}
                        }
                    }
                    let goes_on = |k: usize| (0..8).all(|c| around[c] == around[c ^ (1 << k)]);
                    if !(0..3).any(goes_on) {
                        corners.push([0, 1, 2].map(|k| self.planes[k][point[k] as usize]));
                    }
                    assert!(is_manifold(around), "an edge or a point with four faces");
                }
            }
        }
        let euler = 2 * euler;
        let host = [0, 1, 2].map(|k| self.planes[k][n[k] as usize]);
        Expected {
            volume,
            area,
            bounds: ([0.0; 3], host),
            min_triangles: (2 * corners.len() as i64 - 2 * euler) as usize,
            euler,
            closure: Closure::Manifold,
            detail: Default::default(),
        }
        .with_corners(corners)
    }
}

/// Whether the full cells around a point hang together by faces, and the
/// empty ones as well.
fn is_manifold(around: [bool; 8]) -> bool {
    [true, false].into_iter().all(|kind| {
        let mine: Vec<usize> = (0..8).filter(|&c| around[c] == kind).collect();
        let mut met: Vec<usize> = mine.first().copied().into_iter().collect();
        let mut next = 0;
        while next < met.len() {
            let c = met[next];
            next += 1;
            for other in [c ^ 1, c ^ 2, c ^ 4] {
                if around[other] == kind && !met.contains(&other) {
                    met.push(other);
                }
            }
        }
        met.len() == mine.len()
    })
}

/// Against numbers worked out by hand for other cases: a wall with a niche, a
/// wall with a door and its pocket, and two tunnels crossing in a cube.
#[test]
fn boxes_give_the_numbers_worked_out_by_hand() {
    let niche = (
        [6.0, 0.3, 3.0],
        vec![([2.0, -0.1, 0.9], [3.0, 0.2, 2.1])],
        (5.16, 42.28, 28, 2),
    );
    let door = (
        [4.0, 0.15, 3.0],
        vec![
            ([0.5, -0.1, -0.1], [1.5, 0.25, 2.1]),
            ([1.4, 0.05, -0.1], [2.5, 0.1, 2.1]),
        ],
        (1.38, 26.73, 44, 2),
    );
    let tunnels = (
        [2.0; 3],
        vec![
            ([0.75, -0.1, 0.75], [1.25, 2.1, 1.25]),
            ([-0.1, 0.75, 0.75], [2.1, 1.25, 1.25]),
        ],
        (7.125, 29.5, 72, -4),
    );
    for (host, cuts, (volume, area, triangles, euler)) in [niche, door, tunnels] {
        let found = Boxes::new(host, &cuts).expected();
        assert!((found.volume - volume).abs() < 1.0e-12, "{found:?}");
        assert!((found.area - area).abs() < 1.0e-12, "{found:?}");
        assert_eq!(found.min_triangles, triangles, "{found:?}");
        assert_eq!(found.euler, euler, "{found:?}");
    }
}
