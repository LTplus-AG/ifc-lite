// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Symbolic vertex interner — the arrangement's single source of vertex
//! identity.
//!
//! Two points that are EXACTLY coincident (`cmp_lex == Zero`) get the SAME `Vid`,
//! regardless of construction (LPI vs TPI vs Explicit) or insertion order — so
//! adjacent re-triangulated triangles conform along shared seams (design D3).
//! Identity is purely SYMBOLIC: no float coordinate is ever rounded to a bucket
//! (a float weld re-introduces cross-platform topology divergence — the
//! documented fatal risk). `Vid` is a STABLE append-only id (D4); dedup lookup
//! uses the internal `cmp_lex`-sorted index (`sorted`).

use super::predicates::cmp_lex;
use super::{fixed, interval, ImplicitPoint, Sign};
use rustc_hash::FxHashMap;
use std::cell::OnceCell;
use std::cmp::Ordering;

/// Stable, append-only vertex identifier.
pub type Vid = u32;

#[inline]
fn explicit_key(e: [f64; 3]) -> Option<[u64; 3]> {
    if !(e[0].is_finite() && e[1].is_finite() && e[2].is_finite()) {
        return None;
    }
    let norm = |x: f64| if x == 0.0 { 0.0_f64.to_bits() } else { x.to_bits() };
    Some([norm(e[0]), norm(e[1]), norm(e[2])])
}

#[derive(Default)]
pub struct Interner {
    points: Vec<ImplicitPoint>, // indexed by Vid
    sorted: Vec<Vid>,           // Vids in cmp_lex (lexicographic) order
    // O(1) exact-hit fast path for repeated Explicit vertices (every mesh
    // vertex is shared by ~6 triangles). Misses still run the full symbolic
    // binary search so Explicit↔LPI/TPI coincidence always welds to one Vid.
    explicit_map: FxHashMap<[u64; 3], Vid>,
    // Per-Vid LAZY cached I512 homogeneous lambda: computed on first interval
    // straddle rather than eagerly at intern time (most points resolve purely
    // in the f64-interval tier and never need 512-bit arithmetic).
    lambdas: Vec<OnceCell<Option<fixed::Lam>>>,
    // Per-Vid cached f64-INTERVAL homogeneous lambda (computed once at intern).
    lambdas_iv: Vec<interval::IvLam>,
    // Per-Vid LAZY `fixed::point_to_f64`, an I1024 lambda and three divisions.
    images: Vec<OnceCell<Option<[f64; 3]>>>,
}

impl Interner {
    pub fn new() -> Self {
        Self::default()
    }

    /// Intern a point: return the `Vid` of an exactly-coincident existing point,
    /// or assign and return a new stable `Vid`. O(log n) search + O(n) insert
    /// (n is small per the operand census).
    pub fn intern(&mut self, p: ImplicitPoint) -> Vid {
        let exp_key = match p {
            ImplicitPoint::Explicit(e) => explicit_key(e),
            _ => None,
        };
        if let Some(key) = exp_key {
            if !self.explicit_map.is_empty() {
                if let Some(&vid) = self.explicit_map.get(&key) {
                    return vid;
                }
            }
        }
        let new_lam_iv = interval::ilambda_cached(&p);
        let new_lam: OnceCell<Option<fixed::Lam>> = OnceCell::new();
        let search = self.sorted.binary_search_by(|&vid| {
            let vi = vid as usize;
            let s = interval::cmp_lex_from_lam_iv(&self.lambdas_iv[vi], &new_lam_iv)
                .or_else(|| {
                    let le = self.lambdas[vi].get_or_init(|| fixed::cached_lambda(&self.points[vi]));
                    let ln = new_lam.get_or_init(|| fixed::cached_lambda(&p));
                    match (le, ln) {
                        (Some(le), Some(ln)) => fixed::cmp_lex_from_lam(le, ln),
                        _ => None,
                    }
                })
                .unwrap_or_else(|| cmp_lex(&self.points[vi], &p));
            match s {
                Sign::Negative => Ordering::Less,
                Sign::Positive => Ordering::Greater,
                Sign::Zero => Ordering::Equal,
            }
        });
        match search {
            Ok(idx) => {
                let vid = self.sorted[idx];
                if let Some(key) = exp_key {
                    if self.points.len() >= 16 {
                        self.explicit_map.insert(key, vid);
                    }
                }
                vid
            }
            Err(idx) => {
                let vid = self.points.len() as Vid;
                self.points.push(p);
                self.lambdas.push(new_lam);
                self.lambdas_iv.push(new_lam_iv);
                self.images.push(OnceCell::new());
                self.sorted.insert(idx, vid);
                if let Some(key) = exp_key {
                    if self.points.len() >= 16 {
                        self.explicit_map.insert(key, vid);
                    }
                }
                vid
            }
        }
    }

    pub fn get(&self, v: Vid) -> &ImplicitPoint {
        &self.points[v as usize]
    }

    /// The cached I512 lambda for a Vid (`None` if off-grid/overflow), computed lazily.
    #[inline]
    pub fn lam(&self, v: Vid) -> &Option<fixed::Lam> {
        let vi = v as usize;
        self.lambdas[vi].get_or_init(|| fixed::cached_lambda(&self.points[vi]))
    }

    /// The cached f64-interval lambda for a Vid (always present).
    #[inline]
    pub fn lam_iv(&self, v: Vid) -> &interval::IvLam {
        &self.lambdas_iv[v as usize]
    }

    /// `fixed::point_to_f64` of a Vid, computed once. Not taken from [`Self::lam`]:
    /// its positive denominator can give a zero the other sign.
    pub(crate) fn f64_image(&self, v: Vid) -> Option<[f64; 3]> {
        let vi = v as usize;
        let image = *self.images[vi].get_or_init(|| {
            #[cfg(test)]
            IMAGED.with(|n| n.set(n.get() + 1));
            fixed::point_to_f64(&self.points[vi])
        });
        debug_assert_eq!(
            image.map(|p| p.map(f64::to_bits)),
            fixed::point_to_f64(&self.points[vi]).map(|p| p.map(f64::to_bits)),
        );
        image
    }

    // `is_empty` was deleted as dead code (D13 dead-code sweep: zero callers,
    // production or test) alongside `lex_order`; an interner is never
    // constructed and left empty in any live code path, so the clippy pairing
    // convention doesn't apply here.
    #[allow(clippy::len_without_is_empty)]
    pub fn len(&self) -> usize {
        self.points.len()
    }
}

#[cfg(test)]
thread_local! {
    /// Images this thread worked out.
    pub(super) static IMAGED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
mod tests {
    use super::super::{Lpi, Tpi};
    use super::*;

    fn lpi_at(x: f64, y: f64) -> ImplicitPoint {
        // vertical line at (x,y) ∩ z=0 plane -> (x,y,0)
        ImplicitPoint::Lpi(Lpi {
            p: [x, y, -1.],
            q: [x, y, 1.],
            r: [0., 0., 0.],
            s: [1., 0., 0.],
            t: [0., 1., 0.],
        })
    }
    fn tpi_at(x: f64, y: f64) -> ImplicitPoint {
        // planes x=x, y=y, z=0 -> (x,y,0)
        ImplicitPoint::Tpi(Tpi {
            planes: [
                [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]],
                [[x, 0., 0.], [x, 1., 0.], [x, 0., 1.]],
                [[0., y, 0.], [1., y, 0.], [0., y, 1.]],
            ],
        })
    }

    #[test]
    fn coincident_points_weld_to_one_vid() {
        let mut it = Interner::new();
        let a = it.intern(lpi_at(0.3, 0.4));
        let b = it.intern(tpi_at(0.3, 0.4)); // same point, different construction
        assert_eq!(a, b, "coincident LPI/TPI got different Vids");
        let c = it.intern(lpi_at(0.5, 0.4)); // distinct
        assert_ne!(a, c);
        assert_eq!(it.len(), 2);
    }
}
