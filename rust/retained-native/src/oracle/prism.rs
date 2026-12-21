// SPDX-License-Identifier: MPL-2.0
//! Place analytic source curves in a common, host-relative f64 plane.
use super::{clipping::Edge, math::*};
use ifc_lite_geometry::analytic::{AnalyticCurveSegment, AnalyticStatus, ProfileLoopKind};
use ifc_lite_processing::{AnalyticQuantitySources, ExtrusionInstance};

/// A host-relative orthonormal plane. `anchor` is a world point subtracted before any
/// frame is composed, so georeferenced translations cancel exactly instead of rounding
/// each composed profile translation at world magnitude first.
pub(super) struct Basis {
    anchor: [f64; 3],
    /// Relative to `anchor`.
    origin: [f64; 3],
    x: [f64; 3],
    y: [f64; 3],
    z: [f64; 3],
}
impl Basis {
    pub fn new(frame: &[f64; 16]) -> Option<Self> {
        Self::anchored(frame, [0.; 3])
    }
    /// The basis of one instance's profile plane, anchored at its own world translation.
    pub(super) fn for_instance(sources: &AnalyticQuantitySources, i: &ExtrusionInstance) -> Option<Self> {
        let world = i.world_from_source?;
        let anchor = [world[12], world[13], world[14]];
        Self::anchored(&profile_frame_at(sources, i, anchor)?, anchor)
    }
    fn anchored(frame: &[f64; 16], anchor: [f64; 3]) -> Option<Self> {
        if frame.iter().chain(&anchor).any(|v| !v.is_finite()) {
            return None;
        }
        let x = unit(vector(frame, [1., 0., 0.]))?;
        let z = unit(cross(x, vector(frame, [0., 1., 0.])))?;
        Some(Self {
            anchor,
            origin: transform(frame, [0.; 3]),
            x,
            y: cross(z, x),
            z,
        })
    }
    /// The absolute world origin.
    pub(super) fn origin(&self) -> [f64; 3] { std::array::from_fn(|i| self.anchor[i] + self.origin[i]) }
    pub(super) fn vector(&self, p: [f64; 3]) -> [f64; 3] {
        [dot(p, self.x), dot(p, self.y), dot(p, self.z)]
    }
    pub(super) fn point(&self, p: [f64; 3]) -> [f64; 3] {
        self.vector(sub(sub(p, self.anchor), self.origin))
    }
    /// Transform `p` by `frame` after cancelling `anchor` from `frame`'s translation,
    /// avoiding world-magnitude rounding before anchor removal (#14127).
    pub(super) fn frame_point(&self, frame: &[f64; 16], p: [f64; 3]) -> [f64; 3] {
        let mut anchored = *frame;
        for k in 0..3 {
            anchored[12 + k] -= self.anchor[k];
        }
        self.vector(sub(transform(&anchored, p), self.origin))
    }
}
/// A segment whose analytic frame is usable: [`AnalyticCurveSegment::endpoint_frame`]
/// (finite, a positive radius, a finite end angle, defined end tangents), and for an arc a
/// unit normal and x-axis at right angles. A zero or parallel axis spans no circle, so its
/// "arc" has no area and no wall, which would otherwise read as an authoritative zero.
pub(super) fn sweepable(segment: &AnalyticCurveSegment) -> bool {
    let Some(frame) = segment.endpoint_frame() else { return false };
    frame.start_tangent.is_some() && frame.end_tangent.is_some() && match segment {
        AnalyticCurveSegment::Line { .. } => true,
        AnalyticCurveSegment::Arc { normal, x_axis, sweep_angle, .. } => (dot(*normal, *normal) - 1.).abs() <= 1e-9
            && (dot(*x_axis, *x_axis) - 1.).abs() <= 1e-9 && dot(*normal, *x_axis).abs() <= 1e-9
            && *sweep_angle != 0.,
    }
}
#[derive(Clone)]
pub(super) struct Prism {
    pub loops: Vec<(bool, Vec<Edge>)>,
    pub low: f64,
    pub high: f64,
    /// Height of the profile plane (`cap(start)`); `cap(end)` is the other bound.
    pub start: f64,
}
pub(super) fn profile_frame(
    sources: &AnalyticQuantitySources,
    i: &ExtrusionInstance,
) -> Option<[f64; 16]> {
    profile_frame_at(sources, i, [0.; 3])
}
/// [`profile_frame`] with `anchor` subtracted from the world translation before composing.
fn profile_frame_at(sources: &AnalyticQuantitySources, i: &ExtrusionInstance, anchor: [f64; 3]) -> Option<[f64; 16]> {
    let s = &sources.extrusion_definitions.sources.iter().find(|s| s.key == i.source)?.source;
    let p = s.profile.as_ref()?;
    let mut world = i.world_from_source?;
    for k in 0..3 {
        world[12 + k] -= anchor[k];
    }
    Some(multiply(
        &multiply(&world, s.position_matrix.as_ref().unwrap_or(&IDENTITY)),
        p.profile_position.as_ref().unwrap_or(&IDENTITY),
    ))
}
pub(super) fn prisms(
    sources: &AnalyticQuantitySources,
    id: u32,
    basis: &Basis,
) -> Option<Vec<Prism>> {
    let instances = sources.extrusion_definitions.instances.get(&id)?;
    if instances.is_empty() {
        return None;
    }
    instances.iter().map(|i| prism(sources, i, basis)).collect()
}
fn prism(sources: &AnalyticQuantitySources, i: &ExtrusionInstance, basis: &Basis) -> Option<Prism> {
    if i.source_modified || i.status != AnalyticStatus::Complete {
        return None;
    }
    let source = &sources
        .extrusion_definitions
        .sources
        .iter()
        .find(|s| s.key == i.source)?
        .source;
    let profile = source.profile.as_ref()?;
    if profile.loops.is_empty() {
        return None;
    }
    let frame = profile_frame_at(sources, i, basis.anchor)?;
    let solid = multiply(
        &i.world_from_source?,
        source.position_matrix.as_ref().unwrap_or(&IDENTITY),
    );
    // A missing, zero, negative or non-finite depth sweeps no authored solid.
    let depth = source.depth.filter(|d| d.is_finite() && *d > 0.)?;
    let d = basis.vector(vector(&solid, source.axis_unit_vector?.map(|a| a * depth)));
    if frame.iter().any(|x| !x.is_finite())
        || !d.iter().all(|x| x.is_finite())
        || d[2] == 0.
        || d[0].abs().max(d[1].abs()) > d[2].abs() * 1e-10
    {
        return None;
    }
    // Host-relative without a round trip through absolute world coordinates: both frames
    // were composed relative to the basis anchor, so a georeferenced profile keeps its detail.
    let offset = sub(transform(&frame, [0.; 3]), basis.origin);
    let point = |p: [f64; 3]| {
        let relative = vector(&frame, p);
        basis.vector(std::array::from_fn(|k| relative[k] + offset[k]))
    };
    let z = basis.vector(offset)[2];
    // NaN fails `<=`, where `f64::max` would drop it and pass.
    let in_plane = |deviation: [f64; 3]| deviation.iter().all(|x| x.abs() <= 1e-8);
    let mut loops = Vec::new();
    for boundary in &profile.loops {
        let mut edges = Vec::new();
        for segment in &boundary.segments {
            let edge = match *segment {
                AnalyticCurveSegment::Line { start, end } => {
                    let a = point(start);
                    let b = point(end);
                    if !in_plane([a[2] - z, b[2] - z, 0.]) || !a.iter().chain(&b).all(|x| x.is_finite()) {
                        return None;
                    }
                    Edge::Line([a[0], a[1]], [b[0], b[1]])
                }
                AnalyticCurveSegment::Arc {
                    center,
                    normal,
                    x_axis,
                    radius,
                    start_angle,
                    sweep_angle,
                } => {
                    if !sweepable(segment) || sweep_angle.abs() > std::f64::consts::TAU + 1e-12 {
                        return None;
                    }
                    let c = point(center);
                    let u = basis.vector(vector(&frame, x_axis.map(|v| v * radius)));
                    let v = basis.vector(vector(&frame, cross(normal, x_axis).map(|v| v * radius)));
                    if !in_plane([c[2] - z, u[2], v[2]]) || !c.iter().chain(&u).chain(&v).all(|x| x.is_finite()) {
                        return None;
                    }
                    Edge::Arc {
                        c: [c[0], c[1]],
                        u: [u[0], u[1]],
                        v: [v[0], v[1]],
                        a: start_angle,
                        sweep: sweep_angle,
                    }
                }
            };
            edges.push(edge);
        }
        // A loop that bounds no area is no profile: never an authoritative zero volume.
        let area: f64 = edges.iter().map(Edge::integral).sum();
        if edges.is_empty() || edges.len() > 4096 || !area.is_finite() || area == 0. {
            return None;
        }
        loops.push((boundary.kind == ProfileLoopKind::Outer, edges));
    }
    // A distant instance can lose some or all of its depth in this frame.
    // Keep projection error below 1% of the 1e-6 linear volume tolerance.
    let end = z + d[2];
    if !end.is_finite() || ((end - z) - d[2]).abs() > d[2].abs() * 1e-8 {
        return None;
    }
    Some(Prism {
        loops,
        low: z.min(end),
        high: z.max(end),
        start: z,
    })
}
