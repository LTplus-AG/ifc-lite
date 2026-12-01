// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::processors::IfcEdgeProcessor;
use crate::TessellationQuality;
use ifc_lite_core::EntityDecoder;

fn lower(source: String, id: u32) -> EdgePlan {
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(id).unwrap();
    IfcEdgeProcessor::new()
        .lower(&entity, &mut decoder, TessellationQuality::Medium, None)
        .unwrap()
}

#[test]
fn owned_oriented_edge_retains_endpoint_sense_and_tube_width_after_source_disposal() {
    let plan = lower(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
        #2=IFCCARTESIANPOINT((4.,0.,0.));\n\
        #3=IFCVERTEXPOINT(#1);#4=IFCVERTEXPOINT(#2);\n\
        #5=IFCEDGE(#3,#4);#6=IFCORIENTEDEDGE(*,*,#5,.F.);"
            .into(),
        6,
    );
    let mesh = plan.evaluate();
    assert_eq!(mesh.vertex_count(), 4 * 2 * 2 + 2 * 4);
    assert_eq!(
        mesh.positions[0], 4.0,
        "oriented edge must start at its reversed endpoint"
    );
    assert_eq!(mesh.positions[6], 0.0);
    // Without a unit scale the tube half-width is read in file units.
    let half = super::super::TUBE_HALF_WIDTH_M as f32;
    for position in mesh.positions.chunks_exact(3) {
        assert!((position[1].abs() - half).abs() < 1e-7);
        assert!((position[2].abs() - half).abs() < 1e-7);
    }
}

#[test]
fn owned_edge_preserves_cycle_and_bad_vertex_refusals() {
    for source in ["#1=IFCORIENTEDEDGE(*,*,#1,.T.);", "#1=IFCEDGE(#99,#99);"] {
        let mut decoder = EntityDecoder::new(source);
        let entity = decoder.decode_by_id(1).unwrap();
        assert!(IfcEdgeProcessor::new()
            .lower(&entity, &mut decoder, TessellationQuality::Medium, None)
            .is_err());
    }
}
