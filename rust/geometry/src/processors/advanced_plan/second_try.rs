// SPDX-License-Identifier: MPL-2.0
//! A solid that is open at the sloping edges of its round faces, built once more with
//! the points of those edges (`advanced_face/sloping_cuts.rs`, #14983). What comes out
//! has to hold by itself: one closed shell, every triangle with an area, the round faces
//! outwards and no further off their cylinders than before, but for how far their own
//! edges are, and no new triangle near another face. All of that is asked of the numbers
//! that are stored. If anything fails, the first solid stays as it is.
use super::super::advanced_face::{sloping_cuts, FacePlan};
use super::super::diagnostic_capture;
use super::{faces_with_openings, FaceEntry};
use crate::math::tol;
use crate::mesh_check::{is_sealed, keep_apart};
use crate::trial_counts::Trial;
use crate::{orient_mesh_outward_verdict, Mesh, TessellationQuality};
use ifc_lite_core::{AttributeValue, EntityDecoder};

/// The faces of the second try, or `first` if that is not needed or does not hold. The
/// second try leaves no reports and no counts.
pub(super) fn or_closed(
    first: Vec<FaceEntry>,
    faces: &[AttributeValue],
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Vec<FaceEntry> {
    if !first.iter().any(|entry| entry.plan.as_ref().is_some_and(FacePlan::is_level_at_slope)) {
        return first;
    }
    let trial = Trial::start();
    let (second, _) = diagnostic_capture::capture(|| {
        // Every face has to be there, in both.
        let shell = planned(&first).filter(|shell| shell.len() == faces.len())?;
        if !sloping_cuts::fits(&shell, decoder) {
            return None;
        }
        let mut old = Drawn::new(&shell)?;
        if orient_mesh_outward_verdict(&mut old.mesh).is_single_closed_solid() {
            return None;
        }
        // With the steps of `Lowest` the level ends of a round face lose more of the
        // solid than the slits did.
        let quality = if quality == TessellationQuality::Lowest { TessellationQuality::Low } else { quality };
        let second = sloping_cuts::with_edge_points(|| faces_with_openings(faces, true, decoder, quality, rtc_file_units));
        let new = planned(&second)?;
        let same = new.iter().zip(&shell).all(|((_, new), (_, old))| !new.is_level_at_slope() && new.is_opening() == old.is_opening());
        (same && Drawn::new(&new)?.holds(&old, decoder.length_unit_scale())).then_some(second)
    });
    trial.discard();
    second.unwrap_or(first)
}

/// The faces with their plans, if each has one.
fn planned(entries: &[FaceEntry]) -> Option<Vec<(u32, &FacePlan)>> {
    entries.iter().map(|entry| Some((entry.id, entry.plan.as_ref()?))).collect()
}

/// A shell as it is stored.
struct Drawn {
    mesh: Mesh,
    faces: Vec<Face>,
}

struct Face {
    positions: Vec<f32>,
    indices: Vec<u32>,
    /// How far it is off its cylinder, if it is round.
    off: Option<f64>,
    /// How far its own points are, if it took the points of its edges.
    beside: Option<f64>,
}

impl Drawn {
    /// `None` if a face that is no opening has nothing to draw, or is neither plane nor round.
    fn new(shell: &[(u32, &FacePlan)]) -> Option<Self> {
        let (mut mesh, mut faces) = (Mesh::new(), Vec::new());
        for &(_, plan) in shell {
            let (positions, indices) = plan.draw().filter(|(_, indices)| plan.is_opening() || !indices.is_empty())?;
            let base = (mesh.positions.len() / 3) as u32;
            mesh.positions.extend_from_slice(&positions);
            mesh.indices.extend(indices.iter().map(|i| base + i));
            faces.push(Face { off: plan.off_cylinder(&positions, &indices), beside: plan.beside_cylinder(), positions, indices });
        }
        Some(Self { mesh, faces })
    }

    /// Whether this is a solid that may stand in place of `old`, which has the same
    /// faces. Both are in units of `unit` metres.
    fn holds(mut self, old: &Self, unit: f64) -> bool {
        let farthest = self.mesh.positions.iter().fold(0.0_f32, |farthest, c| farthest.max(c.abs()));
        if f64::from(farthest) * unit > tol::REPAIR_FROM_ZERO_M || !is_sealed(&mut self.mesh) {
            return false;
        }
        let step = f64::from(farthest.next_up() - farthest);
        let (mut new, mut of, mut round, mut base) = (Vec::new(), Vec::new(), Vec::new(), 0);
        for (k, (face, before)) in self.faces.iter().zip(&old.faces).enumerate() {
            let (first, end) = (3 * new.len(), 3 * new.len() + face.indices.len());
            let near = match (face.off, before.off) {
                // What is no number is not near enough.
                (Some(now), Some(was)) => now - was <= sloping_cuts::may_grow(face.beside.unwrap_or(0.0), step, unit),
                (now, was) => now.is_none() && was.is_none(),
            };
            // A round face already runs as the file says it looks, and was not turned.
            let runs = || self.mesh.indices[first..end].iter().zip(&face.indices).all(|(turned, drawn)| *turned == base + drawn);
            if !near || face.beside.is_some() && !runs() {
                return false;
            }
            let changed = face.positions != before.positions || face.indices != before.indices;
            new.resize(end / 3, changed);
            of.resize(end / 3, k as u32);
            round.resize(end / 3, face.off.is_some());
            base += (face.positions.len() / 3) as u32;
        }
        keep_apart(&self.mesh, &new, &of, &round, tol::FACES_APART_M / unit)
    }
}

#[cfg(test)]
#[path = "second_try_tests.rs"]
mod tests;
