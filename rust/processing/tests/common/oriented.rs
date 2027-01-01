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
/// Directions (`w == 0`) transform by the inverse-transpose `(L⁻¹)ᵀ` so
/// non-uniform scales keep true surface normals; a singular linear block yields
/// zero normals, which `oriented_triangles` refuses.
pub fn by_matrix(m: [f64; 16], origin: [f64; 3]) -> impl Fn([f64; 3], f64) -> [f64; 3] {
    let (a, b, c) = (m[0], m[1], m[2]);
    let (d, e, f) = (m[4], m[5], m[6]);
    let (g, h, i) = (m[8], m[9], m[10]);
    let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    let normal_m = if det.is_finite() && det != 0.0 {
        [
            [(e * i - f * h) / det, (f * g - d * i) / det, (d * h - e * g) / det],
            [(c * h - b * i) / det, (a * i - c * g) / det, (b * g - a * h) / det],
            [(b * f - c * e) / det, (c * d - a * f) / det, (a * e - b * d) / det],
        ]
    } else {
        [[0.0; 3]; 3]
    };
    move |p, w| {
        if w == 0.0 {
            return std::array::from_fn(|r| {
                normal_m[r][0] * p[0] + normal_m[r][1] * p[1] + normal_m[r][2] * p[2]
            });
        }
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

/// #14582, map #40 in mirrored_instances_synthetic.ifc. Independent of the
/// flat path: reversing both a face and its normals there would pass parity.
/// #31 has triangles ABC and ACD with normal (0, -1, 2) / sqrt(5).
/// Points below are world metres. Normals use Corner's hundredths.
pub fn assert_map_40(products: &std::collections::BTreeMap<u32, Vec<Triangle>>) {
    let corner = |[x, y, z]: [i64; 3], [nx, ny, nz]: [i64; 3]| {
        [1000 * x, 1000 * y, 1000 * z, nx, ny, nz]
    };
    let check = |id: u32, normal, points: [[i64; 3]; 4], reversed: bool| {
        let [a, b, c, d] = points.map(|p| corner(p, normal));
        let mut expected = if reversed {
            [[a, c, b], [a, d, c]]
        } else {
            [[a, b, c], [a, c, d]]
        };
        // Match cyclic start and face list order, never change handedness.
        for tri in &mut expected {
            let first = (0..3).min_by_key(|&i| tri[i]).unwrap();
            tri.rotate_left(first);
        }
        expected.sort_unstable();
        assert_eq!(products[&id].as_slice(), expected.as_slice(), "authored side of #{id}");
    };
    // #104 rotates X to +Y. #21 reflects Y about the placement at (6,1,0).
    check(106, [45, 0, 89], [[0, 0, 0], [0, 4, 0], [-2, 3, 1], [-2, 0, 1]], false);
    check(116, [0, 45, 89], [[6, 1, 0], [10, 1, 0], [9, -1, 1], [6, -1, 1]], true);
    check(126, [0, -45, 89], [[12, 2, 0], [16, 2, 0], [15, 4, 1], [12, 4, 1]], false);
}

/// Replace the sheet on map #40 with a 1 m³ tetrahedron. Leave Closed
/// unspecified so a whole-shell correction cannot mask an inward source.
pub(super) fn inward_tetrahedron(model: &str, mixed: bool) -> String {
    let faces = if mixed {
        "(1,2,3),(1,2,4),(1,4,3),(2,3,4)" // just the base faces inward
    } else {
        "(1,2,3),(1,4,2),(1,3,4),(2,4,3)"
    };
    let mut model = model.to_owned();
    let start = model.find("#30=IFCCARTESIANPOINTLIST3D").expect("point list");
    let end = model.find("#32=IFCSHAPEREPRESENTATION").expect("sheet representation");
    model.replace_range(start..end, &format!(
        "#30=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(3.,0.,0.),(0.,2.,0.),(0.,0.,1.)));\n\
         #31=IFCTRIANGULATEDFACESET(#30,$,$,({faces}),$);\n"
    ));
    model
}

/// These test placements give integer millimetres. The signed volume must
/// also be right if both paths happen to reverse the same triangles.
pub(super) fn assert_tetrahedron_volume(triangles: &[Triangle], expected_m3: f64) {
    assert_eq!(triangles.len(), 4);
    let six_mm3: f64 = triangles.iter().map(|t| {
        let [a, b, c] = t.map(|v| [v[0] as f64, v[1] as f64, v[2] as f64]);
        dot(a, cross(b, c))
    }).sum();
    assert!((six_mm3 / 6e9 - expected_m3).abs() < 1e-6, "signed volume {}", six_mm3 / 6e9);
}
