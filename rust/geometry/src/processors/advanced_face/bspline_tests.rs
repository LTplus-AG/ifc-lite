// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn bspline_basis_out_of_range_returns_zero_not_panic() {
    // Knot vector too short for (i, p): must contribute 0.0, not panic OOB.
    assert_eq!(bspline_basis(5, 3, 0.5, &[0.0, 1.0]), 0.0);
}

#[test]
fn bspline_basis_matches_known_quadratic_partition() {
    // #4901 / #5321: use the known quadratic partition, not one call into
    // bspline_basis_table as the oracle for another call into the same helper.
    let knots = [0.0, 0.0, 0.0, 1.0, 2.0, 3.0, 3.0, 3.0];
    for (u, expected) in [
        (0.0, [1.0, 0.0, 0.0, 0.0, 0.0]),
        (0.5, [0.25, 0.625, 0.125, 0.0, 0.0]),
        (1.5, [0.0, 0.125, 0.75, 0.125, 0.0]),
        (2.5, [0.0, 0.0, 0.125, 0.625, 0.25]),
    ] {
        assert_eq!(bspline_basis_table(2, u, &knots, 5), expected);
        for (i, value) in expected.into_iter().enumerate() {
            assert_eq!(bspline_basis(i, 2, u, &knots), value, "u={u}, i={i}");
        }
    }
}
/// Evaluate a B-spline surface at parameter (u, v).
/// When `weights` is `None` this is a standard (non-rational) evaluation.
/// When `weights` is `Some`, rational (NURBS) normalization is applied.
fn dense_surface(
    u: f64,
    v: f64,
    u_degree: usize,
    v_degree: usize,
    control_points: &[Vec<Point3<f64>>],
    u_knots: &[f64],
    v_knots: &[f64],
    weights: Option<&[Vec<f64>]>,
) -> Point3<f64> {
    let mut result = Point3::new(0.0, 0.0, 0.0);
    let mut weight_sum = 0.0;

    // Table built once per axis per (u, v) sample, not once per (i, j)
    // (#4901). `n_v` is the longest row, not the first, so a ragged grid
    // still gets a valid value for every `j` a row actually has.
    let n_u = control_points.len();
    let n_v = control_points.iter().map(Vec::len).max().unwrap_or(0);
    let u_table = bspline_basis_table(u_degree, u, u_knots, n_u);
    let v_table = bspline_basis_table(v_degree, v, v_knots, n_v);

    for (i, row) in control_points.iter().enumerate() {
        let n_i = u_table.get(i).copied().unwrap_or(0.0);
        for (j, cp) in row.iter().enumerate() {
            let n_j = v_table.get(j).copied().unwrap_or(0.0);
            let basis = n_i * n_j;
            let cutoff = if weights.is_some() { 0.0 } else { 1e-10 };
            if basis.abs() > cutoff {
                let w = weights
                    .and_then(|ws| ws.get(i))
                    .and_then(|row_w| row_w.get(j))
                    .copied()
                    .unwrap_or(1.0);
                let weighted_basis = basis * w;
                result.x += weighted_basis * cp.x;
                result.y += weighted_basis * cp.y;
                result.z += weighted_basis * cp.z;
                weight_sum += weighted_basis;
            }
        }
    }

    // Rational normalization: divide by sum of weighted basis functions
    if weights.is_some() && weight_sum > 0.0 {
        result.x /= weight_sum;
        result.y /= weight_sum;
        result.z /= weight_sum;
    }

    result
}

fn clamped_knots(count: usize, degree: usize) -> Vec<f64> {
    (0..count + degree + 1)
        .map(|i| i.saturating_sub(degree).min(count - degree) as f64)
        .collect()
}

fn grid(rows: usize, cols: usize) -> Vec<Vec<Point3<f64>>> {
    (0..rows)
        .map(|i| {
            (0..cols)
                .map(|j| {
                    Point3::new(
                        i as f64 * 0.13,
                        j as f64 * 0.17,
                        ((i * 37 + j * 11) % 23) as f64 * 0.07,
                    )
                })
                .collect()
        })
        .collect()
}

// #5321: differential oracle is the prior dense, row-major surface evaluation.
// This checks the complete tessellator's parameter sampling and rational sums,
// not just the sparse basis helper. Exact equality is the stated invariant:
// this optimization may remove work but must not change arithmetic order.
fn assert_dense_grid(
    cps: &[Vec<Point3<f64>>],
    degrees: (usize, usize),
    knots: (&[f64], &[f64]),
    weights: Option<&[Vec<f64>]>,
    segments: (usize, usize),
) {
    let (du, dv) = degrees;
    let (ku, kv) = knots;
    let (su, sv) = segments;
    let (positions, indices) = tessellate_bspline_surface(du, dv, cps, ku, kv, weights, su, sv)
        .expect("valid knot lengths");
    assert_eq!(positions.len(), (su + 1) * (sv + 1) * 3);
    assert_eq!(indices.len(), su * sv * 6);
    assert!(indices.iter().all(|&i| (i as usize) < positions.len() / 3));
    for i in 0..=su {
        let u_min = ku[du];
        let u_max = ku[ku.len() - du - 1];
        let u = (u_min + (u_max - u_min) * (i as f64 / su as f64))
            .min(u_max - 1e-6)
            .max(u_min);
        for j in 0..=sv {
            let v_min = kv[dv];
            let v_max = kv[kv.len() - dv - 1];
            let v = (v_min + (v_max - v_min) * (j as f64 / sv as f64))
                .min(v_max - 1e-6)
                .max(v_min);
            let expected = dense_surface(u, v, du, dv, cps, ku, kv, weights);
            let offset = (i * (sv + 1) + j) * 3;
            for axis in 0..3 {
                assert_eq!(
                    positions[offset + axis].to_bits(),
                    (expected[axis] as f32).to_bits(),
                    "sample ({i}, {j}), axis {axis}"
                );
            }
        }
    }
}

#[test]
fn issue_5321_sparse_surface_matches_dense_rational_and_nonrational_grids() {
    for degree in [0, 1, 2, 3, 5] {
        let cps = grid(11, 13);
        let weights: Vec<Vec<f64>> = (0..11)
            .map(|i| {
                (0..13)
                    .map(|j| 0.5 + ((i * 7 + j * 3) % 17) as f64 / 8.0)
                    .collect()
            })
            .collect();
        let ku = clamped_knots(11, degree);
        let kv = clamped_knots(13, degree);
        for w in [None, Some(weights.as_slice())] {
            assert_dense_grid(&cps, (degree, degree), (&ku, &kv), w, (17, 19));
        }
    }
}

#[test]
fn issue_5321_sparse_surface_preserves_ragged_rows_and_missing_weights() {
    let mut cps = grid(9, 11);
    cps[0].truncate(5);
    cps[2].clear();
    cps[4].truncate(3);
    let weights = vec![vec![2.0, 0.5], Vec::new(), vec![0.0; 11], vec![-0.25; 7]];
    let ku = clamped_knots(9, 3);
    let kv = clamped_knots(11, 2);
    assert_dense_grid(&cps, (3, 2), (&ku, &kv), Some(&weights), (12, 14));
}

#[test]
fn issue_5321_sparse_surface_preserves_repeated_knots_and_degenerate_domains() {
    let cps = grid(7, 7);
    let repeated = [0.0, 0.0, 0.0, 0.3, 0.3, 0.3, 0.7, 1.0, 1.0, 1.0];
    let constant = [1.0; 10];
    let nonmonotone = [0.0, 0.0, 0.0, 0.7, 0.3, 0.3, 0.1, 1.0, 1.0, 1.0];
    for knots in [&repeated[..], &constant[..], &nonmonotone[..]] {
        assert_dense_grid(&cps, (2, 2), (knots, &repeated), None, (9, 11));
    }
}

#[test]
fn issue_5321_sparse_surface_keeps_product_threshold_and_nonfinite_semantics() {
    let cps = grid(3, 3);
    // Exercise sparse construction too: a tiny but nonzero authored basis must
    // survive before the product is tested. A preconstructed sparse list alone
    // cannot catch an incorrect threshold in surface_basis.
    let tiny = surface_basis(1, 1e-12, &[0.0, 0.0, 1.0, 1.0], 2);
    assert_eq!(tiny, vec![(0, 1.0 - 1e-12), (1, 1e-12)]);
    let sparse_cps = vec![vec![Point3::origin()], vec![Point3::new(3.0, 4.0, 5.0)]];
    assert_eq!(
        evaluate_bspline_surface(&tiny, &[(0, 1e4)], &sparse_cps, None),
        sparse_cps[1][0] * 1e-8,
    );
    // Tiny axis weights cannot be dropped independently: their product can pass.
    let point = evaluate_bspline_surface(&[(1, 1e-12)], &[(2, 1e4)], &cps, None);
    assert_eq!(point, cps[1][2] * 1e-8);
    let point = evaluate_bspline_surface(&[(1, f64::NAN)], &[(2, 1.0)], &cps, None);
    assert_eq!(point, Point3::origin());
    let knots = [0.0, 0.0, 0.0, f64::NAN, 1.0, 1.0];
    assert_dense_grid(&cps, (2, 2), (&knots, &knots), None, (4, 5));
}

#[test]
fn issue_5321_dense_real_patch_dimensions_keep_exact_surface_samples() {
    // The real #472 fixture includes a 207x180 patch. This deterministic grid
    // exercises its breadth with both axes sampled repeatedly; the fixture's
    // independent geometry_correctness_harness snapshot checks real IFC output.
    let cps = grid(207, 180);
    let ku = clamped_knots(207, 3);
    let kv = clamped_knots(180, 3);
    assert_dense_grid(&cps, (3, 3), (&ku, &kv), None, (24, 24));
}

#[test]
fn issue_5321_dense_malformed_support_preserves_samples_beyond_cache_budget() {
    // Alternating knot intervals make degree-zero support dense instead of local.
    // Twenty-five V samples exceed the 4096-entry retention budget. The samples
    // recomputed after that budget is exhausted must still match dense evaluation.
    let cps = grid(3, 500);
    let ku = clamped_knots(3, 0);
    let kv: Vec<f64> = (0..=500).map(|i| (i % 2) as f64).collect();
    assert_dense_grid(&cps, (0, 0), (&ku, &kv), None, (7, 24));
}

/// PROC-S2 (#7687): a clamped knot vector has no half-open span containing
/// its end parameter, so every basis function was 0 there and the curve
/// evaluated to the origin. A clamped B-spline interpolates its end control
/// points (partition of unity at both ends).
#[test]
fn clamped_curve_end_parameter_is_last_control_point_proc_s2_7687() {
    let cps = [
        Point3::new(1.0, 2.0, 3.0),
        Point3::new(2.0, 5.0, 3.0),
        Point3::new(4.0, 5.0, 3.0),
        Point3::new(5.0, 2.0, 7.0),
    ];
    let knots = [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0];
    assert_eq!(evaluate_bspline_curve(0.0, 3, &cps, None, &knots), cps[0]);
    assert_eq!(evaluate_bspline_curve(1.0, 3, &cps, None, &knots), cps[3]);
    // The quadratic partition above, at its end parameter 3.0.
    let knots = [0.0, 0.0, 0.0, 1.0, 2.0, 3.0, 3.0, 3.0];
    assert_eq!(bspline_basis_table(2, 3.0, &knots, 5), [0.0, 0.0, 0.0, 0.0, 1.0]);
}

/// The closed end span must not double-count an UNclamped end, where a
/// half-open span already contains the end parameter.
#[test]
fn unclamped_end_parameter_keeps_partition_of_unity_proc_s2_7687() {
    let knots = [0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0];
    // degree 2, 4 control points: domain [knots[2], knots[4]] = [2, 4].
    let sum: f64 = bspline_basis_table(2, 4.0, &knots, 4).iter().sum();
    assert!((sum - 1.0).abs() < 1e-12, "partition of unity at u=4 sums to {sum}");
}

// #7687 review (#7745): an independent oracle, Piegl & Tiller A2.1 FindSpan
// plus A3.1 de Boor, written apart from `bspline_basis_table`. It checks the
// evaluator at 4001 parameters, including exactly `t_max`, over 18 knot
// vectors: clamped, interior multiplicity near the end, unclamped, mixed and
// offset. Each runs unweighted and rational (weights 0.5-2.0, #7750), the
// oracle running de Boor on homogeneous control points `(w x, w y, w z, w)`.
fn oracle_find_span(n: usize, p: usize, u: f64, k: &[f64]) -> usize {
    if u >= k[n + 1] {
        // Find the last non-empty span ending at or before u (A2.1 special case,
        // generalised for knots repeated at the end).
        let mut s = n;
        while s > p && k[s] >= k[s + 1] {
            s -= 1;
        }
        return s;
    }
    if u <= k[p] {
        let mut s = p;
        while k[s + 1] <= u { s += 1; }
        return s;
    }
    let (mut lo, mut hi) = (p, n + 1);
    let mut mid = (lo + hi) / 2;
    while u < k[mid] || u >= k[mid + 1] {
        if u < k[mid] { hi = mid } else { lo = mid }
        mid = (lo + hi) / 2;
    }
    mid
}

fn oracle_de_boor(p: usize, k: &[f64], cps: &[[f64; 4]], u: f64) -> Point3<f64> {
    let n = cps.len() - 1;
    let s = oracle_find_span(n, p, u, k);
    let mut d: Vec<[f64; 4]> = (0..=p).map(|j| {
        let c = cps[j + s - p];
        [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]]
    }).collect();
    for r in 1..=p {
        for j in (r..=p).rev() {
            let i = j + s - p;
            let den = k[i + p + 1 - r] - k[i];
            let a = if den == 0.0 { 0.0 } else { (u - k[i]) / den };
            for c in 0..4 { d[j][c] = (1.0 - a) * d[j - 1][c] + a * d[j][c]; }
        }
    }
    let w = d[p][3];
    Point3::new(d[p][0] / w, d[p][1] / w, d[p][2] / w)
}

fn oracle_control_points(n: usize, rational: bool) -> Vec<[f64; 4]> {
    (0..n).map(|i| {
        let t = i as f64;
        let w = if rational { 0.5 + 1.5 * ((t * 0.37 + 0.11) % 1.0) } else { 1.0 };
        [10.0 + t * 1.3 + (t * 0.7).sin(), 20.0 + (t * 1.1).cos() * 3.0, 30.0 + t * t * 0.2, w]
    }).collect()
}

#[test]
fn de_boor_oracle_agrees_on_every_knot_vector_7687() {
    let cases: Vec<(&str, usize, Vec<f64>)> = vec![
        ("p1 clamped", 1, vec![0., 0., 1., 2., 3., 3.]),
        ("p2 clamped", 2, vec![0., 0., 0., 1., 2., 3., 3., 3.]),
        ("p3 clamped", 3, vec![0., 0., 0., 0., 0.3, 0.7, 1., 1., 1., 1.]),
        ("p4 clamped bezier+1", 4, vec![0., 0., 0., 0., 0., 0.5, 1., 1., 1., 1., 1.]),
        ("p5 clamped", 5, vec![0., 0., 0., 0., 0., 0., 0.2, 0.5, 0.9, 1., 1., 1., 1., 1., 1.]),
        ("p3 interior mult p near end", 3, vec![0., 0., 0., 0., 0.5, 0.9, 0.9, 0.9, 1., 1., 1., 1.]),
        ("p2 interior mult p near end", 2, vec![0., 0., 0., 1., 2., 2., 3., 3., 3.]),
        ("p1 unclamped", 1, vec![0., 1., 2., 3., 4.]),
        ("p2 unclamped", 2, vec![0., 1., 2., 3., 4., 5., 6.]),
        ("p3 unclamped", 3, vec![0., 1., 2., 3., 4., 5., 6., 7., 8., 9.]),
        ("p3 unclamped end mult 2", 3, vec![0., 1., 2., 3., 4., 5., 5., 6., 7., 8.]),
        ("p2 clamped start unclamped end", 2, vec![0., 0., 0., 1., 2., 3., 4.]),
        ("p2 unclamped start clamped end", 2, vec![0., 1., 2., 3., 3., 3.]),
        ("p3 big offset knots", 3, vec![1000., 1000., 1000., 1000., 1001.5, 1003., 1003., 1003., 1003.]),
        ("p2 negative knots", 2, vec![-5., -5., -5., -2., -1., -1., -1.]),
        ("p4 unclamped", 4, (0..12).map(|i| i as f64 * 0.25).collect()),
        ("p5 unclamped", 5, (0..14).map(|i| i as f64).collect()),
        ("p3 end mult p+2 (extra trailing)", 3, vec![0., 0., 0., 0., 0.5, 1., 1., 1., 1., 1.]),
    ];
    let mut worst = 0.0f64;
    for (label, p, knots) in &cases {
        let n_cp = knots.len() - p - 1;
        for rational in [false, true] {
            let cps = oracle_control_points(n_cp, rational);
            let pts: Vec<Point3<f64>> = cps.iter().map(|c| Point3::new(c[0], c[1], c[2])).collect();
            let weights: Vec<f64> = cps.iter().map(|c| c[3]).collect();
            let weights = rational.then_some(weights.as_slice());
            let t0 = knots[*p];
            let t1 = knots[knots.len() - p - 1];
            for s in 0..=4000 {
                let u = if s == 4000 { t1 } else { t0 + (t1 - t0) * (s as f64) / 4000.0 };
                let got = evaluate_bspline_curve(u, *p, &pts, weights, knots);
                let want = oracle_de_boor(*p, knots, &cps, u);
                let err = (got - want).norm();
                worst = worst.max(err);
                assert!(err < 1e-7, "{label} rational={rational}: u={u} got {got:?} want {want:?}");
                assert!(got.coords.norm() > 1.0, "{label}: origin at u={u}");
            }
        }
    }
    eprintln!("worst error {worst:e}");
}

#[test]
fn short_knot_tables_zero_pad_missing_basis_functions() {
    // #4901: at 1.5 the two complete quadratic bases contribute
    // (2 - u)^2 / 2 and u * (2 - u) / 2 + (2 - u) * (u - 1).
    let quadratic = bspline_basis_table(2, 1.5, &[0., 0., 1., 2., 2.], 4);
    assert_eq!(quadratic, [0.125, 0.625, 0.0, 0.0]);
    let exhausted = bspline_basis_table(3, 0.7, &[0., 0.5, 1., 1.5], 4);
    assert_eq!(exhausted, [0.0; 4]);
}

/// The two-buffer table build as it shipped before it was done in place,
/// level by level into a fresh vector, for the bit comparison below.
fn two_buffer_basis_table(degree: usize, u: f64, knots: &[f64], count: usize) -> Vec<f64> {
    let degree = degree.min(MAX_BSPLINE_DEGREE);
    if count == 0 || knots.len() < 2 {
        return vec![0.0; count];
    }
    let width = count.saturating_add(degree).saturating_add(1).min(knots.len() - 1);
    let mut cur: Vec<f64> = (0..width).map(|i| if knots[i] <= u && u < knots[i + 1] { 1.0 } else { 0.0 }).collect();
    close_end_span(&mut cur, degree, u, knots);
    for k in 1..=degree {
        if cur.len() <= 1 {
            cur.clear();
            break;
        }
        let mut next = vec![0.0; cur.len() - 1];
        for (i, slot) in next.iter_mut().enumerate() {
            let left = if i + k < knots.len() {
                let denom = knots[i + k] - knots[i];
                if denom.abs() < tol::BASIS_EPS { 0.0 } else { (u - knots[i]) / denom * cur[i] }
            } else {
                0.0
            };
            let right = if i + k + 1 < knots.len() && i + 1 < cur.len() {
                let denom = knots[i + k + 1] - knots[i + 1];
                if denom.abs() < tol::BASIS_EPS { 0.0 } else { (knots[i + k + 1] - u) / denom * cur[i + 1] }
            } else {
                0.0
            };
            *slot = left + right;
        }
        cur = next;
    }
    cur.resize(count, 0.0);
    cur
}

/// #14048: the in-place build gives every cell the bits the two-buffer build
/// did, on clamped, unclamped, non-monotone, NaN, long and short
/// knot tables. Sorted finite tables build only the cells over `u`'s span.
#[test]
fn in_place_basis_table_is_bit_identical_to_the_two_buffer_build_14048() {
    let long: Vec<f64> = clamped_knots(40, 5).iter().map(|k| k / 10.0).collect();
    let cases: &[(usize, &[f64], usize)] = &[
        (5, &long, 40),
        (3, &[0., 0., 0., 0., 0.3, 0.7, 1., 1., 1., 1.], 6),
        (2, &[0., 1., 2., 3., 4., 5., 6.], 4),
        (3, &[0., 0.5, 0.2, 1., 0.9, 1.5, 2., 0.1, 3.], 5),
        (2, &[0., 0., f64::NAN, 1., 1., 1.], 3),
        (3, &[0., 0.5, 1., 1.5], 4),
        (5, &[0., 0., 1., 2., 2.], 4),
        (1, &[0., 0., 1., 1.], 2),
    ];
    for &(degree, knots, count) in cases {
        for s in 0..=40 {
            let u = -0.1 + 3.2 * s as f64 / 40.0 + 1.0 / 7.0;
            let got = bspline_basis_table(degree, u, knots, count);
            let want = two_buffer_basis_table(degree, u, knots, count);
            let bits = |v: &[f64]| v.iter().map(|x| x.to_bits()).collect::<Vec<_>>();
            assert_eq!(bits(&got), bits(&want), "degree {degree} knots {knots:?} u {u}");
        }
    }
}

/// Knot spans shorter than the old 1e-10 denominator floor still partition
/// unity (#14262): on a short range, inside a sliver between ordinary knots,
/// and beside a subnormal span, whose far ratios overflow.
#[test]
fn short_knot_spans_keep_partition_of_unity_14262() {
    let tiny = 2f64.powi(-40);
    for (degree, u, knots) in [
        (2, 0.5 * tiny, vec![0.0, 0.0, 0.0, tiny, tiny, tiny]),
        (1, 0.5 + 0.5 * tiny, vec![0.0, 0.0, 0.5, 0.5 + tiny, 1.0, 1.0]),
        (2, 0.5 + 0.5 * tiny, vec![0.0, 0.0, 0.0, 0.5, 0.5 + tiny, 1.0, 1.0, 1.0]),
        (2, 0.5, vec![0.0, 0.0, 0.0, 1e-310, 1e-310, 1.0, 1.0, 1.0]),
    ] {
        let table = bspline_basis_table(degree, u, &knots, knots.len() - degree - 1);
        let sum: f64 = table.iter().sum();
        assert!((sum - 1.0).abs() < 1e-12, "degree {degree} at {u:e} on {knots:?}: {table:?}");
    }
}

/// #14262: the fixed 1e-6 end margin moved every sample of a shorter range
/// onto its start.
#[test]
fn a_tiny_knot_range_tessellates_the_same_surface_14262() {
    let cps = grid(5, 6);
    let mesh = |scale: f64| {
        let knots = |count: usize| clamped_knots(count, 2).iter().map(|k| k / (count - 2) as f64 * scale).collect::<Vec<_>>();
        tessellate_bspline_surface(2, 2, &cps, &knots(5), &knots(6), None, 9, 11).expect("valid knots").0
    };
    let plain = mesh(1.0);
    for scale in [1e-3, 1e-7, 2f64.powi(-40)] {
        for (k, (a, b)) in mesh(scale).iter().zip(&plain).enumerate() {
            assert!((a - b).abs() < 1e-5, "scale {scale:e}, value {k}: {a} is not {b}");
        }
    }
}

/// The point of the bilinear surface over `rows`, one per `weights` row, at `u`
/// across them and `v` along them, as the file's weights are read.
fn bilinear(rows: &[Vec<Point3<f64>>], weights: Vec<Vec<f64>>, u: f64, v: f64) -> Point3<f64> {
    let knots = [0.0, 0.0, 1.0, 1.0];
    let weights = super::super::bspline_parse::scaled(weights);
    evaluate_bspline_surface(&surface_basis(1, u, &knots, 2), &surface_basis(1, v, &knots, 2), rows, Some(&weights))
}

/// #14733: a control point was left out where its basis value is tiny, however
/// large its weight. A point depends on the ratios of the weights alone.
#[test]
fn a_heavy_control_point_counts_at_a_tiny_basis_value_14733() {
    let (t, knots) = (1e-11, [0.0, 0.0, 1.0, 1.0]);
    let row = vec![Point3::origin(), Point3::new(1.0, 2.0, 3.0)];
    let across = [vec![row[0], row[0]], vec![row[1], row[1]]];
    for (light, heavy) in [(1.0, 1e20), (1e-20, 1.0), (1e-300, 1e-280), (1e280, 1e300), (1.0, 1e12), (1.0, 160.0), (1.0, 1.0)] {
        // The heavy point's share is w t / (1 - t + w t).
        let ratio = heavy / light;
        let expected = row[1] * (ratio * t / (1.0 - t + ratio * t));
        let [weights] = super::super::bspline_parse::scaled([vec![light, heavy]]);
        let point = evaluate_bspline_curve(t, 1, &row, Some(&weights), &knots);
        assert!((point - expected).norm() < 1e-14, "curve, weights {light} and {heavy}: {point:?}, expected {expected:?}");
        let point = bilinear(&across, vec![vec![light; 2], vec![heavy; 2]], t, 0.25);
        assert!((point - expected).norm() < 1e-14, "surface, weights {light} and {heavy}: {point:?}, expected {expected:?}");
    }
}

/// A cutoff on the terms of the sum made a point jump where one of them passed
/// it: here from 0 to 0.0016 between two neighbouring `v`.
#[test]
fn a_rational_surface_does_not_jump_where_a_term_gets_small_14733() {
    let at = |x: f64| vec![Point3::new(x, 0.0, 0.0), Point3::new(x, 1.0, 0.0)];
    let x = |v: f64| bilinear(&[at(0.0), at(1e6)], vec![vec![1.0; 2], vec![160.0; 2]], 1e-11, v).x;
    for v in [0.0, 0.3, 0.6249999999937501, 0.6249999999937502, 0.9, 1.0] {
        assert!((x(v) - 0.0016).abs() < 1e-11, "x is the same at every v, but {} at {v}", x(v));
    }
}

/// The scale is a power of two, so it changes no bit of an ordinary shape.
#[test]
fn weights_are_scaled_by_a_power_of_two_14225() {
    use super::super::bspline_parse::scaled;
    let by = |power: i32, weights: [f64; 3]| vec![weights.map(|weight| weight * 2f64.powi(power)).to_vec()];
    assert_eq!(scaled(vec![vec![1.0, 0.707, 3.0]]), by(498, [1.0, 0.707, 3.0]));
    assert_eq!(scaled(vec![vec![1e-9, 1e-12, 1e9]]), by(470, [1e-9, 1e-12, 1e9]));
}
