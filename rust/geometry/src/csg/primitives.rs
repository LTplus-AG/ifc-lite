// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The plane and triangle types of plane clipping, and its per-triangle result.

use nalgebra::{Point3, Vector3};
use smallvec::SmallVec;

/// Type alias for small triangle collections (typically 1-2 triangles from clipping)
pub type TriangleVec = SmallVec<[Triangle; 4]>;

/// Plane definition for clipping
#[derive(Debug, Clone, Copy)]
pub struct Plane {
    /// Point on the plane
    pub point: Point3<f64>,
    /// Normal vector (must be normalized)
    pub normal: Vector3<f64>,
}

impl Plane {
    /// Create a new plane
    pub fn new(point: Point3<f64>, normal: Vector3<f64>) -> Self {
        Self {
            point,
            normal: normal.normalize(),
        }
    }

    /// The same plane seen from behind. Every signed distance has exactly the
    /// opposite sign: [`Self::new`] would round the normal a second time.
    pub(crate) fn reversed(&self) -> Self {
        Self { point: self.point, normal: -self.normal }
    }

    /// Calculate signed distance from point to plane
    /// Positive = in front, Negative = behind
    pub fn signed_distance(&self, point: &Point3<f64>) -> f64 {
        (point - self.point).dot(&self.normal)
    }
}

/// Triangle clipping result
#[derive(Debug, Clone)]
pub enum ClipResult {
    /// Triangle is completely in front (keep it)
    AllFront(Triangle),
    /// Triangle is completely behind (discard it)
    AllBehind,
    /// Triangle intersects plane - returns new triangles (uses SmallVec to avoid heap allocation)
    Split(TriangleVec),
}

/// Triangle definition
#[derive(Debug, Clone)]
pub struct Triangle {
    pub v0: Point3<f64>,
    pub v1: Point3<f64>,
    pub v2: Point3<f64>,
}

impl Triangle {
    /// Create a new triangle
    #[inline]
    pub fn new(v0: Point3<f64>, v1: Point3<f64>, v2: Point3<f64>) -> Self {
        Self { v0, v1, v2 }
    }

    /// Calculate triangle normal.
    ///
    /// **Degenerate triangles get `+Z`, never NaN.** A zero-area (collapsed or
    /// exactly collinear) triangle has a zero-length cross product, and the
    /// plain `normalize()` this used to call is `v / |v|` — i.e. `0.0 / 0.0`,
    /// which is NaN in every component. Those NaNs were written verbatim into
    /// `Mesh::normals` by `add_triangle_to_mesh` (the only production caller of
    /// this method, via `ClippingProcessor::clip_mesh`), and they SURVIVED the
    /// mesh-hygiene pass: `clean_degenerate` / `drop_thin_triangles` rewrites
    /// only `indices`, so the degenerate triangle's vertices stay in
    /// `positions` / `normals` as ORPHANS carrying NaN. Six of duplex.ifc's
    /// material-layer wall slices shipped 81 NaN normal components that way,
    /// which the `@ifc-lite/provenance` node-hash domain check rightly rejects
    /// (every NaN bit pattern collapses to one quiet NaN when serialized, so
    /// accepting them would give distinct payloads the same hash).
    ///
    /// `+Z` is this crate's established convention for an undefined normal —
    /// the same fallback `csg::normals::calculate_normals` and
    /// `mesh::weld_impl`'s average-normals path already use — so a consumer
    /// that meets one meets them all. It is stated in the KERNEL's own Z-up
    /// frame, like every other normal this crate writes, so a viewer that
    /// converts to Y-up reads it back as `+Y`; that is the conversion doing its
    /// job, not a second convention. The value is arbitrary but must be a FIXED
    /// unit vector: a zero normal would just re-create the division by zero in
    /// any shader or exporter that re-normalizes.
    ///
    /// Non-degenerate triangles are unaffected, bit-for-bit: `try_normalize(0.0)`
    /// returns `Some(v.unscale(|v|))` for every `|v| > 0`, which is exactly what
    /// `normalize()` computed. The extra `is_finite` check covers the
    /// astronomically-unlikely underflow case where `|v|` rounds to zero from
    /// non-zero components (division would yield ±Inf, also out of domain).
    #[inline]
    pub fn normal(&self) -> Vector3<f64> {
        match self.cross_product().try_normalize(0.0) {
            Some(n) if n.x.is_finite() && n.y.is_finite() && n.z.is_finite() => n,
            _ => Vector3::new(0.0, 0.0, 1.0),
        }
    }

    /// Calculate the cross product of edges, which is twice the area vector.
    ///
    /// Returns a `Vector3<f64>` perpendicular to the triangle plane.
    /// For degenerate/collinear triangles, returns the zero vector.
    /// Use `is_degenerate()` or `try_normalize()` on the result if you need
    /// to detect and handle degenerate cases.
    #[inline]
    pub fn cross_product(&self) -> Vector3<f64> {
        let edge1 = self.v1 - self.v0;
        let edge2 = self.v2 - self.v0;
        edge1.cross(&edge2)
    }

    /// Calculate triangle area (half the magnitude of the cross product).
    #[inline]
    pub fn area(&self) -> f64 {
        self.cross_product().norm() * 0.5
    }

    /// Check if triangle is degenerate (zero area, collinear vertices).
    ///
    /// Uses `try_normalize` on the cross product with the specified epsilon.
    /// Returns `true` if the cross product cannot be normalized (i.e., degenerate).
    #[inline]
    pub fn is_degenerate(&self, epsilon: f64) -> bool {
        self.cross_product().try_normalize(epsilon).is_none()
    }
}
