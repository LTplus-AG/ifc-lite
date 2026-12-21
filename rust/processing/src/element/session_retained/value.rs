// SPDX-License-Identifier: MPL-2.0
//! Sealed construction and physical-copy receipts, independent of source handles.
use super::*;
use super::runtime::NumericalReceipt;
/// Operations the worker realizes per product, Booleans and affine copies alike
/// (geometry-runtime `MAX_OPERATIONS`): the deepest real host spine.
const MAX_SPINE: usize = 128;
pub(super) struct RuntimeRealization<R: NumericalReceipt> {
    pub(super) kind: R,
    // Sealed by the immutable issued packet at execution, independent of equal
    // input handles/matrices. Callers cannot rebind a numerical result.
    pub(super) definition: LogicalRetainedDefinition,
    pub(super) empty: bool,
    /// The opening element an M3 cut subtracted; persistent faces key its reveals `via` it.
    pub(super) opening: Option<u32>,
    pub(super) _permit: Reservation,
    pub(super) _buffers: Reservation,
    // Runtime lineage retains authored requests. Keep their charges alive even
    // if a detached later result outlives the controller and its input ledger.
    pub(super) _source: Option<Arc<Storage>>,
    pub(super) _inputs: [Option<Arc<Self>>; 2],
}
impl<R: NumericalReceipt> RuntimeRealization<R> {
    /// The host spine from this node: the node, then each left input in turn.
    /// Real lineage holds at most [`MAX_SPINE`] operations above its construction
    /// leaf, and that leaf never qualifies a clip, so this many nodes cover it.
    pub(super) fn host_spine(&self) -> impl Iterator<Item = &Self> {
        std::iter::successors(Some(self), |node| node._inputs[0].as_deref()).take(MAX_SPINE)
    }
    /// Whether this is an authored construction of a prism with `role`.
    pub(super) fn is_prism(&self, role: ifc_lite_geometry::document::PrismRole) -> bool {
        matches!(self.kind.evidence(), super::runtime::ReceiptEvidence::Construction(c)
            if matches!(c.request().recipe(), RetainedRecipe::Prism(p) if p.role == role))
    }
    /// Follow only the host spine. A clipped opening/cutter does not qualify
    /// its host, and an unknown Union/Intersection does not qualify its branches.
    /// An M4 LayerRegion intersection preserves only its left host's lineage.
    pub(super) fn halfspace_clipped(&self) -> bool {
        use super::runtime::ReceiptEvidence;
        use ifc_lite_geometry::{BoolOp, document::PrismRole};
        let right_is = |node: &Self, role| node._inputs[1].as_deref().is_some_and(|right| right.is_prism(role));
        for node in self.host_spine() {
            match node.kind.evidence() {
                ReceiptEvidence::Boolean { operation: BoolOp::Difference, .. } => {
                    if right_is(node, PrismRole::HalfSpace) { return true; }
                }
                // #7955 M4/M5: this derived cutter is sealed by the band
                // plan; arbitrary authored intersections still stop here.
                ReceiptEvidence::Boolean { operation: BoolOp::Intersection, .. } => {
                    if !right_is(node, PrismRole::LayerRegion) { return false; }
                }
                ReceiptEvidence::Affine { .. } => {}
                _ => return false,
            }
        }
        false
    }
    /// Whether any construction leaf of this lineage is an authored face set.
    /// Each shared operand is walked once, so real lineage's 128-operation cap bounds this.
    pub(super) fn has_face_set(&self) -> bool {
        let mut stack = vec![self];
        let mut seen = std::collections::HashSet::new();
        while let Some(node) = stack.pop() {
            if !seen.insert(std::ptr::from_ref(node)) { continue; }
            if matches!(node.kind.evidence(), super::runtime::ReceiptEvidence::Construction(completion)
                if matches!(completion.request().recipe(), RetainedRecipe::FaceSet(_))) { return true; }
            stack.extend(node._inputs.iter().flatten().map(|input| &**input));
        }
        false
    }
    pub(super) fn is_empty(&self) -> bool { self.empty }
    pub(super) fn validate_live(&self) -> Result<(), R::Error> {
        self.kind.validate_live()
    }
    pub(super) fn owner(&self) -> &R::Domain {
        self.kind.domain()
    }
    pub(super) fn header_bytes() -> u64 {
        (std::mem::size_of::<Self>() + 2 * std::mem::size_of::<usize>()) as u64 + R::heap_bytes()
    }
}
