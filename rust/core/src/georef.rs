// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IFC Georeferencing Support
//!
//! Handles IfcMapConversion and IfcProjectedCRS for coordinate transformations.
//! Supports both IFC4 native entities and IFC2X3 ePSet_MapConversion fallback.

#[cfg(test)]
use crate::decoder::EntityDecoder;
#[cfg(test)]
use crate::generated::IfcType;

mod extractor;

mod projected_crs;

#[path = "georef_parse.rs"]
mod georef_parse;

#[path = "georef_pset.rs"]
mod georef_pset;

#[path = "georef_operation.rs"]
mod georef_operation;

#[path = "georef_details.rs"]
mod georef_details;
pub use georef_details::{CoordinateOperationKind, GeoReferenceDetails};

#[path = "georef_candidates.rs"]
mod georef_candidates;

#[path = "georef_owner.rs"]
mod georef_owner;

#[path = "georef_site.rs"]
mod georef_site;
pub use georef_site::{model_true_north, site_ref_location, unit_xy, SiteRefLocation};

/// Where the georeferencing data was authored in the file.
///
/// Single discriminator shared (string-for-string) with the TS parser's
/// `GeoreferenceInfo.source`, so server consumers and browser consumers see
/// the same provenance for the same model.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GeoRefSource {
    /// IFC4 `IfcMapConversion` (+ optional `IfcProjectedCRS`).
    MapConversion,
    /// Property-set fallback: IFC2x3 `ePSet_MapConversion`, or the
    /// `ePSet_MapConversionScaled` / `ePSet_RigidOperation` carrying the
    /// IFC4X3 operations into older schemas.
    EPSetMapConversion,
    /// Legacy `IfcSite.RefLatitude`/`RefLongitude` (WGS84 degrees).
    SiteLocation,
}

impl GeoRefSource {
    /// Stable wire label (matches the TS parser's `source` union).
    pub fn label(self) -> &'static str {
        match self {
            Self::MapConversion => "mapConversion",
            Self::EPSetMapConversion => "ePSetMapConversion",
            Self::SiteLocation => "siteLocation",
        }
    }
}

/// Georeferencing information extracted from IFC model
#[derive(Debug, Clone)]
pub struct GeoReference {
    /// CRS name (e.g., "EPSG:32632")
    pub crs_name: Option<String>,
    /// CRS description from `IfcProjectedCRS.Description`.
    pub crs_description: Option<String>,
    /// Geodetic datum (e.g., "WGS84")
    pub geodetic_datum: Option<String>,
    /// Vertical datum (e.g., "NAVD88")
    pub vertical_datum: Option<String>,
    /// Map projection (e.g., "UTM Zone 32N")
    pub map_projection: Option<String>,
    /// Map zone (e.g., "32N") from `IfcProjectedCRS.MapZone`.
    pub map_zone: Option<String>,
    /// Map unit name resolved from `IfcProjectedCRS.MapUnit`
    /// (e.g. "METRE", "MILLIMETRE"). `None` when no MapUnit is authored —
    /// per spec the project length unit then applies.
    pub map_unit: Option<String>,
    /// Scale factor converting MapConversion values to metres, derived from
    /// `MapUnit` (0.001 for millimetres). `None` when no MapUnit is authored.
    pub map_unit_scale: Option<f64>,
    /// Where the data was authored (`IfcMapConversion`, ePSet fallback, or
    /// legacy `IfcSite` lat/long). `None` when only a named
    /// `IfcProjectedCRS` was found: no conversion was authored, or the one
    /// authored was refused, so nothing placed the model. The TS twin leaves
    /// `source` unset in the same case.
    pub source: Option<GeoRefSource>,
    /// False easting (X offset to map CRS)
    pub eastings: f64,
    /// False northing (Y offset to map CRS)
    pub northings: f64,
    /// Orthogonal height (Z offset)
    pub orthogonal_height: f64,
    /// X-axis abscissa (cos of rotation angle)
    pub x_axis_abscissa: f64,
    /// X-axis ordinate (sin of rotation angle)
    pub x_axis_ordinate: f64,
    /// Scale factor (default 1.0)
    pub scale: f64,
    /// Per-axis factors from `IfcMapConversionScaled.FactorX/Y/Z` (IFC4X3),
    /// each 1.0 when absent. Per the schema they scale coordinates, not
    /// units (`scale` converts units): each multiplies its own local axis
    /// before the rotation, on top of `scale`. Ignoring them applied a
    /// conversion authored with factors of 0.3048 at 3.28x.
    pub factor_x: f64,
    pub factor_y: f64,
    pub factor_z: f64,
    /// True once an `IfcMapConversion` (or its `Scaled` subtype) was parsed.
    /// Presence is then reported even for a conversion whose translations are
    /// all zero (a rotation- or scale-only conversion), matching the TS
    /// twin, which sets `hasGeoreference` whenever a conversion parsed.
    pub has_map_conversion: bool,
}

impl Default for GeoReference {
    fn default() -> Self {
        Self {
            crs_name: None,
            crs_description: None,
            geodetic_datum: None,
            vertical_datum: None,
            map_projection: None,
            map_zone: None,
            map_unit: None,
            map_unit_scale: None,
            source: None,
            eastings: 0.0,
            northings: 0.0,
            orthogonal_height: 0.0,
            x_axis_abscissa: 1.0, // No rotation (cos(0) = 1)
            x_axis_ordinate: 0.0, // No rotation (sin(0) = 0)
            scale: 1.0,
            factor_x: 1.0,
            factor_y: 1.0,
            factor_z: 1.0,
            has_map_conversion: false,
        }
    }
}

impl GeoReference {
    /// Create new georeferencing info with defaults
    pub fn new() -> Self {
        Self::default()
    }

    /// Check if georeferencing is present.
    ///
    /// A parsed `IfcMapConversion` is presence on its own: the value test
    /// alone dropped a rotation-only conversion (zero offsets, 30 degrees to
    /// grid north) as "no georeferencing" while the browser reported one.
    /// A parsed `IfcRigidOperation` uses the same placement source, even
    /// when its translation is zero. WKT-only presence is carried separately
    /// by [`GeoReferenceDetails`].
    #[inline]
    pub fn has_georef(&self) -> bool {
        self.has_map_conversion
            || self.source == Some(GeoRefSource::MapConversion)
            || self.crs_name.is_some()
            || self.eastings != 0.0
            || self.northings != 0.0
            || self.orthogonal_height != 0.0
    }

    /// Get rotation angle in radians
    #[inline]
    pub fn rotation(&self) -> f64 {
        self.x_axis_ordinate.atan2(self.x_axis_abscissa)
    }

    /// Normalize the X-axis direction to a unit vector, and refuse the
    /// transform components that have no usable value.
    ///
    /// `IfcMapConversion.XAxisAbscissa/Ordinate` form a DIRECTION — files may
    /// author non-unit components. `local_to_map`/`to_matrix` use them
    /// directly as cos/sin, so without normalization those disagreed with
    /// [`rotation`](Self::rotation) (which `atan2`-normalizes) within one
    /// payload, and with the TS parser's matrix (alignment audit). Called at
    /// parse time by every extraction path.
    ///
    /// A direction with no usable length (both components authored `0.`, or
    /// two finite components whose `hypot` overflows) is reset to
    /// the identity `(1, 0)`, the angle the TS twin's `atan2(0, 0)` gives.
    /// Any positive length is a direction, however short: an `f64::EPSILON`
    /// cut-off dropped the rotation of `(1.E-17, 1.E-17)`, which the TS
    /// twin's `atan2` reads as 45°.
    /// Passed through, `(0, 0)` collapsed every map coordinate to
    /// `(Eastings, Northings)` and an infinite length divided into NaN. An
    /// `IfcMapConversion` or ePSet with a non-finite placement component never
    /// gets here: both extractors refuse the placement whole (#7678).
    ///
    /// `Scale` and `FactorX/Y/Z` follow the same rule: zero collapses every
    /// coordinate onto the translation and a non-finite value poisons it, so
    /// either resets to 1.0 (the TS twin reads a zero `Scale` as 1.0 through
    /// `scale || 1.0`).
    fn sanitize_transform(&mut self) {
        let (mut abscissa, mut ordinate) = (self.x_axis_abscissa, self.x_axis_ordinate);
        let mut len = abscissa.hypot(ordinate);
        if len > 0.0 && len < f64::MIN_POSITIVE {
            // A subnormal length is rounded to the subnormal grid:
            // `hypot(5.E-324, 5.E-324)` is `5.E-324`, so dividing by it gave
            // `(1, 1)`, not a unit vector. Scale up by an exact power of two
            // first; normal lengths are untouched.
            let up = 2f64.powi(1000);
            (abscissa, ordinate) = (abscissa * up, ordinate * up);
            len = abscissa.hypot(ordinate);
        }
        if !(len.is_finite() && len > 0.0) {
            self.x_axis_abscissa = 1.0;
            self.x_axis_ordinate = 0.0;
        } else if (len - 1.0).abs() > f64::EPSILON {
            self.x_axis_abscissa = abscissa / len;
            self.x_axis_ordinate = ordinate / len;
        }
        for s in [&mut self.scale, &mut self.factor_x, &mut self.factor_y, &mut self.factor_z] {
            if !(s.is_finite() && *s != 0.0) {
                *s = 1.0;
            }
        }
    }

    /// Effective per-axis scale: the uniform `Scale` times the
    /// `IfcMapConversionScaled` factor for that axis.
    #[inline]
    fn axis_scales(&self) -> (f64, f64, f64) {
        (
            self.scale * self.factor_x,
            self.scale * self.factor_y,
            self.scale * self.factor_z,
        )
    }

    /// Transform local coordinates to map coordinates
    ///
    /// Per IFC4x3 `IfcMapConversion`: "a scaling of the three axes (x,y,z),
    /// by the same Scale, followed by an anti-clockwise rotation about the
    /// z-axis [...] and then a translation in (x,y,z) of Eastings,
    /// Northings, OrthogonalHeight" — note the Scale applies to z as well
    /// ("one scale is applied equally to x, y and z, to convert units").
    /// `IfcMapConversionScaled` adds a per-axis factor on top of that.
    #[inline]
    pub fn local_to_map(&self, x: f64, y: f64, z: f64) -> (f64, f64, f64) {
        let cos_r = self.x_axis_abscissa;
        let sin_r = self.x_axis_ordinate;
        let (sx, sy, sz) = self.axis_scales();
        let (x, y, z) = (sx * x, sy * y, sz * z);

        let e = cos_r * x - sin_r * y + self.eastings;
        let n = sin_r * x + cos_r * y + self.northings;
        let h = z + self.orthogonal_height;

        (e, n, h)
    }

    /// Transform map coordinates to local coordinates
    #[inline]
    pub fn map_to_local(&self, e: f64, n: f64, h: f64) -> (f64, f64, f64) {
        let cos_r = self.x_axis_abscissa;
        let sin_r = self.x_axis_ordinate;
        // Divide by `local_to_map`'s per-axis scale, leaving the axis
        // unscaled only where that scale has no inverse (zero, or a product
        // that overflowed or underflowed). An `f64::EPSILON` cut-off left a
        // small but valid scale (`1.E-9 * 1.E-9`) unapplied, and a reciprocal
        // overflows for a subnormal one (`1.E-310`); the TS twin divides.
        let unscale = |v: f64, s: f64| if s.is_finite() && s != 0.0 { v / s } else { v };
        let (sx, sy, sz) = self.axis_scales();

        let dx = e - self.eastings;
        let dy = n - self.northings;

        // Inverse rotation (transpose), then undo the per-axis scale.
        let x = unscale(cos_r * dx + sin_r * dy, sx);
        let y = unscale(-sin_r * dx + cos_r * dy, sy);
        // Scale applies to z too (IfcMapConversion scales all three axes).
        let z = unscale(h - self.orthogonal_height, sz);

        (x, y, z)
    }

    /// Get 4x4 transformation matrix (column-major for OpenGL/WebGL)
    pub fn to_matrix(&self) -> [f64; 16] {
        let cos_r = self.x_axis_abscissa;
        let sin_r = self.x_axis_ordinate;
        let (sx, sy, sz) = self.axis_scales();

        // Column-major 4x4 matrix: scale each local axis, then rotate.
        [
            sx * cos_r,
            sx * sin_r,
            0.0,
            0.0,
            -sy * sin_r,
            sy * cos_r,
            0.0,
            0.0,
            0.0,
            0.0,
            // Scale applies to z as well (IfcMapConversion scales all three axes).
            sz,
            0.0,
            self.eastings,
            self.northings,
            self.orthogonal_height,
            1.0,
        ]
    }
}

/// Extract georeferencing from IFC content
pub struct GeoRefExtractor;

#[cfg(test)]
#[path = "georef_tests.rs"]
mod georef_tests;
