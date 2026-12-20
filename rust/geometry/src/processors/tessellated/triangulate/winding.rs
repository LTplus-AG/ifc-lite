// SPDX-License-Identifier: MPL-2.0

//! Keep the authored winding when mapping planar triangles back to IFC
//! positions. Differences and sums of source coordinates are rounded in
//! f32 before the normal products are evaluated in f64.

pub(super) struct Positions<'a>(pub(super) &'a [f32]);

impl Positions<'_> {
    pub(super) fn get(&self, index: u32) -> Option<(f32, f32, f32)> {
        // IFC indices start at one. Protect the u32 multiplication and
        // the final slice bound on wasm32, even for malformed corners.
        let base = index.checked_sub(1)?.checked_mul(3)? as usize;
        let row = self.0.get(base..base.checked_add(3)?)?;
        Some((row[0], row[1], row[2]))
    }

    pub(super) fn outer_normal(&self, ring: &[u32]) -> Option<[f64; 3]> {
        let mut normal = [0.; 3];
        for i in 0..ring.len() {
            let a = self.get(ring[i])?;
            let b = self.get(ring[(i + 1) % ring.len()])?;
            normal[0] += (a.1 - b.1) as f64 * (a.2 + b.2) as f64;
            normal[1] += (a.2 - b.2) as f64 * (a.0 + b.0) as f64;
            normal[2] += (a.0 - b.0) as f64 * (a.1 + b.1) as f64;
        }
        Some(normal)
    }

    pub(super) fn emit(&self, [a, b, c]: [u32; 3], normal: [f64; 3], output: &mut Vec<u32>) {
        // The caller already rejected any ring with an invalid corner.
        debug_assert!(a != 0 && b != 0 && c != 0, "IFC corner indices start at 1");
        let mut tri = [a - 1, b - 1, c - 1];
        if normal[0].abs() + normal[1].abs() + normal[2].abs() > 1e-12 {
            let (Some(p), Some(q), Some(r)) = (self.get(a), self.get(b), self.get(c)) else {
                return;
            };
            let edge =
                |v: (f32, f32, f32)| [(v.0 - p.0) as f64, (v.1 - p.1) as f64, (v.2 - p.2) as f64];
            let [x, y, z] = edge(q);
            let [u, v, w] = edge(r);
            let dot = (y * w - z * v) * normal[0]
                + (z * u - x * w) * normal[1]
                + (x * v - y * u) * normal[2];
            if dot < 0.0 {
                tri.swap(1, 2);
            }
        }
        output.extend_from_slice(&tri);
    }
}
