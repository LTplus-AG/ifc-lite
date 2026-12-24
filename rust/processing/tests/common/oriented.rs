// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A mesh as the set of its ORIENTED triangles, to compare an expanded instance
//! with the flat mesh of the same product (#14582): same corners, same normals,
//! same direction, whatever the vertex and triangle order.

/// Position in mm and unit normal in hundredths.
pub type Corner = [i64; 6];
pub type Triangle = [Corner; 3];

/// The placed triangles, each starting at its smallest corner, sorted. `place`
/// maps a point (`w` = 1) or a direction (`w` = 0). Panics when a triangle faces
/// against one of its normals.
pub fn oriented_triangles(
    (positions, normals, indices): (&[f32], &[f32], &[u32]),
    place: impl Fn([f64; 3], f64) -> [f64; 3],
    what: &str,
) -> Vec<Triangle> {
    assert_eq!(
        positions.len(),
        normals.len(),
        "{what}: a normal per vertex"
    );
    let at = |values: &[f32], i: u32, w: f64| {
        place(
            std::array::from_fn(|k| f64::from(values[i as usize * 3 + k])),
            w,
        )
    };
    let mut triangles: Vec<Triangle> = indices
        .chunks_exact(3)
        .map(|t| {
            let p: [[f64; 3]; 3] = std::array::from_fn(|c| at(positions, t[c], 1.0));
            let face = cross(sub(p[1], p[0]), sub(p[2], p[0]));
            let mut triangle: Triangle = std::array::from_fn(|c| {
                let n = at(normals, t[c], 0.0);
                assert!(
                    dot(n, face) > 0.0,
                    "{what}: normal {n:?} against its triangle {face:?}"
                );
                let length = dot(n, n).sqrt();
                std::array::from_fn(|k| {
                    let value = if k < 3 {
                        p[c][k] * 1000.0
                    } else {
                        n[k - 3] / length * 100.0
                    };
                    value.round() as i64
                })
            });
            let first = (0..3).min_by_key(|&c| triangle[c]).unwrap_or(0);
            triangle.rotate_left(first);
            triangle
        })
        .collect();
    triangles.sort_unstable();
    triangles
}

/// `place` for a row-major affine matrix after adding `origin` to points.
pub fn by_matrix(m: [f64; 16], origin: [f64; 3]) -> impl Fn([f64; 3], f64) -> [f64; 3] {
    move |p, w| {
        let q: [f64; 3] = std::array::from_fn(|k| p[k] + w * origin[k]);
        std::array::from_fn(|r| {
            m[4 * r] * q[0] + m[4 * r + 1] * q[1] + m[4 * r + 2] * q[2] + m[4 * r + 3] * w
        })
    }
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|k| a[k] - b[k])
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
