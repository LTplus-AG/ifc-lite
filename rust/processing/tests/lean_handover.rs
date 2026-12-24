// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for the per-job `JobConverter` hook (`JobOutput` / `JobMesh`),
//! unbaked mapped-item occurrences with shared `Arc<Mesh>` source shapes,
//! direct-solid shared `Arc<Mesh>` source shapes, and deterministic ordering.

use std::any::Any;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use ifc_lite_geometry::Mesh;
use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::{
    process, Features, FrameEvent, JobConverter, JobOutput, ProcessingRequest, ProcessingSink,
};

const FINISH_PRODUCT_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('lean-handover'),'2;1');
FILE_NAME('t.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0LeanProject0000000001',$,'Proj',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.)));
#21=IFCTRIANGULATEDFACESET(#20,$,.T.,((1,2,3),(1,2,4),(1,4,3),(2,3,4)),$);
#22=IFCSURFACESTYLE($,.POSITIVE.,(#23));
#23=IFCSURFACESTYLERENDERING(#24,$,$,$,$,$,IFCNORMALISEDRATIOMEASURE(0.8),$,.NOTDEFINED.);
#24=IFCCOLOURRGB($,0.7,0.4,0.2);
#25=IFCSTYLEDITEM(#21,(#22),$);
#30=IFCLOCALPLACEMENT($,#5);
#31=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#21));
#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#31));
#33=IFCBUILDINGELEMENTPROXY('0LeanProxy000000000001',$,'NamedProxy',$,$,#30,#32,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;
"#;

const MAPPED_THREE_PRODUCTS_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('mapped-3'),'2;1');
FILE_NAME('m.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0MapProj00000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#41=IFCDIRECTION((0.,0.,1.));
#42=IFCEXTRUDEDAREASOLID(#40,#5,#41,2.);
#43=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#42));
#44=IFCREPRESENTATIONMAP(#5,#43);
#45=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);
#50=IFCCARTESIANPOINT((0.,0.,0.));
#51=IFCAXIS2PLACEMENT3D(#50,$,$);
#52=IFCLOCALPLACEMENT($,#51);
#53=IFCMAPPEDITEM(#44,#45);
#54=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#53));
#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));
#10=IFCBUILDINGELEMENTPROXY('0MapCopy00000000000010',$,'C10',$,$,#52,#55,$,.NOTDEFINED.);
#60=IFCCARTESIANPOINT((5.,0.,0.));
#61=IFCAXIS2PLACEMENT3D(#60,$,$);
#62=IFCLOCALPLACEMENT($,#61);
#63=IFCMAPPEDITEM(#44,#45);
#64=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#63));
#65=IFCPRODUCTDEFINITIONSHAPE($,$,(#64));
#20=IFCBUILDINGELEMENTPROXY('0MapCopy00000000000020',$,'C20',$,$,#62,#65,$,.NOTDEFINED.);
#70=IFCCARTESIANPOINT((10.,0.,0.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCLOCALPLACEMENT($,#71);
#73=IFCMAPPEDITEM(#44,#45);
#74=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#73));
#75=IFCPRODUCTDEFINITIONSHAPE($,$,(#74));
#30=IFCBUILDINGELEMENTPROXY('0MapCopy00000000000030',$,'C30',$,$,#72,#75,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;
"#;

const DIRECT_THREE_EXTRUSIONS_IFC: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('direct-3'),'2;1');
FILE_NAME('d.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0DirProj00000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCDIRECTION((0.,0.,1.));
#50=IFCCARTESIANPOINT((0.,0.,0.));
#51=IFCAXIS2PLACEMENT3D(#50,$,$);
#52=IFCLOCALPLACEMENT($,#51);
#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#54=IFCEXTRUDEDAREASOLID(#53,#5,#40,2.);
#55=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#54));
#56=IFCPRODUCTDEFINITIONSHAPE($,$,(#55));
#10=IFCBUILDINGELEMENTPROXY('0DirCopy00000000000010',$,'D10',$,$,#52,#56,$,.NOTDEFINED.);
#60=IFCCARTESIANPOINT((5.,0.,0.));
#61=IFCAXIS2PLACEMENT3D(#60,$,$);
#62=IFCLOCALPLACEMENT($,#61);
#63=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#64=IFCEXTRUDEDAREASOLID(#63,#5,#40,2.);
#65=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#64));
#66=IFCPRODUCTDEFINITIONSHAPE($,$,(#65));
#20=IFCBUILDINGELEMENTPROXY('0DirCopy00000000000020',$,'D20',$,$,#62,#66,$,.NOTDEFINED.);
#70=IFCCARTESIANPOINT((10.,0.,0.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCLOCALPLACEMENT($,#71);
#73=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#74=IFCEXTRUDEDAREASOLID(#73,#5,#40,2.);
#75=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#74));
#76=IFCPRODUCTDEFINITIONSHAPE($,$,(#75));
#30=IFCBUILDINGELEMENTPROXY('0DirCopy00000000000030',$,'D30',$,$,#72,#76,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;
"#;

#[derive(Default)]
struct ConvertRecorder {
    frame_seen: Arc<AtomicBool>,
    converter_calls: Arc<AtomicUsize>,
    rows: Vec<(u32, usize, Option<SpecularMaterial>)>,
}

impl ProcessingSink for ConvertRecorder {
    fn on_frame(&mut self, _: &FrameEvent) {
        self.frame_seen.store(true, Ordering::SeqCst);
    }

    fn job_converter(&self) -> Option<JobConverter> {
        assert!(self.frame_seen.load(Ordering::SeqCst), "on_frame must precede job_converter()");
        self.converter_calls.fetch_add(1, Ordering::SeqCst);
        Some(Arc::new(|output: JobOutput| {
            let out: Vec<(u32, usize, Option<SpecularMaterial>)> = output
                .meshes
                .into_iter()
                .map(|jm| (jm.mesh.express_id, jm.mesh.triangle_count(), jm.finish))
                .collect();
            Box::new(out)
        }))
    }

    fn on_converted_batch(&mut self, items: Vec<Box<dyn Any + Send>>, _: usize, _: usize) {
        for raw in items {
            let rows = raw.downcast::<Vec<(u32, usize, Option<SpecularMaterial>)>>().unwrap();
            self.rows.extend(*rows);
        }
    }
}

#[test]
fn job_converter_preserves_order_finishes_and_stats_without_retaining_meshes() {
    let req = ProcessingRequest::full_pass()
        .retain_meshes(false)
        .features(Features::default().finishes(true));
    let mut sink = ConvertRecorder::default();
    let res = process(FINISH_PRODUCT_IFC.as_bytes(), &req, &mut sink);
    assert!(res.meshes.is_empty(), "retain_meshes=false must not retain MeshData");
    assert_eq!(sink.converter_calls.load(Ordering::SeqCst), 1, "job_converter() queried once");
    assert_eq!(res.stats.total_meshes, 1);
    assert_eq!(res.stats.total_triangles, 4);
    assert_eq!(sink.rows.len(), 1);
    assert_eq!(sink.rows[0].0, 33);
    assert_eq!(sink.rows[0].1, 4);
    let roughness = sink.rows[0].2.and_then(|f| f.roughness).expect("authored finish");
    assert!((roughness - 0.2).abs() < 1e-3);
}

#[derive(Default)]
struct FullOutputRecorder {
    outputs: Vec<JobOutput>,
}

impl ProcessingSink for FullOutputRecorder {
    fn job_converter(&self) -> Option<JobConverter> {
        Some(Arc::new(|output: JobOutput| Box::new(output)))
    }

    fn on_converted_batch(&mut self, items: Vec<Box<dyn Any + Send>>, _: usize, _: usize) {
        for raw in items {
            let output = *raw.downcast::<JobOutput>().unwrap();
            self.outputs.push(output);
        }
    }
}

fn run_in_pool(threads: usize, content: &[u8], instancing: bool) -> Vec<JobOutput> {
    let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
    pool.install(|| {
        let req = ProcessingRequest::full_pass()
            .retain_meshes(false)
            .instancing(instancing)
            .features(Features::default().finishes(true));
        let mut sink = FullOutputRecorder::default();
        let res = process(content, &req, &mut sink);
        assert!(res.meshes.is_empty());
        assert!(res.instances.is_empty(), "occurrences go to converter, not ProcessingResult");
        sink.outputs
    })
}

#[test]
fn mapped_item_three_products_give_three_occurrences_sharing_one_arc() {
    let mut snapshots = Vec::new();
    for threads in [1, 4] {
        let outputs = run_in_pool(threads, MAPPED_THREE_PRODUCTS_IFC.as_bytes(), true);
        assert_eq!(outputs.len(), 3, "three products produce three JobOutputs ({threads}t)");
        let mut ids = Vec::new();
        let mut transforms = Vec::new();
        let mut sources: Vec<Arc<Mesh>> = Vec::new();
        for out in &outputs {
            assert!(out.meshes.is_empty(), "every copy must be an occurrence, no template mesh");
            assert_eq!(out.occurrences.len(), 1);
            let (occ, src, _) = &out.occurrences[0];
            assert!(!src.positions.is_empty() && !src.indices.is_empty());
            ids.push(occ.express_id);
            transforms.push(occ.world_transform);
            sources.push(Arc::clone(src));
        }
        assert_eq!(ids, [10, 20, 30], "exact job order across {threads}t");
        assert!(Arc::ptr_eq(&sources[0], &sources[1]), "10 and 20 share one Arc ({threads}t)");
        assert!(Arc::ptr_eq(&sources[0], &sources[2]), "10 and 30 share one Arc ({threads}t)");
        snapshots.push((ids, transforms, sources[0].positions.clone(), sources[0].indices.clone()));
    }
    assert_eq!(snapshots[0], snapshots[1], "1-thread and 4-thread outputs must match identically");
}

#[test]
fn direct_solid_three_equal_extrusions_share_one_source_arc() {
    let mut snapshots = Vec::new();
    for threads in [1, 4] {
        let outputs = run_in_pool(threads, DIRECT_THREE_EXTRUSIONS_IFC.as_bytes(), false);
        assert_eq!(outputs.len(), 3, "three products produce three JobOutputs ({threads}t)");
        let mut ids = Vec::new();
        let mut sources: Vec<Arc<Mesh>> = Vec::new();
        let mut positions = Vec::new();
        for out in &outputs {
            assert!(out.occurrences.is_empty());
            assert_eq!(out.meshes.len(), 1);
            let jm = &out.meshes[0];
            let src = jm.source.as_ref().expect("direct solid carries shared unplaced source");
            assert!(!src.positions.is_empty() && !src.indices.is_empty());
            ids.push(jm.mesh.express_id);
            positions.push(jm.mesh.positions.clone());
            sources.push(Arc::clone(src));
        }
        assert_eq!(ids, [10, 20, 30], "exact job order across {threads}t");
        assert!(Arc::ptr_eq(&sources[0], &sources[1]), "10 and 20 share one source Arc ({threads}t)");
        assert!(Arc::ptr_eq(&sources[0], &sources[2]), "10 and 30 share one source Arc ({threads}t)");
        snapshots.push((ids, positions, sources[0].positions.clone(), sources[0].indices.clone()));
    }
    assert_eq!(snapshots[0], snapshots[1], "1-thread and 4-thread outputs must match identically");
}

#[test]
fn parallel_pool_races_mapped_and_direct_sources_to_one_arc_and_omits_empty_jobs() {
    // >8 jobs bypasses `short_chunk`, forcing genuine 4-thread rayon parallelism.
    let mut ifc = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('par-race'),'2;1');\n\
FILE_NAME('r.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0RaceProj0000000000001',$,'P',$,$,$,$,(#2),#3);\n\
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);\n\
#3=IFCUNITASSIGNMENT((#6));\n\
#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
#5=IFCAXIS2PLACEMENT3D(#4,$,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#41=IFCDIRECTION((0.,0.,1.));\n\
#42=IFCEXTRUDEDAREASOLID(#40,#5,#41,2.);\n\
#43=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#42));\n\
#44=IFCREPRESENTATIONMAP(#5,#43);\n\
#45=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,1.,$);\n\
#46=IFCLOCALPLACEMENT($,#5);\n\
#47=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',());\n\
#48=IFCPRODUCTDEFINITIONSHAPE($,$,(#47));\n\
#49=IFCBUILDINGELEMENTPROXY('0RaceEmpty000000000049',$,'Empty',$,$,#46,#48,$,.NOTDEFINED.);\n",
    );
    // 12 mapped copies (#100..#111) + 12 direct-solid copies (#200..#211).
    for i in 0..12u32 {
        let base = 1000 + i * 10;
        let pid = 100 + i;
        ifc.push_str(&format!(
            "#{b0}=IFCCARTESIANPOINT(({x}.,0.,0.));\n\
#{b1}=IFCAXIS2PLACEMENT3D(#{b0},$,$);\n\
#{b2}=IFCLOCALPLACEMENT($,#{b1});\n\
#{b3}=IFCMAPPEDITEM(#44,#45);\n\
#{b4}=IFCSHAPEREPRESENTATION(#2,'Body','MappedRepresentation',(#{b3}));\n\
#{b5}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{b4}));\n\
#{pid}=IFCBUILDINGELEMENTPROXY('0RaceMap00000000000{pid:03}',$,'M{i}',$,$,#{b2},#{b5},$,.NOTDEFINED.);\n",
            b0 = base, b1 = base + 1, b2 = base + 2, b3 = base + 3, b4 = base + 4, b5 = base + 5,
            x = i * 3,
        ));
    }
    for i in 0..12u32 {
        let base = 2000 + i * 10;
        let pid = 200 + i;
        ifc.push_str(&format!(
            "#{b0}=IFCCARTESIANPOINT(({x}.,10.,0.));\n\
#{b1}=IFCAXIS2PLACEMENT3D(#{b0},$,$);\n\
#{b2}=IFCLOCALPLACEMENT($,#{b1});\n\
#{b3}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
#{b4}=IFCEXTRUDEDAREASOLID(#{b3},#5,#41,3.);\n\
#{b5}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{b4}));\n\
#{b6}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{b5}));\n\
#{pid}=IFCBUILDINGELEMENTPROXY('0RaceDir00000000000{pid:03}',$,'D{i}',$,$,#{b2},#{b6},$,.NOTDEFINED.);\n",
            b0 = base, b1 = base + 1, b2 = base + 2, b3 = base + 3,
            b4 = base + 4, b5 = base + 5, b6 = base + 6,
            x = i * 3,
        ));
    }
    ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");

    let out_1 = run_in_pool(1, ifc.as_bytes(), true);
    let out_4 = run_in_pool(4, ifc.as_bytes(), true);
    // Empty product #49 must be omitted: 12 mapped + 12 direct = 24 outputs.
    assert_eq!(out_1.len(), 24, "empty product omitted at 1t");
    assert_eq!(out_4.len(), 24, "empty product omitted at 4t");

    for (label, outputs) in [("1t", &out_1), ("4t", &out_4)] {
        let map_arcs: Vec<Arc<Mesh>> = outputs[..12]
            .iter()
            .map(|o| {
                assert!(o.meshes.is_empty());
                assert_eq!(o.occurrences.len(), 1);
                Arc::clone(&o.occurrences[0].1)
            })
            .collect();
        assert!(map_arcs.iter().all(|a| Arc::ptr_eq(&map_arcs[0], a)), "mapped Arcs equal ({label})");

        let dir_arcs: Vec<Arc<Mesh>> = outputs[12..]
            .iter()
            .map(|o| {
                assert!(o.occurrences.is_empty());
                assert_eq!(o.meshes.len(), 1);
                Arc::clone(o.meshes[0].source.as_ref().expect("direct source Arc"))
            })
            .collect();
        assert!(dir_arcs.iter().all(|a| Arc::ptr_eq(&dir_arcs[0], a)), "direct Arcs equal ({label})");
    }
    let ids_1: Vec<u32> = out_1.iter().map(|o| {
        o.occurrences.first().map(|(occ, _, _)| occ.express_id).unwrap_or_else(|| o.meshes[0].mesh.express_id)
    }).collect();
    let ids_4: Vec<u32> = out_4.iter().map(|o| {
        o.occurrences.first().map(|(occ, _, _)| occ.express_id).unwrap_or_else(|| o.meshes[0].mesh.express_id)
    }).collect();
    assert_eq!(ids_1, ids_4, "exact job order identical at 1t and 4t");
}
