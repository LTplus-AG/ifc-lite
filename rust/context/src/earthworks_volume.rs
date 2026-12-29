// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! How much ground the batters move, measured on the parts that are really built.

use crate::earthworks::{integrate_triangle, Accum};
use crate::earthworks_batter::Batters;
use crate::earthworks_ground::{eval_tri_z, Ground};
use crate::geom2d_clip::clip_half_plane;

/// Add the ground between every part of the batters and the terrain to its pad's extent.
pub(crate) fn measure(batters: &mut Batters, ground: &mut Ground<'_>) -> Result<(), String> {
    for (face, outline) in &batters.parts {
        let made = &batters.faces[*face];
        let mut moved = Accum::default();
        let place: Vec<[f64; 2]> = outline.iter().map(|p| [p[0], p[1]]).collect();
        for tri in ground.over(&place)? {
            let corners = tri.map(|p| [p[0], p[1]]);
            let piece = (0..3).fold(outline.clone(), |piece, i| clip_half_plane(&piece, corners[i], corners[(i + 1) % 3]));
            // How far the terrain lies above the batter.
            let above = |p: &[f64; 3]| {
                let p = [p[0], p[1]];
                Some([p[0], p[1], eval_tri_z(tri, p)? - eval_tri_z(&made.plane, p)?])
            };
            let Some(piece) = piece.iter().map(above).collect::<Option<Vec<_>>>() else { continue };
            for k in 2..piece.len() {
                integrate_triangle(piece[0], piece[k - 1], piece[k], 0.0, &mut moved);
            }
        }
        let extent = &mut batters.extents[made.pad];
        extent.cut_m3 += moved.cut_vol;
        extent.fill_m3 += moved.fill_vol;
    }
    Ok(())
}
