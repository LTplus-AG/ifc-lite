// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Quality refinement with a bounded fallback to polygon triangulation.

use super::{triangulate_polygon, triangulate_polygon_with_holes};
use crate::{Error, Point2, Result};

/// The most vertices [`triangulate_polygon_with_holes_refined_bounded`] hands
/// to earcut. The rings the quality CDT declines include degenerate ones, and
/// earcut can be quadratic on those: about a second at 3,500 vertices and
/// minutes at 50,000, on one thread while the rest of the geometry pool waits.
pub const EARCUT_FALLBACK_MAX_VERTICES: usize = 4096;

/// Quality-triangulate a polygon-with-holes WITH bounded Ruppert min-angle
/// refinement (Steiner points allowed). Returns the augmented 2D vertex list
/// (input vertices in `outer ++ holes` order, followed by Steiner points) and
/// triangle indices into it.
///
/// Use this ONLY from callers that lift a generic vertex list to 3D (the
/// coplanar-consolidation path and the half-space section cap), NOT from
/// callers that map indices onto a fixed input ring — those must use
/// [`triangulate_polygon_with_holes`]. If the CDT declines, returns the
/// outer+holes vertex list and an earcut index list (no Steiner, possibly
/// empty for a degenerate ring) when the ring set has at most
/// `max_earcut_vertices` vertices, and an `Err` past that: every caller
/// passes [`EARCUT_FALLBACK_MAX_VERTICES`].
///
/// Refinement is interior-only and NEVER touches the outer/hole rings, so a
/// region whose boundary is SHARED with neighbouring plane buckets stays
/// watertight at the seam (no boundary Steiner T-junction). See
/// [`crate::cdt::triangulate_refined`] for why this is the only supported mode.
pub fn triangulate_polygon_with_holes_refined_bounded(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
    max_earcut_vertices: usize,
) -> Result<(Vec<Point2<f64>>, Vec<usize>)> {
    refined_impl(outer, holes, max_earcut_vertices)
}

fn refined_impl(
    outer: &[Point2<f64>],
    holes: &[Vec<Point2<f64>>],
    max_earcut_vertices: usize,
) -> Result<(Vec<Point2<f64>>, Vec<usize>)> {
    if outer.len() < 3 {
        return Err(Error::TriangulationError(
            "Need at least 3 points in outer boundary".to_string(),
        ));
    }
    let valid_holes: Vec<Vec<Point2<f64>>> =
        holes.iter().filter(|h| h.len() >= 3).cloned().collect();

    // Past the caller's earcut limit, the quality CDT or nothing.
    let total = outer.len() + valid_holes.iter().map(Vec::len).sum::<usize>();
    if total > max_earcut_vertices {
        return crate::cdt::triangulate_refined(outer, &valid_holes).ok_or_else(|| {
            Error::TriangulationError(format!(
                "the quality CDT declined {total} vertices, past the earcut limit of \
                 {max_earcut_vertices}"
            ))
        });
    }

    // Quality CDT + bounded refinement.
    if let Some((pts, idx)) = crate::cdt::triangulate_refined(outer, &valid_holes) {
        return Ok((pts, idx));
    }

    // FALLBACK: earcut over the un-refined vertex set (outer ++ holes).
    let mut all: Vec<Point2<f64>> = outer.to_vec();
    for h in &valid_holes {
        all.extend_from_slice(h);
    }
    let idx = if valid_holes.is_empty() {
        triangulate_polygon(outer)?
    } else {
        triangulate_polygon_with_holes(outer, &valid_holes)?
    };
    Ok((all, idx))
}
