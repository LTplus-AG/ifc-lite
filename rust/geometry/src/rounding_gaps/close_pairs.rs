// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which corners of an element lie close together (#14824).

use super::edges::{mixed, Chains};
use super::{placed, reach_at, same, ElementPart, GRID_APART_M, NONE};
use crate::math::tol::{CELL_BORDER, CELL_REACHES, SQUARED_REACH_MARGIN};

// No corner within the widest reach of a border may miss the next cell.
const _: () = assert!(CELL_BORDER * CELL_REACHES > 1.0);

/// Comparisons of two corners in one element; past this it stays as it is.
const MAX_COMPARED: usize = 4_000_000;

/// Corners, each place once, and which of them are ends of open edges. What is left at each
/// stored corner (see [`super::edges::balance`]) becomes its number, or [`NONE`] if all is closed.
pub(super) fn open_ends(parts: &[ElementPart], base: &[f64; 3], balance: &mut [[u64; 2]]) -> (Vec<[f64; 3]>, Vec<u32>) {
    // What is left where many corners are added up: 0 means that all of them are closed.
    let mut sums = vec![0_u64; (balance.len() / 2).next_power_of_two()];
    let mask = sums.len() - 1;
    for &[hash, left] in balance.iter() {
        let sum = &mut sums[hash as usize & mask];
        // The two copies of one corner leave exactly opposite values: each counts by its own hash.
        *sum = sum.wrapping_add(left.wrapping_mul(hash.rotate_left(32)));
    }
    let (mut at, mut left) = (Vec::<[f64; 3]>::new(), Vec::<u64>::new());
    let mut known = Chains::new(balance.len());
    let mut stored = balance.iter_mut();
    for part in parts {
        let by = part.by(base);
        // The corners first: the other way round one of `stored` is lost after each part.
        for (p, [hash, more]) in part.positions.chunks_exact(3).zip(&mut stored) {
            if sums[*hash as usize & mask] == 0 {
                *more = u64::from(NONE);
                continue;
            }
            let p = placed(p, &by);
            let found = known.at(*hash).find(|&id| same(&at[id as usize], &p));
            let id = found.unwrap_or(at.len() as u32);
            if found.is_none() {
                known.push(*hash);
                at.push(p);
                left.push(0);
            }
            left[id as usize] = left[id as usize].wrapping_add(*more);
            *more = u64::from(id);
        }
    }
    let open = |&id: &u32| left[id as usize] != 0 && at[id as usize].iter().all(|x| x.is_finite());
    let ends = (0..at.len() as u32).filter(open).collect();
    (at, ends)
}

/// The pairs among `ends` that the widest reach can join, and some a little farther apart.
/// `None` if there are none.
pub(super) fn close_pairs(at: &[[f64; 3]], ends: &[u32]) -> Option<Vec<(u32, u32)>> {
    let widest = ends.iter().fold(GRID_APART_M, |m, &id| m.max(reach_at(&at[id as usize], GRID_APART_M)));
    let per_m = 1.0 / (CELL_REACHES * widest);
    let (mut pairs, mut compared) = (Vec::new(), 0);
    let mut cells = Chains::new(ends.len());
    for &id in ends {
        let p = &at[id as usize];
        let scaled = p.map(|x| x * per_m);
        let own = scaled.map(|x| x.floor() as i64);
        // The axes along which the reach crosses the border of the cell, and which way.
        let (mut axes, mut next) = (0_usize, own);
        for k in 0..3 {
            let into = scaled[k] - own[k] as f64;
            if !(CELL_BORDER..=1.0 - CELL_BORDER).contains(&into) {
                axes |= 1 << k;
                next[k] = own[k].wrapping_add(if into < 0.5 { -1 } else { 1 });
            }
        }
        let home = mixed(own.map(|c| c as u64));
        // Every choice among those axes, down to none of them: the cell itself.
        let mut across = axes;
        loop {
            let hash = if across == 0 { home } else { mixed([0, 1, 2].map(|k| if across >> k & 1 == 1 { next[k] } else { own[k] } as u64)) };
            for other in cells.at(hash) {
                compared += 1;
                let other = ends[other as usize];
                let q = &at[other as usize];
                if (0..3).map(|k| (p[k] - q[k]) * (p[k] - q[k])).sum::<f64>() <= widest * widest * SQUARED_REACH_MARGIN {
                    pairs.push((id, other));
                }
            }
            if across == 0 {
                break;
            }
            across = (across - 1) & axes;
        }
        if compared > MAX_COMPARED {
            return None;
        }
        cells.push(home);
    }
    (!pairs.is_empty()).then_some(pairs)
}
