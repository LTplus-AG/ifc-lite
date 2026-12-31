// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Scalar abstraction for the mesher and its adjoint validation.
//!
//! The extrusion mesher used to be written directly against `f64`. It is now
//! written against [`GeomScalar`], with `f64` as the production instantiation.
//! Every arithmetic expression is unchanged and every branch is taken on the
//! **primal** value ([`GeomScalar::value`], the identity for `f64`), so the
//! `f64` monomorphisation is bit-for-bit the code that shipped before — a
//! property that `extrusion::byte_identity_tests` asserts against verbatim
//! copies of the pre-refactor functions.
//!
//! The point of the abstraction is that a second instantiation (a forward-mode
//! dual number, see `scalar_adjoint_battery`) can run the *same* mesher and carry
//! derivatives of every emitted vertex coordinate with respect to design
//! parameters. Nothing in the production build pays for it: there is exactly
//! one non-test instantiation, and monomorphisation erases the trait.
//!
//! Where a mesh is written, the mesher writes through [`MeshSink`] rather than
//! into [`crate::mesh::Mesh`] directly. `Mesh` stores `f32`, which is a
//! staircase function of the inputs and therefore not differentiable; the dual
//! sink stores the scalar unrounded. That quantisation is the *only* difference
//! between the two instantiations, and it is measured rather than assumed (see
//! `scalar_adjoint_tests.rs`).

use nalgebra::{Matrix4, Point3, Vector3};
use std::cell::Cell;
use std::fmt::Debug;
use std::ops::{Add, Div, Mul, Neg, Sub};

thread_local! {
    /// Vertices written via tracked `f64 -> f32` builders on this thread.
    static NARROWED_ADDED: Cell<usize> = const { Cell::new(0) };
    /// Per-axis count of `f64 -> f32` casts that changed the value on this thread.
    static NARROWED_ROUNDED: Cell<[usize; 3]> = const { Cell::new([0; 3]) };
}

/// Bitmask of all three axes (`1 << 0` = X, `1 << 1` = Y, `1 << 2` = Z)
/// narrowed from `f64` to `f32` without rounding.
pub(crate) const EXACT_ALL: u8 = 0b111;

/// Snapshot of the thread-local `f64 -> f32` narrowing counters around one read.
#[derive(Clone, Copy)]
pub(crate) struct NarrowingMark {
    added: usize,
    rounded: [usize; 3],
}

/// Read the current `f64 -> f32` narrowing counters on this thread.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn narrowing_mark() -> NarrowingMark {
    NarrowingMark { added: NARROWED_ADDED.get(), rounded: NARROWED_ROUNDED.get() }
}

/// Per-axis bitmask (`1 << k`): set only when every vertex of the mesh was
/// written through a tracked `f64 -> f32` path since `mark` and no cast on
/// that axis rounded.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn exact_axes_since(mark: NarrowingMark, vertex_count: usize) -> u8 {
    let now = narrowing_mark();
    if vertex_count == 0 || now.added.wrapping_sub(mark.added) < vertex_count {
        return 0;
    }
    u8::from(now.rounded[0] == mark.rounded[0])
        | (u8::from(now.rounded[1] == mark.rounded[1]) << 1)
        | (u8::from(now.rounded[2] == mark.rounded[2]) << 2)
}

/// Narrow three `f64` coordinates to `f32`, recording any axis that rounded.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn narrow_coords(coords: [f64; 3]) -> [f32; 3] {
    let out = [coords[0] as f32, coords[1] as f32, coords[2] as f32];
    let r0 = f64::from(out[0]) != coords[0];
    let r1 = f64::from(out[1]) != coords[1];
    let r2 = f64::from(out[2]) != coords[2];
    if r0 || r1 || r2 {
        let rounded = NARROWED_ROUNDED.get();
        NARROWED_ROUNDED.set([
            rounded[0].wrapping_add(usize::from(r0)),
            rounded[1].wrapping_add(usize::from(r1)),
            rounded[2].wrapping_add(usize::from(r2)),
        ]);
    }
    out
}

/// Narrow a newly added vertex position to `f32`, counting the vertex and any
/// axis that rounded.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn narrow_added(point: Point3<f64>) -> [f32; 3] {
    NARROWED_ADDED.set(NARROWED_ADDED.get().wrapping_add(1));
    narrow_coords([point.x, point.y, point.z])
}

/// The scalar the mesher is generic over.
///
/// Deliberately minimal: only the operations the extrusion path actually
/// performs. Comparisons are **not** part of the trait — every branch in the
/// mesher compares `x.value()` against a constant, which is the correct
/// piecewise-smooth semantics for a derivative-carrying scalar (the derivative
/// is that of the branch the primal selects) and the identity for `f64`.
pub(crate) trait GeomScalar:
    Copy
    + Clone
    + PartialEq
    + Debug
    + 'static
    + Add<Output = Self>
    + Sub<Output = Self>
    + Mul<Output = Self>
    + Div<Output = Self>
    + Neg<Output = Self>
{
    /// Lift a constant.
    fn from_f64(v: f64) -> Self;
    /// The primal value. Identity for `f64`.
    fn value(self) -> f64;
    fn sqrt(self) -> Self;
    fn abs(self) -> Self;
    #[inline]
    fn is_finite(self) -> bool {
        self.value().is_finite()
    }
}

impl GeomScalar for f64 {
    #[inline]
    fn from_f64(v: f64) -> Self {
        v
    }
    #[inline]
    fn value(self) -> f64 {
        self
    }
    #[inline]
    fn sqrt(self) -> Self {
        f64::sqrt(self)
    }
    #[inline]
    fn abs(self) -> Self {
        f64::abs(self)
    }
}

/// `Vector3::magnitude_squared`, in the same accumulation order nalgebra uses
/// for a 3-element real dot product (`x*x + y*y + z*z`, left-associated).
#[inline]
pub(crate) fn magnitude_squared3<S: GeomScalar>(v: &Vector3<S>) -> S {
    v.x * v.x + v.y * v.y + v.z * v.z
}

/// `Vector3::try_normalize`, replicating nalgebra 0.35's implementation
/// (`n = norm(); if n <= min_norm { None } else { Some(self.unscale(n)) }`).
#[inline]
pub(crate) fn try_normalize3<S: GeomScalar>(v: &Vector3<S>, min_norm: f64) -> Option<Vector3<S>> {
    let n = magnitude_squared3(v).sqrt();
    if n.value() <= min_norm {
        None
    } else {
        Some(Vector3::new(v.x / n, v.y / n, v.z / n))
    }
}

/// `Matrix4::transform_point`, replicating nalgebra 0.35's implementation:
/// `n = m30*x + m31*y + m32*z + m33`, then `(M3x3 * p + t) / n` when `n != 0`.
#[inline]
pub(crate) fn transform_point4<S: GeomScalar>(m: &Matrix4<S>, p: &Point3<S>) -> Point3<S> {
    let (x, y, z) = (p.x, p.y, p.z);
    let n = m[(3, 0)] * x + m[(3, 1)] * y + m[(3, 2)] * z + m[(3, 3)];
    let tx = m[(0, 0)] * x + m[(0, 1)] * y + m[(0, 2)] * z + m[(0, 3)];
    let ty = m[(1, 0)] * x + m[(1, 1)] * y + m[(1, 2)] * z + m[(1, 3)];
    let tz = m[(2, 0)] * x + m[(2, 1)] * y + m[(2, 2)] * z + m[(2, 3)];
    if n.value() != 0.0 {
        Point3::new(tx / n, ty / n, tz / n)
    } else {
        Point3::new(tx, ty, tz)
    }
}

/// The mesh-writing surface the extrusion mesher uses.
///
/// `Mesh` (f32-backed, production) and the spike's dual-number mesh both
/// implement it, so the mesher body is shared verbatim between them.
pub(crate) trait MeshSink<S: GeomScalar> {
    fn vertex_count(&self) -> usize;
    /// Capacity hint only; must not change emitted bytes.
    fn reserve(&mut self, vertices: usize, indices: usize);
    fn add_vertex(&mut self, position: Point3<S>, normal: Vector3<S>);
    fn add_triangle(&mut self, i0: u32, i1: u32, i2: u32);
    /// Read back a previously written position (positions are rewritten in
    /// place by `apply_transform`).
    fn position(&self, index: usize) -> Point3<S>;
    fn set_position(&mut self, index: usize, position: Point3<S>);
    /// Transform the normal buffer. Sink-specific because it needs a 4x4
    /// inverse; normals do not enter any quantity the spike differentiates
    /// (the divergence-theorem volume is a function of positions and indices
    /// only), so the dual sink is free to skip it.
    fn transform_normals(&mut self, transform: &Matrix4<S>);
}

impl MeshSink<f64> for crate::mesh::Mesh {
    #[inline]
    fn vertex_count(&self) -> usize {
        crate::mesh::Mesh::vertex_count(self)
    }
    #[inline]
    fn reserve(&mut self, vertices: usize, indices: usize) {
        self.positions.reserve(vertices * 3);
        self.normals.reserve(vertices * 3);
        self.indices.reserve(indices);
    }
    #[inline]
    fn add_vertex(&mut self, position: Point3<f64>, normal: Vector3<f64>) {
        crate::mesh::Mesh::add_vertex(self, position, normal)
    }
    #[inline]
    fn add_triangle(&mut self, i0: u32, i1: u32, i2: u32) {
        crate::mesh::Mesh::add_triangle(self, i0, i1, i2)
    }
    #[inline]
    fn position(&self, index: usize) -> Point3<f64> {
        Point3::new(
            self.positions[index * 3] as f64,
            self.positions[index * 3 + 1] as f64,
            self.positions[index * 3 + 2] as f64,
        )
    }
    #[inline]
    fn set_position(&mut self, index: usize, position: Point3<f64>) {
        let [x, y, z] = narrow_coords([position.x, position.y, position.z]);
        self.positions[index * 3] = x;
        self.positions[index * 3 + 1] = y;
        self.positions[index * 3 + 2] = z;
    }
    #[inline]
    fn transform_normals(&mut self, transform: &Matrix4<f64>) {
        crate::math::normals::transform_normals_in_place(&mut self.normals, transform);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hand-written `transform_point4` must be bit-identical to nalgebra's
    /// `Matrix4::transform_point` for `f64`, since production now routes
    /// through it.
    #[test]
    fn transform_point4_matches_nalgebra_bitwise() {
        let mut state = 0x9E3779B97F4A7C15u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64 * 20.0 - 10.0
        };
        for _ in 0..2000 {
            let mut m = Matrix4::<f64>::zeros();
            for i in 0..4 {
                for j in 0..4 {
                    m[(i, j)] = next();
                }
            }
            let p = Point3::new(next(), next(), next());
            let a = m.transform_point(&p);
            let b = transform_point4(&m, &p);
            assert_eq!(a.x.to_bits(), b.x.to_bits(), "x mismatch");
            assert_eq!(a.y.to_bits(), b.y.to_bits(), "y mismatch");
            assert_eq!(a.z.to_bits(), b.z.to_bits(), "z mismatch");
        }
        // Affine matrices (bottom row 0,0,0,1) are the production case.
        for _ in 0..2000 {
            let mut m = Matrix4::<f64>::identity();
            for i in 0..3 {
                for j in 0..4 {
                    m[(i, j)] = next();
                }
            }
            let p = Point3::new(next(), next(), next());
            let a = m.transform_point(&p);
            let b = transform_point4(&m, &p);
            assert_eq!(a.x.to_bits(), b.x.to_bits());
            assert_eq!(a.y.to_bits(), b.y.to_bits());
            assert_eq!(a.z.to_bits(), b.z.to_bits());
        }
    }

    #[test]
    fn try_normalize3_matches_nalgebra_bitwise() {
        let mut state = 0xD1B54A32D192ED03u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64 * 4.0 - 2.0
        };
        for _ in 0..4000 {
            let v = Vector3::new(next(), next(), next());
            let a = v.try_normalize(1e-10);
            let b = try_normalize3(&v, 1e-10);
            match (a, b) {
                (None, None) => {}
                (Some(a), Some(b)) => {
                    assert_eq!(a.x.to_bits(), b.x.to_bits());
                    assert_eq!(a.y.to_bits(), b.y.to_bits());
                    assert_eq!(a.z.to_bits(), b.z.to_bits());
                }
                _ => panic!("try_normalize disagreement on {v:?}"),
            }
            assert_eq!(
                v.magnitude_squared().to_bits(),
                magnitude_squared3(&v).to_bits()
            );
        }
    }
}
