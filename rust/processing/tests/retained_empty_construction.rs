// SPDX-License-Identifier: MPL-2.0
//! #14048, SMLib-free: a construction receipt whose tessellation holds no triangles. Sealing
//! recorded every construction as non-empty, so the controller's empty-construction check could
//! never fire and such a receipt surfaced later as an incomplete publication instead.
#![cfg(feature = "retained-runtime")]
use ifc_lite_geometry::document::{RetainedCompletion, RetainedTessellation};
use ifc_lite_processing::element::retained_runtime::*;
use std::{cell::Cell, future::Future, rc::Rc, task::{Context, Poll, Waker}};

const SLAB: &str = "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);#2=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);#6=IFCUNITASSIGNMENT((#1,#2));
#7=IFCPROJECT('0000000000000000000000',$,'SYNTHETIC',$,$,$,$,$,#6);
#10=IFCCARTESIANPOINT((0.,0.,0.));#11=IFCAXIS2PLACEMENT3D(#10,$,$);#12=IFCDIRECTION((0.,0.,1.));#13=IFCLOCALPLACEMENT($,#11);
#14=IFCCARTESIANPOINT((1.,0.5));#15=IFCAXIS2PLACEMENT2D(#14,$);#16=IFCRECTANGLEPROFILEDEF(.AREA.,$,#15,2.,1.);
#17=IFCEXTRUDEDAREASOLID(#16,#11,#12,1.);
#33=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#17));#34=IFCPRODUCTDEFINITIONSHAPE($,$,(#33));
#36=IFCSLAB('0000000000000000000001',$,'SYNTHETIC slab',$,$,#13,#34,$,.FLOOR.);
ENDSEC;END-ISO-10303-21;";

#[derive(Clone)]
struct Domain(Rc<Cell<usize>>);
impl ReceiptDomain for Domain {
    fn incarnation(&self) -> Option<u64> { Some(1) }
    fn retire(&self) { self.0.set(self.0.get() + 1); }
    fn same_domain(&self, other: &Self) -> bool { Rc::ptr_eq(&self.0, &other.0) }
}
struct Receipt(Domain, RetainedCompletion);
impl NumericalReceipt for Receipt {
    type Object = usize;
    type Domain = Domain;
    type Error = RuntimeFault;
    fn heap_bytes() -> u64 { std::mem::size_of::<Self>() as u64 }
    fn buffer_bytes(&self) -> Result<u64, RuntimeFault> { Ok(0) }
    fn object(&self) -> usize { 1 }
    fn evidence(&self) -> ReceiptEvidence<'_, usize> { ReceiptEvidence::Construction(&self.1) }
    fn domain(&self) -> &Domain { &self.0 }
    fn validate_live(&self) -> Result<(), RuntimeFault> { Ok(()) }
    fn mesh(&self) -> Option<ReceiptMesh<'_>> {
        let m = &self.1.tessellation;
        Some(ReceiptMesh { positions: &m.positions, indices: &m.indices, faces: &m.revision_local_faces })
    }
}
/// Answers every construction with a well-framed completion that has no triangles.
struct EmptyPeer(Domain);
impl RetainedRuntime for EmptyPeer {
    type Receipt = Receipt;
    fn domain(&self) -> Domain { self.0.clone() }
    fn incarnation(&self) -> u64 { 1 }
}
impl AsyncRetainedExecutor for EmptyPeer {
    async fn invoke(&mut self, call: Invocation<'_, Receipt>, _: NumericalLimits) -> Result<Receipt, RuntimeFault> {
        let Invocation::Construction(request) = call else { panic!("only the slab extrusion is constructed") };
        let frame = request.payload();
        let empty = RetainedTessellation { positions: Vec::new(), indices: Vec::new(), flat_corner_normals: Vec::new(),
            revision_local_faces: Vec::new(), source_face_count: 0, boundary_edges: 0, spine_edges: 0 };
        Ok(Receipt(self.0.clone(), RetainedCompletion::new(request.clone(), empty,
            frame.source_from_evaluation, frame.evaluation_from_source)))
    }
}

fn ready<T>(future: impl Future<Output = T>) -> T {
    let Poll::Ready(value) = std::pin::pin!(future).as_mut().poll(&mut Context::from_waker(Waker::noop()))
        else { panic!("synchronous test peer must settle") };
    value
}

#[test]
fn an_empty_construction_receipt_refuses_as_an_empty_result() {
    let domain = Domain(Rc::new(Cell::new(0)));
    let mut outcomes = Vec::new();
    ready(run_model(ifc_lite_core::SourceBundle::new(SLAB.as_bytes().to_vec()),
        &ModelOptions { ids: Some([36].into_iter().collect()), ..Default::default() },
        || Ok(EmptyPeer(domain.clone())), |o| outcomes.push(o))).unwrap();
    assert_eq!(outcomes.len(), 1, "one atomic publication/refusal");
    let ProductOutcome::Refused { refusal, .. } = &outcomes[0] else { panic!("an empty construction must not publish") };
    assert_eq!(refusal.code(), RetainedProductRefusal::EmptyResult.code());
}
