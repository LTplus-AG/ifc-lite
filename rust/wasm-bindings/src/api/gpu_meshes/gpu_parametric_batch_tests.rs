// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! End-to-end WASM batch tests for opt-in `IFGP` GPU parametric descriptor emission.

use crate::api::IfcAPI;

const SAMPLE_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('gp.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3.);
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCCOLUMN('0001',$,'Col1',$,$,#5,#13,$);
#20=IFCZSHAPEPROFILEDEF(.AREA.,$,$,2.,1.,0.1,0.1,$,$);
#21=IFCEXTRUDEDAREASOLID(#20,#4,#2,3.);
#22=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#24=IFCBEAM('0002',$,'ZBeam',$,$,#5,#23,$);
#34=IFCOPENINGSTANDARDCASE('0003',$,'OpenStd',$,$,#5,#13,$);
ENDSEC;
END-ISO-10303-21;
";

fn jobs_for(content: &str, ids: &[u32]) -> Vec<u32> {
    let mut jobs = Vec::with_capacity(ids.len() * 3);
    for &id in ids {
        let needle = format!("#{id}=");
        let start = content.find(&needle).expect("entity present");
        let end = content[start..].find(';').expect("semicolon") + start + 1;
        jobs.extend_from_slice(&[id, start as u32, end as u32]);
    }
    jobs
}

#[test]
fn gpu_parametric_off_by_default_and_emits_ifgp_when_enabled() {
    let bytes = SAMPLE_IFC.as_bytes();
    let jobs = jobs_for(SAMPLE_IFC, &[14, 24]);

    let api_off = IfcAPI::new();
    let mut off_batch = api_off.process_geometry_batch_partitioned(
        bytes, &jobs, 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    );
    assert!(off_batch.take_gpu_parametric().is_empty());
    let off_meshes = off_batch.take_meshes().expect("meshes");
    assert_eq!(off_meshes.len(), 2, "both column and Z-beam mesh on CPU when flag is off");

    let api_on = IfcAPI::new();
    api_on.set_gpu_parametric_enabled(true);
    let mut on_batch = api_on.process_geometry_batch_partitioned(
        bytes, &jobs, 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    );
    let ifgp = on_batch.take_gpu_parametric();
    assert!(ifgp.len() > 12);
    assert_eq!(&ifgp[0..4], b"IFGP");
    assert_eq!(u32::from_le_bytes(ifgp[4..8].try_into().unwrap()), 1u32);
    assert_eq!(u32::from_le_bytes(ifgp[8..12].try_into().unwrap()), 1);
    let on_meshes = on_batch.take_meshes().expect("meshes");
    assert_eq!(on_meshes.len(), 1, "Z-beam stays on CPU for parity");
    assert_eq!(on_meshes.get(0).unwrap().express_id(), 24);

    // Flat entry point also surfaces IFGP on MeshCollection.
    let mut flat = api_on.process_geometry_batch(
        bytes, &jobs, 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    );
    assert_eq!(flat.len(), 1);
    assert_eq!(flat.take_gpu_parametric(), ifgp);

    // Instanced-only entry point has no IFGP carrier and must never drop elements when the flag is on.
    let shard_off = api_off.process_geometry_batch_instanced(
        bytes, &jobs, 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    );
    let shard_on = api_on.process_geometry_batch_instanced(
        bytes, &jobs, 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    );
    assert!(!shard_off.is_empty());
    assert_eq!(shard_on, shard_off, "instanced-only carrier must stay byte-identical when gpuParametric is enabled");

    // Opening subtypes (e.g. IfcOpeningStandardCase) must stay on the CPU path, never emitted into IFGP.
    let opening_jobs = jobs_for(SAMPLE_IFC, &[14, 34]);
    let mut opening_batch = api_on.process_geometry_batch_partitioned(
        bytes, &opening_jobs, 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    );
    let opening_ifgp = opening_batch.take_gpu_parametric();
    assert_eq!(u32::from_le_bytes(opening_ifgp[8..12].try_into().unwrap()), 1, "only column #14 emits IFGP");
    let opening_meshes = opening_batch.take_meshes().expect("meshes");
    assert_eq!(opening_meshes.len(), 1, "IfcOpeningStandardCase #34 stays on CPU");
    assert_eq!(opening_meshes.get(0).unwrap().express_id(), 34);
}

#[test]
fn gpu_parametric_class_mask_keeps_a_mixed_product_wholly_on_cpu() {
    let content = SAMPLE_IFC.replace(
        "#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));",
        "#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11,#48));
#40=IFCCARTESIANPOINT((0.,0.));
#41=IFCCARTESIANPOINT((4.,0.));
#42=IFCCARTESIANPOINT((4.,2.));
#43=IFCCARTESIANPOINT((0.,2.));
#44=IFCPOLYLINE((#40,#41,#42,#43,#40));
#47=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#44);
#48=IFCEXTRUDEDAREASOLID(#47,#4,#2,2.);",
    );
    let jobs = jobs_for(&content, &[14]);
    let api = IfcAPI::new();
    let produce = |mask| {
        api.set_gpu_parametric_class_mask(mask);
        api.process_geometry_batch(
            content.as_bytes(), &jobs, 1.0, 0.0, 0.0, 0.0, false,
            &[], &[], &[], &[], &[], None, None, None, None,
        )
    };
    let mut all = produce(3);
    assert!(all.is_empty());
    assert_eq!(u32::from_le_bytes(all.take_gpu_parametric()[8..12].try_into().unwrap()), 2);
    let cpu = produce(0);
    let mut analytic_only = produce(1);
    assert!(analytic_only.take_gpu_parametric().is_empty());
    assert_eq!(analytic_only.len(), cpu.len());
    assert!(!cpu.is_empty());
    assert_eq!(analytic_only.total_vertices(), cpu.total_vertices());
    assert_eq!(analytic_only.total_triangles(), cpu.total_triangles());
    for index in 0..cpu.len() {
        let expected = cpu.get(index).unwrap();
        let actual = analytic_only.get(index).unwrap();
        assert_eq!(actual.express_id(), expected.express_id());
    }
}
