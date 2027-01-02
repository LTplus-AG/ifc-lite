// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The half-space cap's section weld: the cap chains the cut section on a
//! weld grid, and a closed cap moves the cut wall's section vertices onto
//! that weld so wall and cap meet.

use crate::math::round_to_i64;
use crate::{Mesh, Point3, Vector3};

/// A cut vertex is rounded once from f64 to f32. Bound that error by
/// half a relative f32 step per coordinate, projected onto the normal.
/// The plane point stays in f64 and contributes no f32 rounding error.
fn lies_on_plane(p: Point3<f64>, plane_point: Point3<f64>, n: Vector3<f64>) -> bool {
    let along = n.x.abs() * p.x.abs() + n.y.abs() * p.y.abs() + n.z.abs() * p.z.abs();
    (p - plane_point).dot(&n).abs() <= 0.5 * f64::from(f32::EPSILON) * along + f64::from(f32::from_bits(1))
}

fn point(c: &[f32; 3]) -> Point3<f64> {
    Point3::new(c[0] as f64, c[1] as f64, c[2] as f64)
}

/// Whether any vertex can put a weld on the plane. Without one
/// [`weld_clipped_section`] admits nothing, and there is no section.
pub(super) fn reaches_plane(
    mesh: &Mesh,
    plane_point: Point3<f64>,
    n: Vector3<f64>,
    clip_eps: f64,
) -> bool {
    mesh.positions.as_chunks::<3>().0.iter().any(|c| {
        let p = point(c);
        (p - plane_point).dot(&n).abs() <= clip_eps || lies_on_plane(p, plane_point, n)
    })
}

/// Weld the mesh's vertices on a grid of `weld_eps`, as (position, on the cut
/// plane, per mesh vertex id). A vertex within a quarter cell of a weld also
/// joins it across a cell boundary. The weld then has that second cell as a
/// whole, but never a third along the same axis, so its vertices lie at most
/// two cells apart there. The first vertex in a cell stands for it,
/// unless it is off the plane ([`lies_on_plane`]) and a later one in the cell
/// is on it: then that one does, so neither the cap nor the welded section
/// is built at a corner that only lies near the plane. Likewise a vertex
/// within `clip_eps` of the plane takes over a cell whose first vertex is
/// not, so the cell's on-plane verdict does not depend on vertex order.
///
/// The two lengths are independent. A wide mesh needs a wide cell to join
/// coincident section vertices, but that does not make an unrelated boundary
/// a cut: only a vertex the clip could have kept as on the plane, `clip_eps`,
/// belongs to the section.
pub(super) fn weld_clipped_section(
    mesh: &Mesh,
    plane_point: Point3<f64>,
    n: Vector3<f64>,
    weld_eps: f64,
    clip_eps: f64,
) -> (Vec<Point3<f64>>, Vec<bool>, Vec<u32>) {
    use rustc_hash::FxHashMap;
    let vcount = mesh.positions.len() / 3;
    let quant = |c: f32| round_to_i64(c as f64 / weld_eps);
    let mut weld: FxHashMap<[i64; 3], u32> =
        FxHashMap::with_capacity_and_hasher(vcount / 2, Default::default());
    let mut pos: Vec<Point3<f64>> = Vec::with_capacity(vcount / 2);
    let mut on_plane: Vec<bool> = Vec::with_capacity(vcount / 2);
    let mut exact: Vec<bool> = Vec::with_capacity(vcount / 2);
    // Per weld, the lowest and the highest cell it has along each axis.
    let mut cells: Vec<[[i64; 3]; 2]> = Vec::with_capacity(vcount / 2);
    let mut welded: Vec<u32> = Vec::with_capacity(vcount);
    // The other side of a cell boundary that `c` is within a quarter cell of,
    // or 0. Two copies of a section vertex differ by an f32 step, and a cell
    // boundary between them would leave the section unchained and uncapped.
    let across = |c: f32| -> i64 {
        let cells = c as f64 / weld_eps;
        let off = cells - cells.round();
        if off.abs() > 0.25 { off.signum() as i64 } else { 0 }
    };
    for c in mesh.positions.as_chunks::<3>().0 {
        let key = c.map(quant);
        let p = point(c);
        let found = weld.get(&key).copied().or_else(|| {
            let side = c.map(across);
            (1..8).find_map(|m| {
                let shift: [i64; 3] = std::array::from_fn(|k| if m & (1 << k) != 0 { side[k] } else { 0 });
                if shift == [0; 3] {
                    return None;
                }
                let id = *weld.get(&std::array::from_fn(|k| key[k] + shift[k]))?;
                // Without this limit a weld could go on from cell to cell, since
                // a later vertex in its second cell may come to stand for it.
                let [low, high] = cells.get(id as usize)?;
                let fits = (0..3).all(|k| high[k].max(key[k]) - low[k].min(key[k]) <= 1);
                (fits && (pos.get(id as usize)? - p).amax() <= 0.25 * weld_eps).then_some(id)
            })
        });
        let id = match found {
            Some(id) => {
                // A vertex that joined across a boundary takes its own cell along.
                // Else a corner that opens that cell later also gets the next copy
                // of this vertex, and one point has two ids.
                weld.entry(key).or_insert(id);
                if let Some([low, high]) = cells.get_mut(id as usize) {
                    *low = std::array::from_fn(|k| low[k].min(key[k]));
                    *high = std::array::from_fn(|k| high[k].max(key[k]));
                }
                let cell = (exact.get_mut(id as usize), on_plane.get_mut(id as usize), pos.get_mut(id as usize));
                if let (Some(exact), Some(on), Some(at)) = cell {
                    if !*exact && lies_on_plane(p, plane_point, n) {
                        (*exact, *on, *at) = (true, true, p);
                    } else if !*exact && !*on && (p - plane_point).dot(&n).abs() <= clip_eps {
                        // Whether a cell is on the plane must not hang on
                        // which of its vertices came first: a near one
                        // after a far one stands for the cell, as the
                        // near one would have had it come first.
                        (*on, *at) = (true, p);
                    }
                }
                id
            }
            None => {
                let id = pos.len() as u32;
                // A vertex on the plane to f32 rounding admits its cell
                // whether it comes first or later: that rounding can exceed
                // `weld_eps`, and a later one already sets the cell on it.
                let on = lies_on_plane(p, plane_point, n);
                on_plane.push(on || (p - plane_point).dot(&n).abs() <= clip_eps);
                exact.push(on);
                cells.push([key; 2]);
                pos.push(p);
                weld.insert(key, id);
                id
            }
        };
        welded.push(id);
    }
    (pos, on_plane, welded)
}

/// [`weld_clipped_section`] with one length for both.
#[cfg(test)]
pub(super) fn weld_section(
    mesh: &Mesh,
    plane_point: Point3<f64>,
    n: Vector3<f64>,
    eps: f64,
) -> (Vec<Point3<f64>>, Vec<bool>, Vec<u32>) {
    weld_clipped_section(mesh, plane_point, n, eps, eps)
}

/// Move every mesh vertex the section can run through, on the cut plane
/// ([`lies_on_plane`]) or within `clip_eps` of it, in an on-plane weld cell
/// onto its weld position.
///
/// The cap is triangulated over the welded section. Left where they were,
/// two section vertices in one cell stay two vertices of the cut wall and one
/// of the cap: a T-junction along the section, or a hole the width of the
/// cell where the two are not in line. A plane 1.6 mm above the base of a
/// finely faceted arc wall leaves such pairs 0.11 mm apart, one where each
/// quad's diagonal crosses the plane (ISSUE_129 #61300, 0.17 mm cells).
///
/// `clip_eps` is the reach, measured from the plane, not the distance moved:
/// a vertex within it can move by up to two weld cells along each axis, as far
/// as one weld reaches. Beyond it a vertex that only shares a cell with the
/// section, such as a corner of a thin part just above the plane, stays where
/// it is. The reach has to be the one [`weld_clipped_section`] admits with: two
/// vertices the clip kept just behind the plane, in one cell, otherwise leave a
/// slit of no width beside the cap (#14118).
pub(super) fn snap_to_section(
    mesh: &mut Mesh,
    plane_point: Point3<f64>,
    n: Vector3<f64>,
    clip_eps: f64,
    (pos, on_plane, welded): (&[Point3<f64>], &[bool], &[u32]),
) {
    for (c, &id) in mesh.positions.as_chunks_mut::<3>().0.iter_mut().zip(welded) {
        let (Some(true), Some(p)) = (on_plane.get(id as usize), pos.get(id as usize)) else { continue };
        let at = point(c);
        if lies_on_plane(at, plane_point, n) || (at - plane_point).dot(&n).abs() <= clip_eps {
            *c = [p.x as f32, p.y as f32, p.z as f32];
        }
    }
}
