// SPDX-License-Identifier: MPL-2.0

use super::{local, Cap, CutterFrame, ExitCaps, CAP_PARALLEL_COS};
use crate::router::voids::geom::mesh_point;
use crate::router::voids::prism_cut::paired_cap::paired_exact_jambs;
use crate::Mesh;

/// Whether every host face on the cap at `cap` lies between two solids (#14571).
///
/// Bodies that touch there have faces looking both ways over the same area. The
/// cap is then the floor of a recess, and pulling it in would leave a skin on
/// it. A jamb of a hole the host already has shows one side only. So does a
/// floor that a shorter body covers in part, which [`paired_exact_jambs`] reads.
fn between_solids(host: &Mesh, frame: &CutterFrame, cap: f64) -> bool {
    let band = local::flush_band(frame);
    let (lo, hi) = (frame.lo, frame.hi);
    // Area and its two first moments, each counted by the way the face looks.
    let (mut sum, mut found) = ([0.0; 3], false);
    for t in host.indices.chunks_exact(3) {
        let (Some(a), Some(b), Some(c)) =
            (mesh_point(host, t[0]), mesh_point(host, t[1]), mesh_point(host, t[2]))
        else {
            return false;
        };
        let n = (b - a).cross(&(c - a));
        let facing = n.dot(&frame.depth()).abs() >= CAP_PARALLEL_COS * n.norm();
        if !facing || (a.coords.dot(&frame.depth()) - cap).abs() > frame.cap_band() {
            continue;
        }
        let Some(part) = local::over_footprint(frame, [a, b, c]) else {
            return false;
        };
        if part.is_empty() {
            continue;
        }
        if part.iter().any(|p| (p[2] - cap).abs() > band) {
            return false;
        }
        found = true;
        let at = |p: &[f64; 3]| [p[0] - lo.x, p[1] - lo.y];
        let first = at(&part[0]);
        for pair in part[1..].windows(2) {
            let (p, q) = (at(&pair[0]), at(&pair[1]));
            let area = 0.5
                * ((p[0] - first[0]) * (q[1] - first[1]) - (p[1] - first[1]) * (q[0] - first[0]));
            sum[0] += area;
            for k in 0..2 {
                sum[k + 1] += area * (first[k] + p[k] + q[k]) / 3.0;
            }
        }
    }
    // Rounding moves the edge of a face by up to the band.
    let size = [hi.x - lo.x, hi.y - lo.y];
    let slack = band * 2.0 * (size[0] + size[1]);
    found && sum[0].abs() <= slack && (0..2).all(|k| sum[k + 1].abs() <= slack * size[k])
}

/// A paired source face already floors a flush recess, so preserve the
/// authored cap in the exact cutter instead of pulling it into the recess.
pub(super) fn retain_floor(mut caps: ExitCaps, host: &Mesh, frame: &CutterFrame) -> ExitCaps {
    if matches!(caps.min, Cap::Jamb) && between_solids(host, frame, frame.lo.z) {
        caps.min = Cap::Free;
    }
    if matches!(caps.max, Cap::Jamb) && between_solids(host, frame, frame.hi.z) {
        caps.max = Cap::Free;
    }
    let jambs = [matches!(caps.min, Cap::Jamb), matches!(caps.max, Cap::Jamb)];
    if jambs[0] || jambs[1] {
        let axes = [
            frame.frame.cross_a.into(),
            frame.frame.cross_b.into(),
            frame.frame.depth.into(),
        ];
        let paired = paired_exact_jambs(
            host,
            axes,
            frame.lo.coords.into(),
            frame.hi.coords.into(),
            jambs,
        );
        if paired[0] {
            caps.min = Cap::Free;
        }
        if paired[1] {
            caps.max = Cap::Free;
        }
    }
    caps
}
