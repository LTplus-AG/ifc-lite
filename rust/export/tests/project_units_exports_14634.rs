// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the exports that turn a number of the file into metres use the units
//! of the project the element belongs to. Before, all used the first project's.

#[path = "../../processing/tests/common/mixed_unit_drawings_14634.rs"]
mod mixed_unit_drawings;
#[path = "../../processing/tests/common/mixed_units_14634.rs"]
mod mixed_units;

use ifc_lite_export::rhino::{build_rhino_scene, RhinoSceneOptions};
use ifc_lite_export::{
    analyze_authored_quantities, build_rebar_schedule, export_hbjson, plan_section_export, AuthoredRebarValue, HbjsonOptions,
    SectionExportPart, SectionExportPlane,
};
use ifc_lite_processing::SweptDiskCheckOptions;
use mixed_unit_drawings::{drawn, BAR, LAYER_SET, QUANTITIES};
use mixed_units::{id, model, Units, METRE, METRE_DEGREE, MILLIMETRE_DEGREE, WALL};
use std::f64::consts::FRAC_PI_2;

const PAIRS: [[Units; 2]; 4] = [
    [METRE, MILLIMETRE_DEGREE],
    [MILLIMETRE_DEGREE, METRE],
    [METRE, METRE_DEGREE],
    [METRE_DEGREE, METRE],
];

fn near(got: f64, want: f64) -> bool {
    (got - want).abs() <= 1e-3 * want.abs()
}

/// `file` with `from` written as `to`, which it has once.
fn changed(file: &str, from: &str, to: &str) -> String {
    assert_eq!(file.matches(from).count(), 1, "premise: {from} is there once");
    file.replacen(from, to, 1)
}

/// `file` with one more record.
fn with_record(file: &str, record: &str) -> String {
    let changed = file.replacen("ENDSEC;\nEND-ISO", &format!("{record}\nENDSEC;\nEND-ISO"), 1);
    assert_ne!(file, changed, "premise: the record is added");
    changed
}

#[test]
fn quantities_carry_the_unit_of_their_project() {
    for units in PAIRS {
        let result = analyze_authored_quantities(drawn(units).as_bytes(), None);
        assert!(result.diagnostics.is_empty(), "{units:?}: {:?}", result.diagnostics);
        for project in [0, 1] {
            let [length] = &result.products[&id(project, WALL)].authored[..] else { panic!("{units:?}: one quantity") };
            let unit = length.unit.as_ref().expect("a unit");
            let metres = length.value * unit.si_scale;
            assert!(near(metres, 4.0), "{units:?}: the wall of project {project} is {metres} m long ({})", unit.symbol);
        }
    }
}

/// One number cannot be right in millimetres and in metres.
#[test]
fn a_quantity_set_that_two_projects_share_is_reported() {
    let shared = |units: [Units; 2]| {
        let relation = format!(
            "#5000=IFCRELDEFINESBYPROPERTIES('0sharedquantities____',$,$,$,(#{}),#{});",
            id(1, WALL),
            id(0, QUANTITIES)
        );
        let result = analyze_authored_quantities(with_record(&drawn(units), &relation).as_bytes(), None);
        result.diagnostics.iter().filter(|line| line.contains("projects in different units")).count()
    };
    assert_eq!(shared([METRE, MILLIMETRE_DEGREE]), 1);
    assert_eq!(shared([MILLIMETRE_DEGREE, MILLIMETRE_DEGREE]), 0, "in equal units nothing is in doubt");
}

/// A type that objects of both projects use holds one set of numbers, too.
#[test]
fn a_type_that_two_projects_share_is_reported() {
    let relation = |element: u32| {
        format!("#5001=IFCRELDEFINESBYTYPE('0sharedtyperelation___',$,$,$,(#{},#{}),#5000);", id(0, element), id(1, element))
    };
    let about = |line: &&String| line.contains("projects in different units");
    let quantities = |units: [Units; 2]| {
        let records = format!(
            "#5000=IFCWALLTYPE('0sharedwalltype_______',$,'T',$,$,(#5002),$,$,$,.STANDARD.);\n\
             #5002=IFCELEMENTQUANTITY('0sharedtypequantities_',$,'Qto_Type',$,$,(#5003));\n\
             #5003=IFCQUANTITYLENGTH('Width',$,$,1.,$);\n{}",
            relation(WALL)
        );
        let result = analyze_authored_quantities(with_record(&drawn(units), &records).as_bytes(), None);
        assert_eq!(result.products[&id(1, WALL)].authored.len(), 2, "premise: the type's quantity reaches the wall");
        result.diagnostics.iter().filter(about).count()
    };
    let bars = |units: [Units; 2]| {
        let records = format!(
            "#5000=IFCREINFORCINGBARTYPE('0sharedbartype________',$,'T',$,$,$,$,$,$,.MAIN.,1.,$,1.,$,$,$);\n{}",
            relation(BAR)
        );
        let file = with_record(&drawn(units), &records);
        let schedule =
            build_rebar_schedule(file.as_bytes(), None, &SweptDiskCheckOptions::default()).expect("a schedule");
        [0, 1].map(|project| schedule.rows[&id(project, BAR)].diagnostics.iter().filter(about).count())
    };
    let (mixed, equal) = ([METRE, MILLIMETRE_DEGREE], [MILLIMETRE_DEGREE, MILLIMETRE_DEGREE]);
    assert_eq!((quantities(mixed), bars(mixed)), (1, [0, 1]));
    assert_eq!((quantities(equal), bars(equal)), (0, [0, 0]), "in equal units nothing is in doubt");
}

#[test]
fn bars_are_scheduled_in_the_units_of_their_project() {
    for units in PAIRS {
        let schedule =
            build_rebar_schedule(drawn(units).as_bytes(), None, &SweptDiskCheckOptions::default()).expect("a schedule");
        for project in [0, 1] {
            let row = &schedule.rows[&id(project, BAR)];
            let AuthoredRebarValue::Measure { value_si, .. } = row.authored["NominalDiameter"].value else {
                panic!("{units:?}: {:?}", row.authored)
            };
            assert!(near(value_si, 0.02), "{units:?}: the bar of project {project} is {value_si} m thick");
            let sweep = &row.sweeps[0];
            assert!(near(sweep.radius_m, 0.01), "{units:?}: project {project} has a radius of {} m", sweep.radius_m);
            let length = sweep.directrix_metrics.as_ref().expect("metrics").total_length;
            assert!(near(length, FRAC_PI_2), "{units:?}: the bar of project {project} is {length} m long");
        }
    }
}

fn height(parts: &[SectionExportPart]) -> f64 {
    let z = || parts.iter().flat_map(|part| part.positions.iter().skip(2).step_by(3).copied());
    z().fold(f64::NEG_INFINITY, f64::max) - z().fold(f64::INFINITY, f64::min)
}

/// A cut body goes back into the file, so it is written in the units its
/// project declares. The export refuses a type's own shape, so the types have none.
#[test]
fn a_cut_wall_is_written_in_the_units_of_its_project() {
    let plane = SectionExportPlane { normal: [0.0, 0.0, 1.0], offset: 2.5 };
    for units in PAIRS {
        let shape = |project| format!(",(#{}),$,$,.STANDARD.", id(project, 239));
        let file = [0, 1].into_iter().fold(model(units), |file, project| changed(&file, &shape(project), ",$,$,$,.STANDARD."));
        let plan = plan_section_export(file.as_bytes(), std::slice::from_ref(&plane), true).expect("a plan");
        for (project, unit) in units.into_iter().enumerate() {
            let wall = plan.replacements.iter().find(|cut| cut.express_id == id(project, WALL)).expect("a cut wall");
            let metres = height(&wall.parts) * unit.metres;
            assert!(near(metres, 2.5), "{units:?}: the cut wall of project {project} is {metres} m high");
        }
    }
}

/// The representative wall of the energy model. It needs a usage and two layers
/// to count; both projects have two of 0.3 m, which are one material.
#[test]
fn energy_layers_are_in_metres_whatever_their_project_writes() {
    for units in PAIRS {
        let file = [0, 1].into_iter().fold(drawn(units), |file, project| {
            let (layer, set, usage) = (id(project, LAYER_SET - 1), id(project, LAYER_SET), 5000 + project as u32);
            let file = changed(&file, &format!("IFCMATERIALLAYERSET((#{layer}),"), &format!("IFCMATERIALLAYERSET((#{layer},#{layer}),"));
            let file = changed(&file, &format!("(#{}),#{set});", id(project, WALL)), &format!("(#{}),#{usage});", id(project, WALL)));
            with_record(&file, &format!("#{usage}=IFCMATERIALLAYERSETUSAGE(#{set},.AXIS2.,.POSITIVE.,0.,$);"))
        });
        let json: serde_json::Value =
            serde_json::from_str(&export_hbjson(file.as_bytes(), &HbjsonOptions::default())).expect("json");
        let materials = json["properties"]["energy"]["materials"].as_array().expect("materials");
        let thickness: Vec<f64> = materials.iter().filter_map(|material| material["thickness"].as_f64()).collect();
        assert!(matches!(thickness[..], [t] if near(t, 0.3)), "{units:?}: {thickness:?} m");
    }
}

/// The site that says where the model is on Earth can be one of a later project.
#[test]
fn the_anchor_site_is_read_in_the_units_of_its_project() {
    let file = model([METRE, MILLIMETRE_DEGREE]);
    let site = format!("#{}=IFCSITE(", id(1, 110));
    let (before, record) = file.split_once(&site).expect("the second site");
    let located = record.replacen(".ELEMENT.,$,$,$,", ".ELEMENT.,(47,0,0),(8,0,0),408000.,", 1);
    assert_ne!(record, located, "premise: the site gets a location");
    let scene = build_rhino_scene(format!("{before}{site}{located}").as_bytes(), &RhinoSceneOptions::default()).expect("a scene");
    let elevation = scene.settings.earth_anchor.expect("an anchor").elevation;
    assert!(near(elevation, 408.0), "the site is {elevation} m above the sea");
}
