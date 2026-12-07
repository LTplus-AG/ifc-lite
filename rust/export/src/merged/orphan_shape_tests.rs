// SPDX-License-Identifier: MPL-2.0
//! Direct unit tests of `withhold_orphaned_shapes` on finished STEP DATA
//! sections (Rust twin of `packages/export/src/merged-orphan-shape.helper.test.ts`).

use std::collections::HashSet;

use super::{points_into, withhold_orphaned_shapes};

const WALL_SHAPE: [&str; 3] = [
    "#50=IFCPRODUCTDEFINITIONSHAPE($,$,(#51));",
    "#51=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#52));",
    "#52=IFCEXTRUDEDAREASOLID($,$,$,1.);",
];
const SLAB_SHAPE: [&str; 3] = [
    "#100=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));",
    "#102=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#101));",
    "#101=IFCEXTRUDEDAREASOLID($,$,$,2.);",
];

fn slab(shape: &str, head: &str) -> String {
    format!("{head}IFCSLAB('x',$,$,$,$,$,{shape},$,$);")
}

fn layer(members: &str) -> String {
    format!("#95=IFCPRESENTATIONLAYERASSIGNMENT('L',$,{members},$);")
}

fn run(lines: &[String], roots: &[u32]) -> (usize, Vec<String>) {
    let mut text = format!("{}\n", lines.join("\n"));
    let root_set: HashSet<u32> = roots.iter().copied().collect();
    let removed = withhold_orphaned_shapes(&mut text, 0, &root_set);
    let remaining = text.lines().map(str::to_owned).collect();
    (removed, remaining)
}

#[test]
fn keeps_surviving_member_of_layer_whose_list_has_comments() {
    for (list, kept) in [("/* note */(#52,#101)", "/* note */(#101)"), ("(#52,#101)/* note */", "(#101)/* note */")] {
        let mut lines: Vec<String> = WALL_SHAPE.iter().chain(SLAB_SHAPE.iter()).map(|s| (*s).to_owned()).collect();
        lines.push(slab("#100", "#60="));
        lines.push(layer(list));
        let (removed, remaining) = run(&lines, &[50]);
        assert_eq!(removed, 3, "{list}: {remaining:?}");
        let layer_line = remaining.iter().find(|l| l.starts_with("#95=")).unwrap_or_else(|| panic!("{list}: {remaining:?}"));
        assert_eq!(layer_line, &layer(kept), "{list}: {remaining:?}");
    }
}

#[test]
fn keeps_shape_named_after_comment_with_apostrophe_and_ignores_refs_in_comments() {
    let mut lines: Vec<String> = WALL_SHAPE.iter().map(|s| (*s).to_owned()).collect();
    lines.push(slab("/* ' */#50", "#60="));
    let (removed, remaining) = run(&lines, &[50]);
    assert_eq!(removed, 0, "{remaining:?}");
    assert_eq!(remaining.len(), 4);

    let mut lines2: Vec<String> = WALL_SHAPE.iter().chain(SLAB_SHAPE.iter()).map(|s| (*s).to_owned()).collect();
    lines2.push(slab("/* was #52 */#100", "#60="));
    let (removed2, remaining2) = run(&lines2, &[50]);
    assert_eq!(removed2, 3, "{remaining2:?}");
    assert!(!remaining2.iter().any(|l| l.starts_with("#52=")), "{remaining2:?}");
}

#[test]
fn indexes_records_with_comments_or_leading_whitespace_in_head() {
    for head in ["#60=/* c */", "#60/* c */=", "/* c */#60=", " #60="] {
        let mut lines: Vec<String> = WALL_SHAPE.iter().map(|s| (*s).to_owned()).collect();
        lines.push(slab("#50", head));
        let (removed, remaining) = run(&lines, &[50]);
        assert_eq!(removed, 0, "{head}: {remaining:?}");
        assert_eq!(remaining.len(), 4, "{head}: {remaining:?}");
    }

    let mut indented: Vec<String> = WALL_SHAPE.iter().chain(SLAB_SHAPE.iter()).map(|s| (*s).to_owned()).collect();
    indented.push(slab("#100", "#60="));
    indented.push(format!(" {}", layer("(#52,#101)")));
    let (removed, remaining) = run(&indented, &[50]);
    assert_eq!(removed, 3, "{remaining:?}");
    assert!(remaining.iter().any(|l| l.trim() == layer("(#101)")), "{remaining:?}");
}

#[test]
fn cascades_when_a_pointer_record_is_dropped() {
    let lines = vec![
        WALL_SHAPE[0].to_owned(),
        WALL_SHAPE[1].to_owned(),
        WALL_SHAPE[2].to_owned(),
        "#90=IFCSTYLEDITEM(#52,$,$);".to_owned(),
        "#91=IFCSTYLEDREPRESENTATION($,$,$,(#90));".to_owned(),
    ];
    let (removed, remaining) = run(&lines, &[50]);
    assert_eq!(removed, 5, "{remaining:?}");
    assert!(remaining.is_empty(), "{remaining:?}");
}

#[test]
fn points_into_handles_multibyte_keyword_crossing_byte_six() {
    // 'é' occupies bytes 5..7, so byte 6 is not a char boundary.
    assert!(!points_into("ABCDEé"));
    assert!(!points_into("IFCREé"));
    assert!(points_into("IFCRELé"));
    assert!(points_into("IfcRelAggregates"));
    assert!(!points_into("IFCRE"));
    let mut lines: Vec<String> = WALL_SHAPE.iter().map(|s| (*s).to_owned()).collect();
    lines.push("#80=ABCDEé();".to_owned());
    let (removed, remaining) = run(&lines, &[50]);
    assert_eq!(removed, 3, "{remaining:?}");
    assert_eq!(remaining, ["#80=ABCDEé();"]);
}
