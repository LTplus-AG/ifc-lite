// SPDX-License-Identifier: MPL-2.0
//! Project sealed native receipt evidence without inventing numerical authority.
use crate::native_types::{NativeDomain, NativeReceipt, RealizationKind};
use crate::runtime_native::fault;
use ifc_lite_geometry_runtime::{protocol::BooleanOperation, BrepHandle};
use ifc_lite_processing::element::retained_runtime::{
    NumericalReceipt, ReceiptDomain, ReceiptEvidence, ReceiptMesh, RuntimeFault,
};

impl ReceiptDomain for NativeDomain {
    fn incarnation(&self) -> Option<u64> {
        self.0.incarnation()
    }
    fn retire(&self) {
        self.0.retire()
    }
    fn same_domain(&self, other: &Self) -> bool {
        self.0.same_domain(&other.0)
    }
}

impl NumericalReceipt for NativeReceipt {
    type Object = BrepHandle;
    type Domain = NativeDomain;
    type Error = RuntimeFault;
    /// The largest boxed realization a receipt can own. A source face set holds its
    /// completion and, once consumed, a whole [`RetainedRealization`] besides.
    ///
    /// [`RetainedRealization`]: ifc_lite_geometry_runtime::RetainedRealization
    fn heap_bytes() -> u64 {
        use ifc_lite_geometry_runtime as runtime;
        [
            std::mem::size_of::<runtime::RetainedRealization>(),
            std::mem::size_of::<runtime::RetainedSourceFaceSet>(),
            std::mem::size_of::<runtime::RetainedAffineCopy>(),
            std::mem::size_of::<runtime::RetainedDependencyResult>(),
        ]
        .into_iter()
        .max()
        .unwrap_or_default() as u64
    }
    fn buffer_bytes(&self) -> Result<u64, RuntimeFault> {
        let capacities = match &self.kind {
            RealizationKind::SourceFaceSet(value) => {
                let mesh = &value.completion().tessellation;
                [
                    mesh.positions.capacity(),
                    mesh.flat_corner_normals.capacity(),
                    mesh.indices.capacity(),
                    mesh.revision_local_faces.capacity(),
                ]
            }
            RealizationKind::Construction(value) => {
                let mesh = &value.completion().tessellation;
                [
                    mesh.positions.capacity(),
                    mesh.flat_corner_normals.capacity(),
                    mesh.indices.capacity(),
                    mesh.revision_local_faces.capacity(),
                ]
            }
            RealizationKind::Boolean(value) => {
                let mesh = value.mesh();
                [
                    mesh.positions.capacity(),
                    mesh.corner_normals.capacity(),
                    mesh.indices.capacity(),
                    mesh.source_faces.capacity(),
                ]
            }
            RealizationKind::Affine(_) => [0; 4],
        };
        capacities
            .into_iter()
            .zip([8u64, 8, 4, 4])
            .try_fold(0u64, |sum, (n, size)| {
                (n as u64)
                    .checked_mul(size)
                    .and_then(|bytes| sum.checked_add(bytes))
                    .ok_or_else(|| RuntimeFault::resource_limit("receipt buffers overflow"))
            })
    }
    fn domain(&self) -> &Self::Domain {
        &self.domain
    }
    fn mesh(&self) -> Option<ReceiptMesh<'_>> {
        match &self.kind {
            RealizationKind::SourceFaceSet(value) => Some(ReceiptMesh {
                positions: &value.completion().tessellation.positions,
                indices: &value.completion().tessellation.indices,
                faces: &value.completion().tessellation.revision_local_faces,
            }),
            RealizationKind::Construction(value) => Some(ReceiptMesh {
                positions: &value.completion().tessellation.positions,
                indices: &value.completion().tessellation.indices,
                faces: &value.completion().tessellation.revision_local_faces,
            }),
            RealizationKind::Boolean(value) => Some(ReceiptMesh {
                positions: &value.mesh().positions,
                indices: &value.mesh().indices,
                faces: &value.mesh().source_faces,
            }),
            RealizationKind::Affine(_) => None,
        }
    }
    fn validate_live(&self) -> Result<(), Self::Error> {
        match &self.kind {
            RealizationKind::SourceFaceSet(value) => value.validate_live().map_err(fault),
            RealizationKind::Construction(value) => value.validate_live().map_err(fault),
            RealizationKind::Affine(value) => value.validate_live().map_err(fault),
            RealizationKind::Boolean(value) => value.validate_live().map_err(fault),
        }
    }
    fn object(&self) -> Self::Object {
        match &self.kind {
            RealizationKind::SourceFaceSet(value) => value.solid(),
            RealizationKind::Construction(value) => value.solid(),
            RealizationKind::Affine(value) => value.solid(),
            RealizationKind::Boolean(value) => value.solid(),
        }
    }
    fn evidence(&self) -> ReceiptEvidence<'_, Self::Object> {
        match &self.kind {
            RealizationKind::SourceFaceSet(value) => {
                ReceiptEvidence::Construction(value.completion())
            }
            RealizationKind::Construction(value) => {
                ReceiptEvidence::Construction(value.completion())
            }
            RealizationKind::Affine(value) => {
                let identity = value.operation_identity();
                ReceiptEvidence::Affine {
                    input: identity.input,
                    column_major: &identity.column_major,
                }
            }
            RealizationKind::Boolean(value) => {
                let identity = value.operation_identity();
                let operation = match identity.operation {
                    BooleanOperation::Union => ifc_lite_geometry::BoolOp::Union,
                    BooleanOperation::Intersection => ifc_lite_geometry::BoolOp::Intersection,
                    BooleanOperation::Difference => ifc_lite_geometry::BoolOp::Difference,
                };
                ReceiptEvidence::Boolean {
                    operation,
                    left: identity.left,
                    right: identity.right,
                    world_from_left: &identity.world_from_left,
                    world_from_right: &identity.world_from_right,
                    world_from_evaluation: value.world_from_evaluation(),
                    empty: value.is_empty(),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// #14048 (B259): every boxed realization kind fits the per-receipt heap charge.
    #[test]
    fn heap_bytes_covers_every_realization_kind() {
        use ifc_lite_geometry_runtime as runtime;
        let heap = NativeReceipt::heap_bytes();
        for (kind, bytes) in [
            ("construction", std::mem::size_of::<runtime::RetainedRealization>()),
            ("source face set", std::mem::size_of::<runtime::RetainedSourceFaceSet>()),
            ("affine", std::mem::size_of::<runtime::RetainedAffineCopy>()),
            ("boolean", std::mem::size_of::<runtime::RetainedDependencyResult>()),
        ] {
            assert!(heap >= bytes as u64, "{kind}: {bytes} bytes > charged {heap}");
        }
    }
}
