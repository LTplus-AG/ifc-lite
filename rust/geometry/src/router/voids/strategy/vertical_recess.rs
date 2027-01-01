// SPDX-License-Identifier: MPL-2.0
//! #14853. Clip a vertical, tilted rectangular recess against a single
//! wall face. A recess can also reach the wall top. Construct both rims
//! from the same corners so neither diagonal crosses the layer interface.

use super::super::{admission, prism_cut::interface_patch, CutterKind, VoidContext};
use crate::kernel::mesh_bridge::SNAP_GRID as G;
use crate::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use crate::{Mesh, Point3, TessellationQuality, Vector3};

type V = Vector3<f64>;

/// Recover the two matching horizontal rings, never the bounds of a
/// nonrectangular solid. All later searches are over at most six points.
fn ring<const N: usize>(mesh: &Mesh) -> Option<([V; N], f64, f64)> {
    let (lo, hi) = mesh.bounds();
    let mut points = Vec::new();
    for &i in &mesh.indices {
        let p = V::from(std::array::from_fn::<_, 3, _>(|k| {
            f64::from(mesh.positions[3 * i as usize + k])
        }));
        if !points.contains(&p) {
            points.push(p);
            if points.len() > 2 * N {
                return None;
            }
        }
    }
    let bottom = f64::from(lo.z);
    let top = f64::from(hi.z);
    let base: [V; N] = points
        .iter()
        .copied()
        .filter(|p| p.z == bottom)
        .collect::<Vec<_>>()
        .try_into()
        .ok()?;
    base.iter()
        .all(|p| points.contains(&V::new(p.x, p.y, top)))
        .then_some((base, bottom, top))
}

pub(super) fn cut(host: &Mesh, ctx: &VoidContext, quality: TessellationQuality) -> Option<Mesh> {
    let [CutterKind::DiagonalRectangular(_, frame)] = ctx.openings.as_slice() else {
        return None;
    };
    if host.indices.len() != 72 || frame.aligned_bodies.is_some() {
        return None;
    }
    let CutterKind::DiagonalRectangular(tool, _) = ctx.openings[0].translated(host.origin) else {
        return None;
    };
    let floor = admission::min_opening_volume(quality);
    if tool.indices.len() != 36
        || EdgeLedger::closed_shell_ranges(&tool)?.len() != 1
        || signed_volume(&tool).abs() < floor
    {
        return None;
    }
    crate::resource::check_current().ok()?;
    let (profile, bottom, top) = ring::<4>(&tool)?;
    let Some(skin) = interface_patch::without_shared_quad(host) else {
        return super::super::flat_contact::split_recess(host, ctx)
            .then(|| short_finish(host, profile, bottom, top))
            .flatten();
    };
    let (wall, low, high) = ring::<6>(&skin)?;
    if bottom <= low || top > high || top <= bottom {
        return None;
    }
    let area = |q: [V; 4]| (q[2] - q[0]).cross(&(q[3] - q[1])).z * 0.5;
    for &left in &wall {
        for &right in &wall {
            let Some(u) = (right - left).try_normalize(G) else {
                continue;
            };
            let n = V::new(-u.y, u.x, 0.);
            let depth = |p: V| (left - p).dot(&n);
            let along = |p: V| (p - left).dot(&u);
            let width = along(right);
            // Each end must have a back, an interface and a front
            // corner, at the same three depths as the opposite end.
            let mut ends = wall;
            crate::shared_sort::stable_sort_by_dyn(&mut ends, &|a, b| depth(*b).total_cmp(&depth(*a)));
            let thick = depth(ends[0]);
            if thick <= G
                || thick >= width
                || (depth(ends[1]) - thick).abs() > G
                || (depth(ends[2]) - depth(ends[3])).abs() > G
                || depth(ends[3]) <= G
                || depth(ends[2]) >= thick - G
                || depth(ends[4]).abs() > G
                || depth(ends[5]).abs() > G
            {
                continue;
            }
            for pair in ends.chunks_exact_mut(2) {
                if along(pair[0]) > along(pair[1]) {
                    pair.swap(0, 1);
                }
            }
            if ends
                .chunks_exact(2)
                .any(|p| along(p[0]).abs() > G || (along(p[1]) - width).abs() > G)
                || profile
                    .iter()
                    .any(|&p| along(p) <= G || along(p) >= width - G || depth(p) >= thick - G)
            {
                continue;
            }
            let outer = [ends[0], ends[1], right, left];
            let mut inner = profile;
            crate::shared_sort::stable_sort_by_dyn(&mut inner, &|a, b| along(*a).total_cmp(&along(*b)));
            if depth(inner[0]) < depth(inner[1]) {
                inner.swap(0, 1);
            }
            if depth(inner[2]) < depth(inner[3]) {
                inner.swap(2, 3);
            }
            // Both rings run counterclockwise from the back left.
            let mut inner = [inner[0], inner[2], inner[3], inner[1]];
            let span = along(inner[1]) - along(inner[0]);
            let slope = depth(inner[0]) - depth(inner[1]);
            if span <= G
                || slope.abs() < G
                || slope.abs() >= span * 1.0_f64.to_radians().tan()
                || (depth(inner[3]) - depth(inner[2]) - slope).abs() > G
                || depth(inner[3]).abs().min(depth(inner[2]).abs()) > G / 2.0
            {
                continue;
            }
            if (area(outer) * (high - low) - signed_volume(host)).abs() > G * width * (high - low)
                || (area(inner) * (top - bottom) - signed_volume(&tool).abs()).abs()
                    > G * span * (top - bottom)
            {
                continue;
            }
            let open = depth(inner[2]).min(depth(inner[3])) < -G;
            let near = depth(inner[0]);
            let far = depth(inner[1]);
            if open && near > G && far < -G && depth(inner[3]).abs() <= G / 2.0 {
                // The floor exits through the face before the far jamb.
                // Use the same tip on the wall rim, floor and reveal.
                let tip = inner[0] + (inner[1] - inner[0]) * (near / (near - far));
                inner[1] = tip;
                inner[2] = tip;
                let jamb = inner[3];
                inner[3] = jamb + (inner[0] - jamb) * (depth(jamb) / (depth(jamb) - near));
            } else if near.min(far) <= G {
                continue;
            } else if open {
                for (i, j) in [(3, 0), (2, 1)] {
                    let d = depth(inner[i]);
                    if d > G / 2.0 || depth(inner[j]) - d <= G {
                        return None;
                    }
                    // Intersect the jamb with the face, retaining the
                    // floor corner and the cutter's actual depth axis.
                    let offset = (inner[j] - inner[i]) * (d / (d - depth(inner[j])));
                    inner[i] += offset;
                }
            } else {
                if top != high {
                    continue;
                }
                // Retain the outer wedge at the top. Keep the same stored
                // translation bound as the fully enclosed cavity.
                let shift = n * (depth(inner[2]).min(depth(inner[3])) - G / 4.0);
                for p in &mut inner {
                    let moved = (*p + shift).map(|x| f64::from(x as f32));
                    if (moved - *p).norm() >= G
                        || (moved - *p - shift).norm() > G / 16.0
                        || depth(moved) <= 0.0
                    {
                        return None;
                    }
                    *p = moved;
                }
            }
            let expected = area(outer) * (high - low) - area(inner) * (top - bottom);
            let mesh = boundary(outer, inner, high, top, open)?;
            let tolerance = G * width * (high - low);
            return checked(host, mesh, expected, tolerance, Degenerate::Reject);
        }
    }
    None
}

fn quad(mesh: &mut Mesh, mut q: [V; 4], normal: V) -> Option<()> {
    // A tapered ring has one collapsed edge at the intersection.
    for j in 0..4 {
        if q[j] == q[(j + 1) % 4] {
            q.rotate_left((j + 1) % 4);
            return triangle(mesh, [q[0], q[1], q[2]], normal);
        }
    }
    // A taper can make one of the rim quads concave. Choose its interior diagonal.
    for _ in 0..2 {
        let [a, b, c, d] = q;
        let first = (b - a).cross(&(c - a));
        let second = (c - a).cross(&(d - a));
        if first.dot(&normal) > 0. && second.dot(&normal) > 0. {
            let start = mesh.vertex_count() as u32;
            let unit = (first + second).try_normalize(0.)?;
            for p in q {
                mesh.add_vertex(Point3::from(p), unit);
            }
            mesh.add_triangle(start, start + 1, start + 2);
            mesh.add_triangle(start, start + 2, start + 3);
            return Some(());
        }
        q.rotate_left(1);
    }
    None
}

fn rim(mesh: &mut Mesh, outer: [V; 4], inner: [V; 4], normal: V, notch: bool) -> Option<()> {
    for j in 0..4 {
        if j == 2 && notch {
            continue;
        }
        let k = (j + 1) % 4;
        quad(mesh, [outer[j], outer[k], inner[k], inner[j]], normal)?;
    }
    Some(())
}

fn boundary(a: [V; 4], b: [V; 4], high: f64, top: f64, open: bool) -> Option<Mesh> {
    let mut mesh = Mesh::new();
    let up = V::z();
    let c = a.map(|p| V::new(p.x, p.y, high));
    let d = b.map(|p| V::new(p.x, p.y, top));
    quad(&mut mesh, [a[3], a[2], a[1], a[0]], -up)?;
    quad(&mut mesh, b, up)?;
    if top == high {
        rim(&mut mesh, c, d, up, open)?;
    } else {
        quad(&mut mesh, c, up)?;
        quad(&mut mesh, [d[3], d[2], d[1], d[0]], -up)?;
    }
    for j in 0..4 {
        let k = (j + 1) % 4;
        let face = [a[j], a[k], c[k], c[j]];
        let out = (a[k] - a[j]).cross(&up);
        if j == 2 && open {
            rim(&mut mesh, face, [b[j], b[k], d[k], d[j]], out, top == high)?;
        } else {
            quad(&mut mesh, face, out)?;
            if b[j] == b[k] {
                continue;
            }
            quad(
                &mut mesh,
                [b[k], b[j], d[j], d[k]],
                (b[j] - b[k]).cross(&up),
            )?;
        }
    }
    Some(mesh)
}

fn triangle(mesh: &mut Mesh, [a, b, c]: [V; 3], normal: V) -> Option<()> {
    let unit = (b - a).cross(&(c - a)).try_normalize(0.)?;
    if unit.dot(&normal) <= 0. {
        return None;
    }
    let start = mesh.vertex_count() as u32;
    for p in [a, b, c] {
        mesh.add_vertex(Point3::from(p), unit);
    }
    mesh.add_triangle(start, start + 1, start + 2);
    Some(())
}

/// The short finish ends at the jamb. A turned cutter can shave a
/// triangular strip from that end without entering the underlying core.
/// Require matching corners and the other two tool corners beyond the end.
fn short_finish(host: &Mesh, profile: [V; 4], bottom: f64, top: f64) -> Option<Mesh> {
    use super::super::aligned_bodies::shell;
    let ranges = EdgeLedger::closed_shell_ranges(host)?;
    let [a, b] = ranges.as_slice() else {
        return None;
    };
    if a.len() != 36 || b.len() != 36 {
        return None;
    }
    for (layer, other) in [(a, b), (b, a)] {
        let finish = shell(host, &host.indices[layer.clone()]);
        let core = shell(host, &host.indices[other.clone()]);
        let (corners, low, high) = ring::<4>(&finish)?;
        if bottom <= low || top >= high || top <= bottom {
            continue;
        }
        let section = corners.map(|p| V::new(p.x, p.y, bottom));
        for &end in &section {
            if !profile.contains(&end) {
                continue;
            }
            for &start in &section {
                let Some(u) = (end - start).try_normalize(G) else {
                    continue;
                };
                let n = V::new(-u.y, u.x, 0.);
                let depth = |p: V| (p - end).dot(&n);
                let width = (end - start).norm();
                let thick = section.iter().map(|&p| depth(p)).fold(0.0, f64::max);
                let front = end + n * thick;
                if thick <= G
                    || thick >= width
                    || !section.contains(&front)
                    || !section.contains(&(start + n * thick))
                    || (signed_volume(&finish) - width * thick * (high - low)).abs()
                        > G * width * (high - low)
                    || core
                        .positions
                        .chunks_exact(3)
                        .any(|p| depth(V::new(p[0] as f64, p[1] as f64, bottom)) > 0.)
                {
                    continue;
                }
                let mut tool = profile;
                let along = |p: V| (p - end).dot(&u);
                crate::shared_sort::stable_sort_by_dyn(&mut tool, &|a, b| along(*a).total_cmp(&along(*b)));
                let trim = -along(tool[0]);
                if tool[1] != end
                    || along(tool[2]) <= G
                    || depth(tool[2]).min(depth(tool[3])) < 0.
                    || (depth(tool[0]) - thick).abs() > G / 16.0
                    || trim <= G
                    || trim >= width
                    || trim >= thick * 1.0_f64.to_radians().tan()
                {
                    continue;
                }
                let base = [start, end, front, start + n * thick];
                let mut result = bevel(base, u * trim, low, high, top)?;
                result.origin = host.origin;
                result.merge(&core);
                let expected = signed_volume(host) - 0.5 * trim * thick * (top - bottom);
                let tol = G / 16.0 * thick * (top - bottom);
                return checked(host, result, expected, tol, Degenerate::SkipTriangle);
            }
        }
    }
    None
}

/// Only the middle band loses material. Each ledge closes with one
/// triangle, which collapses harmlessly when the trim rounds to zero.
fn bevel(ring: [V; 4], trim: V, low: f64, high: f64, top: f64) -> Option<Mesh> {
    let mut mesh = Mesh::new();
    let at = |z| ring.map(|p| V::new(p.x, p.y, z));
    let mut middle = ring;
    middle[2] -= trim;
    let mut upper = at(top);
    upper[2] -= trim;
    let up = V::z();
    let [a, b, c, d] = at(low);
    quad(&mut mesh, [d, c, b, a], -up)?;
    quad(&mut mesh, at(high), up)?;
    for (base, cap) in [(at(low), ring), (middle, upper), (at(top), at(high))] {
        for j in 0..4 {
            let k = (j + 1) % 4;
            let normal = (base[k] - base[j]).cross(&up);
            let mut face = [base[j], base[k], cap[k], cap[j]];
            // Split the front edge at the ledge tip on both adjacent bands.
            if j == 2 && cap == ring {
                triangle(&mut mesh, [face[0], middle[2], face[3]], normal)?;
                face[3] = middle[2];
            } else if j == 2 && base == at(top) {
                triangle(&mut mesh, [face[0], upper[2], face[3]], normal)?;
                face[0] = upper[2];
            }
            quad(&mut mesh, face, normal)?;
        }
    }
    triangle(&mut mesh, [ring[1], ring[2], middle[2]], up)?;
    triangle(&mut mesh, [upper[2], at(top)[2], upper[1]], -up)?;
    Some(mesh)
}

fn checked(
    host: &Mesh,
    mesh: Mesh,
    expected: f64,
    tolerance: f64,
    rounded: Degenerate,
) -> Option<Mesh> {
    let paired = |key, policy| EdgeLedger::build(&mesh, key, policy).strictly_paired();
    if (signed_volume(&mesh) - expected).abs() <= tolerance
        && paired(VertexKey::BitsZeroFolded, Degenerate::Reject)
        && paired(VertexKey::GridMul(1e3), rounded)
    {
        Some(host.rebuilt_like(mesh.positions, mesh.normals, mesh.indices))
    } else {
        None
    }
}
