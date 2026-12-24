// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Model bounds calculation for large coordinate handling
//!
//! Scans IFC content to determine model bounding box in f64 precision.
//! Used for calculating RTC (Relative-to-Center) offset before geometry processing
//! to avoid Float32 precision loss with large coordinates (e.g., Swiss UTM).

use crate::parser::StepRecord;
use crate::{EntityDecoder, EntityScanner, ProjectUnitMap};
use rustc_hash::FxHashSet;
use std::collections::HashSet;

/// Model bounds in f64 precision
#[derive(Debug, Clone)]
pub struct ModelBounds {
    /// Minimum X coordinate found
    pub min_x: f64,
    /// Minimum Y coordinate found
    pub min_y: f64,
    /// Minimum Z coordinate found
    pub min_z: f64,
    /// Maximum X coordinate found
    pub max_x: f64,
    /// Maximum Y coordinate found
    pub max_y: f64,
    /// Maximum Z coordinate found
    pub max_z: f64,
    /// Number of points sampled
    pub sample_count: usize,
}

impl ModelBounds {
    /// Create new bounds initialized to invalid state
    pub fn new() -> Self {
        Self {
            min_x: f64::MAX,
            min_y: f64::MAX,
            min_z: f64::MAX,
            max_x: f64::MIN,
            max_y: f64::MIN,
            max_z: f64::MIN,
            sample_count: 0,
        }
    }

    /// Check if bounds are valid (at least one point added)
    #[inline]
    pub fn is_valid(&self) -> bool {
        self.sample_count > 0
    }

    /// Expand bounds to include a point
    #[inline]
    pub fn expand(&mut self, x: f64, y: f64, z: f64) {
        self.min_x = self.min_x.min(x);
        self.min_y = self.min_y.min(y);
        self.min_z = self.min_z.min(z);
        self.max_x = self.max_x.max(x);
        self.max_y = self.max_y.max(y);
        self.max_z = self.max_z.max(z);
        self.sample_count += 1;
    }

    /// Get centroid (center of bounding box)
    #[inline]
    pub fn centroid(&self) -> (f64, f64, f64) {
        if !self.is_valid() {
            return (0.0, 0.0, 0.0);
        }
        (
            (self.min_x + self.max_x) / 2.0,
            (self.min_y + self.max_y) / 2.0,
            (self.min_z + self.max_z) / 2.0,
        )
    }

    /// Check if bounds reach more than [`crate::limits::LARGE_COORD_THRESHOLD_METERS`]
    /// (1 km, in METRES; was 10 km before #4934) from the origin.
    ///
    /// The sampled values are raw `IfcCartesianPoint` coordinates in the
    /// file's length unit, so the caller passes `length_unit_scale` (file
    /// unit to metres, e.g. 0.001 for millimetres, 1000.0 for kilometres)
    /// and the comparison happens in metres. Gating on the raw values against
    /// a metre-shaped constant let a kilometre-unit model 500 000 km out read
    /// as "500 < 1000" and skip the RTC rebase, and the caller's scaling
    /// afterwards could not undo a decision already taken.
    #[inline]
    pub fn has_large_coordinates(&self, length_unit_scale: f64) -> bool {
        if !self.is_valid() {
            return false;
        }
        [
            self.min_x,
            self.min_y,
            self.min_z,
            self.max_x,
            self.max_y,
            self.max_z,
        ]
        .iter()
        .any(|v| (v * length_unit_scale).abs() > crate::limits::LARGE_COORD_THRESHOLD_METERS)
    }

    /// The RTC verdict in metres: `None` when no point was sampled, `Large`
    /// with the unit-scaled bbox centre when a corner is past the threshold
    /// (see [`has_large_coordinates`](Self::has_large_coordinates)), `Small`
    /// otherwise. The centre can be inside the threshold while a corner is not,
    /// which is why the decision is carried rather than re-derived from it.
    #[inline]
    pub fn rtc_offset(&self, length_unit_scale: f64) -> Option<crate::RtcVerdict> {
        if !self.is_valid() {
            return None;
        }
        Some(if self.has_large_coordinates(length_unit_scale) {
            let (x, y, z) = self.centroid();
            let s = length_unit_scale;
            crate::RtcVerdict::Large { anchor: (x * s, y * s, z * s) }
        } else {
            crate::RtcVerdict::Small
        })
    }
}

impl Default for ModelBounds {
    fn default() -> Self {
        Self::new()
    }
}

/// Scan IFC content to extract model bounds from IfcCartesianPoint entities
///
/// This is a fast first-pass scan that extracts coordinate values directly from
/// the IFC text without full entity decoding. It samples points to determine
/// if the model has large coordinates that need RTC shifting.
///
/// # Performance
/// This scans through the file once, looking for IFCCARTESIANPOINT patterns.
/// It's much faster than full entity parsing since it only extracts coordinates.
pub fn scan_model_bounds<T>(content: &T) -> ModelBounds
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    let mut bounds = ModelBounds::new();

    // Use EntityScanner for efficient scanning
    let mut scanner = EntityScanner::new(content);

    while let Some((_id, type_name, start, end)) = scanner.next_entity() {
        // Only process cartesian points. STEP keyword case is not
        // significant (ISO 10303-21) and the scanner returns it as written.
        if !crate::keyword_eq(type_name, "IFCCARTESIANPOINT") {
            continue;
        }

        // Extract the entity content
        let entity_text = &content[start..end];

        // Parse coordinates from IFCCARTESIANPOINT((x,y,z));
        if let Some(coords) = extract_point_coordinates(entity_text) {
            let (x, y, z) = coords;

            // Skip coordinates no mesh can hold
            if in_mesh_range([x, y, z]) {
                bounds.expand(x, y, z);
            }
        }
    }

    bounds
}

/// Whether a mesh, whose vertices are f32, can hold the point. A coordinate
/// beyond that range (`1.E39`) would move the centre, and with it the offset of
/// the whole model, by more than any vertex can take back.
fn in_mesh_range(point: [f64; 3]) -> bool {
    point.iter().all(|v| (*v as f32).is_finite())
}

/// Extract coordinates from an IfcCartesianPoint record
/// Format: IFCCARTESIANPOINT((x,y)) or IFCCARTESIANPOINT((x,y,z)); `z` is 0
/// for a 2D point. Read through [`crate::parser::StepRecord`], so a comment
/// is trivia and a number is a STEP literal, not whatever `str::parse` takes.
fn extract_point_coordinates<T>(bytes: &T) -> Option<(f64, f64, f64)>
where
    T: AsRef<[u8]> + ?Sized,
{
    crate::parser::StepRecord::parse(bytes.as_ref())?.point_at(0)
}

/// Scan model bounds focusing on placement coordinates
///
/// This variant specifically looks at IfcLocalPlacement and transformation
/// coordinates, which are more representative of where geometry will be placed.
/// Useful for models where cartesian points include local/relative coordinates.
///
/// A point no placement references is kept only when it is "large"
/// ([`crate::limits::LARGE_COORD_THRESHOLD_METERS`]). The coordinates are raw
/// file numbers, so the caller passes `length_unit_scale` (file unit to
/// metres) and the comparison happens in metres, as in
/// [`ModelBounds::has_large_coordinates`] (#4934). A raw `1000.0` let a
/// millimetre model keep every point past one METRE, so the filter did
/// nothing (CORE-13). A scale that is not finite and positive reads as 1.0.
pub fn scan_placement_bounds<T>(content: &T, length_unit_scale: f64) -> ModelBounds
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    let scale = if length_unit_scale.is_finite() && length_unit_scale > 0.0 { length_unit_scale } else { 1.0 };
    let is_large = |v: f64| (v * scale).abs() > crate::limits::LARGE_COORD_THRESHOLD_METERS;
    let mut bounds = ModelBounds::new();
    let mut scanner = EntityScanner::new(content);

    // Track which cartesian point IDs are referenced by placements (HashSet for O(1) lookups)
    let mut placement_point_ids: HashSet<u32> = HashSet::new();

    // First pass: find cartesian points referenced by Axis2Placement3D
    while let Some((_id, type_name, start, end)) = scanner.next_entity() {
        if crate::keyword_eq(type_name, "IFCAXIS2PLACEMENT3D") {
            let entity_text = &content[start..end];
            // Extract the Location reference (first attribute)
            if let Some(ref_id) = extract_first_reference(entity_text) {
                placement_point_ids.insert(ref_id);
            }
        }
    }

    // Second pass: extract coordinates from referenced points
    scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if crate::keyword_eq(type_name, "IFCCARTESIANPOINT") {
            // Check if this point is referenced by a placement
            let is_placement_point = placement_point_ids.contains(&id);

            // For placement points, always include them
            // For other points, only include if they have large coordinates
            let entity_text = &content[start..end];
            if let Some(coords) = extract_point_coordinates(entity_text) {
                let (x, y, z) = coords;

                // Skip coordinates no mesh can hold
                if !in_mesh_range([x, y, z]) {
                    continue;
                }

                // Include placement points and points with large coordinates (including Z axis)
                if is_placement_point || is_large(x) || is_large(y) || is_large(z) {
                    bounds.expand(x, y, z);
                }
            }
        }
    }

    // If no placement points found, fall back to full scan
    if !bounds.is_valid() {
        return scan_model_bounds(content);
    }

    bounds
}

/// How often [`ProjectUnitMap::placement_bounds`] may read a file's size in
/// records that several units share.
const SHARED_READS: usize = 16;

impl ProjectUnitMap {
    /// [`scan_placement_bounds`] of a file whose projects use different units
    /// (#14634), in metres. A raw coordinate says nothing until its project is
    /// known, so the points are those an element reaches over its references,
    /// each read in the units of that element. One that elements in different
    /// units share is a point in each of them. `own_scale` is the first
    /// project's. Elements whose unit geometry refuses are passed over: for the
    /// first project it is `None`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn placement_bounds(&self, content: &[u8], own_scale: Option<f64>, decoder: &mut EntityDecoder) -> ModelBounds {
        let (mut placed, mut all) = (ModelBounds::new(), ModelBounds::new());
        // The elements of the first project's units, then those of each group.
        let mut elements = vec![Vec::new(); self.groups().len() + 1];
        let mut scanner = EntityScanner::new(content);
        while let Some((element, kind, start, end)) = scanner.next_entity() {
            if crate::is_geometry_job(kind, &content[start..end]) {
                elements[self.group_of(element).map_or(0, |group| group + 1)].push(element);
            }
        }
        let mut seen: FxHashSet<u32> = FxHashSet::default();
        let mut read = 0usize;
        for (place, mut open) in elements.into_iter().enumerate() {
            let scale = match place.checked_sub(1).map(|group| &self.groups()[group]) {
                Some(scales) => scales.length_unit_refused.is_none().then_some(scales.geometry_length_scale()),
                None => own_scale,
            };
            let Some(scale) = scale else { continue };
            // Every group reads what it shares with the others once more. A file
            // made of many units and one shared body would take forever, so past
            // a few times its size a shared point counts for the earlier units.
            if read <= content.len().saturating_mul(SHARED_READS) {
                seen.clear();
            }
            let point_of = |record: &StepRecord| {
                let (x, y, z) = record.point_at(0)?;
                let point = [x * scale, y * scale, z * scale];
                in_mesh_range(point).then_some(point)
            };
            while let Some(id) = open.pop() {
                if !seen.insert(id) {
                    continue;
                }
                let Some(bytes) = decoder.get_raw_bytes(id) else { continue };
                read += bytes.len();
                let Some(record) = StepRecord::parse(bytes) else { continue };
                if record.keyword_is(b"IFCCARTESIANPOINT") {
                    if let Some([x, y, z]) = point_of(&record) {
                        all.expand(x, y, z);
                        if crate::limits::coord_is_large((x, y, z)) {
                            placed.expand(x, y, z);
                        }
                    }
                } else if record.keyword_is(b"IFCAXIS2PLACEMENT3D") {
                    // Read here, not when the walk comes to the point: a curve
                    // may have reached it first.
                    let location = extract_first_reference(bytes).and_then(|id| decoder.get_raw_bytes(id));
                    if let Some([x, y, z]) = location.and_then(StepRecord::parse).and_then(|record| point_of(&record)) {
                        placed.expand(x, y, z);
                    }
                }
                crate::sparse_source::for_each_record_ref(bytes, |id| open.push(id));
            }
        }
        if placed.is_valid() { placed } else { all }
    }
}

/// The `Location` reference (attribute 0) of an `IfcAxis2Placement3D` record.
fn extract_first_reference<T>(bytes: &T) -> Option<u32>
where
    T: AsRef<[u8]> + ?Sized,
{
    crate::parser::StepRecord::parse(bytes.as_ref())?
        .ref_at(crate::slot::IfcAxis2Placement3D::LOCATION.index())
}

#[cfg(test)]
#[path = "model_bounds_tests.rs"]
mod tests;
