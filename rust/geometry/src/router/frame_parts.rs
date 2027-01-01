// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Frame-aware item combining for the single-mesh element paths (#6349).
//!
//! `process_element` combines a product's body items into one [`Mesh`].
//! [`Mesh::merge`] rebases an item whose f64 `origin` differs from the
//! accumulator's into the accumulator's f32 positions. Since #5792 an
//! `IfcMappedItem` translated to georeferenced scale keeps that translation in
//! its f64 origin, so a near-origin direct item next to one ~5,000 km away used
//! to put the mapped vertices on a 0.5 m f32 grid. One f64 origin plus one f32
//! position array cannot hold 1e-5 m for both parts, and moving the origin only
//! moves the loss to the other part.
//!
//! So items whose frames are at least [`LARGE_MAPPED_ORIGIN_M`] apart stay in
//! separate meshes ("frame parts"), each with its own origin. Items in frames
//! closer than that merge exactly as before. An ordinary product, whose items
//! all carry a zero origin, therefore yields one part through the unchanged
//! merge sequence. Callers that must keep a single `Mesh` get an explicit error
//! from [`single_frame`] instead of silently rounded geometry.

use super::processing::SourceHygiene;
use super::transforms::{ObjectPlacement, LARGE_MAPPED_ORIGIN_M};
use super::GeometryRouter;
use crate::{Error, Mesh, Result};

/// Whether `Mesh::merge` may rebase a mesh framed at `b` into one framed at `a`
/// without pushing its f32 positions past the mapped-origin precision limit.
///
/// Written as a negated `>=` so a NaN origin (already-broken input) keeps the
/// historical merge instead of opening a new part.
pub(crate) fn frames_mergeable(a: [f64; 3], b: [f64; 3]) -> bool {
    !(0..3).any(|axis| (a[axis] - b[axis]).abs() >= LARGE_MAPPED_ORIGIN_M)
}

/// Collapse frame parts to the single mesh a legacy single-mesh API returns.
///
/// Refuses (rather than rounds) a product whose parts cannot share one frame.
pub(crate) fn single_frame(element_id: u32, mut parts: Vec<Mesh>) -> Result<Mesh> {
    if parts.len() <= 1 {
        return Ok(parts.pop().unwrap_or_default());
    }
    Err(Error::geometry(format!(
        "Element #{element_id}: body items lie in {} frames up to {:.3} m apart; one f32 \
         Mesh cannot keep all of them to 1e-5 m (#6349). Use the *_parts router API.",
        parts.len(),
        frame_span(&parts)
    )))
}

/// [`single_frame`] for one mapped source (#6446): `entity` names the
/// `IfcMappedItem` or `IfcRepresentationMap` whose source items would share
/// the single mesh.
pub(crate) fn single_frame_source(entity: &str, id: u32, mut parts: Vec<Mesh>) -> Result<Mesh> {
    if parts.len() <= 1 {
        return Ok(parts.pop().unwrap_or_default());
    }
    Err(Error::geometry(format!(
        "{entity} #{id}: mapped source items lie in {} frames up to {:.3} m apart; one f32 \
         Mesh cannot keep all of them to 1e-5 m (#6446). Use the *_parts router API.",
        parts.len(),
        frame_span(&parts)
    )))
}

/// Largest per-axis distance between any two part origins.
fn frame_span(parts: &[Mesh]) -> f64 {
    parts
        .iter()
        .flat_map(|part| parts.iter().map(move |other| (part.origin, other.origin)))
        .map(|(a, b)| (0..3).map(|axis| (a[axis] - b[axis]).abs()).fold(0.0, f64::max))
        .fold(0.0, f64::max)
}

/// Object-frame AABB of a mesh's f32 positions.
pub(crate) fn mesh_bounds(mesh: &Mesh) -> [f32; 6] {
    let mut bounds = [
        f32::INFINITY,
        f32::INFINITY,
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::NEG_INFINITY,
        f32::NEG_INFINITY,
    ];
    for point in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            bounds[axis] = bounds[axis].min(point[axis]);
            bounds[axis + 3] = bounds[axis + 3].max(point[axis]);
        }
    }
    bounds
}

/// The box around `positions` as `[min; 3]` and `[max; 3]`, `None` without any.
#[inline]
pub(crate) fn position_extent(positions: &[f32]) -> Option<[f32; 6]> {
    if positions.is_empty() {
        return None;
    }
    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for chunk in positions.chunks_exact(3) {
        for k in 0..3 {
            let value = chunk[k];
            if value < min[k] {
                min[k] = value;
            }
            if value > max[k] {
                max[k] = value;
            }
        }
    }
    Some([min[0], min[1], min[2], max[0], max[1], max[2]])
}

pub(crate) fn union_bounds(accumulator: &mut Option<[f32; 6]>, incoming: [f32; 6]) {
    if let Some(bounds) = accumulator {
        for axis in 0..3 {
            bounds[axis] = bounds[axis].min(incoming[axis]);
            bounds[axis + 3] = bounds[axis + 3].max(incoming[axis + 3]);
        }
    } else {
        *accumulator = Some(incoming);
    }
}

/// Eligibility belongs to the frame that actually received the Boolean (#14671).
#[derive(Default)]
pub(crate) struct FramePart {
    pub(crate) mesh: Mesh,
    boolean: bool,
}

impl FramePart {
    pub(crate) fn merge(&mut self, mesh: &Mesh, bounds: [f32; 6], boolean: bool) -> bool {
        if !merge_admitted(&mut self.mesh, mesh) {
            return false;
        }
        union_bounds(&mut self.mesh.local_bounds, bounds);
        self.boolean |= boolean;
        true
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn into_output(mut self, hygiene: SourceHygiene) -> Mesh {
        // A void operand must keep its triangulation until after the cut.
        if self.boolean && hygiene == SourceHygiene::Watertight {
            crate::csg::ClippingProcessor::separate_uncut_skin_edges(&mut self.mesh);
        }
        self.mesh
    }
}

/// Items that could not join the element's primary accumulator, grouped by frame.
#[derive(Default)]
pub(crate) struct FrameParts {
    parts: Vec<FramePart>,
}

impl FrameParts {
    /// Merge a non-empty mesh into the first part sharing its frame, or open a new part.
    pub(crate) fn merge(&mut self, mesh: &Mesh, bounds: [f32; 6], boolean: bool) {
        match matching_frame(self.parts.iter().map(|part| part.mesh.origin), mesh.origin) {
            Ok(Some(index)) => {
                self.parts[index].merge(mesh, bounds, boolean);
            }
            Ok(None) => {
                let mut part = FramePart::default();
                if part.merge(mesh, bounds, boolean) && reserve_part(&mut self.parts) {
                    self.parts.push(part);
                }
            }
            Err(_) => {} // The account's sticky stop surfaces at finish.
        }
    }
}

/// The items of one mapped source (`IfcRepresentationMap`), merged the way
/// `mapped_item.rs` and `textured.rs` always merged them, except that an item
/// in a frame at least 1 km from every earlier part's opens a frame part
/// (#6446). A single-frame source, which is every source observed in the
/// fixture corpus, runs the exact historical `Mesh::merge` sequence.
#[derive(Default)]
pub(crate) struct SourceParts {
    /// The primary accumulator first, then the far frame parts.
    parts: Vec<SourcePart>,
}

struct SourcePart {
    mesh: Mesh,
    /// Union of the items' object-frame `local_bounds`; `None` once any item
    /// lacked them (see [`SourceParts::into_parts`]).
    bounds: Option<[f32; 6]>,
}

impl SourceParts {
    pub(crate) fn merge(&mut self, mesh: &Mesh) {
        if mesh.is_empty() {
            return; // Mesh::merge would ignore it too
        }
        let index = match matching_frame(self.parts.iter().map(|part| part.mesh.origin), mesh.origin) {
            Ok(index) => index,
            Err(_) => return,
        };
        match index.map(|index| &mut self.parts[index]) {
            Some(part) => {
                if !merge_admitted(&mut part.mesh, mesh) {
                    return;
                }
                match (part.bounds, mesh.local_bounds) {
                    (Some(_), Some(incoming)) => union_bounds(&mut part.bounds, incoming),
                    _ => part.bounds = None,
                }
            }
            None => {
                let mut part = Mesh::new();
                if !merge_admitted(&mut part, mesh) || !reserve_part(&mut self.parts) {
                    return;
                }
                self.parts.push(SourcePart { mesh: part, bounds: mesh.local_bounds });
            }
        }
    }

    /// The primary accumulator (empty for an empty source) followed by any
    /// frame parts. A part keeps `local_bounds` only when every item it holds
    /// published them: an item rebased into its f64 origin does (#7690), and
    /// its positions alone would not give its object-frame extent. Ordinary
    /// items do not, so an ordinary source carries none, as it never did.
    ///
    /// Under an installed resource account a refused merge is only recorded
    /// as the account's sticky terminal stop; it surfaces here, before any
    /// partial source can be published.
    pub(crate) fn into_parts(self) -> Result<Vec<Mesh>> {
        if crate::resource::is_active() {
            crate::resource::check_current()?;
            let mut output = Vec::new();
            crate::resource::reserve_headers(&mut output, self.parts.len().max(1))?.retain();
            if self.parts.is_empty() {
                output.push(Mesh::new());
            }
            for SourcePart { mut mesh, bounds } in self.parts {
                mesh.drop_duplicate_restored_needles();
                mesh.local_bounds = bounds;
                output.push(mesh);
            }
            return Ok(output);
        }
        if self.parts.is_empty() {
            return Ok(vec![Mesh::new()]);
        }
        Ok(self
            .parts
            .into_iter()
            .map(|SourcePart { mut mesh, bounds }| {
                mesh.drop_duplicate_restored_needles();
                mesh.local_bounds = bounds;
                mesh
            })
            .collect())
    }
}

impl GeometryRouter {
    /// Finish a merged product walk: place each far part like the already
    /// placed primary part, then fold the RTC-frame (`rebased`) items into the
    /// first part sharing their placed frame, or keep them as their own part.
    /// Reads no source: `placement` was resolved once for the product.
    pub(crate) fn place_frame_parts(
        &self,
        placement: &ObjectPlacement,
        hygiene: SourceHygiene,
        mut primary: FramePart,
        mut far_parts: FrameParts,
        mut rebased: FramePart,
    ) -> Result<Vec<Mesh>> {
        let accounted = crate::resource::is_active();
        let count = 1 + far_parts.parts.len();
        let mut parts = if accounted {
            crate::resource::check_current()?;
            let mut parts = Vec::new();
            crate::resource::reserve_headers(&mut parts, count)?.retain();
            parts
        } else {
            Vec::with_capacity(count)
        };
        let hygiene = hygiene.for_router(self);
        for part in &mut far_parts.parts {
            part.mesh.drop_duplicate_restored_needles();
            hygiene.apply(&mut part.mesh);
            self.place_mesh(&mut part.mesh, placement);
        }
        if !rebased.mesh.is_empty() {
            // Keep the RTC bucket's object bounds out of world placement (#5684).
            let bounds = rebased.mesh.local_bounds.take();
            rebased.mesh.drop_duplicate_restored_needles();
            hygiene.apply(&mut rebased.mesh);
            self.place_mesh(&mut rebased.mesh, placement);
            rebased.mesh.local_bounds = bounds;

            // Keep the local bucket's origin so a distant raw item cannot
            // quantize it early. The first matching frame absorbs the RTC item.
            let origins = std::iter::once(primary.mesh.origin)
                .chain(far_parts.parts.iter().map(|part| part.mesh.origin));
            if let Some(index) = matching_frame(origins, rebased.mesh.origin)? {
                let target = if index == 0 { &mut primary } else { &mut far_parts.parts[index - 1] };
                if accounted {
                    crate::resource::mesh::merge_mesh(&mut target.mesh, &rebased.mesh)?.retain();
                } else {
                    target.mesh.merge(&rebased.mesh);
                }
                target.mesh.drop_duplicate_restored_needles();
                if let Some(bounds) = bounds {
                    union_bounds(&mut target.mesh.local_bounds, bounds);
                }
                target.boolean |= rebased.boolean;
                rebased = FramePart::default();
            }
        }
        // Test the stored coordinates only once the last rebase is complete.
        parts.push(primary.into_output(hygiene));
        for part in far_parts.parts {
            parts.push(part.into_output(hygiene));
        }
        if !rebased.mesh.is_empty() {
            if accounted {
                crate::resource::reserve_headers(&mut parts, 1)?.retain();
            }
            parts.push(rebased.into_output(hygiene));
        }
        Ok(parts)
    }
}

#[cfg(test)]
#[path = "frame_parts_tests.rs"]
mod tests;

/// Merge `incoming` into `target`. Without an installed account this is exactly
/// `Mesh::merge`; with one, admission precedes reserve/copy and a refusal leaves
/// `target` untouched, recorded as the account's sticky terminal stop.
pub(crate) fn merge_admitted(target: &mut Mesh, incoming: &Mesh) -> bool {
    if !crate::resource::is_active() {
        target.merge(incoming);
        return true;
    }
    match crate::resource::mesh::merge_mesh(target, incoming) {
        Ok(permit) => {
            permit.retain();
            true
        }
        Err(_) => false,
    }
}

fn reserve_part<T>(parts: &mut Vec<T>) -> bool {
    match crate::resource::reserve_headers(parts, 1) {
        Ok(permit) => {
            permit.retain();
            true
        }
        Err(_) => false,
    }
}

/// Index of the first part sharing `origin`'s frame. Under an account every
/// candidate visit is charged, so the scan is bounded; without one it is the
/// historical `position` scan.
fn matching_frame(
    origins: impl Iterator<Item = [f64; 3]>,
    origin: [f64; 3],
) -> std::result::Result<Option<usize>, crate::resource::ProgramStop> {
    if !crate::resource::is_active() {
        return Ok(origins.into_iter().position(|candidate| frames_mergeable(candidate, origin)));
    }
    for (index, candidate) in origins.enumerate() {
        crate::resource::charge(crate::resource::Cost { work: 1, ..Default::default() })?;
        if frames_mergeable(candidate, origin) {
            return Ok(Some(index));
        }
    }
    Ok(None)
}
