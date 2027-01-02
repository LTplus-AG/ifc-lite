// SPDX-License-Identifier: MPL-2.0
use super::super::analytic_plan::strip::{join, push_tri};
use super::super::angular::wrap;
use super::flat::{self, PointIndex};
use super::{aspect, boundary, key, pack, path, Buffers, Edge, Patch, MAX_POINTS, P};
use crate::float_order::cmp_f64_nan_last;
use nalgebra::Vector2;
use std::f64::consts::PI;

// Eight angular intervals leave room under the six-chord limit
// for unequal rim stations. Each end has a one-cell inset.
const INTERVALS: usize = 8;

impl Patch {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn unplaced(&self, p: &P) -> P {
        self.local.transform_point(p)
    }
    // Distance along the unrolled cylinder, and axial height.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn uv(&self, p: &P) -> (f64, f64) {
        let v = self.unplaced(p);
        let angle = wrap(v.y.atan2(v.x) - self.start + PI) - PI;
        (angle * self.radius, v.z)
    }
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn at(&self, u: f64, h: f64) -> P {
        let a = self.start + u / self.radius;
        self.world
            .transform_point(&P::new(self.radius * a.cos(), self.radius * a.sin(), h))
    }
    // Only the interior grid uses interpolated heights. The actual boundary
    // is the mate's ordered polyline, including its grid-line subdivisions.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn rim_height(coords: &[[f64; 2]], chain: &[usize], u: f64) -> Option<f64> {
        let i = chain.partition_point(|&j| coords[j][0] < u);
        let [x, a] = coords[*chain.get(i.checked_sub(1)?)?];
        let [y, b] = coords[*chain.get(i)?];
        (y > x).then(|| a + (b - a) * ((u - x) / (y - x)))
    }
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn generator(&self, edge: &Edge) -> bool {
        let (u, h) = self.uv(&edge.from);
        let (v, k) = self.uv(&edge.to);
        (h - k).abs() > self.radius * self.span
            && (u - v).abs() <= self.radius * crate::math::tol::ANGLE_EPS
    }
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn arc(&self, edge: &Edge, mate: &Buffers) -> Option<Vec<P>> {
        let mut arc = path(mate, &edge.to, &edge.from)?;
        if arc.len() != 3 {
            return None;
        }
        arc.reverse();
        // Retain the plane's exact original midpoint. Insert one point
        // on each circular half, shared verbatim by both incident faces.
        let first = self.halfway(&arc[0], &arc[1])?;
        let second = self.halfway(&arc[1], &arc[2])?;
        Some(vec![edge.from, first, arc[1], second, arc[2]])
    }
    // The point between two samples at the same height, on the cylinder.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn halfway(&self, from: &P, to: &P) -> Option<P> {
        let (a, h) = self.uv(from);
        let (b, k) = self.uv(to);
        if (k - h).abs() > self.radius * crate::math::tol::ANALYTIC_RIM_REL {
            return None;
        }
        Some(self.at((a + b) * 0.5, (h + k) * 0.5))
    }

    /// The sides each ring point lies on, one bit per side: the low and high
    /// rim, then the generators at the start and the end of the span.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn side_masks(
        &self,
        ring: &[P],
        paths: &[Vec<P>],
        width: f64,
        mid_height: f64,
    ) -> Option<Vec<u8>> {
        let ids = PointIndex::unique(ring)?;
        // Corners may belong to two sides, but only once to each side.
        let mut sides = vec![0u8; ring.len()];
        for (edge, line) in self.edges.iter().zip(paths) {
            let (u, h) = self.uv(&edge.from);
            let side = if self.generator(edge) {
                if u < width * 0.5 {
                    2
                } else {
                    3
                }
            } else if h < mid_height {
                0
            } else {
                1
            };
            for p in line {
                sides[ids.find(p)?] |= 1 << side;
            }
        }
        Some(sides)
    }

    /// The inset grid's lowest and highest trim at each inner column.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn column_limits(
        &self,
        coords: &[[f64; 2]],
        sides: &[u8],
        (lo, hi): (f64, f64),
        pitch: f64,
    ) -> Option<Vec<(f64, f64)>> {
        // A visible constant here unrolls the loop into seven copies.
        let intervals = std::hint::black_box(INTERVALS);
        let mut limits = Vec::new();
        let (bottom, top) = (side_chain(coords, sides, 0)?, side_chain(coords, sides, 1)?);
        for i in 1..intervals {
            if !self.point_rims {
                limits.push((lo, hi));
                continue;
            }
            let u = i as f64 * pitch;
            let low = Self::rim_height(coords, &bottom, u)?;
            let high = Self::rim_height(coords, &top, u)?;
            if high - low <= 2. * pitch {
                return None;
            }
            limits.push((low, high));
        }
        Some(limits)
    }

    /// Every ring point unrolled, with the lowest and the highest height.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn unroll(&self, ring: &[P], width: f64, error: f64) -> Option<(Vec<[f64; 2]>, f64, f64)> {
        let mut coords = Vec::new();
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for p in ring {
            let (u, h) = self.uv(p);
            if u < -error || u > width + error {
                return None;
            }
            coords.push([u, h]);
            lo = lo.min(h);
            hi = hi.max(h);
        }
        let max_height = if self.point_rims { 24. } else { 6. };
        (width..=width * max_height)
            .contains(&(hi - lo))
            .then_some((coords, lo, hi))
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn mesh(&self, paths: &[Vec<P>]) -> Option<Buffers> {
        let width = self.span * self.radius;
        let mut pts = outline(paths)?;
        let rim_len = pts.len();
        let bands = if self.point_rims { 8 } else { 4 };
        let inner = if self.point_rims {
            (INTERVALS - 1) * (bands + 1)
        } else {
            0
        };
        if rim_len + inner > MAX_POINTS || width <= 0. {
            return None;
        }
        // A different surface may have a similarly shaped trim. Only
        // accept actual samples within the original six-chord envelope.
        let error = self.radius * (1. - (self.span / 12.).cos());
        let (mut coords, lo, hi) = self.unroll(&pts, width, error)?;
        let sides = self.side_masks(&pts, paths, width, (lo + hi) * 0.5)?;
        let pitch = width / INTERVALS as f64;
        let limits = self.column_limits(&coords, &sides, (lo, hi), pitch)?;
        for j in 0..=bands {
            for (i, &(low, high)) in limits.iter().enumerate() {
                let h = low + pitch + (high - low - 2. * pitch) * j as f64 / bands as f64;
                let p = self.at((i + 1) as f64 * pitch, h);
                let (u, z) = self.uv(&p);
                coords.push([u, z]);
                pts.push(p);
            }
        }
        let mut indices = grid(&coords, &sides, limits.len(), bands)?;
        if self.reverse {
            swap_corners(&mut indices, 2);
        }
        let expected = flat::perimeter(&pts[..rim_len]);
        let buf = pack(&pts, indices);
        if boundary(&buf)? != expected {
            return None;
        }
        self.validate_packed(&buf, width, error)?;
        Some(buf)
    }

    // Check winding, triangle quality and radial limits after narrowing to f32.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn validate_packed(&self, buf: &Buffers, width: f64, error: f64) -> Option<()> {
        let stored = super::points(buf)?;
        for t in buf.1.chunks_exact(3) {
            let [a, b, c] = [t[0], t[1], t[2]].map(|v| stored[v as usize]);
            let [(x, y), (s, h), (u, v)] = [&a, &b, &c].map(|q| self.uv(q));
            let det = (s - x) * (v - y) - (u - x) * (h - y);
            if !det.is_finite()
                || det == 0.
                || (det < 0.) != self.reverse
                || aspect(&a, &b, &c) > 50.
                || x.max(s).max(u) - x.min(s).min(u) > width / 6.
                || !self.chord_fits(&a, &b, error)
                || !self.chord_fits(&b, &c, error)
                || !self.chord_fits(&c, &a, error)
            {
                return None;
            }
        }
        Some(())
    }

    // The admitted patch is in one radial half-plane, so the
    // minimum radius on any triangle is attained along an edge.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn chord_fits(&self, from: &P, to: &P, error: f64) -> bool {
        let (from, to) = (self.unplaced(from), self.unplaced(to));
        let a = Vector2::new(from.x, from.y);
        let d = Vector2::new(to.x, to.y) - a;
        let t = if d.norm_squared() > 0. {
            (-a.dot(&d) / d.norm_squared()).clamp(0., 1.)
        } else {
            0.
        };
        !((a + t * d).norm() < self.radius - error || a.norm() > self.radius + error)
    }
}

/// The ring points on one side in order along it, or `None` below two.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn side_chain(coords: &[[f64; 2]], sides: &[u8], side: usize) -> Option<Vec<usize>> {
    let mut chain = Vec::new();
    for (id, &mask) in sides.iter().enumerate() {
        if mask & (1 << side) != 0 {
            chain.push(id);
        }
    }
    if chain.len() < 2 {
        return None;
    }
    // Break station ties by ascending ring index, including on split sides.
    let axis = usize::from(side >= 2);
    flat::sort_ids(&mut chain, &|a, b| {
        cmp_f64_nan_last(coords[a][axis], coords[b][axis]).then(a.cmp(&b))
    });
    Some(chain)
}

/// `(place along axis, vertex)` of each point, as the shared join reads them.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn line(coords: &[[f64; 2]], ids: &[usize], axis: usize) -> Vec<(f64, u32)> {
    let mut line = Vec::new();
    for &id in ids {
        line.push((coords[id][axis], id as u32));
    }
    line
}

/// Join one side of the ring to the grid line facing it: `count` grid points,
/// `step` apart from `first`. The low sides are on the left of their grid line.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn seam(
    coords: &[[f64; 2]],
    sides: &[u8],
    side: usize,
    (first, step, count): (usize, usize, usize),
    indices: &mut Vec<u32>,
) -> Option<()> {
    let mut ids = Vec::new();
    for i in 0..count {
        ids.push(first + i * step);
    }
    let axis = usize::from(side >= 2);
    let rim = line(coords, &side_chain(coords, sides, side)?, axis);
    let facing = line(coords, &ids, axis);
    let (left, right) = if side.is_multiple_of(2) {
        (&rim, &facing)
    } else {
        (&facing, &rim)
    };
    join(left, right, indices);
    Some(())
}

/// The grid follows the ring, one row of columns after the other.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn grid(coords: &[[f64; 2]], sides: &[u8], cols: usize, bands: usize) -> Option<Vec<u32>> {
    let rim_len = sides.len();
    let mut indices = Vec::new();
    for i in 0..bands * cols {
        // The last column of a row has no cell on its right.
        if !(i + 1).is_multiple_of(cols) {
            let a = (rim_len + i) as u32;
            let b = a + cols as u32;
            push_tri(&mut indices, a, a + 1, b);
            push_tri(&mut indices, a + 1, b + 1, b);
        }
    }
    let inner = indices.len();
    let top = rim_len + bands * cols;
    seam(coords, sides, 0, (rim_len, 1, cols), &mut indices)?;
    seam(coords, sides, 1, (top, 1, cols), &mut indices)?;
    // Both rims lie across the columns, so their strips turn the other way.
    swap_corners(&mut indices[inner..], 1);
    seam(coords, sides, 2, (rim_len, cols, bands + 1), &mut indices)?;
    let last = rim_len + cols - 1;
    seam(coords, sides, 3, (last, cols, bands + 1), &mut indices)?;
    Some(indices)
}

/// The closed ring of the trim paths, or `None` if one does not start where the
/// path before it ends.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn outline(paths: &[Vec<P>]) -> Option<Vec<P>> {
    let mut ring = Vec::new();
    for (i, path) in paths.iter().enumerate() {
        let last = path.len() - 1;
        if key(&path[last]) != key(&paths[(i + 1) % paths.len()][0]) {
            return None;
        }
        ring.extend_from_slice(&path[..last]);
    }
    Some(ring)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn swap_corners(indices: &mut [u32], other: usize) {
    for t in indices.chunks_exact_mut(3) {
        t.swap(0, other);
    }
}
