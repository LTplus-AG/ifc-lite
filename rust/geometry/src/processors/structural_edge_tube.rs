// SPDX-License-Identifier: MPL-2.0
//! The square tube a structural curve member's edge meshes as: a section
//! framed by the member's local y and z, mitered at shared joints, and split
//! into overlapping capped pieces where one joint section cannot serve both
//! spans.
use crate::Mesh;
use nalgebra::{Point3, Vector3};

// Unit vectors closer than this sine are parallel (scale-invariant).
use crate::math::tol::PARALLEL_EPS as PARALLEL_EPSILON;

/// Corner signs (local y, local z) of the square tube section, counter-clockwise
/// about local x. Side `k` runs from corner `k` to corner `k + 1`.
const CORNERS: [(f64, f64); 4] = [(1.0, 1.0), (-1.0, 1.0), (-1.0, -1.0), (1.0, -1.0)];

/// Outward normal (local y, local z) of side `k`.
const SIDE_NORMALS: [(f64, f64); 4] = [(0.0, 1.0), (-1.0, 0.0), (0.0, -1.0), (1.0, 0.0)];

/// Largest stretch of a shared joint section along its miter (one over the
/// cosine of half the turn: a turn of about 151°).
const MAX_MITER_SCALE: f64 = 4.0;

/// Cosine of the largest turn about the span (30°) a member's frame may take
/// at a shared joint, beyond what the bend itself carries.
const MIN_JOINT_TWIST_COS: f64 = 0.866_025_403_784_438_6;

/// One span's local frame, as IFC4 defines it for `IfcStructuralCurveMember`:
/// x along the span, z in the plane of x and `Axis` orthogonal to x, and
/// y = z × x so (x, y, z) is right-handed.
#[derive(Clone, Copy)]
struct SpanFrame {
    x: Vector3<f64>,
    y: Vector3<f64>,
    z: Vector3<f64>,
}

/// A closed square tube of `half_width` along `points`, its sides facing the
/// local ±y and ±z of each span. Open paths get flat end caps. Where a shared
/// joint section cannot serve both spans ([`splits_at`]), the tube splits into
/// capped pieces, each run on by a half-width so they overlap at that joint.
pub(super) fn tube_mesh(points: &[Point3<f64>], axis: Option<Vector3<f64>>, half_width: f64) -> Mesh {
    let mut points: Vec<_> = points
        .iter()
        .copied()
        .enumerate()
        .filter_map(|(index, point)| (index == 0 || point != points[index - 1]).then_some(point))
        .collect();
    let closed = points.len() > 2 && points.first() == points.last();
    if closed {
        points.pop();
    }
    if points.len() < 2 {
        return Mesh::new();
    }

    let n = points.len();
    let span_count = if closed { n } else { n - 1 };
    let mut frames: Vec<SpanFrame> = Vec::with_capacity(span_count);
    let mut lengths: Vec<f64> = Vec::with_capacity(span_count);
    for span in 0..span_count {
        let direction = points[(span + 1) % n] - points[span];
        let Some(x) = stable_unit_direction(direction) else {
            return Mesh::new();
        };
        let frame = span_frame(x, axis.as_ref(), frames.last());
        frames.push(frame);
        lengths.push(direction.norm());
    }
    let interior = if closed { 0..n } else { 1..n - 1 };
    let splits: Vec<usize> = interior.filter(|&index| splits_at(index, &frames, &lengths, half_width)).collect();

    // Sized for the unsplit tube; a split repeats its joint and adds two caps.
    let caps = if closed { 0 } else { 2 };
    let mut mesh = Mesh::with_capacity(n * 8 + caps * 4, span_count * 24 + caps * 6);
    if closed && splits.is_empty() {
        add_tube_piece(&mut mesh, &points, &frames, true, half_width);
        return mesh;
    }
    // Every piece is open, between consecutive bounds; a closed path runs
    // from its first split once round, indexed modulo its length.
    let bounds: Vec<usize> = if closed {
        splits.iter().copied().chain([splits[0] + n]).collect()
    } else {
        [0].into_iter().chain(splits.iter().copied()).chain([n - 1]).collect()
    };
    // A piece ending at a split runs on past the joint by the reach of the
    // turn's outer corner, half_width x tan(turn / 2) (at most a half-width),
    // covering the outside of the turn its square end would leave open.
    let run_on = |joint: usize| {
        if !splits.contains(&(joint % n)) {
            return 0.0;
        }
        let cos = frames[(joint + n - 1) % n].x.dot(&frames[joint % n].x);
        let tan_half = if 1.0 + cos <= PARALLEL_EPSILON { 1.0 } else { ((1.0 - cos) / (1.0 + cos)).sqrt() };
        half_width * tan_half.min(1.0)
    };
    for piece in bounds.windows(2) {
        let mut piece_points: Vec<_> = (piece[0]..=piece[1]).map(|i| points[i % n]).collect();
        let piece_frames: Vec<_> = (piece[0]..piece[1]).map(|i| frames[i % n]).collect();
        let end = piece_points.len() - 1;
        piece_points[0] -= piece_frames[0].x * run_on(piece[0]);
        piece_points[end] += piece_frames[end - 1].x * run_on(piece[1]);
        add_tube_piece(&mut mesh, &piece_points, &piece_frames, false, half_width);
    }
    mesh
}

/// Append the tube along one piece: `frames` has one span per point pair
/// (wrapping when `closed`), mitered at every shared joint.
fn add_tube_piece(mesh: &mut Mesh, points: &[Point3<f64>], frames: &[SpanFrame], closed: bool, half_width: f64) {
    let span_count = frames.len();
    let sections: Vec<Section> =
        (0..points.len()).map(|index| section(index, points, frames, closed, half_width)).collect();
    for side in 0..4 {
        let base = mesh.vertex_count() as u32;
        for section in &sections {
            mesh.add_vertex(section.corners[side], section.normals[side]);
            mesh.add_vertex(section.corners[(side + 1) % 4], section.normals[side]);
        }
        for span in 0..span_count {
            let start = base + (span * 2) as u32;
            let end = base + (((span + 1) % points.len()) * 2) as u32;
            mesh.add_triangle(start, start + 1, end + 1);
            mesh.add_triangle(start, end + 1, end);
        }
    }
    if !closed {
        // The start cap faces -x, so it walks the corners backwards.
        let last = points.len() - 1;
        for (corners, normal) in [
            ([3, 2, 1, 0].map(|k| sections[0].corners[k]), -frames[0].x),
            (sections[last].corners, frames[span_count - 1].x),
        ] {
            let base = mesh.vertex_count() as u32;
            for corner in corners {
                mesh.add_vertex(corner, normal);
            }
            mesh.add_triangle(base, base + 1, base + 2);
            mesh.add_triangle(base, base + 2, base + 3);
        }
    }
}

/// The tube's section at one point: its four corners in [`CORNERS`] order
/// and the outward normal of each side `k` (corner `k` to corner `k + 1`).
struct Section {
    corners: [Point3<f64>; 4],
    normals: [Vector3<f64>; 4],
}

/// The section at point `index` of a piece: square to the span at an open
/// end; at a shared joint, the incoming square cut by the plane bisecting
/// the two spans, an exact miter when the frame is carried across the bend
/// (a residual twist, bounded by [`splits_at`], runs along the outgoing span).
fn section(index: usize, points: &[Point3<f64>], frames: &[SpanFrame], closed: bool, half_width: f64) -> Section {
    let side_normal = |frame: &SpanFrame, k: usize| frame.y * SIDE_NORMALS[k].0 + frame.z * SIDE_NORMALS[k].1;
    let point = points[index];
    if !closed && (index == 0 || index == frames.len()) {
        let frame = &frames[index.min(frames.len() - 1)];
        return Section {
            corners: CORNERS.map(|(sy, sz)| point + (frame.y * sy + frame.z * sz) * half_width),
            normals: [0, 1, 2, 3].map(|k| side_normal(frame, k)),
        };
    }
    let (before, after) = (&frames[(index + frames.len() - 1) % frames.len()], &frames[index]);
    let Some(offsets) = mitered_offsets(before, after, half_width) else {
        // An unmitered joint is split (`splits_at`); degrade, never abort.
        debug_assert!(false, "an unmitered joint reached `section`");
        return section(0, &[point], std::slice::from_ref(before), false, half_width);
    };
    Section {
        corners: offsets.map(|offset| point + offset),
        normals: [0, 1, 2, 3].map(|k| {
            let incoming = side_normal(before, k);
            (incoming + side_normal(after, k)).try_normalize(PARALLEL_EPSILON).unwrap_or(incoming)
        }),
    }
}

pub(super) fn stable_unit_direction(direction: Vector3<f64>) -> Option<Vector3<f64>> {
    // Scaling by the largest component before taking the norm avoids both
    // squaring underflow for subnormal/tiny spans and overflow for huge ones.
    // Consecutive exact duplicates were removed above, so zero is genuinely
    // degenerate; returning None keeps the frame arrays aligned with spans.
    let scale = direction
        .x
        .abs()
        .max(direction.y.abs())
        .max(direction.z.abs());
    if scale == 0.0 || !direction.iter().all(|c| c.is_finite()) {
        return None;
    }
    let scaled = direction / scale;
    Some(scaled / scaled.norm())
}

/// `vector` with its component along the unit `x` removed, normalized; `None`
/// when the two are parallel.
fn reject(vector: &Vector3<f64>, x: &Vector3<f64>) -> Option<Vector3<f64>> {
    (vector - x * vector.dot(x)).try_normalize(PARALLEL_EPSILON)
}

/// `vector` turned by the rotation that takes unit `from` to unit `to`
/// (Rodrigues, trig-free so positions stay byte-identical across targets);
/// `None` when they point opposite ways and no single rotation is defined.
fn transport(vector: &Vector3<f64>, from: &Vector3<f64>, to: &Vector3<f64>) -> Option<Vector3<f64>> {
    let cos = from.dot(to);
    if cos <= -1.0 + PARALLEL_EPSILON {
        return None;
    }
    let axis = from.cross(to);
    Some(vector * cos + axis.cross(vector) + axis * (axis.dot(vector) / (1.0 + cos)))
}

/// The span's frame: z from `Axis` when it is not parallel to the span, else
/// the previous span's z turned with the span (parallel transport, so a
/// curved member does not twist), else the default: the frame's Z, or X for
/// a span along Z.
///
/// After the first span an `Axis` frame takes, of its four quarter turns
/// about x (the same square, sides still facing ±y and ±z), the one nearest
/// the previous frame carried across the bend, so the tube does not twist
/// when the projected `Axis` crosses over.
fn span_frame(x: Vector3<f64>, axis: Option<&Vector3<f64>>, previous: Option<&SpanFrame>) -> SpanFrame {
    if let Some(z) = axis.and_then(|axis| reject(axis, &x)) {
        let y = z.cross(&x);
        let Some(previous) = previous else {
            return SpanFrame { x, y, z };
        };
        let carried = |v: &Vector3<f64>| transport(v, &previous.x, &x).unwrap_or(*v);
        let (carried_y, carried_z) = (carried(&previous.y), carried(&previous.z));
        let (y, z) = [(y, z), (z, -y), (-y, -z), (-z, y)]
            .into_iter()
            .max_by(|a, b| {
                let score = |(y, z): &(Vector3<f64>, Vector3<f64>)| carried_y.dot(y) + carried_z.dot(z);
                score(a).total_cmp(&score(b))
            })
            .expect("four candidates");
        return SpanFrame { x, y, z };
    }
    // On a reversal there is no rotation to carry z by; z is still square to
    // the reversed span. Z fails only for a span along Z, where X holds.
    let z = previous
        .and_then(|previous| reject(&transport(&previous.z, &previous.x, &x).unwrap_or(previous.z), &x))
        .or_else(|| reject(&Vector3::z(), &x))
        .or_else(|| reject(&Vector3::x(), &x))
        .unwrap_or_else(Vector3::x); // unreachable: no unit span is parallel to both Z and X
    SpanFrame { x, y: z.cross(&x), z }
}

/// The four corner offsets of the incoming square cut by the plane bisecting
/// the two spans at a joint, in [`CORNERS`] order; `None` when the turn is so
/// sharp the miter would run over [`MAX_MITER_SCALE`] half-widths (a fold,
/// or a reversal with no bisector at all).
fn mitered_offsets(before: &SpanFrame, after: &SpanFrame, half_width: f64) -> Option<[Vector3<f64>; 4]> {
    let bisector = (before.x + after.x).try_normalize(PARALLEL_EPSILON)?;
    let cos_half = before.x.dot(&bisector);
    (cos_half * MAX_MITER_SCALE >= 1.0).then(|| {
        CORNERS.map(|(sy, sz)| {
            let corner = (before.y * sy + before.z * sz) * half_width;
            corner - before.x * (corner.dot(&bisector) / cos_half)
        })
    })
}

/// Whether the tube splits at interior joint `index`: no shared section
/// serves both spans when the miter is refused ([`mitered_offsets`]), when
/// the frame twists about the span there (an `Axis` frame turning past
/// [`MIN_JOINT_TWIST_COS`]), or when a mitered corner reaches past half an
/// adjacent span (a short leg after a bend would turn inside out).
fn splits_at(index: usize, frames: &[SpanFrame], lengths: &[f64], half_width: f64) -> bool {
    let previous = (index + frames.len() - 1) % frames.len();
    let (before, after) = (&frames[previous], &frames[index]);
    let Some(offsets) = mitered_offsets(before, after, half_width) else {
        return true;
    };
    if transport(&before.z, &before.x, &after.x).is_none_or(|z| z.dot(&after.z) < MIN_JOINT_TWIST_COS) {
        return true;
    }
    offsets.into_iter().any(|offset| {
        offset.dot(&before.x).abs() > lengths[previous] / 2.0 || offset.dot(&after.x).abs() > lengths[index] / 2.0
    })
}
