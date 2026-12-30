// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::api::IfcAPI;
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::GeometryRouter;

fn brep(base: u32, width: f64) -> String {
    let n = |id| base + id;
    format!(
        "#{}=IFCCARTESIANPOINT((0.,0.,0.));\n#{}=IFCCARTESIANPOINT(({width},0.,0.));\n\
        #{}=IFCCARTESIANPOINT((0.,1.,0.));\n#{}=IFCPOLYLOOP((#{},#{},#{}));\n\
        #{}=IFCFACEOUTERBOUND(#{},.T.);\n#{}=IFCFACE((#{}));\n\
        #{}=IFCCLOSEDSHELL((#{}));\n#{}=IFCFACETEDBREP(#{});\n",
        n(1),
        n(2),
        n(3),
        n(4),
        n(1),
        n(2),
        n(3),
        n(5),
        n(4),
        n(6),
        n(5),
        n(7),
        n(6),
        n(8),
        n(7)
    )
}

fn cached_router(api: &IfcAPI, unit_scale: f64, plane_angle: f64) -> GeometryRouter {
    ifc_lite_processing::execution::build_router(
        Default::default(), ifc_lite_processing::execution::SchedulerPolicy::PerBatch,
        api.batch_caches_for_units(unit_scale, plane_angle), None, None, None,
    )
}

fn widths(api: &IfcAPI, content: &[u8], ids: &[u32]) -> Vec<f32> {
    let mut router = cached_router(api, 1.0, 1.0);
    // Isolate signature lifetime from the independent item-mesh cache lifetime.
    router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
    let mut decoder = EntityDecoder::new(content);
    ids.iter()
        .map(|&id| {
            let item = decoder.decode_by_id(id).unwrap();
            let mesh = router
                .process_representation_item(&item, &mut decoder)
                .unwrap();
            assert!(!mesh.positions.is_empty());
            mesh.positions
                .chunks_exact(3)
                .map(|p| p[0])
                .fold(f32::NEG_INFINITY, f32::max)
        })
        .collect()
}

#[test]
fn c4_10a_brep_cache_invalidates_colliding_ids_at_every_source_install_7782() {
    let first = brep(0, 1.0);
    // #8 changed, #108 has the old shape: stale #8's signature would alias these
    // different meshes in the second file's dedup cache.
    let second = brep(0, 2.0) + &brep(100, 1.0);
    for reset in 0..5 {
        let api = IfcAPI::new();
        assert_eq!(widths(&api, first.as_bytes(), &[8]), [1.0]);
        match reset {
            0 => api.clear_pre_pass_cache(),
            1 => api.set_entity_index(&[], &[], &[]).unwrap(),
            2 => api.set_source_bytes(second.as_bytes().to_vec()),
            3 => {
                api.build_prepass_once_data(second.as_bytes());
            }
            _ => {
                assert!(api.set_entity_index(&[8], &[], &[]).is_err());
            }
        }
        assert_eq!(
            widths(&api, second.as_bytes(), &[8, 108]),
            [2.0, 1.0],
            "reset {reset}"
        );
    }
}

#[test]
fn c4_10a_set_source_bytes_drops_source_keyed_mapped_items_8316() {
    let api = IfcAPI::new();
    *api.content.cached_mapped_item.lock().unwrap() = Some(Default::default());
    api.set_source_bytes(brep(0, 1.0).into_bytes());
    assert!(api.content.cached_mapped_item.lock().unwrap().is_none());
}

#[test]
fn issue_13915_replacing_source_bytes_drops_flat_mapped_leaves() {
    // Equal-length records keep the index and job spans valid across installs.
    let first = include_str!("../../../../processing/tests/fixtures/c4_0_refusal_parity_7782.ifc")
        .split_once("#10=").unwrap().0.to_owned()
        + "#10=IFCCARTESIANPOINT((3.,0.,0.));#11=IFCPOLYLINE((#1,#10));\n\
           #12=IFCSWEPTDISKSOLID(#11,0.1,0.08,$,$);\n\
           #13=IFCSHAPEREPRESENTATION(#6,'Body','AdvancedSweptSolid',(#12));\n\
           #14=IFCREPRESENTATIONMAP(#4,#13);#15=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\n\
           #16=IFCMAPPEDITEM(#14,#15);#17=IFCSHAPEREPRESENTATION(#6,'Body','MappedRepresentation',(#16));\n\
           #18=IFCPRODUCTDEFINITIONSHAPE($,$,(#17));\n\
           #19=IFCFLOWSEGMENT('0000000000000000000019',$,$,$,$,#5,#18,$);\nENDSEC;\nEND-ISO-10303-21;";
    let second = first.replace("(3.,0.,0.)", "(7.,0.,0.)");
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(first.as_bytes());
    let mut jobs = vec![0; pre.total_jobs() * 3];
    pre.write_jobs(|i, v| jobs[i as usize] = v);
    for (file, length) in [(first, 3.), (second, 7.)] {
        api.set_source_bytes(file.into_bytes());
        let out = run(&api, &api.source_bytes_arc(), &pre, &jobs);
        let xs = out[0].meshes[0].positions.iter().step_by(3).copied();
        assert_eq!(xs.clone().fold(f32::MIN, f32::max) - xs.fold(f32::MAX, f32::min), length);
    }
}

#[test]
fn c4_10a_warm_router_reuses_brep_walk_across_batches_7782() {
    let api = IfcAPI::new();
    let content = brep(0, 1.0);
    for warm in [false, true] {
        let router = cached_router(&api, 1.0, 1.0);
        let mut decoder = EntityDecoder::new(content.as_bytes());
        let item = decoder.decode_by_id(8).unwrap();
        let mesh = router
            .process_representation_item(&item, &mut decoder)
            .unwrap();
        assert!(!mesh.positions.is_empty());
        let (hits, misses) = decoder.point_cache_stats();
        if warm {
            assert_eq!(hits + misses, 0, "completed signature avoids point walk");
        } else {
            assert!(hits + misses > 0);
        }
    }
}

fn run(
    api: &IfcAPI,
    content: &[u8],
    pre: &super::super::prepass_once::PrepassOnceData,
    jobs: &[u32],
) -> Vec<super::ElementMeshOutput> {
    batch(api, content, pre, jobs).0
}

fn batch(
    api: &IfcAPI,
    content: &[u8],
    pre: &super::super::prepass_once::PrepassOnceData,
    jobs: &[u32],
) -> super::super::batch_output::BatchOutput {
    let (x, y, z) = pre.meta.frame.rtc_offset();
    let wire = super::super::batch_wire::BatchWire {
        jobs_flat: jobs,
        unit_scale: super::super::prepass_sharded::stream_meta_unit_scale(&pre.meta),
        rtc_x: x,
        rtc_y: y,
        rtc_z: z,
        needs_shift: pre.meta.frame.needs_shift(),
        void_keys: &pre.void_keys,
        void_counts: &pre.void_counts,
        void_values: &pre.void_values,
        style_ids: &pre.style_ids,
        style_colors: &pre.style_colors,
        plane_angle_to_radians: Some(pre.meta.plane_angle_to_radians),
        material_element_ids: Some(pre.material_element_ids.clone()),
        material_color_counts: Some(pre.material_color_counts.clone()),
        material_colors_rgba: Some(pre.material_colors.clone()),
    };
    api.produce_batch(content, &wire, false)
}

/// #14193 on the browser batch route: a wall whose only item fails produces no
/// mesh and still reports. The second wall shares the item, in the same batch
/// or in the next one, and reports it too (#14192).
#[test]
fn issue_14193_each_wall_without_a_mesh_reports_its_failure() {
    let content = include_str!("../../../../processing/tests/fixtures/c4_0_refusal_parity_7782.ifc")
        .split_once("#101=").unwrap().0.to_owned()
        + "#101=IFCEXTRUDEDAREASOLID(#12,#4,#2,1.);\n#104=IFCCOMPOSITECURVE((),$);\n\
           #105=IFCSECTIONEDSPINE(#104,(#12),(#4));\n#106=IFCBOOLEANRESULT(.DIFFERENCE.,#105,#101);\n\
           #102=IFCSHAPEREPRESENTATION(#6,'Body','CSG',(#106));\n#103=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));\n\
           #100=IFCWALL('0000000000000000000100',$,'A',$,$,#5,#103,$,.NOTDEFINED.);\n\
           #200=IFCWALL('0000000000000000000200',$,'B',$,$,#5,#103,$,.NOTDEFINED.);\nENDSEC;\nEND-ISO-10303-21;";
    for split in [false, true] {
        let api = IfcAPI::new();
        let pre = api.build_prepass_once_data(content.as_bytes());
        let mut jobs = vec![0; pre.total_jobs() * 3];
        pre.write_jobs(|i, v| jobs[i as usize] = v);
        assert_eq!(jobs.len(), 6, "two walls");
        let mut failures = Vec::new();
        for chunk in jobs.chunks(if split { 3 } else { 6 }) {
            let (outputs, diagnostics, _) = batch(&api, content.as_bytes(), &pre, chunk);
            assert!(
                outputs.iter().all(|out| out.meshes.is_empty()),
                "neither wall has geometry"
            );
            assert_eq!(
                diagnostics.products_with_failures, diagnostics.total_csg_failures,
                "each wall reports once, under its own id"
            );
            failures.push(diagnostics.total_csg_failures);
        }
        assert_eq!(failures, if split { vec![1, 1] } else { vec![2] });
    }
}

#[test]
fn c4_10a_refusals_are_per_attempt_and_distinct_per_load_7782() {
    let source = include_str!("../../../../processing/tests/fixtures/c4_0_refusal_parity_7782.ifc");
    // Plain syntax failures are omitted, as on native, not admission refusals.
    // F2 (#8341): the dropped type record is counted separately, once per load.
    let source = source.replace("ENDSEC;\nEND-ISO", "#400=IFCWALL('bad',$,$,$,INVALID,#5,#303,$,.NOTDEFINED.);\n#500=IFCBOILERTYPE('bad',$,$,$,INVALID,$,(#501),$,$,.NOTDEFINED.);\n#501=IFCREPRESENTATIONMAP(#4,#302);\nENDSEC;\nEND-ISO");
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(source.as_bytes());
    assert!(
        !pre.complex_jobs.iter().any(|j| j.0 == 500),
        "undecodable type stays omitted"
    );
    assert_eq!(api.pipeline_diagnostics.lock().unwrap().omitted_type_records, 1);
    let mut jobs = vec![0; pre.total_jobs() * 3];
    pre.write_jobs(|i, v| jobs[i as usize] = v);
    // Deliberately repeat the two bad-leaf attempts in another batch. The good
    // neighbour follows failures and must never inherit a cumulative refusal.
    let _ = run(&api, source.as_bytes(), &pre, &jobs);
    let first = api.pipeline_diagnostics.lock().unwrap().clone();
    assert_eq!(first.refused_input_elements, 2);
    assert_eq!(first.refused_prepass_records, 1); // Native-equivalent: only #101.
    let _ = run(&api, source.as_bytes(), &pre, &jobs);
    let second = api.pipeline_diagnostics.lock().unwrap().clone();
    assert_eq!(second.refused_input_elements, 4);
    assert_eq!(second.refused_prepass_records, 1);
    assert_eq!((first.omitted_type_records, second.omitted_type_records), (1, 1), "batches never recount");
    api.clear_pre_pass_cache();
    assert_eq!(
        api.pipeline_diagnostics
            .lock()
            .unwrap()
            .refused_prepass_records,
        1
    );
    assert_eq!(api.pipeline_diagnostics.lock().unwrap().omitted_type_records, 1, "cleanup preserves it");
    api.build_prepass_once_data(include_bytes!(
        "../../../../processing/tests/fixtures/c4_bare_type_map_7782.ifc"
    ));
    let new = api.pipeline_diagnostics.lock().unwrap();
    assert_eq!(new.refused_input_elements, 0);
    assert_eq!(new.refused_prepass_records, 0);
    assert_eq!(new.omitted_type_records, 0, "a new load resets the omission");
}

#[test]
fn f2_repeated_plans_count_each_omitted_type_record_once_per_load_8341() {
    let source = include_bytes!("../../../../processing/tests/fixtures/f2_omitted_type_record_8341.ifc");
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(source);
    assert!(!pre.complex_jobs.iter().any(|j| j.0 == 500));
    assert!(pre.complex_jobs.iter().any(|j| j.0 == 100), "valid neighbour planned");
    // Prepass-only, before any batch (the JS getter's presence is pinned by
    // the wasm contract `f2` case).
    assert_eq!(api.pipeline_diagnostics.lock().unwrap().omitted_type_records, 1);
    // A second plan of the same load (the streaming tail re-deciding types)
    // reports the same identity: unioned, not summed.
    api.note_omitted_type_records(&[500]);
    api.note_omitted_type_records(&[500, 501]);
    let diag = api.pipeline_diagnostics.lock().unwrap().clone();
    assert_eq!(diag.omitted_type_records, 2);
    assert_eq!((diag.refused_input_elements, diag.refused_prepass_records), (0, 0));
    let json = serde_json::to_value(&diag).unwrap();
    assert_eq!(json["omittedTypeRecords"], 2);
    assert_eq!(json["schemaVersion"], ifc_lite_processing::PIPELINE_DIAGNOSTICS_SCHEMA_VERSION, "the prepass-only report uses the current wire schema");
}

#[test]
fn f2_instantiated_type_counts_in_the_browser_prepass_8341() {
    // Browser plans are EmitTagged, so an instantiated malformed type would
    // draw and counts; native SuppressInstanced draws nothing and does not.
    let source = String::from_utf8(
        include_bytes!("../../../../processing/tests/fixtures/f2_omitted_type_record_8341.ifc").to_vec(),
    )
    .unwrap()
    .replace(
        "ENDSEC;\nEND-ISO",
        "#200=IFCRELDEFINESBYTYPE('7777777777777777777200',$,$,$,(#31),#500);\nENDSEC;\nEND-ISO",
    );
    assert!(source.contains("IFCRELDEFINESBYTYPE"), "fixture line endings changed");
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(source.as_bytes());
    assert!(!pre.complex_jobs.iter().any(|j| j.0 == 500));
    let diag = api.pipeline_diagnostics.lock().unwrap().clone();
    assert_eq!(diag.omitted_type_records, 1);
    assert_eq!((diag.refused_input_elements, diag.refused_prepass_records), (0, 0));
}

#[test]
fn c4_10a_refused_unit_counts_each_attempt_without_geometry_7782() {
    let source = include_str!("../../../../processing/tests/fixtures/c4_0_refusal_parity_7782.ifc")
        .replace("#8=IFCUNITASSIGNMENT((#7));", "#8=IFCUNITASSIGNMENT((#800));\n#800=IFCCONVERSIONBASEDUNIT(#803,.LENGTHUNIT.,'CUSTOM',#801);\n#801=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E400),#7);\n#803=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);");
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(source.as_bytes());
    assert_eq!(pre.meta.length_unit_refused, Some(801));
    let mut jobs = vec![0; pre.total_jobs() * 3];
    pre.write_jobs(|i, v| jobs[i as usize] = v);
    let _ = run(&api, source.as_bytes(), &pre, &jobs);
    let diag = api.pipeline_diagnostics.lock().unwrap();
    assert_eq!(diag.refused_input_elements, pre.total_jobs() as u64);
    assert!(diag.refused_prepass_records >= 1);
    assert_eq!(diag.mesh_count, 0);
}

#[test]
fn c4_10a_finish_join_refusals_stay_with_their_element_8316() {
    let source = include_str!("../../../../processing/tests/fixtures/c4_0_refusal_parity_7782.ifc")
        // A has both a refused item and a good unstyled item, so production
        // succeeds and the installed finish join walks A's shape again.
        // A refused Axis is skipped by mesh selection but still read by
        // the style-source walks, before and after mesh production.
        .replace(
            "#103=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));",
            "#103=IFCPRODUCTDEFINITIONSHAPE($,$,(#302,#102));",
        )
        .replace(
            "#102=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid'",
            "#102=IFCSHAPEREPRESENTATION(#6,'Axis','Curve3D'",
        );
    let api = IfcAPI::new();
    let mut pre = api.build_prepass_once_data(source.as_bytes());
    // An unrelated finish enables the join without styling either good item.
    pre.style_ids = vec![999];
    pre.style_colors = vec![128, 128, 128, 255];
    api.set_style_finishes(&pre.style_ids, &[1.0, 0.25]);
    assert!(api.style_finishes_for(&pre.style_ids).is_some());
    let jobs = [100, 300]
        .map(|id| {
            let (_, start, end, _) = pre
                .simple_jobs
                .iter()
                .chain(&pre.complex_jobs)
                .find(|j| j.0 == id)
                .unwrap();
            [id, *start as u32, *end as u32]
        })
        .concat();
    let outputs = run(&api, source.as_bytes(), &pre, &jobs);
    assert_eq!(outputs.iter().map(|o| o.id).collect::<Vec<_>>(), [100, 300]);
    for output in outputs {
        assert!(
            !output.meshes.is_empty(),
            "element {} must retain its good representation",
            output.id
        );
        assert_eq!(
            output.finishes.len(),
            output.meshes.len(),
            "finish join ran"
        );
        assert!(output.finishes.iter().all(Option::is_none));
    }
    let diag = api.pipeline_diagnostics.lock().unwrap();
    assert_eq!(
        diag.refused_input_elements, 1,
        "valid B must not inherit A's re-read"
    );
    assert_eq!(
        diag.refused_prepass_records, 1,
        "#101 is unioned across reads"
    );
}

#[test]
fn c4_10a_split_batches_with_warm_brep_signatures_match_fresh_mesh_bytes_8316() {
    let source = include_str!("../../../../processing/tests/fixtures/c4_0_refusal_parity_7782.ifc")
        .replace(
            "#101=IFCEXTRUDEDAREASOLID(#12,#4,#2,1.E400);",
            &brep(1000, 1.0),
        )
        .replace("(#101));", "(#1008));")
        .replace("#301=IFCEXTRUDEDAREASOLID(#12,#4,#2,1.);", &brep(1100, 2.0))
        .replace("(#301));", "(#1108));");
    let api = IfcAPI::new();
    let pre = api.build_prepass_once_data(source.as_bytes());
    let mut jobs = vec![0; pre.total_jobs() * 3];
    pre.write_jobs(|i, v| jobs[i as usize] = v);
    assert_eq!(
        jobs.len(),
        9,
        "three BREP jobs, including two sharing one item"
    );
    let mut split = run(&api, source.as_bytes(), &pre, &jobs[..3]);
    split.extend(run(&api, source.as_bytes(), &pre, &jobs[3..]));
    let fresh = IfcAPI::new();
    let fresh_pre = fresh.build_prepass_once_data(source.as_bytes());
    let control = run(&fresh, source.as_bytes(), &fresh_pre, &jobs);
    assert_eq!(split.len(), 3);
    assert_eq!(control.len(), split.len());
    for (warm, cold) in split.iter().zip(&control) {
        assert_eq!(warm.id, cold.id);
        assert!(!warm.meshes.is_empty());
        assert_eq!(warm.meshes.len(), cold.meshes.len());
        for (warm, cold) in warm.meshes.iter().zip(&cold.meshes) {
            // Float equality would miss signed-zero changes; compare raw bytes.
            assert_eq!(
                warm.positions
                    .iter()
                    .map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>(),
                cold.positions
                    .iter()
                    .map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>()
            );
            assert_eq!(
                warm.normals
                    .iter()
                    .map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>(),
                cold.normals
                    .iter()
                    .map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>()
            );
            assert_eq!(
                warm.indices
                    .iter()
                    .map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>(),
                cold.indices
                    .iter()
                    .map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>()
            );
            assert_eq!(
                serde_json::to_value(warm).unwrap(),
                serde_json::to_value(cold).unwrap()
            );
        }
    }
}
