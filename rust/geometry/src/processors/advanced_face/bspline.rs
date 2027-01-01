// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pure B-spline / NURBS surface and curve math, plus B-spline attribute parsing.

use super::bspline_budget::MAX_BSPLINE_DEGREE;
use super::bspline_weights::weighted_point;
use super::curve_refine::upper_bound;
use crate::math::tol;
use crate::Point3;

/// Evaluate every basis function `N_{i,degree}(u)` for `i` in `0..count` in
/// one bottom-up (memoized) pass — see `bspline_budget.rs` for why the old
/// naive-recursive form was exponential in `degree`. Bit-identical to calling
/// it once per `i` (same recurrence, same 0/0 rule), just computing each
/// `(level, index)` cell once. Local support bounds the table to level-0
/// width `count + degree` regardless of `knots.len()`. `degree` is clamped to
/// [`MAX_BSPLINE_DEGREE`] here, not just at call sites, so every caller is
/// protected (#4901).
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn bspline_basis_table(degree: usize, u: f64, knots: &[f64], count: usize) -> Vec<f64> {
    let degree = degree.min(MAX_BSPLINE_DEGREE);
    if count == 0 || knots.len() < 2 {
        return vec![0.0; count];
    }
    // Level-0 span count: N_{i,0} needs knots[i] and knots[i+1].
    let max_level0 = knots.len() - 1;
    let width = count.saturating_add(degree).saturating_add(1).min(max_level0);

    let mut cur: Vec<f64> = (0..width)
        .map(|i| if knots[i] <= u && u < knots[i + 1] { 1.0 } else { 0.0 })
        .collect();
    close_end_span(&mut cur, degree, u, knots);
    // Over sorted knots a cell is non-zero only above a non-zero level-0 span,
    // so level `k` needs `first - k ..= last` alone: at most `degree + 1` cells
    // of a curve with any number of control points. Unsorted knots, and one NaN
    // or infinitely far from `u`, take the whole table: there a skipped cell
    // could be NaN or a negative zero.
    let (mut first, mut last) = (0, width - 1);
    let used = &knots[..=width];
    let sorted_finite = (used[0] - u).is_finite()
        && used.windows(2).all(|w| w[0] <= w[1] && (w[1] - u).is_finite());
    if sorted_finite {
        let mut found = false;
        for (i, &span) in cur.iter().enumerate() {
            if span != 0.0 {
                if !found {
                    first = i;
                    found = true;
                }
                last = i;
            }
        }
        if !found {
            cur.resize(count, 0.0);
            return cur;
        }
    }

    for k in 1..=degree {
        if cur.len() <= 1 {
            cur.clear();
            break;
        }
        let next_len = cur.len() - 1;
        // Each cell reads only i and i + 1 from the previous level.
        // Walking left to right leaves both untouched until their last use.
        for i in first.saturating_sub(k)..next_len.min(last + 1) {
            let left = if i + k < knots.len() {
                basis_term(u - knots[i], knots[i + k] - knots[i], cur[i])
            } else {
                0.0
            };
            let right = if i + k + 1 < knots.len() && i + 1 < cur.len() {
                basis_term(knots[i + k + 1] - u, knots[i + k + 1] - knots[i + 1], cur[i + 1])
            } else {
                0.0
            };
            cur[i] = left + right;
        }
        cur.truncate(next_len);
    }
    cur.resize(count, 0.0);
    cur
}

/// One Cox-de Boor term, `numerator / denominator * lower`, where 0/0 is 0
/// (Piegl & Tiller eq. 2.5). Only an exact 0 is a repeated knot: a floor on
/// the denominator gave every basis inside a shorter knot span 0 (#14262).
/// Inside the support the ratio is at most 1, so one that overflows belongs
/// to a parameter outside it, whose `lower` is 0.
fn basis_term(numerator: f64, denominator: f64, lower: f64) -> f64 {
    let ratio = numerator / denominator;
    if denominator == 0.0 || ratio.is_infinite() { 0.0 } else { ratio * lower }
}

/// Close the last non-empty level-0 span at the domain end `t_max =
/// knots[len - degree - 1]` (#7687, PROC-S2). Spans are half-open, and a
/// clamped knot vector (end multiplicity degree+1, the normal case) has no
/// span starting at `t_max`, so `u == t_max` set no span, every basis value
/// was 0 and the curve evaluated to the ORIGIN. This is the standard special
/// case (Piegl & Tiller, A2.1). It fires only when no half-open span already
/// holds `u`, so an unclamped end, where one does, keeps its single span.
fn close_end_span(level0: &mut [f64], degree: usize, u: f64, knots: &[f64]) {
    let Some(&t_max) = knots.len().checked_sub(degree + 1).and_then(|i| knots.get(i)) else {
        return;
    };
    if u != t_max || level0.contains(&1.0) {
        return;
    }
    if let Some(i) = (0..level0.len()).rev().find(|&i| knots[i] < knots[i + 1] && knots[i + 1] == u) {
        level0[i] = 1.0;
    }
}

/// Evaluate a single B-spline basis function `N_{i,p}(u)`. Test-only:
/// production callers use [`bspline_basis_table`] directly so they build the
/// table once per sample point and reuse it across every `i`.
#[cfg(test)]
fn bspline_basis(i: usize, p: usize, u: f64, knots: &[f64]) -> f64 {
    bspline_basis_table(p, u, knots, i + 1)
        .get(i)
        .copied()
        .unwrap_or(0.0)
}

/// Keep authored index order and discard only exact zeros, NOT small values.
/// Polynomial surfaces test the product. Rational surfaces need each factor
/// separately because even a tiny basis can carry a large weight (#14733).
fn surface_basis(degree: usize, t: f64, knots: &[f64], count: usize) -> Vec<(usize, f64)> {
    bspline_basis_table(degree, t, knots, count)
        .into_iter()
        .enumerate()
        .filter(|(_, value)| *value != 0.0)
        .collect()
}

/// Evaluate the same ordered weighted sum using precomputed axis samples (#5321).
fn evaluate_bspline_surface(
    u_basis: &[(usize, f64)],
    v_basis: &[(usize, f64)],
    control_points: &[Vec<Point3<f64>>],
    weights: Option<&[Vec<f64>]>,
) -> Point3<f64> {
    if let Some(ws) = weights {
        // A rational contribution can survive even if u * v underflows (#14733).
        let terms = u_basis
            .iter()
            .filter_map(|&(i, u)| {
                if u.abs() > 0.0 {
                    Some((u, control_points.get(i)?, ws.get(i)))
                } else {
                    None
                }
            })
            .flat_map(|(u, row, row_w)| {
                v_basis.iter().filter_map(move |&(j, v)| {
                    if v.abs() > 0.0 {
                        let cp = row.get(j)?;
                        let w = row_w.and_then(|r| r.get(j)).copied().unwrap_or(1.0);
                        Some((u, v, w, cp))
                    } else {
                        None
                    }
                })
            });
        return weighted_point(terms).0;
    }

    let mut result = Point3::origin();
    for &(i, u) in u_basis {
        let Some(row) = control_points.get(i) else { continue };
        for &(j, v) in v_basis {
            let Some(cp) = row.get(j) else { continue };
            let basis = u * v;
            if basis.abs() > tol::BASIS_EPS {
                result.x += basis * cp.x;
                result.y += basis * cp.y;
                result.z += basis * cp.z;
            }
        }
    }
    result
}

/// Whether the expanded knot vectors cover the control net: at least
/// (num_control_points + degree + 1) entries per direction, so the parameter
/// domain `[degree]..[len - degree - 1]` can be indexed safely. The evaluator
/// and the flat-face decision (#10590) share this check, so a surface the
/// evaluator would not draw is never drawn by its bounds instead. An empty
/// net has no point to draw, whatever its knots (#13373).
pub(super) fn knots_cover_net(
    u_degree: usize,
    v_degree: usize,
    control_points: &[Vec<Point3<f64>>],
    u_knots: &[f64],
    v_knots: &[f64],
) -> bool {
    let n_u = control_points.len();
    let n_v = control_points.first().map_or(0, |r| r.len());
    // `len > n + degree` also gives `degree < len`, the index bound.
    n_u > 0 && n_v > 0 && u_knots.len() > n_u + u_degree && v_knots.len() > n_v + v_degree
}

/// Tessellate a B-spline surface into triangles.
/// Returns `None` if the net is empty or the knot data is inconsistent
/// (prevents index panics).
pub(super) fn tessellate_bspline_surface(
    u_degree: usize,
    v_degree: usize,
    control_points: &[Vec<Point3<f64>>],
    u_knots: &[f64],
    v_knots: &[f64],
    weights: Option<&[Vec<f64>]>,
    u_segments: usize,
    v_segments: usize,
) -> Option<(Vec<f32>, Vec<u32>)> {
    let mut positions = Vec::new();
    let mut indices = Vec::new();

    if !knots_cover_net(u_degree, v_degree, control_points, u_knots, v_knots) {
        return None;
    }
    let n_u = control_points.len();

    // Get parameter domain
    let u_min = u_knots[u_degree];
    let u_max = u_knots[u_knots.len() - u_degree - 1];
    let v_min = v_knots[v_degree];
    let v_max = v_knots[v_knots.len() - v_degree - 1];

    // The margin scales down with a domain shorter than one unit: a fixed one
    // moved every sample of a tiny domain onto its start (#14262).
    let end = |min: f64, max: f64| max - tol::PARAM_END_MARGIN * (max - min).min(1.0);
    let (u_end, v_end) = (end(u_min, u_max), end(v_min, v_max));

    // U is reused across a row; V is reused across all rows. Store only the
    // nonzero entries of each V sample, retaining the original summation order.
    // Use the longest row just as the dense evaluator did for ragged grids.
    let n_v_max = control_points.iter().map(Vec::len).max().unwrap_or(0);
    // Malformed non-monotone knots can have dense support. Bound retained
    // samples independently of the existing input-work limit; uncached samples
    // use the same evaluator and are recomputed one at a time.
    const MAX_CACHED_BASIS_ENTRIES: usize = 4096;
    let mut remaining = MAX_CACHED_BASIS_ENTRIES;
    let v_bases: Vec<_> = (0..=v_segments)
        .map(|j| {
            let v = v_min + (v_max - v_min) * (j as f64 / v_segments as f64);
            let v = v.min(v_end).max(v_min);
            let basis = surface_basis(v_degree, v, v_knots, n_v_max);
            let cached = if basis.len() <= remaining {
                remaining -= basis.len();
                Some(basis)
            } else {
                None
            };
            (v, cached)
        })
        .collect();
    for i in 0..=u_segments {
        let u = u_min + (u_max - u_min) * (i as f64 / u_segments as f64);
        let u = u.min(u_end).max(u_min);
        let u_basis = surface_basis(u_degree, u, u_knots, n_u);
        for (j, (v, cached)) in v_bases.iter().enumerate() {
            let scratch;
            let v_basis = match cached {
                Some(basis) => basis,
                None => {
                    scratch = surface_basis(v_degree, *v, v_knots, n_v_max);
                    &scratch
                }
            };
            let point = evaluate_bspline_surface(&u_basis, v_basis, control_points, weights);

            positions.push(point.x as f32);
            positions.push(point.y as f32);
            positions.push(point.z as f32);

            // Create triangles
            if i < u_segments && j < v_segments {
                let base = (i * (v_segments + 1) + j) as u32;
                let next_u = base + (v_segments + 1) as u32;

                // Two triangles per quad, wound so their normal is Su x Sv,
                // the surface's own normal, as the cylinder and revolution
                // grids are. `FacePlan` reverses it for SameSense=.F.; the old
                // order (v first) faced every such face into its solid.
                indices.push(base);
                indices.push(next_u);
                indices.push(next_u + 1);

                indices.push(base);
                indices.push(next_u + 1);
                indices.push(base + 1);
            }
        }
    }

    Some((positions, indices))
}

/// A parsed polynomial with ordered, complete knots has one active span.
/// Locate it once per probe and build only its degree + 1 basis values.
/// Other curves and parameters without a full support window use the table.
pub(super) fn evaluate_parsed_curve(t: f64, curve: &super::curves::BSplineCurve) -> Point3<f64> {
    let (p, knots, controls) = (curve.degree, &curve.knots, &curve.control_points);
    if curve.ordered_polynomial && p <= MAX_BSPLINE_DEGREE {
        let end = upper_bound(knots, t);
        if p < end && end <= controls.len() {
            // The parser bounds p and checks that the entire knot range is
            // finite. Each width below straddles knots[end-1] <= t < knots[end],
            // so both ratios are finite even beside repeated or subnormal spans.
            let mut basis = [0.0; MAX_BSPLINE_DEGREE + 1];
            basis[0] = 1.0;
            for k in 1..=p {
                let mut left = 0.0;
                for ((value, &a), &b) in basis[..k]
                    .iter_mut()
                    .zip(&knots[end - k..end])
                    .zip(&knots[end..end + k])
                {
                    let width = b - a;
                    // Preserve the table's divide-then-multiply and addition order.
                    let right = (b - t) / width * *value;
                    let next = (t - a) / width * *value;
                    *value = left + right;
                    left = next;
                }
                basis[k] = left;
            }
            return polynomial_point(&controls[end - p - 1..end], &basis[..=p]);
        }
    }
    evaluate_bspline_curve(t, p, controls, curve.weights.as_deref(), knots)
}

/// Evaluate a B-spline CURVE at parameter t (1D, not surface).
///
/// With `weights` (one per control point) the curve is rational (NURBS): the
/// de Boor sum runs in homogeneous coordinates, `sum(N_i w_i P_i) / sum(N_i
/// w_i)` (Piegl & Tiller eq. 4.9), as `evaluate_bspline_surface` does (#7750).
/// Every nonzero basis value counts (polynomial or rational), however small:
/// a distant pole or heavy weight can still move the point (#14733, #14262).
/// Rational sums use per-axis power-of-two scaling so extreme weights or
/// coordinates neither overflow nor collapse (#14225).
pub(super) fn evaluate_bspline_curve(
    t: f64,
    degree: usize,
    control_points: &[Point3<f64>],
    weights: Option<&[f64]>,
    knots: &[f64],
) -> Point3<f64> {
    // One table build for the whole curve point, not one per control point
    // (see `evaluate_bspline_surface` — same reasoning, #4901).
    let table = bspline_basis_table(degree, t, knots, control_points.len());
    if let Some(ws) = weights {
        let samples = control_points
            .iter()
            .zip(table.iter().copied())
            .enumerate()
            .filter(|(_, (_, basis))| basis.abs() > 0.0);
        let terms = samples.map(|(i, (cp, basis))| {
            (basis, 1.0, ws.get(i).copied().unwrap_or(1.0), cp)
        });
        return weighted_point(terms).0;
    }

    polynomial_point(control_points, &table)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn polynomial_point(controls: &[Point3<f64>], basis: &[f64]) -> Point3<f64> {
    let mut result = Point3::origin();
    for (cp, &value) in controls.iter().zip(basis) {
        if value.abs() > 0.0 {
            result.x += value * cp.x;
            result.y += value * cp.y;
            result.z += value * cp.z;
        }
    }
    result
}

#[cfg(test)]
#[path = "bspline_tests.rs"]
mod tests;
