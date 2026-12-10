// SPDX-License-Identifier: MPL-2.0
use super::*;

fn model(lines: &[&str]) -> HashMap<u32, Vec<u8>> {
    lines.iter().map(|l| (StepRecord::parse(l.as_bytes()).and_then(|r| r.id()).unwrap(), l.as_bytes().to_vec())).collect()
}

fn slots_in(lines: &[&str], id: u32, memo: &mut Digests) -> Option<Slots> {
    let records = model(lines);
    let owned = owned_placements(lines.join("\n").as_bytes());
    shape_slots(&records[&id], &mut Model { line: &|n| records.get(&n).map(Vec::as_slice), normalize: &|bytes| Some(std::borrow::Cow::Borrowed(bytes)), owned: &owned, memo })
}

fn slots_of(lines: &[&str], id: u32) -> Option<Slots> {
    slots_in(lines, id, &mut Digests::new())
}

const WALL: &[&str] = &[
    "#1=IFCCARTESIANPOINT((0.,0.,0.));",
    "#2=IFCAXIS2PLACEMENT3D(#1,$,$);",
    "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#2,$);",
    "#4=IFCLOCALPLACEMENT($,#2);",
    "#5=IFCCARTESIANPOINT((1.,0.,0.));",
    "#6=IFCAXIS2PLACEMENT3D(#5,$,$);",
    "#7=IFCLOCALPLACEMENT(#4,#6);",
    "#8=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);",
    "#9=IFCDIRECTION((0.,0.,1.));",
    "#10=IFCEXTRUDEDAREASOLID(#8,#2,#9,3.);",
    "#11=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#10));",
    "#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#11));",
    "#13=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'Wall',$,$,#7,#12,'W-1',.STANDARD.);",
    "#16=IFCBUILDINGSTOREY('0kTvXnbbzCWw8lcMd1dR4o',$,'S',$,$,#4,$,$,.ELEMENT.,0.);",
];

fn edited(index: usize, line: &'static str) -> Vec<&'static str> {
    let mut lines = WALL.to_vec();
    lines[index] = line;
    lines
}

#[test]
fn an_unedited_copy_respelled_and_renumbered_agrees() {
    let respelled: Vec<String> = WALL.iter().map(|l| {
        l.replace("1.,0.,0.", "1.0E0 , 0., /* x */ 0.").replace('#', "#10")
    }).collect();
    let respelled: Vec<&str> = respelled.iter().map(String::as_str).collect();
    let (a, b) = (slots_of(WALL, 13).unwrap(), slots_of(&respelled, 1013).unwrap());
    assert!(a.iter().all(Option::is_some));
    assert_eq!(a, b);
}

#[test]
fn a_moved_placement_point_changes_only_the_placement_digest() {
    let (a, b) = (slots_of(WALL, 13).unwrap(), slots_of(&edited(4, "#5=IFCCARTESIANPOINT((2.,0.,0.));"), 13).unwrap());
    assert_ne!(a[0], b[0]);
    assert_eq!(a[1], b[1]);
    assert!(!slots_agree(&a, &b));
}

#[test]
fn a_deeper_extrusion_changes_only_the_representation_digest() {
    let (a, b) = (slots_of(WALL, 13).unwrap(), slots_of(&edited(9, "#10=IFCEXTRUDEDAREASOLID(#8,#2,#9,4.);"), 13).unwrap());
    assert_eq!(a[0], b[0]);
    assert_ne!(a[1], b[1]);
}

#[test]
fn an_unset_slot_agrees_with_any_so_shape_adoption_still_runs() {
    let bare = slots_of(&edited(12, "#13=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'Wall',$,$,$,$,'W-1',.STANDARD.);"), 13).unwrap();
    assert_eq!(bare, [None, None]);
    assert!(slots_agree(&bare, &slots_of(WALL, 13).unwrap()));
}

#[test]
fn a_reference_and_an_unset_value_in_the_graph_are_told_apart() {
    let (a, b) = (slots_of(WALL, 13).unwrap(), slots_of(&edited(5, "#6=IFCAXIS2PLACEMENT3D(#5,#9,$);"), 13).unwrap());
    assert_ne!(a[0], b[0]);
}

#[test]
fn a_context_is_a_position_so_its_precision_is_not_compared() {
    let other = edited(2, "#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-06,#2,$);");
    assert_eq!(slots_of(WALL, 13).unwrap(), slots_of(&other, 13).unwrap());
}

#[test]
fn a_parent_placement_is_a_position_but_an_absolute_one_still_differs() {
    let mut moved = WALL.to_vec();
    moved[3] = "#4=IFCLOCALPLACEMENT($,#14);";
    moved.extend(["#14=IFCAXIS2PLACEMENT3D(#15,$,$);", "#15=IFCCARTESIANPOINT((0.,0.,3.));"]);
    assert_eq!(slots_of(WALL, 13).unwrap(), slots_of(&moved, 13).unwrap(), "a moved storey does not split its walls");
    let absolute = edited(6, "#7=IFCLOCALPLACEMENT($,#6);");
    assert_ne!(slots_of(WALL, 13).unwrap()[0], slots_of(&absolute, 13).unwrap()[0]);
}

#[test]
fn a_parent_placement_no_product_owns_is_compared() {
    let unowned = &WALL[..13];
    let mut moved = unowned.to_vec();
    moved[3] = "#4=IFCLOCALPLACEMENT($,#14);";
    moved.extend(["#14=IFCAXIS2PLACEMENT3D(#15,$,$);", "#15=IFCCARTESIANPOINT((0.,0.,3.));"]);
    assert_ne!(slots_of(unowned, 13).unwrap()[0], slots_of(&moved, 13).unwrap()[0]);
}

#[test]
fn an_ifc4_grid_placements_location_is_compared() {
    let grid = |offset: &'static str| {
        let mut lines = edited(6, "#7=IFCGRIDPLACEMENT(#20,$);");
        lines.extend(["#21=IFCPOLYLINE((#1,#5));", "#22=IFCGRIDAXIS('A',#21,.T.);", "#23=IFCGRIDAXIS('1',#21,.T.);", offset]);
        lines
    };
    let (a, b) = (grid("#20=IFCVIRTUALGRIDINTERSECTION((#22,#23),(0.,0.,0.));"), grid("#20=IFCVIRTUALGRIDINTERSECTION((#22,#23),(1.,0.,0.));"));
    assert_ne!(slots_of(&a, 13).unwrap()[0], slots_of(&b, 13).unwrap()[0]);
}

/// [`WALL`] whose body is a Boolean result naming itself through a second one.
fn cyclic() -> Vec<&'static str> {
    let mut lines = edited(9, "#10=IFCBOOLEANRESULT(.UNION.,#14,#8);");
    lines.push("#14=IFCBOOLEANRESULT(.UNION.,#10,#8);");
    lines
}

#[test]
fn a_cyclic_shape_leaves_the_product_unverified() {
    assert_eq!(slots_of(&cyclic(), 13), None);
}

#[test]
fn a_shared_record_is_digested_once_and_a_long_chain_needs_no_depth_cap() {
    let mut lines: Vec<String> = vec!["#1=IFCCARTESIANPOINT((0.,0.,0.));".into(), "#2=IFCAXIS2PLACEMENT3D(#1,$,$);".into(), "#3=IFCHALFSPACESOLID(#2,.F.);".into()];
    for n in 4..20_000 {
        lines.push(format!("#{n}=IFCBOOLEANRESULT(.DIFFERENCE.,#{},#3);", n - 1));
    }
    lines.push("#20000=IFCSHAPEREPRESENTATION($,'Body','CSG',(#19999));".into());
    lines.push("#20001=IFCPRODUCTDEFINITIONSHAPE($,$,(#20000));".into());
    lines.push("#20002=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'Wall',$,$,$,#20001,'W-1',.STANDARD.);".into());
    let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
    let mut memo = Digests::new();
    let slots = slots_in(&lines, 20002, &mut memo).unwrap();
    assert!(slots[1].is_some());
    assert_eq!(memo.len(), 20_001, "every record once, the shared half space and point included");
}

#[test]
fn anything_but_a_product_has_no_slots() {
    assert_eq!(slots_of(WALL, 11), Some([None, None]));
}

#[test]
fn a_mesh_past_the_key_budget_is_still_digested() {
    let points: Vec<String> = (0..100_000).map(|n| format!("({n}.,1.,2.)")).collect();
    let list = format!("#1=IFCCARTESIANPOINTLIST3D(({}));", points.join(","));
    assert!(list.len() > 1024 * 1024);
    let lines = [
        list.as_str(),
        "#2=IFCTRIANGULATEDFACESET(#1,$,.T.,((1,2,3)),$);",
        "#3=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#2));",
        "#4=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));",
        "#5=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'Wall',$,$,$,#4,'W-1',.STANDARD.);",
    ];
    let slots = slots_of(&lines, 5).expect("size alone does not leave a product unverified");
    assert!(slots[1].is_some());
}

#[test]
fn a_type_products_representation_maps_are_its_second_slot() {
    let mut lines = WALL.to_vec();
    lines.push("#20=IFCREPRESENTATIONMAP(#2,#11);");
    lines.push("#21=IFCWALLTYPE('2nZ2y9nY9FExK3Wg9nLvXP',$,'T',$,$,$,(#20),$,$,.STANDARD.);");
    let deeper = {
        let mut l = lines.clone();
        l[9] = "#10=IFCEXTRUDEDAREASOLID(#8,#2,#9,4.);";
        l
    };
    let (a, b) = (slots_of(&lines, 21).unwrap(), slots_of(&deeper, 21).unwrap());
    assert!(a[0].is_none() && a[1].is_some());
    assert_ne!(a[1], b[1]);
    let mut unset = lines.clone();
    unset[15] = "#21=IFCWALLTYPE('2nZ2y9nY9FExK3Wg9nLvXP',$,'T',$,$,$,$,$,$,.STANDARD.);";
    assert_eq!(slots_of(&unset, 21), Some([None, None]));
}

#[test]
fn an_exporter_stratum_alias_is_a_product() {
    let lines = edited(12, "#13=IFCSOLIDSTRATUM('3nZ2y9nY9FExK3Wg9nLvXP',$,'S',$,$,#7,#12,$);");
    assert!(slots_of(&lines, 13).unwrap().iter().all(Option::is_some));
}

#[test]
fn every_record_on_the_path_to_a_cycle_is_memoised_unverified() {
    let mut memo = Digests::new();
    assert_eq!(slots_in(&cyclic(), 13, &mut memo), None);
    for id in [12, 11, 10, 14] {
        assert_eq!(memo.get(&id), Some(&None), "#{id}");
    }
}

#[test]
fn a_repeated_id_is_its_last_record_when_placements_owned_are_found() {
    let content = [
        "#50=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'W',$,$,#7,$,$,$);",
        "#50=IFCPROPERTYSET('1nZ2y9nY9FExK3Wg9nLvXP',$,'P',$,());",
        "#60=IFCPROPERTYSET('2nZ2y9nY9FExK3Wg9nLvXP',$,'P',$,());",
        "#60=IFCSLAB('0nZ2y9nY9FExK3Wg9nLvXP',$,'S',$,$,#8,$,$,$);",
    ].join("\n");
    assert_eq!(owned_placements(content.as_bytes()), HashSet::from([8]));
}
