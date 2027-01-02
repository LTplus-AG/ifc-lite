// SPDX-License-Identifier: MPL-2.0

//! Keep the authored winding when mapping planar triangles back to IFC
//! positions. Offsets are taken in f64 from the first corner before forming
//! edge cross products so large coordinate offsets cannot flip thin faces.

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
        let mut iter = ring.iter().copied();
        let Some(first) = iter.next() else {
            return Some([0.; 3]);
        };
        let origin = self.get(first)?;
        let offset = |index: u32| {
            let p = self.get(index)?;
            Some([
                f64::from(p.0) - f64::from(origin.0),
                f64::from(p.1) - f64::from(origin.1),
                f64::from(p.2) - f64::from(origin.2),
            ])
        };
        let Some(second) = iter.next() else {
            return Some([0.; 3]);
        };
        let mut prev = offset(second)?;
        let mut normal = [0.; 3];
        for index in iter {
            let curr = offset(index)?;
            normal[0] += prev[1] * curr[2] - prev[2] * curr[1];
            normal[1] += prev[2] * curr[0] - prev[0] * curr[2];
            normal[2] += prev[0] * curr[1] - prev[1] * curr[0];
            prev = curr;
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
            let edge = |v: (f32, f32, f32)| {
                [
                    f64::from(v.0) - f64::from(p.0),
                    f64::from(v.1) - f64::from(p.1),
                    f64::from(v.2) - f64::from(p.2),
                ]
            };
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
