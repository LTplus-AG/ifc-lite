// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A face on a surface that turns round an axis: a cylinder, cone, sphere,
//! torus or surface of revolution.
//!
//! The face is meshed between the points its edges were divided into, taken
//! as they are, so it meets the faces it shares those edges with point for
//! point. Its loops are laid out in the surface's parameters `(u, v)`, the
//! angle round the axis and the way along the profile (`sheet_rings`), and
//! the region between them is triangulated there (`sheet_mesh`). Points inside
//! are added only where the profile is curved: along `v` a cylinder or a cone
//! is straight, so the edge points alone carry its shape.
//!
//! Loops that bound no region of the surface (one wound round a cylinder
//! alone, loops that cross) leave the parameter rectangle they span, and the
//! face is counted as untrimmed.

use super::bounds::{noting_refusal, read_bounds};
use super::conics::arc_segments;
use super::parametric::{Basis, Elementary};
use super::plan::FaceGeometry;
use super::sheet_mesh::{triangulate, Sheet};
use super::sheet_rings::{place, spanned, Domain, Pole, SheetPoint};
use crate::math::tol;
use crate::{Error, Point2, Point3, Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use nalgebra::{Matrix4, Vector3};
use std::f64::consts::{FRAC_PI_2, TAU};

/// The line that is turned round the axis.
#[derive(Debug, Clone)]
pub(super) enum Profile {
    Elementary(Elementary),
    /// `(radius, height)` samples, and the length of the profile up to each.
    Sampled(Vec<[f64; 2]>, Vec<f64>),
}

/// The surface: its profile and the frame whose third column is the axis.
#[derive(Debug, Clone)]
pub(super) struct Turned {
    profile: Profile,
    frame: Matrix4<f64>,
}

impl Turned {
    /// The elementary `surface`; `None` when it is a plane or no elementary
    /// surface.
    pub(super) fn lower(surface: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Option<Self>> {
        Ok(match Basis::lower(surface, decoder)? {
            Basis::Elementary(Elementary::Plane, _) | Basis::Swept(_) => None,
            Basis::Elementary(kind, frame) => Some(Self { profile: Profile::Elementary(kind), frame }),
        })
    }

    /// The surface a line through `samples` (`(radius, height)` round the axis
    /// of `frame`) sweeps.
    pub(super) fn sampled(samples: Vec<[f64; 2]>, frame: Matrix4<f64>) -> Self {
        let mut length = 0.0;
        let lengths = (0..samples.len())
            .map(|k| {
                let last = samples[k.saturating_sub(1)];
                length += (samples[k][0] - last[0]).hypot(samples[k][1] - last[1]);
                length
            })
            .collect();
        Self { profile: Profile::Sampled(samples, lengths), frame }
    }

    fn period(&self) -> [Option<f64>; 2] {
        let along = match &self.profile {
            Profile::Elementary(Elementary::Torus(..)) => Some(TAU),
            Profile::Sampled(samples, lengths) => {
                let (first, last, length) = (samples[0], samples[samples.len() - 1], lengths[lengths.len() - 1]);
                let gap = (first[0] - last[0]).hypot(first[1] - last[1]);
                (gap <= tol::ARC_COINCIDENT_REL * length).then_some(length)
            }
            Profile::Elementary(_) => None,
        };
        [Some(TAU), along]
    }

    /// Where the profile meets the axis below and above, and `v` there.
    fn poles(&self) -> [Option<Pole>; 2] {
        let pole = |v: f64, z: f64| Some(Pole { v, xyz: self.frame.transform_point(&Point3::new(0.0, 0.0, z)) });
        match &self.profile {
            Profile::Elementary(Elementary::Sphere(r)) => [pole(-FRAC_PI_2, -r), pole(FRAC_PI_2, *r)],
            Profile::Elementary(Elementary::Cone(r, angle)) => [pole(-r / angle.sin(), -r / angle.tan()), None],
            Profile::Elementary(_) => [None, None],
            Profile::Sampled(samples, lengths) => {
                let widest = samples.iter().map(|s| s[0]).fold(0.0, f64::max);
                [0, samples.len() - 1].map(|k| {
                    let [radius, z] = samples[k];
                    if radius <= tol::ARC_COINCIDENT_REL * widest { pole(lengths[k], z) } else { None }
                })
            }
        }
    }

    /// The extent of the whole surface; `None` when it has no end.
    fn whole(&self) -> Option<[[f64; 2]; 2]> {
        let along = match &self.profile {
            Profile::Elementary(Elementary::Sphere(_)) => [-FRAC_PI_2, FRAC_PI_2],
            Profile::Elementary(Elementary::Torus(..)) => [0.0, TAU],
            Profile::Elementary(_) => return None,
            Profile::Sampled(_, lengths) => [0.0, lengths[lengths.len() - 1]],
        };
        Some([[0.0, TAU], along])
    }

    fn point(&self, [u, v]: [f64; 2]) -> Point3<f64> {
        let local = match &self.profile {
            Profile::Elementary(kind) => kind.point(u, v),
            Profile::Sampled(samples, lengths) => {
                let k = lengths.partition_point(|&length| length <= v).clamp(1, samples.len() - 1);
                let span = lengths[k] - lengths[k - 1];
                let t = if span > 0.0 { ((v - lengths[k - 1]) / span).clamp(0.0, 1.0) } else { 0.0 };
                let [radius, z] = [0, 1].map(|axis| samples[k - 1][axis] + (samples[k][axis] - samples[k - 1][axis]) * t);
                Point3::new(radius * u.cos(), radius * u.sin(), z)
            }
        };
        self.frame.transform_point(&local)
    }

    /// `point` in the frame of the axis.
    fn local(&self, point: &Point3<f64>) -> Vector3<f64> {
        self.frame.fixed_view::<3, 3>(0, 0).transpose() * (point.coords - self.frame.fixed_view::<3, 1>(0, 3))
    }

    fn radius(&self, point: &Point3<f64>) -> f64 {
        let local = self.local(point);
        local.x.hypot(local.y)
    }

    /// Where the surface is nearest to `local`, in the parameters.
    fn project(&self, local: Vector3<f64>) -> [f64; 2] {
        match &self.profile {
            Profile::Elementary(kind) => kind.project(local),
            Profile::Sampled(samples, lengths) => {
                [local.y.atan2(local.x), nearest(samples, lengths, [local.x.hypot(local.y), local.z])]
            }
        }
    }

    /// The length of one unit of `v`.
    fn unit_along(&self) -> f64 {
        match &self.profile {
            Profile::Elementary(Elementary::Sphere(r) | Elementary::Torus(_, r)) => *r,
            _ => 1.0,
        }
    }

    /// The `v` lines strictly inside `range` that a mesh needs to follow the
    /// profile.
    fn rows(&self, range: [f64; 2], quality: TessellationQuality) -> Vec<f64> {
        match &self.profile {
            Profile::Elementary(Elementary::Sphere(_) | Elementary::Torus(..)) => steps(range, quality),
            Profile::Elementary(_) => Vec::new(),
            Profile::Sampled(_, lengths) => {
                let length = lengths[lengths.len() - 1];
                let laps = if self.period()[1].is_some() {
                    (range[0] / length).floor() as i64..=(range[1] / length).ceil() as i64
                } else {
                    0..=0
                };
                let gap = tol::ARC_COINCIDENT_REL * length;
                let lines = laps.flat_map(|lap| lengths[..lengths.len() - 1].iter().map(move |s| s + lap as f64 * length));
                let mut rows: Vec<f64> = lines.filter(|v| v - range[0] > gap && range[1] - v > gap).collect();
                rows.dedup_by(|a, b| *a - *b <= gap);
                rows
            }
        }
    }
}

/// The length along the profile up to its point nearest to `p`.
fn nearest(samples: &[[f64; 2]], lengths: &[f64], p: [f64; 2]) -> f64 {
    let mut best = (f64::INFINITY, 0.0);
    for k in 1..samples.len() {
        let (a, b) = (samples[k - 1], samples[k]);
        let (e, r) = ([b[0] - a[0], b[1] - a[1]], [p[0] - a[0], p[1] - a[1]]);
        let t = ((r[0] * e[0] + r[1] * e[1]) / (e[0] * e[0] + e[1] * e[1]).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
        let distance = (r[0] - e[0] * t).hypot(r[1] - e[1] * t);
        if distance < best.0 {
            best = (distance, lengths[k - 1] + (lengths[k] - lengths[k - 1]) * t);
        }
    }
    best.1
}

/// The angles strictly inside `range` at which a circle edge over it is
/// divided.
fn steps([low, high]: [f64; 2], quality: TessellationQuality) -> Vec<f64> {
    let n = arc_segments(high - low, quality);
    (1..n).map(|k| low + (high - low) * k as f64 / n as f64).collect()
}

/// A face on a [`Turned`] surface: its loops as divided, in file coordinates.
#[derive(Debug, Clone)]
pub(super) struct TurnedPlan {
    surface: Turned,
    rings: Vec<Vec<Point3<f64>>>,
    /// Whether a loop runs counter-clockwise round the face seen along
    /// Su x Sv, by the face's `SameSense`.
    ccw: bool,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
    face_id: u32,
}

/// The face, read; its loops may be none when the surface is closed by itself.
pub(super) fn lower_turned(
    face: &DecodedEntity,
    surface: Turned,
    ccw: bool,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<FaceGeometry> {
    let rings: Vec<_> = read_bounds(face, decoder, quality)?.into_iter().map(|(_, ring)| ring).collect();
    if rings.iter().flatten().any(|p| !p.coords.iter().all(|c| c.is_finite())) {
        return noting_refusal(face, Err(Error::geometry("a loop point is not finite")));
    }
    if rings.is_empty() && surface.whole().is_none() {
        return Ok(FaceGeometry::Empty);
    }
    Ok(FaceGeometry::Turned(Box::new(TurnedPlan { surface, rings, ccw, quality, rtc, face_id: face.id })))
}

impl TurnedPlan {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let domain = Domain {
            period: self.surface.period(),
            poles: self.surface.poles(),
            ccw: self.ccw,
            quality: self.quality,
        };
        let trimmed = match self.surface.whole() {
            // A closed surface without loops is all of it.
            Some(whole) if self.rings.is_empty() => self.mesh(&[self.rectangle(whole)]),
            _ => place(self.project(), &domain).and_then(|rings| self.mesh(&rings)),
        };
        let (points, indices) = match trimmed {
            Some(mesh) => mesh,
            None => {
                super::note_untrimmed_face(self.face_id, self.rings.len());
                self.mesh(&[self.rectangle(spanned(&self.project(), &domain))])
                    .ok_or_else(|| Error::geometry("a face on a turned surface has no area"))?
            }
        };
        let mut positions = Vec::with_capacity(points.len() * 3);
        for point in points {
            super::parametric::push(&mut positions, point, self.rtc)?;
        }
        Ok((positions, indices))
    }

    /// Every loop in the parameters.
    fn project(&self) -> Vec<Vec<SheetPoint>> {
        let has_poles = self.surface.poles().iter().any(Option::is_some);
        let reach = |p: &Point3<f64>| self.surface.radius(p);
        let widest = if has_poles { self.rings.iter().flatten().map(reach).fold(0.0, f64::max) } else { 0.0 };
        let place = |&xyz: &Point3<f64>| {
            let pole = has_poles && self.surface.radius(&xyz) <= tol::ARC_COINCIDENT_REL * widest;
            SheetPoint { uv: self.surface.project(self.surface.local(&xyz)), xyz, pole }
        };
        self.rings.iter().map(|ring| ring.iter().map(place).collect()).collect()
    }

    /// The outline of a parameter rectangle, divided as an edge along each
    /// side would be. A side one period past the other repeats its points.
    fn rectangle(&self, range: [[f64; 2]; 2]) -> Vec<SheetPoint> {
        let period = self.surface.period();
        let poles = self.surface.poles();
        let at = |uv: [f64; 2]| {
            let mut on = uv;
            for axis in 0..2 {
                let full = period[axis].is_some_and(|p| range[axis][1] - range[axis][0] >= p * (1.0 - tol::PARAM_EPS));
                if full && uv[axis] == range[axis][1] {
                    on[axis] = range[axis][0];
                }
            }
            let pole = poles.iter().flatten().find(|pole| (pole.v - uv[1]).abs() <= tol::PARAM_EPS * pole.v.abs());
            SheetPoint { uv, xyz: pole.map_or_else(|| self.surface.point(on), |pole| pole.xyz), pole: false }
        };
        let [[u0, u1], [v0, v1]] = range;
        let (us, vs) = (steps(range[0], self.quality), self.surface.rows(range[1], self.quality));
        let mut ring = vec![at([u0, v0])];
        ring.extend(us.iter().map(|&u| at([u, v0])));
        ring.push(at([u1, v0]));
        ring.extend(vs.iter().map(|&v| at([u1, v])));
        ring.push(at([u1, v1]));
        ring.extend(us.iter().rev().map(|&u| at([u, v1])));
        ring.push(at([u0, v1]));
        ring.extend(vs.iter().rev().map(|&v| at([u0, v])));
        ring
    }

    fn mesh(&self, rings: &[Vec<SheetPoint>]) -> Option<(Vec<Point3<f64>>, Vec<u32>)> {
        let [us, vs] = extent(rings);
        let mut rows = self.surface.rows(vs, self.quality);
        // Along a straight profile the edge points carry the shape, unless
        // the file gives an edge that cuts across the curve as a chord.
        if rows.is_empty() && self.has_chord(rings) {
            rows.push(vs[0].midpoint(vs[1]));
        }
        let columns = if rows.is_empty() { Vec::new() } else { steps(us, self.quality) };
        let radii = rings.iter().flatten().map(|p| self.surface.radius(&p.xyz));
        let radius = radii.sum::<f64>() / rings.iter().map(Vec::len).sum::<usize>().max(1) as f64;
        // Between two rows the surface is straight along `v`, so a triangle
        // may be as long as it likes there but not wide: laid out flat, no
        // such strip is higher than one segment of the circle is wide. The
        // corner nearest round the axis is then the one Delaunay picks, also
        // beside a hole whose upright side has no points of its own.
        let highest = radius * TAU / arc_segments(TAU, self.quality) as f64;
        let mut lines = vec![(vs[0], 0.0)];
        for &v in rows.iter().chain([&vs[1]]) {
            let (last, height) = lines[lines.len() - 1];
            lines.push((v, height + ((v - last) * self.surface.unit_along()).min(highest)));
        }
        let height = |v: f64| {
            let k = lines.partition_point(|line| line.0 <= v).clamp(1, lines.len() - 1);
            let ((v0, h0), (v1, h1)) = (lines[k - 1], lines[k]);
            h0 + (h1 - h0) * ((v - v0) / (v1 - v0).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0)
        };
        let flat = |[u, v]: [f64; 2]| Point2::new((u - us[0]) * radius, height(v));
        triangulate(rings, &Sheet { columns, rows, flat: &flat, point: &|uv| self.surface.point(uv) })
    }

    /// Whether an edge turns further than one and a half segments of a circle.
    fn has_chord(&self, rings: &[Vec<SheetPoint>]) -> bool {
        let most = 1.5 * TAU / arc_segments(TAU, self.quality) as f64;
        rings.iter().any(|ring| {
            let next = ring.iter().cycle().skip(1);
            ring.iter().zip(next).any(|(a, b)| (b.uv[0] - a.uv[0]).abs() > most && a.xyz != b.xyz)
        })
    }
}

fn extent(rings: &[Vec<SheetPoint>]) -> [[f64; 2]; 2] {
    [0, 1].map(|axis| {
        rings.iter().flatten().fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], p| {
            [low.min(p.uv[axis]), high.max(p.uv[axis])]
        })
    })
}
