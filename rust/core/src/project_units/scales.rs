// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The file's length and plane-angle scales, resolved once (F3a, #7775).
//!
//! [`UnitScales`] is the scalar half of [`ProjectUnits`](super::ProjectUnits):
//! the multipliers geometry and the data readers apply to file numbers. It
//! moved here from `ifc-lite-processing`'s prepass so that core owns the one
//! resolution ladder and every crate consumes it.

use super::ProjectUnits;
use crate::decoder::EntityDecoder;
use crate::units::{
    extract_plane_angle_to_radians, try_extract_length_unit_scale,
    try_extract_plane_angle_to_radians, LengthUnit,
};

/// The file's unit scales, resolved exactly once per parse.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UnitScales {
    /// Length unit → metres (1.0 for metre files, 0.001 for millimetre files).
    /// For an unreadable project, 1.0 is only a setup placeholder.
    pub length_unit_scale: f64,
    /// Plane-angle unit → radians (1.0 for RADIAN files, π/180 for DEGREE).
    pub plane_angle_to_radians: f64,
    /// The `IFCPROJECT` express id the scales were resolved from, when found.
    pub project_id: Option<u32>,
    /// The project when its declaration cannot be read (#15025), or the
    /// unusable conversion factor geometry must refuse (#7678).
    pub length_unit_refused: Option<u32>,
}

impl UnitScales {
    /// The geometry scale: 1.0 for a refused unit, a finite placeholder no mesh uses (#7678).
    pub fn geometry_length_scale(&self) -> f64 {
        if self.length_unit_refused.is_some() { 1.0 } else { self.length_unit_scale }
    }

    /// The length unit as [`LengthUnit`]: the data reader's value (main's, an
    /// overflowing factor reading as infinity) plus the refusal geometry must
    /// follow. Never refuses itself.
    pub fn length_unit(&self) -> LengthUnit {
        LengthUnit { scale: self.length_unit_scale, unusable_factor: self.length_unit_refused }
    }

    /// A project cannot itself be a conversion factor. When it owns the
    /// refusal even data readers have no scale for metre-valued fields.
    pub fn unreadable_length_project(&self) -> Option<u32> {
        self.project_id.filter(|&id| self.length_unit_refused == Some(id))
    }

    /// Resolve both scales against a complete index. An unreadable project
    /// or assignment refuses lengths. A bad conversion factor still keeps
    /// the data path's value and refuses geometry (#7678).
    pub fn resolve_complete(decoder: &mut EntityDecoder, project_id: u32) -> Self {
        Self::resolve_with_length_source(decoder, project_id).0
    }

    /// The flag distinguishes an admitted or refused length from the metre default.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn resolve_with_length_source(decoder: &mut EntityDecoder, project_id: u32) -> (Self, bool) {
        // Data-path lossless real admission (#7678 D13): an overflowing
        // ConversionFactor (`1.E400`) must parse as `f64::INFINITY` so
        // `length_unit_refused` is set cleanly without mutating strict-real
        // refusal counters, while still routing every lookup through `decoder`
        // (preserving `SparseIndex` miss tracking on sparse-arena decoders).
        // The plane angle keeps the decoder's own strictness, as
        // `EntityDecoder::plane_angle_to_radians` does.
        let prev_strict = decoder.replace_strict_reals(false);
        let unit = LengthUnit::declared_or_refused(decoder, project_id);
        decoder.replace_strict_reals(prev_strict);
        let plane_angle_to_radians = extract_plane_angle_to_radians(decoder, project_id).unwrap_or(1.0);
        let scales = Self {
            length_unit_scale: unit.map_or(1.0, |length| length.scale),
            length_unit_refused: unit.and_then(|length| length.unusable_factor),
            plane_angle_to_radians,
            project_id: Some(project_id),
        };
        (scales, unit.is_some())
    }

    /// Resolve BOTH scales once, against the decoder's (possibly partial)
    /// entity index, with the documented fallback ladder:
    ///
    /// 1. `project_id_hint` (recorded by the scan) — O(1) decode via the index.
    /// 2. No hint? Locate `IFCPROJECT` with the one locator
    ///    ([`crate::find_project_id`], a SIMD substring search: it is a
    ///    singleton and many exporters — IfcOpenShell, Revit — emit it near
    ///    the END of the file, after the scan's early-meta point).
    /// 3. Resolution chain incomplete on a PARTIAL index (streaming early-meta:
    ///    the IFCSIUNIT chain may sit past the scan point)? Re-resolve against a
    ///    freshly built FULL index rather than silently defaulting — a millimetre
    ///    model resolved as metres renders 1000× oversized.
    ///
    /// Per-element decoders are seeded from the result
    /// ([`EntityDecoder::seed_unit_scales`]) so the historic
    /// O(file)-scan-per-decoder stall class stays dead.
    pub fn resolve(content: &[u8], project_id_hint: Option<u32>, decoder: &mut EntityDecoder) -> Self {
        // The bare locator, not `decoder.project_id()`: the decoder's index may
        // be partial here, and an unconfirmed candidate is still the answer.
        let project_id = project_id_hint.or_else(|| crate::find_project_id(content));
        let Some(pid) = project_id else {
            return Self::default();
        };

        // Fast path: resolve on the caller's decoder/index. BOTH resolvers return
        // `None` (not a masked default) when their chain is incomplete on a partial
        // index, so an unresolved either-scale forces the full-index retry below
        // rather than silently shipping radians/metres (issue #1367).
        let length = try_extract_length_unit_scale(decoder, pid);
        let angle = try_extract_plane_angle_to_radians(decoder, pid);

        if let (Some(length_unit_scale), Some(plane_angle_to_radians)) = (length, angle) {
            return Self {
                length_unit_scale,
                plane_angle_to_radians,
                project_id,
                length_unit_refused: None,
            };
        }

        // Chain incomplete (partial index) — resolve against a full index.
        let full_index = crate::build_entity_index(content);
        let mut full_decoder = EntityDecoder::with_index(content, full_index);
        full_decoder.share_read_failures(decoder);
        // A bare keyword hit in a string is not a project read failure.
        // Once we have the complete index we can confirm an unhinted id.
        if project_id_hint.is_none() && length.is_none() && full_decoder.project_id() != Some(pid) {
            return ProjectUnits::resolve_file(&mut full_decoder).scales();
        }
        // The one unit policy (#7678): an unusable factor is a refusal, not metres.
        let unit = length
            .map(|scale| LengthUnit { scale, unusable_factor: None })
            .unwrap_or_else(|| LengthUnit::resolve_or_refuse(&mut full_decoder, pid));
        Self {
            length_unit_scale: unit.scale,
            length_unit_refused: unit.unusable_factor,
            plane_angle_to_radians: angle
                .or_else(|| extract_plane_angle_to_radians(&mut full_decoder, pid).ok())
                .unwrap_or(1.0),
            project_id,
        }
    }
}

impl Default for UnitScales {
    fn default() -> Self {
        Self {
            length_unit_scale: 1.0,
            plane_angle_to_radians: 1.0,
            project_id: None,
            length_unit_refused: None,
        }
    }
}

impl ProjectUnits {
    /// [`Self::resolve`] for the file's own project, located by the one
    /// locator ([`EntityDecoder::project_id`], the first `IFCPROJECT` in file
    /// order). A file without a project yields the empty table with metre and
    /// radian defaults.
    pub fn resolve_file(decoder: &mut EntityDecoder) -> Self {
        match decoder.project_id() {
            Some(project_id) => Self::resolve(decoder, project_id),
            None => Self::default(),
        }
    }

    /// The length and plane-angle scalars of the resolved project.
    ///
    /// They equal [`UnitScales::resolve`]'s on a complete index and carry the
    /// data value only when [`UnitScales::unreadable_length_project`] is absent. Geometry follows
    /// [`LengthUnit::for_geometry`] on [`Self::length_unit`].
    pub fn scales(&self) -> UnitScales {
        self.scales
    }

    /// Metres per file length unit (data path; see [`Self::scales`]).
    pub fn length_unit_scale(&self) -> f64 {
        self.scales.length_unit_scale
    }

    /// The length unit with the unusable-factor flag geometry must refuse on.
    pub fn length_unit(&self) -> LengthUnit {
        self.scales.length_unit()
    }

    /// Resolve a later project's geometry length (#14634). Keep both valid
    /// scales and explicit refusals. If the search ran out of candidates,
    /// only an omitted length may inherit from the first project.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn length_unit_or_inherit(&self, first: LengthUnit) -> LengthUnit {
        if self.has_geometry_length {
            self.length_unit()
        } else if self.by_type.contains_key("LENGTHUNIT") {
            LengthUnit { scale: 1.0, unusable_factor: self.project_id() }
        } else {
            first
        }
    }

    /// Whether the project says nothing about its length unit. A unit that is
    /// stated but cannot be read is not left out.
    pub fn leaves_out_length_unit(&self) -> bool {
        !self.has_geometry_length && !self.by_type.contains_key("LENGTHUNIT")
    }

    /// These units of a later project, with those of the first project for what
    /// it leaves out (#14634). One that states a length unit, also one that
    /// cannot be read, stands for itself. Twin of `withFileUnits` in
    /// `packages/parser/src/project-unit-set.ts`.
    pub fn with_file_units(mut self, first: &ProjectUnits) -> Self {
        if !self.leaves_out_length_unit() {
            return self;
        }
        if !self.by_type.contains_key("PLANEANGLEUNIT") {
            self.scales.plane_angle_to_radians = first.scales.plane_angle_to_radians;
        }
        for (unit_type, unit) in &first.by_type {
            self.by_type.entry(unit_type.clone()).or_insert_with(|| unit.clone());
        }
        self.monetary = self.monetary.or_else(|| first.monetary.clone());
        self.scales.length_unit_scale = first.scales.length_unit_scale;
        self.scales.length_unit_refused = first.scales.length_unit_refused;
        self.has_geometry_length = first.has_geometry_length;
        self
    }

    /// Radians per file plane-angle unit.
    pub fn plane_angle_to_radians(&self) -> f64 {
        self.scales.plane_angle_to_radians
    }

    /// The `IFCPROJECT` these units were resolved from, if any.
    pub fn project_id(&self) -> Option<u32> {
        self.scales.project_id
    }
}
