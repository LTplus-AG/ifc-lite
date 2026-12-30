// SPDX-License-Identifier: MPL-2.0
use super::{aspect, boundary, key, pack, path, Buffers, Edge, Patch, MAX_POINTS, P};
use std::collections::BTreeSet;
use std::f64::consts::{PI, TAU};

impl Patch {
    // Distance along the unrolled cylinder, and axial height.
    fn uv(&self, p: P) -> (f64, f64) {
        let v = self.local.transform_point(&p);
        let angle = (v.y.atan2(v.x) - self.start + PI).rem_euclid(TAU) - PI;
        (angle * self.radius, v.z)
    }
    fn at(&self, u: f64, h: f64) -> P {
        let a = self.start + u / self.radius;
        self.world
            .transform_point(&P::new(self.radius * a.cos(), self.radius * a.sin(), h))
    }
    // Only the interior grid uses interpolated heights. The actual boundary
    // is the mate's ordered polyline, including its grid-line subdivisions.
    fn rim_height(&self, pts: &[P], chain: &[usize], u: f64) -> Option<f64> {
        let i = chain.partition_point(|&j| self.uv(pts[j]).0 < u);
        let (x, a) = self.uv(pts[*chain.get(i.checked_sub(1)?)?]);
        let (y, b) = self.uv(pts[*chain.get(i)?]);
        (y > x).then(|| a + (b - a) * ((u - x) / (y - x)))
    }
    pub(super) fn generator(&self, edge: &Edge) -> bool {
        let (u, h) = self.uv(edge.from);
        let (v, k) = self.uv(edge.to);
        (h - k).abs() > self.radius * self.span
            && (u - v).abs() <= self.radius * crate::math::tol::ANGLE_EPS
    }
    pub(super) fn arc(&self, edge: &Edge, mate: &Buffers) -> Option<Vec<P>> {
        let mut arc = path(mate, edge.to, edge.from)?;
        if arc.len() != 3 {
            return None;
        }
        arc.reverse();
        // Retain the plane's exact original midpoint. Insert one point
        // on each circular half, shared verbatim by both incident faces.
        let mut result = vec![edge.from];
        for pair in arc.windows(2) {
            let (a, h) = self.uv(pair[0]);
            let (b, k) = self.uv(pair[1]);
            if (k - h).abs() > self.radius * crate::math::tol::ANALYTIC_RIM_REL {
                return None;
            }
            result.push(self.at((a + b) * 0.5, (h + k) * 0.5));
            result.push(pair[1]);
        }
        Some(result)
    }

    pub(super) fn mesh(&self, paths: &[Vec<P>]) -> Option<Buffers> {
        let width = self.span * self.radius;
        let ring: Vec<_> = paths
            .iter()
            .flat_map(|p| p[..p.len() - 1].iter().copied())
            .collect();
        if ring.len() > MAX_POINTS || width <= 0. {
            return None;
        }
        // A different surface may have a similarly shaped trim. Only
        // accept actual samples within the original six-chord envelope.
        let error = self.radius * (1. - (self.span / 12.).cos());
        if paths
            .iter()
            .zip(paths.iter().cycle().skip(1))
            .any(|(a, b)| key(a[a.len() - 1]) != key(b[0]))
        {
            return None;
        }
        let mut pts = ring.clone();
        let mut ids = std::collections::BTreeMap::new();
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for (i, &p) in pts.iter().enumerate() {
            let (u, _) = self.uv(p);
            if u < -error || u > width + error || ids.insert(key(p), i).is_some() {
                return None;
            }
            let (_, h) = self.uv(p);
            lo = lo.min(h);
            hi = hi.max(h);
        }
        let max_height = if self.point_rims { 24. } else { 6. };
        if !(width..=width * max_height).contains(&(hi - lo)) {
            return None;
        }
        let mut sides: [BTreeSet<usize>; 4] = Default::default();
        for (edge, line) in self.edges.iter().zip(paths) {
            let (u, h) = self.uv(edge.from);
            let side = if self.generator(edge) {
                if u < width * 0.5 {
                    2
                } else {
                    3
                }
            } else if h < (lo + hi) * 0.5 {
                0
            } else {
                1
            };
            for &p in line {
                sides[side].insert(*ids.get(&key(p))?);
            }
        }
        let mut chains: Vec<Vec<usize>> = Vec::new();
        for (i, set) in sides.into_iter().enumerate() {
            let mut chain: Vec<_> = set.into_iter().collect();
            if chain.len() < 2 {
                return None;
            }
            let along = |j: &usize| {
                let (u, h) = self.uv(pts[*j]);
                if i < 2 {
                    u
                } else {
                    h
                }
            };
            chain.sort_by(|a, b| along(a).total_cmp(&along(b)));
            chains.push(chain);
        }
        // Eight angular intervals leave room under the six-chord limit
        // for unequal rim stations. Each end has a one-cell inset.
        let pitch = width / 8.;
        let bands = if self.point_rims { 8 } else { 4 };
        let mut rows = [[0usize; 7]; 9];
        let grid = &mut rows[..=bands];
        let mut limits = [(lo, hi); 7];
        if self.point_rims {
            if ring.len() + grid.len() * 7 > MAX_POINTS {
                return None;
            }
            for (i, bounds) in limits.iter_mut().enumerate() {
                let u = (i + 1) as f64 * pitch;
                let low = self.rim_height(&pts, &chains[0], u)?;
                let high = self.rim_height(&pts, &chains[1], u)?;
                if high - low <= 2. * pitch {
                    return None;
                }
                *bounds = (low, high);
            }
        }
        for (j, row) in grid.iter_mut().enumerate() {
            for (i, id) in row.iter_mut().enumerate() {
                let (low, high) = limits[i];
                let h = low + pitch + (high - low - 2. * pitch) * j as f64 / bands as f64;
                *id = pts.len();
                pts.push(self.at((i + 1) as f64 * pitch, h));
            }
        }
        let mut indices = Vec::new();
        let mut emit = |a: usize, b: usize, c: usize| {
            let ids = [a as u32, b as u32, c as u32];
            if self.reverse {
                indices.extend([ids[2], ids[1], ids[0]])
            } else {
                indices.extend(ids)
            }
        };
        for rows in grid.windows(2) {
            for i in 0..6 {
                emit(rows[0][i], rows[0][i + 1], rows[1][i]);
                emit(rows[0][i + 1], rows[1][i + 1], rows[1][i]);
            }
        }
        let u = |i: usize| self.uv(pts[i]).0;
        let h = |i: usize| self.uv(pts[i]).1;
        join(&chains[0], &grid[0], u, |a, b, c| emit(b, a, c));
        join(&grid[bands], &chains[1], u, |a, b, c| emit(b, a, c));
        join(&chains[2], &rows.map(|r| r[0])[..=bands], h, &mut emit);
        join(&rows.map(|r| r[6])[..=bands], &chains[3], h, &mut emit);
        let expected: BTreeSet<_> = ring
            .iter()
            .zip(ring.iter().cycle().skip(1))
            .map(|(&a, &b)| (key(a), key(b)))
            .collect();
        let buf = pack(&pts, indices);
        if boundary(&buf)? != expected {
            return None;
        }
        self.validate_packed(&buf, width, error)?;
        Some(buf)
    }

    // Check winding, triangle quality and radial limits after narrowing to f32.
    fn validate_packed(&self, buf: &Buffers, width: f64, error: f64) -> Option<()> {
        let stored = super::points(buf)?;
        for t in buf.1.chunks_exact(3) {
            let [a, b, c] = [t[0], t[1], t[2]].map(|v| stored[v as usize]);
            let [(x, y), (s, h), (u, v)] = [a, b, c].map(|q| self.uv(q));
            let det = (s - x) * (v - y) - (u - x) * (h - y);
            if !det.is_finite()
                || det == 0.
                || (det < 0.) != self.reverse
                || aspect(a, b, c) > 50.
                || x.max(s).max(u) - x.min(s).min(u) > width / 6.
            {
                return None;
            }
        }
        // The admitted patch is in one radial half-plane, so the
        // minimum radius on any triangle is attained along an edge.
        for t in buf.1.chunks_exact(3) {
            let radial = |id: u32| {
                let q = self.local.transform_point(&stored[id as usize]);
                nalgebra::Vector2::new(q.x, q.y)
            };
            for i in 0..3 {
                let a = radial(t[i]);
                let d = radial(t[(i + 1) % 3]) - a;
                let t = if d.norm_squared() > 0. {
                    (-a.dot(&d) / d.norm_squared()).clamp(0., 1.)
                } else {
                    0.
                };
                if (a + t * d).norm() < self.radius - error || a.norm() > self.radius + error {
                    return None;
                }
            }
        }
        Some(())
    }
}

// Advance the nearer diagonal between two increasing boundary chains.
fn join(
    left: &[usize],
    right: &[usize],
    at: impl Fn(usize) -> f64,
    mut emit: impl FnMut(usize, usize, usize),
) {
    let (mut i, mut j) = (0, 0);
    while i + 1 < left.len() || j + 1 < right.len() {
        let (a, b) = (left[i], right[j]);
        if j + 1 == right.len()
            || (i + 1 < left.len()
                && (at(left[i + 1]) - at(b)).abs() <= (at(a) - at(right[j + 1])).abs())
        {
            i += 1;
            emit(a, b, left[i]);
        } else {
            j += 1;
            emit(a, b, right[j]);
        }
    }
}
