// SPDX-License-Identifier: MPL-2.0
//! Owned admitted control net and surface sampling parameters.
use super::bspline::tessellate_bspline_surface;
use super::bspline_budget::{MAX_BSPLINE_DEGREE, MAX_BSPLINE_SURFACE_SAMPLE_WORK};
use super::bspline_parse::{check_weights_match, parse_control_points, parse_knot_vectors};
use super::bspline_span::SpanSurface;
use crate::{scale_segments, Error, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder};
#[derive(Debug, Clone)]
pub(crate) struct BSplinePlan {
    u_degree: usize,
    v_degree: usize,
    control_points: Vec<Vec<Point3<f64>>>,
    u_knots: Vec<f64>,
    v_knots: Vec<f64>,
    weights: Option<Vec<Vec<f64>>>,
    u_segments: usize,
    v_segments: usize,
}
impl BSplinePlan {
    pub(crate) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let Self {
            u_degree,
            v_degree,
            control_points,
            u_knots,
            v_knots,
            weights,
            u_segments,
            v_segments,
        } = self;
        // Tessellate the surface (returns None if knot data is inconsistent)
        match tessellate_bspline_surface(
            u_degree,
            v_degree,
            &control_points,
            &u_knots,
            &v_knots,
            weights.as_deref(),
            u_segments,
            v_segments,
        ) {
            Some((positions, indices)) => Ok((positions, indices)),
            None => Ok((Vec::new(), Vec::new())),
        }
    }

    /// Whether the evaluator would draw this surface at all: its knot vectors
    /// cover its control net ([`super::bspline::knots_cover_net`]). One it
    /// would not draw stays a B-spline plan and evaluates empty, as before
    /// #10590, rather than being drawn by its bounds.
    pub(crate) fn is_evaluable(&self) -> bool {
        super::bspline::knots_cover_net(
            self.u_degree,
            self.v_degree,
            &self.control_points,
            &self.u_knots,
            &self.v_knots,
        )
    }

    /// The parameter domain `(u_min, u_max, v_min, v_max)` the grid spans;
    /// `None` when [`Self::is_evaluable`] is false.
    pub(super) fn domain(&self) -> Option<(f64, f64, f64, f64)> {
        self.is_evaluable().then(|| {
            let (u, v) = (&self.u_knots, &self.v_knots);
            (u[self.u_degree], u[u.len() - self.u_degree - 1], v[self.v_degree], v[v.len() - self.v_degree - 1])
        })
    }

    /// The grid's `(u_segments, v_segments)`, which the work bound admitted.
    pub(super) fn segments(&self) -> (usize, usize) {
        (self.u_segments, self.v_segments)
    }

    /// The trim evaluator needs a rectangular net, more controls than the
    /// degree on each axis, and knots covering both axes. The untrimmed
    /// grid uses the less restrictive [`Self::is_evaluable`] check.
    pub(super) fn net(&self) -> Option<SpanSurface<'_>> {
        let columns = self.control_points.first().map_or(0, Vec::len);
        // A degree-p span indexes p + 1 consecutive controls, even at an endpoint.
        if self.control_points.len() <= self.u_degree || columns <= self.v_degree {
            return None;
        }
        let rectangular = self.control_points.iter().all(|row| row.len() == columns);
        (rectangular && self.is_evaluable()).then(|| SpanSurface {
            degrees: (self.u_degree, self.v_degree),
            control_points: &self.control_points,
            columns,
            knots: (&self.u_knots, &self.v_knots),
            weights: self.weights.as_deref(),
        })
    }

    /// Whether every point of the admitted control net lies on one plane,
    /// within a millionth of the net's size (#10590). A B-spline surface lies
    /// in the convex hull of its control points (weights are positive once
    /// admitted), so such a surface is that plane, and its face can be
    /// trimmed by its bounds like an `IfcPlane` face. The net was already
    /// bounded by [`lower_bspline`]'s work check, so these scans are too.
    pub(crate) fn is_planar(&self) -> bool {
        let points = || self.control_points.iter().flatten();
        let Some(&origin) = points().next() else {
            return false;
        };
        // The plane through the first point, the point farthest from it and
        // the point farthest from that line: the widest triangle the net offers.
        let Some(far) = points().max_by(|a, b| (*a - origin).norm().total_cmp(&(*b - origin).norm()))
        else {
            return false;
        };
        let axis = far - origin;
        let size = axis.norm();
        if !size.is_finite() || size == 0.0 {
            return false;
        }
        let Some(normal) = points()
            .map(|p| axis.cross(&(p - origin)))
            .max_by(|a, b| a.norm().total_cmp(&b.norm()))
        else {
            return false;
        };
        let normal_length = normal.norm();
        if normal_length <= size * size * 1e-9 {
            return false;
        }
        let normal = normal / normal_length;
        let tolerance = size * 1e-6;
        points().all(|p| normal.dot(&(p - origin)).abs() <= tolerance)
    }
}
pub(crate) fn lower_bspline(
    bspline: &DecodedEntity,
    decoder: &mut EntityDecoder,
    weights: Option<Vec<Vec<f64>>>,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<BSplinePlan> {
    // A degree is a non-negative integer. A missing one was read as 3 (U) or
    // 1 (V), a negative one as 0 and a fractional one truncated, each drawing
    // a surface the file does not describe (#14048).
    let degree = |value: Option<&AttributeValue>, axis: &str| {
        value
            .and_then(AttributeValue::as_int)
            .and_then(|degree| usize::try_from(degree).ok())
            .ok_or_else(|| Error::geometry(format!("BSplineSurface {axis}Degree is not a non-negative integer")))
    };
    let u_degree = degree(bspline.attr(slot::IfcBSplineSurface::U_DEGREE), "U")?;
    let v_degree = degree(bspline.attr(slot::IfcBSplineSurface::V_DEGREE), "V")?;

    // Reject a file-supplied degree far past any practical NURBS (#4901): the
    // Cox-de Boor evaluation is now memoized (`bspline_basis_table`), but a
    // huge degree still inflates its table (`O(degree * (n + degree))`) and
    // the per-sample weighted sum, and nothing legitimate needs it. This
    // fails LOUDLY (via `GeometryRouter::record_unsupported_item`, through
    // the `Err` propagated to the caller) instead of silently degrading the
    // surface, and it is a deterministic COUNT bound, not a timer, so native
    // and wasm reject the same file identically.
    if u_degree > MAX_BSPLINE_DEGREE || v_degree > MAX_BSPLINE_DEGREE {
        return Err(Error::geometry(format!(
            "BSplineSurface degree ({u_degree}, {v_degree}) exceeds the {MAX_BSPLINE_DEGREE} bound (#4901)"
        )));
    }

    // Read the control-point grid's dimensions from the RAW attribute list —
    // no `CartesianPoint` is resolved or decoded (#4901). Checking the
    // work bound against THESE, before calling `parse_control_points`,
    // means a hostile file with millions of point references is rejected
    // before paying for the decode, not after (a bound enforced only once
    // everything is already parsed and allocated is not a bound at all).
    let (raw_n_u, raw_n_v_max) = super::bspline_parse::control_point_grid_dims(bspline);
    let raw_n_v_first = bspline
        .attr(slot::IfcBSplineSurface::CONTROL_POINTS_LIST)
        .and_then(|a| a.as_list())
        .and_then(|rows| rows.first())
        .and_then(|row| row.as_list())
        .map(<[_]>::len)
        .unwrap_or(0);

    // Determine tessellation resolution based on surface complexity; scaled by quality.
    let u_segments = scale_segments(raw_n_u * 3, 8, 24, quality);
    let v_segments = if raw_n_u > 0 {
        scale_segments(raw_n_v_first * 3, 4, 24, quality)
    } else {
        scale_segments(4, 4, 24, quality)
    };

    // Bound the actual cost driver (#4901): NOT the raw control-point count
    // (a real fixture legitimately carries a 207x180 = 37,260-point patch,
    // see bspline_budget.rs) but a conservative upper bound on total work.
    // #5321 reuses axis tables and skips zero-support terms; retain the dense
    // estimate so the optimization does not change which inputs are admitted:
    // - the weighted-sum loop (`evaluate_bspline_surface`), `samples * n_u * n_v`;
    // - PLUS the per-axis basis-table build (`bspline_basis_table`), which
    //   depends on `n_u` and `n_v` INDEPENDENTLY of each other and of their
    //   product — a grid of many near-empty rows (`n_u` huge, `n_v` tiny)
    //   makes the weighted-sum term small while the U-axis table build alone
    //   is still `O(degree * n_u)` per sample point. Omitting this term let a
    //   ragged/empty-row grid slip past the bound entirely (caught in review).
    let samples = (u_segments as u64 + 1).saturating_mul(v_segments as u64 + 1);
    let n_u = raw_n_u as u64;
    let n_v = raw_n_v_max as u64;
    let deg_u = u_degree as u64;
    let deg_v = v_degree as u64;
    let weighted_sum_work = n_u.saturating_mul(n_v);
    let table_build_work = deg_u
        .saturating_mul(n_u.saturating_add(deg_u))
        .saturating_add(deg_v.saturating_mul(n_v.saturating_add(deg_v)));
    let estimated_work = samples.saturating_mul(weighted_sum_work.saturating_add(table_build_work));
    if estimated_work > MAX_BSPLINE_SURFACE_SAMPLE_WORK {
        return Err(Error::geometry(format!(
            "BSplineSurface sampling work ({estimated_work} = {samples} samples * \
             ({n_u}x{n_v} control points + degree-{u_degree}/{v_degree} basis tables)) \
             exceeds the {MAX_BSPLINE_SURFACE_SAMPLE_WORK} bound (#4901)"
        )));
    }

    // Parse control points (only now — the work bound above already passed
    // on the raw, undecoded grid dimensions).
    let mut control_points = parse_control_points(bspline, decoder)?;
    // Rebase the control net, not the samples (#5698): a B-spline is affine
    // invariant, and evaluating at national-grid magnitude would amplify the
    // basis' partition-of-unity rounding into micrometres. Exact for zero.
    for point in control_points.iter_mut().flatten() {
        point.x -= rtc.0;
        point.y -= rtc.1;
        point.z -= rtc.2;
    }

    if let Some(weights) = weights.as_deref() {
        check_weights_match(weights, &control_points)?;
    }

    // Parse knot vectors
    let (u_knots, v_knots) = parse_knot_vectors(bspline)?;

    Ok(BSplinePlan {
        u_degree,
        v_degree,
        control_points,
        u_knots,
        v_knots,
        weights,
        u_segments,
        v_segments,
    })
}
