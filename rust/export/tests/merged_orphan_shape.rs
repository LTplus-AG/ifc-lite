// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12738 (Rust twin of #12523 / #12290): a merge that unifies a product by
//! GlobalId drops the later record. Its placement, shape, representations and
//! items must not be written with nothing owning them; records that another
//! kept record still names stay, and pointer records (styled items, layer
//! assignments, shape aspects, colour/texture maps, `IfcRel*`) lose their
//! withheld targets or drop when emptied.

use std::collections::HashMap;

use ifc_lite_core::EntityScanner;
use ifc_lite_export::{export_merged_models, MergedModel, MergedOptions};

const WALL: &str = "00000000000000000000WA";
const SLAB: &str = "00000000000000000000SL";

fn head() -> Vec<String> {
    vec![
        "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);".into(),
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        "#11=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
        "#12=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#20=IFCUNITASSIGNMENT((#21));".into(),
        "#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#30=IFCLOCALPLACEMENT($,#31);".into(),
        "#31=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
        "#54=IFCDIRECTION((0.,0.,1.));".into(),
        "#53=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);".into(),
    ]
}

fn wall(shape: &str) -> String {
    format!("#40=IFCWALL('{WALL}',$,'W',$,$,#30,{shape},$,$);")
}

fn sheet(height: u32, item: Option<&str>) -> Vec<String> {
    vec![
        "#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));".into(),
        "#51=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#52));".into(),
        item.map(str::to_owned).unwrap_or_else(|| format!("#52=IFCEXTRUDEDAREASOLID(#53,#11,#54,{height}.);")),
    ]
}

fn slab_shape() -> Vec<String> {
    vec![
        format!("#60=IFCSLAB('{SLAB}',$,'S',$,$,#61,#100,$,$);"),
        "#61=IFCLOCALPLACEMENT(#30,#62);".into(),
        "#62=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
        "#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));".into(),
        "#102=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#101));".into(),
        "#101=IFCEXTRUDEDAREASOLID(#53,#11,#54,2.);".into(),
    ]
}

fn file(lines: &[String]) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('m.ifc','2026-01-01T00:00:00',(''),(''),'t','t','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        lines.join("\n"),
    )
}

fn collect_refs_outside_strings(body: &str) -> Vec<u32> {
    let bytes = body.as_bytes();
    let mut refs = Vec::new();
    let mut i = 0;
    let mut quoted = false;
    while i < bytes.len() {
        match bytes[i] {
            b'\'' => {
                quoted = !quoted;
                i += 1;
            }
            b'#' if !quoted => {
                let start = i + 1;
                let mut end = start;
                while end < bytes.len() && bytes[end].is_ascii_digit() {
                    end += 1;
                }
                if end > start {
                    refs.push(body[start..end].parse().unwrap());
                }
                i = end;
            }
            _ => i += 1,
        }
    }
    refs
}

/// Merge a first model whose wall has the shape in `first_shape` with
/// `second`. The second wall is unified only when its shape matches (#13040),
/// so each test gives both walls the same shape.
fn merge_pair(first_shape: Vec<String>, second: Vec<String>) -> (String, HashMap<u32, String>) {
    let mut first = head();
    first.push(wall("#50"));
    first.extend(first_shape);
    let a = file(&first);
    let b = file(&second);
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, _) = export_merged_models(
        &[
            MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b.as_bytes(), id: "b".into(), included: None },
        ],
        &opts,
    );
    let mut records = HashMap::new();
    let mut scanner = EntityScanner::new(&out);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        let line = &out[start..end];
        let body = line[line.find('=').unwrap() + 1..].trim_end_matches(';').trim().to_owned();
        records.insert(id, body);
    }
    for (&id, body) in &records {
        for target in collect_refs_outside_strings(body) {
            assert!(records.contains_key(&target), "#{id} names missing #{target}: {body}\n{out}");
        }
    }
    (out, records)
}

fn merge_with_second(second: Vec<String>) -> (String, HashMap<u32, String>) {
    merge_pair(sheet(3, None), second)
}

fn all<'a>(records: &'a HashMap<u32, String>, ty: &str) -> Vec<(u32, &'a str)> {
    let prefix = format!("{ty}(");
    let mut hits: Vec<(u32, &str)> = records
        .iter()
        .filter(|(_, body)| body.starts_with(&prefix))
        .map(|(&id, body)| (id, body.as_str()))
        .collect();
    hits.sort_by_key(|(id, _)| *id);
    hits
}

fn arg(body: &str, index: usize) -> &str {
    let inner = &body[body.find('(').unwrap() + 1..body.rfind(')').unwrap()];
    inner.split(',').nth(index).unwrap()
}

#[test]
fn self_merge_with_placed_site_drops_orphaned_placement_chain() {
    let lines = vec![
        "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);".into(),
        "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
        "#11=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
        "#12=IFCCARTESIANPOINT((0.,0.,0.));".into(),
        "#20=IFCUNITASSIGNMENT((#21));".into(),
        "#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
        "#14=IFCLOCALPLACEMENT($,#11);".into(),
        "#15=IFCSITE('2VQ9wAx1j4Bh3OB5NYQuhQ',$,'Site',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);".into(),
        "#16=IFCRELAGGREGATES('0ZsGd6uYf2HPuYZp2ZqN2G',$,$,$,#1,(#15));".into(),
    ];
    let src = file(&lines);
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, stats) = export_merged_models(
        &[
            MergedModel { content: src.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: src.as_bytes(), id: "b".into(), included: None },
        ],
        &opts,
    );
    let mut records = HashMap::new();
    let mut scanner = EntityScanner::new(&out);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        let line = &out[start..end];
        records.insert(id, line[line.find('=').unwrap() + 1..].trim_end_matches(';').trim().to_owned());
    }
    assert_eq!(all(&records, "IFCSITE").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCLOCALPLACEMENT").len(), 1, "orphaned site placement must be withheld:\n{out}");
    assert_eq!(all(&records, "IFCAXIS2PLACEMENT3D").len(), 1, "orphaned axis placement must be withheld:\n{out}");
    assert_eq!(all(&records, "IFCCARTESIANPOINT").len(), 1, "orphaned cartesian point must be withheld:\n{out}");
    assert_eq!(stats.written, records.len(), "stats.written must reflect withheld records");
    for (&id, body) in &records {
        for target in collect_refs_outside_strings(body) {
            assert!(records.contains_key(&target), "#{id} names missing #{target}: {body}\n{out}");
        }
    }
}

#[test]
fn withholds_dropped_products_own_shape_representations_items_and_placement() {
    let mut second = head();
    second.push(wall("#50"));
    second.extend(sheet(3, None));
    let (out, records) = merge_with_second(second);
    assert_eq!(all(&records, "IFCPRODUCTDEFINITIONSHAPE").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCSHAPEREPRESENTATION").len(), 1, "{out}");
    let heights: Vec<&str> = all(&records, "IFCEXTRUDEDAREASOLID").into_iter().map(|(_, b)| arg(b, 3)).collect();
    assert_eq!(heights, vec!["3."], "{out}");
    assert_eq!(all(&records, "IFCLOCALPLACEMENT").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCWALL").len(), 1, "{out}");
}

#[test]
fn keeps_placement_another_product_hangs_from_and_profile_another_shape_uses() {
    let mut second = head();
    second.push(wall("#50"));
    second.extend(sheet(3, None));
    second.extend(slab_shape());
    let (out, records) = merge_with_second(second);
    let (_, slab) = all(&records, "IFCSLAB").into_iter().find(|(_, b)| b.contains(SLAB)).unwrap();
    let placement_id: u32 = arg(slab, 5).trim_start_matches('#').parse().unwrap();
    let placement = &records[&placement_id];
    let parent_id: u32 = arg(placement, 0).trim_start_matches('#').parse().unwrap();
    assert!(records[&parent_id].starts_with("IFCLOCALPLACEMENT("), "{out}");
    assert_eq!(all(&records, "IFCRECTANGLEPROFILEDEF").len(), 2, "{out}");
    let mut heights: Vec<&str> = all(&records, "IFCEXTRUDEDAREASOLID").into_iter().map(|(_, b)| arg(b, 3)).collect();
    heights.sort();
    assert_eq!(heights, vec!["2.", "3."], "{out}");
    assert_eq!(all(&records, "IFCPRODUCTDEFINITIONSHAPE").len(), 2, "{out}");
}

#[test]
fn keeps_representation_map_a_kept_shape_also_uses() {
    let mut shape = sheet(3, Some("#52=IFCMAPPEDITEM(#70,#74);"));
    shape.extend([
        "#70=IFCREPRESENTATIONMAP(#11,#72);".into(),
        "#72=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#73));".into(),
        "#73=IFCEXTRUDEDAREASOLID(#53,#11,#54,5.);".into(),
        "#74=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);".into(),
    ]);
    let mut second = head();
    second.push(wall("#50"));
    second.extend(shape.clone());
    second.extend([
        format!("#60=IFCSLAB('{SLAB}',$,'S',$,$,$,#100,$,$);"),
        "#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));".into(),
        "#102=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#101));".into(),
        "#101=IFCMAPPEDITEM(#70,#75);".into(),
        "#75=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);".into(),
    ]);
    let (out, records) = merge_pair(shape, second);
    // The first model's map and the second's, which the slab still uses.
    assert_eq!(all(&records, "IFCREPRESENTATIONMAP").len(), 2, "{out}");
    let heights: Vec<&str> = all(&records, "IFCEXTRUDEDAREASOLID").into_iter().map(|(_, b)| arg(b, 3)).collect();
    assert_eq!(heights, vec!["5.", "5."], "{out}");
    // The second wall's mapped item and its operator are withheld; the slab's stay.
    assert_eq!(all(&records, "IFCMAPPEDITEM").len(), 2, "{out}");
    assert_eq!(all(&records, "IFCCARTESIANTRANSFORMATIONOPERATOR3D").len(), 2, "{out}");
}

#[test]
fn drops_styled_item_and_narrows_layer_assignment_and_shape_aspect() {
    let mut second = head();
    second.push(wall("#50"));
    second.extend(sheet(3, None));
    second.extend(slab_shape());
    second.extend([
        "#90=IFCSTYLEDITEM(#52,(#91),$);".into(),
        "#91=IFCSURFACESTYLE('s',.BOTH.,(#92));".into(),
        "#92=IFCSURFACESTYLESHADING(#93,$);".into(),
        "#93=IFCCOLOURRGB($,1.,0.,0.);".into(),
        "#94=IFCSTYLEDITEM(#101,(#91),$);".into(),
        "#95=IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#52,#101),$);".into(),
        "#96=IFCPRESENTATIONLAYERASSIGNMENT('M',$,(#52),$);".into(),
        "#97=IFCSHAPEASPECT((#51),'a',$,.T.,#50);".into(),
    ]);
    let (out, records) = merge_with_second(second);
    assert_eq!(all(&records, "IFCSTYLEDITEM").len(), 1, "{out}");
    let layers = all(&records, "IFCPRESENTATIONLAYERASSIGNMENT");
    assert_eq!(layers.len(), 1, "{out}");
    let (slab_extrusion_id, _) = all(&records, "IFCEXTRUDEDAREASOLID").into_iter().find(|(_, b)| arg(b, 3) == "2.").unwrap();
    assert_eq!(layers[0].1, format!("IFCPRESENTATIONLAYERASSIGNMENT('L',$,(#{slab_extrusion_id}),$)"), "{out}");
    assert_eq!(all(&records, "IFCSHAPEASPECT").len(), 0, "{out}");
    assert_eq!(all(&records, "IFCSURFACESTYLE").len(), 1, "{out}");
}

#[test]
fn drops_indexed_colour_and_triangle_texture_maps_on_withheld_face_set() {
    let mut face_set = sheet(3, Some("#52=IFCTRIANGULATEDFACESET(#55,$,$,((1,2,3)),$);"));
    face_set.push("#55=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));".into());
    let mut colour = head();
    colour.push(wall("#50"));
    colour.extend(sheet(3, Some("#52=IFCTRIANGULATEDFACESET(#55,$,$,((1,2,3)),$);")));
    colour.extend([
        "#55=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));".into(),
        "#56=IFCCOLOURRGBLIST(((1.,0.,0.)));".into(),
        "#57=IFCINDEXEDCOLOURMAP(#52,$,#56,(1));".into(),
    ]);
    let (out_c, rec_c) = merge_pair(face_set.clone(), colour);
    assert_eq!(all(&rec_c, "IFCTRIANGULATEDFACESET").len(), 1, "only the first wall's: {out_c}");
    assert_eq!(all(&rec_c, "IFCINDEXEDCOLOURMAP").len(), 0, "{out_c}");

    let mut tex = head();
    tex.push(wall("#50"));
    tex.extend(sheet(3, Some("#52=IFCTRIANGULATEDFACESET(#55,$,$,((1,2,3)),$);")));
    tex.extend([
        "#55=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));".into(),
        "#56=IFCIMAGETEXTURE(.F.,.F.,$,$,$,'t.png');".into(),
        "#58=IFCTEXTUREVERTEXLIST(((0.,0.),(1.,0.),(0.,1.)));".into(),
        "#57=IFCINDEXEDTRIANGLETEXTUREMAP((#56),#52,#58,((1,2,3)));".into(),
    ]);
    let (out_t, rec_t) = merge_pair(face_set, tex);
    assert_eq!(all(&rec_t, "IFCTRIANGULATEDFACESET").len(), 1, "only the first wall's: {out_t}");
    assert_eq!(all(&rec_t, "IFCINDEXEDTRIANGLETEXTUREMAP").len(), 0, "{out_t}");
}

#[test]
fn spatially_matched_sites_with_different_guids_withhold_unshared_and_keep_shared_placements() {
    let base_site = |site_guid: &str, rel_guid: &str, extra: &[&str]| {
        let mut lines: Vec<String> = vec![
            "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);".into(),
            "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
            "#11=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
            "#12=IFCCARTESIANPOINT((0.,0.,0.));".into(),
            "#20=IFCUNITASSIGNMENT((#21));".into(),
            "#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
            "#14=IFCLOCALPLACEMENT($,#11);".into(),
            format!("#15=IFCSITE('{site_guid}',$,'Site',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);"),
            format!("#16=IFCRELAGGREGATES('{rel_guid}',$,$,$,#1,(#15));"),
        ];
        lines.extend(extra.iter().map(|s| (*s).to_owned()));
        file(&lines)
    };
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };

    // Case 1: two same-name IfcSites with different GlobalIds and separate
    // unshared placements — the later site's placement chain must be withheld.
    let first = base_site("2VQ9wAx1j4Bh3OB5NYQuh1", "0ZsGd6uYf2HPuYZp2ZqN21", &[]);
    let second = base_site("2VQ9wAx1j4Bh3OB5NYQuh2", "0ZsGd6uYf2HPuYZp2ZqN22", &[]);
    let (out, stats) = export_merged_models(
        &[
            MergedModel { content: first.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: second.as_bytes(), id: "b".into(), included: None },
        ],
        &opts,
    );
    let mut records = HashMap::new();
    let mut scanner = EntityScanner::new(&out);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        let line = &out[start..end];
        records.insert(id, line[line.find('=').unwrap() + 1..].trim_end_matches(';').trim().to_owned());
    }
    assert_eq!(all(&records, "IFCSITE").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCLOCALPLACEMENT").len(), 1, "orphaned spatially-matched site placement must be withheld:\n{out}");
    assert_eq!(all(&records, "IFCAXIS2PLACEMENT3D").len(), 1, "orphaned axis placement must be withheld:\n{out}");
    assert_eq!(all(&records, "IFCCARTESIANPOINT").len(), 1, "orphaned cartesian point must be withheld:\n{out}");
    assert_eq!(stats.written, records.len(), "stats.written must reflect withheld records");
    for (&id, body) in &records {
        for target in collect_refs_outside_strings(body) {
            assert!(records.contains_key(&target), "#{id} names missing #{target}: {body}\n{out}");
        }
    }

    // Case 2: a surviving product in the second model hangs from the later
    // site's placement — that shared placement must be preserved.
    let second_shared = base_site(
        "2VQ9wAx1j4Bh3OB5NYQuh2",
        "0ZsGd6uYf2HPuYZp2ZqN22",
        &[
            "#30=IFCCARTESIANPOINT((5.,0.,0.));",
            "#31=IFCAXIS2PLACEMENT3D(#30,$,$);",
            "#32=IFCLOCALPLACEMENT(#14,#31);",
            "#33=IFCWALL('00000000000000000000W2',$,'Wall2',$,$,#32,$,$,$);",
            "#34=IFCRELCONTAINEDINSPATIALSTRUCTURE('0eKc5f9Tb5bO6RH0q7mB22',$,$,$,(#33),#15);",
        ],
    );
    let (out_shared, stats_shared) = export_merged_models(
        &[
            MergedModel { content: first.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: second_shared.as_bytes(), id: "b".into(), included: None },
        ],
        &opts,
    );
    let mut rec_shared = HashMap::new();
    let mut scanner_shared = EntityScanner::new(&out_shared);
    while let Some((id, _, start, end)) = scanner_shared.next_entity() {
        let line = &out_shared[start..end];
        rec_shared.insert(id, line[line.find('=').unwrap() + 1..].trim_end_matches(';').trim().to_owned());
    }
    assert_eq!(all(&rec_shared, "IFCSITE").len(), 1, "{out_shared}");
    assert_eq!(all(&rec_shared, "IFCLOCALPLACEMENT").len(), 3, "shared site placement must be preserved:\n{out_shared}");
    let (_, wall2) = all(&rec_shared, "IFCWALL").into_iter().find(|(_, b)| b.contains("Wall2")).unwrap();
    let wall2_placement_id: u32 = arg(wall2, 5).trim_start_matches('#').parse().unwrap();
    let parent_id: u32 = arg(&rec_shared[&wall2_placement_id], 0).trim_start_matches('#').parse().unwrap();
    assert!(rec_shared[&parent_id].starts_with("IFCLOCALPLACEMENT("), "{out_shared}");
    assert_eq!(stats_shared.written, rec_shared.len(), "stats.written must match emitted records");
    for (&id, body) in &rec_shared {
        for target in collect_refs_outside_strings(body) {
            assert!(rec_shared.contains_key(&target), "#{id} names missing #{target}: {body}\n{out_shared}");
        }
    }
}

#[test]
fn spatially_matched_building_and_storey_with_different_guids_withhold_placements() {
    let model_text = |site_g: &str, bldg_g: &str, storey_g: &str, r1: &str, r2: &str, r3: &str| {
        file(&[
            "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#10),#20);".into(),
            "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);".into(),
            "#11=IFCAXIS2PLACEMENT3D(#12,$,$);".into(),
            "#12=IFCCARTESIANPOINT((0.,0.,0.));".into(),
            "#20=IFCUNITASSIGNMENT((#21));".into(),
            "#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);".into(),
            "#14=IFCLOCALPLACEMENT($,#11);".into(),
            format!("#15=IFCSITE('{site_g}',$,'Site',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);"),
            "#16=IFCLOCALPLACEMENT(#14,#11);".into(),
            format!("#17=IFCBUILDING('{bldg_g}',$,'Building',$,$,#16,$,$,.ELEMENT.,$,$,$);"),
            "#18=IFCLOCALPLACEMENT(#16,#11);".into(),
            format!("#19=IFCBUILDINGSTOREY('{storey_g}',$,'Level 1',$,$,#18,$,$,.ELEMENT.,0.);"),
            format!("#22=IFCRELAGGREGATES('{r1}',$,$,$,#1,(#15));"),
            format!("#23=IFCRELAGGREGATES('{r2}',$,$,$,#15,(#17));"),
            format!("#24=IFCRELAGGREGATES('{r3}',$,$,$,#17,(#19));"),
        ])
    };
    let a = model_text(
        "2VQ9wAx1j4Bh3OB5NYQuA1", "1Ft6j5nDX5ceP1YjUiqDA1", "3Sdb8BMs9DYv1fJ5wP2yA1",
        "0ZsGd6uYf2HPuYZp2ZqNA1", "0ZsGd6uYf2HPuYZp2ZqNA2", "0ZsGd6uYf2HPuYZp2ZqNA3",
    );
    let b = model_text(
        "2VQ9wAx1j4Bh3OB5NYQuB1", "1Ft6j5nDX5ceP1YjUiqDB1", "3Sdb8BMs9DYv1fJ5wP2yB1",
        "0ZsGd6uYf2HPuYZp2ZqNB1", "0ZsGd6uYf2HPuYZp2ZqNB2", "0ZsGd6uYf2HPuYZp2ZqNB3",
    );
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (out, stats) = export_merged_models(
        &[
            MergedModel { content: a.as_bytes(), id: "a".into(), included: None },
            MergedModel { content: b.as_bytes(), id: "b".into(), included: None },
        ],
        &opts,
    );
    let mut records = HashMap::new();
    let mut scanner = EntityScanner::new(&out);
    while let Some((id, _, start, end)) = scanner.next_entity() {
        let line = &out[start..end];
        records.insert(id, line[line.find('=').unwrap() + 1..].trim_end_matches(';').trim().to_owned());
    }
    assert_eq!(all(&records, "IFCSITE").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCBUILDING").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCBUILDINGSTOREY").len(), 1, "{out}");
    assert_eq!(all(&records, "IFCLOCALPLACEMENT").len(), 3, "all three later spatial container placements must be withheld:\n{out}");
    assert_eq!(stats.written, records.len());
    for (&id, body) in &records {
        for target in collect_refs_outside_strings(body) {
            assert!(records.contains_key(&target), "#{id} names missing #{target}: {body}\n{out}");
        }
    }
}
