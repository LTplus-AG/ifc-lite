// SPDX-License-Identifier: MPL-2.0
//! Every from-bytes glTF route, and the OBJ one, passes its visibility filter on to
//! the geometry pass: a product that is not written is not meshed either. Counted by the
//! process-wide cut counters, so this file holds one test: three equal plates
//! with a hole are one cut, or none when their class is excluded.

use ifc_lite_export::{
    build_entity_index, export_gltf_streaming, export_obj, project_glb_size, try_export_glb,
    try_export_glb_with_stats_with_index, ExportError, GltfOptions, ObjOptions,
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
fn no_route_meshes_an_excluded_product() {
    type Route = fn(&[u8], &GltfOptions) -> Result<Vec<u8>, ExportError>;
    let routes: [(&str, Route); 4] = [
        ("GLB", |bytes, opts| try_export_glb(bytes, opts)),
        ("GLB, shared index", |bytes, opts| {
            try_export_glb_with_stats_with_index(bytes, opts, Arc::new(build_entity_index(bytes))).map(|(glb, _)| glb)
        }),
        ("projected size", |bytes, opts| match project_glb_size(bytes, opts).stats.meshes {
            0 => Err(ExportError::NoRenderGeometry),
            _ => Ok(Vec::new()),
        }),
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

    let obj = |hidden: &[u32], isolated: Option<Vec<u32>>| {
        let opts = ObjOptions { hidden: hidden.to_vec(), isolated, ..ObjOptions::default() };
        let text = export_obj(&bytes, &opts).expect("something is written");
        (groups(&text), take_cut_cache_stats())
    };
    let (all, _) = obj(&[], None);
    assert_eq!(all.len(), 6, "three plates and three openings");
    for (hidden, isolated) in [(vec![120, 220, 320], None), (vec![], Some(vec![150, 250, 350]))] {
        let (written, stats) = obj(&hidden, isolated);
        assert_eq!((stats.computed, stats.served), (0, 0), "OBJ: an excluded plate was meshed: {stats:?}");
        assert_eq!(written, all.iter().filter(|(name, _)| name.starts_with("IfcOpening")).cloned().collect::<Vec<_>>());
    }
    // Without the first plate and all openings, the other two stay cut and in place.
    let (written, stats) = obj(&[120, 150, 250, 350], None);
    assert!(stats.computed >= 1, "OBJ: the plates are cut: {stats:?}");
    assert_eq!(written, all.iter().filter(|(name, _)| ["IfcPlate_220", "IfcPlate_320"].contains(&name.as_str())).cloned().collect::<Vec<_>>());
    cut_cache_set_enabled_override(None);
}

/// Each OBJ group's name with its vertices and normals. Faces are left out: their
/// numbers count on from the groups before.
fn groups(obj: &str) -> Vec<(String, Vec<String>)> {
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for line in obj.lines() {
        if let Some(name) = line.strip_prefix("g ") {
            groups.push((name.to_string(), Vec::new()));
        } else if let (true, Some((_, rows))) = (line.starts_with('v'), groups.last_mut()) {
            rows.push(line.to_string());
        }
    }
    groups
}
