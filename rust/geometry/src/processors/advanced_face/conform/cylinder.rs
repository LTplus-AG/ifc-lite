// SPDX-License-Identifier: MPL-2.0
use super::flat::{self, PointIndex};
use super::{aspect, boundary, key, pack, path, Buffers, Edge, Patch, MAX_POINTS, P};
use std::f64::consts::{PI, TAU};

impl Patch {
    // Distance along the unrolled cylinder, and axial height.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn uv(&self, p: P) -> (f64, f64) {
        let v = self.local.transform_point(&p);
        let angle = (v.y.atan2(v.x) - self.start + PI).rem_euclid(TAU) - PI;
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
    fn rim_height(coords: &[[f64; 2]], chain: &[usize], u: f64) -> Option<f64> {
        let i = chain.partition_point(|&j| coords[j][0] < u);
        let [x, a] = coords[*chain.get(i.checked_sub(1)?)?];
        let [y, b] = coords[*chain.get(i)?];
        (y > x).then(|| a + (b - a) * ((u - x) / (y - x)))
    }
    #[cfg_attr(target_arch = "wasm32", inline(never))]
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

    fn side_chains(
        &self,
        ring: &[P],
        paths: &[Vec<P>],
        coords: &[[f64; 2]],
        width: f64,
        mid_height: f64,
    ) -> Option<[Vec<usize>; 4]> {
        let ids = PointIndex::unique(ring)?;
        // Corners may belong to two sides, but only once to each side.
        let mut sides = vec![0u8; ring.len()];
        for (edge, line) in self.edges.iter().zip(paths) {
            let (u, h) = self.uv(edge.from);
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
            for &p in line {
                sides[ids.find(p)?] |= 1 << side;
            }
        }
        let mut chains: [Vec<usize>; 4] = Default::default();
        for (i, chain) in chains.iter_mut().enumerate() {
            for (id, &mask) in sides.iter().enumerate() {
                if mask & (1 << i) != 0 {
                    chain.push(id);
                }
            }
            if chain.len() < 2 {
                return None;
            }
            // Break station ties by ascending ring index, including on split sides.
            let axis = usize::from(i >= 2);
            flat::sort_ids(chain, &|a, b| {
                coords[a][axis].total_cmp(&coords[b][axis]).then(a.cmp(&b))
            });
        }
        Some(chains)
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
        let bands = if self.point_rims { 8 } else { 4 };
        let mut coords = Vec::with_capacity(ring.len() + 7 * (bands + 1));
        let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
        for &p in &ring {
            let (u, h) = self.uv(p);
            if u < -error || u > width + error {
                return None;
            }
            coords.push([u, h]);
            lo = lo.min(h);
            hi = hi.max(h);
        }
        let max_height = if self.point_rims { 24. } else { 6. };
        if !(width..=width * max_height).contains(&(hi - lo)) {
            return None;
        }
        let chains = self.side_chains(&ring, paths, &coords, width, (lo + hi) * 0.5)?;
        let rim_len = ring.len();
        let mut pts = ring;
        // Eight angular intervals leave room under the six-chord limit
        // for unequal rim stations. Each end has a one-cell inset.
        let pitch = width / 8.;
        let mut rows = [[0usize; 7]; 9];
        let grid = &mut rows[..=bands];
        let mut limits = [(lo, hi); 7];
        if self.point_rims {
            if rim_len + grid.len() * 7 > MAX_POINTS {
                return None;
            }
            for (i, bounds) in limits.iter_mut().enumerate() {
                let u = (i + 1) as f64 * pitch;
                let low = Self::rim_height(&coords, &chains[0], u)?;
                let high = Self::rim_height(&coords, &chains[1], u)?;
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
                let p = self.at((i + 1) as f64 * pitch, h);
                let (u, z) = self.uv(p);
                coords.push([u, z]);
                pts.push(p);
            }
        }
        let mut tris = Triangles {
            indices: Vec::new(),
            reverse: self.reverse,
        };
        for rows in grid.windows(2) {
            for i in 0..6 {
                tris.emit(rows[0][i], rows[0][i + 1], rows[1][i]);
                tris.emit(rows[0][i + 1], rows[1][i + 1], rows[1][i]);
            }
        }
        tris.join(&chains[0], &grid[0], &coords, true);
        tris.join(&grid[bands], &chains[1], &coords, true);
        tris.join(&chains[2], &rows.map(|r| r[0])[..=bands], &coords, false);
        tris.join(&rows.map(|r| r[6])[..=bands], &chains[3], &coords, false);
        let expected = flat::perimeter(&pts[..rim_len]);
        let buf = pack(&pts, tris.indices);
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

struct Triangles {
    indices: Vec<u32>,
    reverse: bool,
}

impl Triangles {
    fn emit(&mut self, a: usize, b: usize, c: usize) {
        let (a, c) = if self.reverse { (c, a) } else { (a, c) };
        self.indices.extend([a as u32, b as u32, c as u32]);
    }

    // Advance the nearer diagonal between two increasing boundary chains.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn join(&mut self, left: &[usize], right: &[usize], coords: &[[f64; 2]], around: bool) {
        let axis = usize::from(!around);
        let at = |id: usize| coords[id][axis];
        let (mut i, mut j) = (0, 0);
        while i + 1 < left.len() || j + 1 < right.len() {
            let (a, b) = (left[i], right[j]);
            let tip = if j + 1 == right.len()
                || (i + 1 < left.len()
                    && (at(left[i + 1]) - at(b)).abs() <= (at(a) - at(right[j + 1])).abs())
            {
                i += 1;
                left[i]
            } else {
                j += 1;
                right[j]
            };
            if around {
                self.emit(b, a, tip);
            } else {
                self.emit(a, b, tip);
            }
        }
    }
}
