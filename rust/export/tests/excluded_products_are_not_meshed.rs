// SPDX-License-Identifier: MPL-2.0
//! Every from-bytes glTF route passes its visibility filter on to the geometry
//! pass: a product that is not written is not meshed either. Counted by the
//! process-wide cut counters, so this file holds one test: three equal plates
//! with a hole are one cut, or none when their class is excluded.

use ifc_lite_export::{
    build_entity_index, export_gltf_streaming, try_export_glb, try_export_glb_streaming_bounded,
    try_export_glb_with_stats_with_index, ExportError, GltfOptions,
};
use ifc_lite_geometry::{cut_cache_set_enabled_override, take_cut_cache_stats};
use ifc_lite_testkit::step::step_file;
use std::sync::Arc;

/// Three 2 x 0.3 x 0.2 m plates, each with its own records and one hole.
fn model() -> Vec<u8> {
    let mut lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#4=IFCAXIS2PLACEMENT3D(#1,$,$);",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);",
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCUNITASSIGNMENT((#6));",
        "#8=IFCPROJECT('0000000000000000000P01',$,'Project',$,$,$,$,(#5),#7);",
        "#9=IFCDIRECTION((0.,0.,1.));",
    ]
    .map(String::from)
    .to_vec();
    let solid = |lines: &mut Vec<String>, at: u32, size: &str, height: &str| {
        lines.push(format!("#{at}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{size});"));
        lines.push(format!("#{}=IFCEXTRUDEDAREASOLID(#{at},$,#9,{height});", at + 1));
        lines.push(format!("#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{}));", at + 2, at + 1));
        lines.push(format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));", at + 3, at + 2));
    };
    for base in [100u32, 200, 300] {
        lines.push(format!("#{base}=IFCCARTESIANPOINT(({base}.,0.,0.));"));
        lines.push(format!("#{}=IFCAXIS2PLACEMENT3D(#{base},$,$);", base + 1));
        lines.push(format!("#{}=IFCLOCALPLACEMENT($,#{});", base + 2, base + 1));
        solid(&mut lines, base + 10, "2.,0.3", "0.2");
        lines.push(format!("#{}=IFCPLATE('0000000000000000000{base}',$,'Plate',$,$,#{},#{},$,$);", base + 20, base + 2, base + 13));
        lines.push(format!("#{}=IFCCARTESIANPOINT((0.5,0.,-0.5));", base + 30));
        lines.push(format!("#{}=IFCAXIS2PLACEMENT3D(#{},$,$);", base + 31, base + 30));
        lines.push(format!("#{}=IFCLOCALPLACEMENT(#{},#{});", base + 32, base + 2, base + 31));
        solid(&mut lines, base + 40, "0.2,0.1", "1.2");
        lines.push(format!("#{}=IFCOPENINGELEMENT('000000000000000000O{base}',$,'Hole',$,$,#{},#{},$,.OPENING.);", base + 50, base + 32, base + 43));
        lines.push(format!("#{}=IFCRELVOIDSELEMENT('000000000000000000R{base}',$,$,$,#{},#{});", base + 51, base + 20, base + 50));
    }
    step_file("IFC4", &lines).into_bytes()
}

#[test]
fn no_gltf_route_meshes_an_excluded_class() {
    type Route = fn(&[u8], &GltfOptions) -> Result<Vec<u8>, ExportError>;
    let routes: [(&str, Route); 4] = [
        ("in memory", |bytes, opts| try_export_glb(bytes, opts)),
        ("in memory, shared index", |bytes, opts| {
            try_export_glb_with_stats_with_index(bytes, opts, Arc::new(build_entity_index(bytes))).map(|(glb, _)| glb)
        }),
        ("bounded", |bytes, opts| try_export_glb_streaming_bounded(bytes, opts).map(|(glb, _)| glb)),
        ("multi-buffer", |bytes, opts| export_gltf_streaming(bytes, opts, 1 << 20, |_| {})),
    ];
    let bytes = model();
    let without = |class: &str| GltfOptions::default().with_hidden_types(vec![class.to_string()]);
    cut_cache_set_enabled_override(Some(true));
    for (name, route) in routes {
        let _ = take_cut_cache_stats();
        route(&bytes, &without("IfcOpeningElement")).expect("the plates are written");
        let kept = take_cut_cache_stats();
        assert!(kept.computed >= 1, "{name}: the plates are cut: {kept:?}");
        route(&bytes, &without("IfcPlate")).expect("the openings are written");
        let excluded = take_cut_cache_stats();
        assert_eq!((excluded.computed, excluded.served), (0, 0), "{name}: an excluded plate was meshed: {excluded:?}");
    }
    cut_cache_set_enabled_override(None);
}
