// SPDX-License-Identifier: MPL-2.0
use std::io::Write;

use super::*;

const GRID: &str = "#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCCARTESIANPOINT((12.,0.));
#3=IFCCARTESIANPOINT((0.,8.));
#4=IFCPOLYLINE((#1,#2));
#5=IFCPOLYLINE((#1,#3));
#6=IFCGRIDAXIS('A',#4,.T.);
#7=IFCGRIDAXIS('1',#5,.T.);
#20=IFCGRID('2$abcdefghijklmnopqrst1',$,$,$,$,$,$,(#7),(#6),$);
#30=IFCVIRTUALGRIDINTERSECTION((#7,#6),(4.,5.));
#40=IFCGRIDPLACEMENT(#30,$);
";

#[test]
fn reads_step_reals_as_the_typescript_twin_does() {
    for (token, value) in [("0.", Some(0.0)), ("-1.5E-3", Some(-0.0015)), (" .5 ", Some(0.5)), ("+2", Some(2.0))] {
        assert_eq!(num(token), value, "{token}");
    }
    for token in ["", ".", "-.", "1e", "0x10", "inf", "NaN", "1.0.0", "$"] {
        assert_eq!(num(token), None, "{token}");
    }
}

/// #14048: references, lists and numbers read STEP comments as trivia, as the
/// TypeScript twin (`refId`, `list`, `num` after `withoutComments`) does.
#[test]
fn references_lists_and_numbers_read_comments_as_trivia_14048() {
    assert_eq!(ref_id(Some("/*g*/#50")), Some(50));
    assert_eq!(ref_id(Some(" #50 /* ) */")), Some(50));
    assert_eq!(ref_id(Some("/*g*/$")), None);
    assert_eq!(num("/*e*/500000."), Some(500000.0));
    assert_eq!(num("1.5/* , */"), Some(1.5));
    assert_eq!(num("5/* split */0"), None, "a comment parts two tokens");
    assert_eq!(list(Some("/* ( */(#1,/*x*/#2) /* ) */")), Some(vec!["#1", "/*x*/#2"]));
    assert_eq!(list(Some("('a)',#3)")), Some(vec!["'a)'", "#3"]));
    assert_eq!(list(Some("(#1)(#2)")), None);
    assert_eq!(list(Some("(#1 /* unclosed")), None);
    // As the TypeScript twin: a comment parts `#` from its digits (core's
    // `parse_ref`), and a list holding only trivia is an empty list.
    assert_eq!(ref_id(Some("#/*x*/50")), None);
    assert_eq!(ref_id(Some("/*a*/ # 50 /*b*/")), Some(50));
    assert_eq!(list(Some("(/*a*/)")), Some(vec![]));
    assert_eq!(list(Some("( )")), Some(vec![]));
    assert_eq!(crate::schema_ifc2x3_records::numbers(Some("/*p*/(1.,/*y*/2.)"), 2, 3), Some(vec![1.0, 2.0]));
}

#[test]
fn a_file_with_no_placement_is_not_rebuilt() {
    assert!(place_each_object_once("#1=IFCCARTESIANPOINT((0.,0.));\n").is_none());
}

#[test]
fn a_dropped_record_takes_its_separator_and_keeps_what_surrounds_it() {
    let body = format!("\n{GRID}#99=IFCPROPERTYSINGLEVALUE('p',$,IFCLABEL('#40'),$);\n");
    let placed = place_each_object_once(&body).expect("a placement nothing places is not written");
    assert!(!placed.body.contains("#40=") && !placed.body.contains("#30="), "{}", placed.body);
    assert!(placed.body.starts_with("\n#1=") && placed.body.ends_with("$);\n"), "{:?}", placed.body);
    assert_eq!((placed.added, placed.removed), (0, 2));
}

#[test]
fn a_placement_named_where_no_product_or_placement_names_it_is_left_alone() {
    let body = format!("{GRID}#99=IFCRELCONNECTSELEMENTS('g',$,$,$,#40,#40,#40);\n");
    assert!(place_each_object_once(&body).is_none());
}

#[test]
fn the_held_body_passes_other_schemas_straight_through() {
    let mut out = Vec::new();
    let mut body = Body::new(&mut out, false);
    body.write_all(GRID.as_bytes()).unwrap();
    assert_eq!(body.finish().unwrap(), 0);
    assert_eq!(out, GRID.as_bytes());

    let mut out = Vec::new();
    let mut body = Body::new(&mut out, true);
    body.write_all(GRID.as_bytes()).unwrap();
    assert_eq!(body.finish().unwrap(), -2);
    assert!(!String::from_utf8(out).unwrap().contains("IFCGRIDPLACEMENT"));
}

#[test]
fn ids_with_no_room_for_new_records_leave_the_file_as_it_was() {
    let body = "#4294967290=IFCLOCALPLACEMENT($,$);\n\
                #4294967291=IFCWALL('a',$,$,$,$,#4294967290,$,$);\n\
                #4294967292=IFCWALL('b',$,$,$,$,#4294967290,$,$);\n";
    assert!(place_each_object_once(body).is_none());
    let room = body.replace("42949672", "1");
    assert_eq!(place_each_object_once(&room).expect("the second wall gets a copy").added, 1);
}

#[test]
fn a_section_that_is_not_utf8_is_adapted_byte_for_byte() {
    let mut data = b"#1=IFCLOCALPLACEMENT($,$);\n#2=IFCSITE('a',$,'Caf".to_vec();
    data.push(0xE9);
    data.extend_from_slice(b"',$,$,#1,$,$,.ELEMENT.,$,$,$,$,$);\n#3=IFCBUILDING('b',$,$,$,$,#1,$,$,.ELEMENT.,$,$,$);\n");
    let mut out = Vec::new();
    let mut body = Body::new(&mut out, true);
    body.write_all(&data).unwrap();
    assert_eq!(body.finish().unwrap(), 1);
    assert!(out.windows(5).any(|w| w == b"Caf\xE9'"), "{:?}", String::from_utf8_lossy(&out));
    assert!(out.ends_with(b"#3=IFCBUILDING('b',$,$,$,$,#4,$,$,.ELEMENT.,$,$,$);\n#4=IFCLOCALPLACEMENT($,$);\n"), "{:?}", String::from_utf8_lossy(&out));
}

#[test]
fn typed_property_finish_runs_on_a_raw_latin1_held_body_10797() {
    let mut checks = crate::schema_enum::ConversionChecks::new(Default::default());
    checks.typed_properties.enabled = true;
    let converted = crate::schema_convert::convert_step_line(
        "#2=IFCGENERALMATERIALPROPERTIES(#1,$,$,42.);", "IFC2X3", "IFC4", 2,
        &mut crate::schema_ifc2x3_slots::Ifc2x3SlotFill::new(None), Some(&mut checks),
    ).unwrap();
    let mut output = Vec::new();
    let mut body = Body::for_conversion(&mut output, false, true, None);
    body.write_all(b"#1=IFCMATERIAL('B\xe9ton',$,$);\n").unwrap();
    writeln!(body, "{converted}").unwrap();
    let added = checks.finish(body, None, crate::step_ids::IdAllocator::after(2)).unwrap();
    assert_eq!(added, 1);
    let original = b"#1=IFCMATERIAL('B\xe9ton',$,$);\n";
    assert!(output.starts_with(original), "{output:?}");
    let text = std::str::from_utf8(&output[original.len()..]).unwrap();
    assert!(text.contains("#2=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#3),#1);"), "{text}");
    assert!(text.contains("#3=IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCMASSDENSITYMEASURE(42.),$);"), "{text}");
}

#[test]
fn wraps_direct_styles_for_the_ifc2x3_target_10879() {
    let input = include_bytes!("../tests/fixtures/schema_styled_item_downgrade.ifc");
    let options = crate::StepOptions { schema: Some("IFC2X3".to_owned()), ..Default::default() };
    let step = crate::export_step(input, &options).unwrap();
    let (log, _) = crate::export_step_with_log(input, &options, &crate::MutationLog::default()).unwrap();
    let (merged, stats) = crate::export_merged_models(&[crate::MergedModel::new(input)], &crate::MergedOptions { schema: options.schema.clone(), ..Default::default() });
    assert_eq!(stats.written, merged.lines().filter(|line| line.starts_with('#')).count());
    for output in [&step, &log, &merged] {
        assert!(output.contains("#2=IFCSTYLEDITEM(#1,(#6),'Styled point');"), "{output}");
        assert!(output.contains("#6=IFCPRESENTATIONSTYLEASSIGNMENT((/* style */ #3 /* member */));"), "{output}");
        let second = crate::export_step(output.as_bytes(), &options).unwrap();
        assert_eq!(second.matches("=IFCPRESENTATIONSTYLEASSIGNMENT(").count(), 1);
    }
}

/// With no work found, the pass run regardless changes nothing: the check
/// the #9209 pass's memory fix added never skips a section it would adapt.
#[test]
fn a_section_found_to_need_no_work_is_one_the_pass_leaves_alone() {
    let shared = "#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('a',$,$,$,$,#1,$,$);\n#3=IFCSLAB('b',$,$,$,$,#1,$,$);\n";
    let gridded = format!("{GRID}#50=IFCLOCALPLACEMENT(#40,$);\n#51=IFCCOLUMN('c',$,$,$,$,#50,$,$);\n");
    let placed_grid = format!("{GRID}#51=IFCCOLUMN('c',$,$,$,$,#40,$,$);\n");
    let named_grid = format!("{GRID}#99=IFCRELCONNECTSELEMENTS('g',$,$,$,#40,#40,#40);\n");
    let style = "#3=IFCSURFACESTYLE('s',.BOTH.,());\n";
    let direct = format!("{style}#4=IFCPRESENTATIONSTYLEASSIGNMENT((#3));\n#2=IFCSTYLEDITEM($,(#3),'d');\n");
    let assigned = format!("{style}#4=IFCPRESENTATIONSTYLEASSIGNMENT((#3));\n#2=IFCSTYLEDITEM($,(#4),'a');\n");
    let unwritten = format!("{style}#2=IFCSTYLEDITEM($,(#3,#8),'u');\n");
    let foreign = format!("{style}#5=IFCWALL('w',$,$,$,$,$,$,$);\n#2=IFCSTYLEDITEM($,(#3,#5),'f');\n");
    let unread = format!("{style}#2=IFCSTYLEDITEM($,(#3,$),'n');\n");
    // The member is read as its last record, as the record table reads it.
    let later = format!("#3=IFCWALL('w',$,$,$,$,$,$,$);\n#2=IFCSTYLEDITEM($,(#3),'l');\n{style}");
    let bodies = [shared, GRID, &gridded, &placed_grid, &named_grid, &direct, &assigned, &unwritten, &foreign, &unread, &later, ""];
    for body in bodies {
        let found = users(&[body]);
        if !found.has_work() {
            assert!(adapt(body, found).is_none(), "{body}");
        }
    }
    let work: Vec<bool> = bodies.iter().map(|b| users(&[*b]).has_work()).collect();
    assert_eq!(work, [true, true, true, false, false, true, false, false, false, false, true, false]);
}

/// Where `finish_output` says a merged file's records start.
fn past_header(text: &str) -> usize {
    ifc_lite_core::EntityScanner::new(text).position()
}

/// A whole file is placed from past its `DATA` marker: a record named in a
/// header string is not read as one, and a `DATA` keyword in a record hides
/// nothing before it.
#[test]
fn a_whole_file_is_placed_past_its_header() {
    let header = "ISO-10303-21;\nHEADER;\nFILE_NAME('a #9=IFCSLAB($,$,$,$,$,#1,$,$); b','',(''),(''),'','','');\nENDSEC;\nDATA;\n";
    let data = "#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('a',$,$,$,$,#1,$,$);\n#7=DATA('x');\n";
    let mut alone = format!("{header}{data}");
    let at = past_header(&alone);
    assert_eq!(place_text_for_schema("IFC2X3", &mut alone, at), 0, "the header's slab is not a record");
    let mut shared = format!("{header}{data}#9=IFCSLAB('s',$,$,$,$,#1,$,$);\n");
    let at = past_header(&shared);
    assert_eq!(place_text_for_schema("IFC2X3", &mut shared, at), 1, "the slab gets its own placement");
    assert!(shared.starts_with(header));
}
