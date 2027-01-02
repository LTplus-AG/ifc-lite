// SPDX-License-Identifier: MPL-2.0
//! #14634: exports that used one unit for the whole file. Each test puts the
//! same metres into a metre project and a millimetre project of one file, in
//! both orders, and expects the same metres back from both.

#[path = "../../processing/tests/support/mixed_unit_projects.rs"]
mod mixed;

use ifc_lite_export::rhino::{build_rhino_scene, RhinoCoordinates, RhinoSceneOptions};
use ifc_lite_export::{
    analyze_authored_quantities, build_rebar_schedule, export_hbjson, plan_section_export, AuthoredRebarValue, HbjsonOptions,
    SectionExportPlane,
};
use ifc_lite_processing::SweptDiskCheckOptions;
use mixed::{close, project_id, two_projects, NEAR, ORDERS};
use serde_json::Value;

/// The plane cuts both 2 x 1 x 3 m walls in half; the kept half is written in
/// the file units and the placement of its own project.
#[test]
fn section_export_writes_each_part_in_the_units_of_its_own_project() {
    for units in ORDERS {
        let ifc = two_projects(units, |_, _, _| String::new());
        let planes = [SectionExportPlane { normal: [1.0, 0.0, 0.0], offset: NEAR.0 }];
        let plan = plan_section_export(ifc.as_bytes(), &planes, true).unwrap();
        for (project, unit) in units.iter().enumerate() {
            let id = project_id(project) + 100;
            let part = &plan.replacements.iter().find(|r| r.express_id == id).expect("a cut wall").parts[0];
            let range = |axis: usize| {
                let metres = || part.positions.iter().skip(axis).step_by(3).map(|v| v / unit.per_metre);
                (metres().fold(f64::MAX, f64::min), metres().fold(f64::MIN, f64::max))
            };
            for (axis, (low, high)) in [(-1.0, 0.0), (-0.5, 0.5), (0.0, 3.0)].into_iter().enumerate() {
                let (min, max) = range(axis);
                assert!(close(min, low) && close(max, high), "{units:?} project {project} axis {axis}: {min}..{max}");
            }
        }
    }
}

/// Only the project under test has a room and a layered wall.
#[test]
fn energy_model_reads_rooms_and_layers_in_the_units_of_their_own_project() {
    for units in ORDERS {
        for tested in 0..2 {
            let ifc = two_projects(units, |index, p, n| {
                if index != tested {
                    return String::new();
                }
                let id = |k: u32| p + 60 + k;
                format!(
                    "#{0}=IFCMATERIAL('Concrete',$,$);\n#{1}=IFCMATERIALLAYER(#{0},{thick},$,$,$,$,$);\n\
                     #{6}=IFCMATERIAL('Wood',$,$);\n#{7}=IFCMATERIALLAYER(#{6},{thick},$,$,$,$,$);\n\
                     #{2}=IFCMATERIALLAYERSET((#{1},#{7}),'Set',$);\n\
                     #{8}=IFCMATERIALLAYERSETUSAGE(#{2},.AXIS2.,.POSITIVE.,0.,$);\n\
                     #{3}=IFCRELASSOCIATESMATERIAL('{3:022}',$,$,$,(#{wall}),#{8});\n\
                     #{4}=IFCSPACE('{4:022}',$,'Room',$,$,#{place},#{shape},$,.ELEMENT.,.INTERNAL.,$);\n\
                     #{5}=IFCRELAGGREGATES('{5:022}',$,$,$,#{storey},(#{4}));\n",
                    id(0), id(1), id(2), id(3), id(4), id(5), id(6), id(7), id(8),
                    thick = n(0.25), wall = p + 100, place = p + 103, shape = p + 104, storey = p + 5,
                )
            });
            let json: Value = serde_json::from_str(&export_hbjson(ifc.as_bytes(), &HbjsonOptions::default())).unwrap();
            let layers = json["properties"]["energy"]["materials"].as_array().expect("the layers");
            let thickness: Vec<f64> = layers.iter().map(|layer| layer["thickness"].as_f64().unwrap()).collect();
            assert!(thickness.len() == 2 && thickness.iter().all(|t| close(*t, 0.25)), "{units:?} project {tested}: {thickness:?}");
            let faces = json["rooms"][0]["faces"].as_array().expect("a room");
            let heights = faces.iter().flat_map(|f| f["geometry"]["boundary"].as_array().unwrap()).map(|p| p[2].as_f64().unwrap());
            let (low, high) = heights.fold((f64::MAX, f64::MIN), |(l, h), z| (l.min(z), h.max(z)));
            assert!(close(high - low, 3.0), "{units:?} project {tested}: room height {}", high - low);
        }
    }
}

#[test]
fn rebar_schedule_reads_each_bar_in_the_units_of_its_own_project() {
    for units in ORDERS {
        let ifc = two_projects(units, |index, p, n| {
            let id = |k: u32| p + 60 + k;
            let area = format!("{:?}", 2e-4 * units[index].per_metre.powi(2));
            format!(
                "#{0}=IFCCARTESIANPOINT((0.,0.,0.));\n#{1}=IFCCARTESIANPOINT(({length},0.,0.));\n\
                 #{2}=IFCPOLYLINE((#{0},#{1}));\n#{3}=IFCSWEPTDISKSOLID(#{2},{radius},$,$,$);\n\
                 #{4}=IFCSHAPEREPRESENTATION(#{context},'Body','AdvancedSweptSolid',(#{3}));\n\
                 #{5}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{4}));\n\
                 #{6}=IFCREINFORCINGBAR('{6:022}',$,'Bar',$,$,#{place},#{5},$,$,{diameter},{area},{length},$,$);\n\
                 #{7}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{7:022}',$,$,$,(#{6}),#{storey});\n",
                id(0), id(1), id(2), id(3), id(4), id(5), id(6), id(7),
                length = n(5.0), radius = n(0.008), diameter = n(0.016),
                context = p + 3, place = p + 103, storey = p + 5,
            )
        });
        let schedule = build_rebar_schedule(ifc.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
        assert!(schedule.diagnostics.is_empty(), "{:?}", schedule.diagnostics);
        for project in 0..2 {
            let row = &schedule.rows[&(project_id(project) + 66)];
            let si = |name: &str| match row.authored[name].value {
                AuthoredRebarValue::Measure { value_si, .. } => value_si,
                ref other => panic!("{name}: {other:?}"),
            };
            let sweep = &row.sweeps[0];
            let found = [si("NominalDiameter"), si("BarLength"), si("CrossSectionArea") * 1e4, sweep.radius_m];
            for (value, expected) in found.into_iter().zip([0.016, 5.0, 2.0, 0.008]) {
                assert!((value - expected).abs() < 1e-9, "{units:?} project {project}: {found:?}");
            }
        }
    }
}

/// The file's first site has no location, so the anchor is the site of the
/// last project: its elevation and its place are in that project's units.
#[test]
fn rhino_earth_anchor_is_in_the_units_of_the_sites_own_project() {
    for units in ORDERS {
        let ifc = two_projects(units, |index, p, n| {
            let id = |k: u32| p + 60 + k;
            let located = if index == 1 { format!("(47,0,0),(8,0,0),{}", n(400.0)) } else { "$,$,$".to_string() };
            format!(
                "#{0}=IFCCARTESIANPOINT(({east},{north},0.));\n#{1}=IFCAXIS2PLACEMENT3D(#{0},$,$);\n\
                 #{2}=IFCLOCALPLACEMENT($,#{1});\n\
                 #{3}=IFCSITE('{3:022}',$,'Site',$,$,#{2},$,$,.ELEMENT.,{located},$,$);\n\
                 #{4}=IFCRELAGGREGATES('{4:022}',$,$,$,#{p},(#{3}));\n",
                id(0), id(1), id(2), id(3), id(4), east = n(7.0), north = n(9.0),
            )
        });
        let options = RhinoSceneOptions { coordinates: RhinoCoordinates::World, ..Default::default() };
        let scene = build_rhino_scene(ifc.as_bytes(), &options).unwrap_or_else(|e| panic!("{units:?}: {e}"));
        let anchor = scene.settings.earth_anchor.as_ref().expect("a located site");
        let metres = scene.settings.meters_per_unit;
        let [x, y, _] = anchor.model_base_point.map(|v| v * metres);
        assert!(
            close(anchor.elevation, 400.0) && close(x, 7.0) && close(y, 9.0),
            "{units:?}: elevation {} at {x}, {y}", anchor.elevation
        );
    }
}

/// A wall quantity without a unit of its own is in its project's unit, and in
/// the first project's where its project states none.
#[test]
fn authored_quantities_are_in_the_units_of_their_own_project() {
    let quantity = |p: u32| {
        let id = |k: u32| p + 60 + k;
        format!(
            "#{0}=IFCQUANTITYLENGTH('Length',$,$,2.,$);\n#{1}=IFCELEMENTQUANTITY('{1:022}',$,'Q',$,$,(#{0}));\n\
             #{2}=IFCRELDEFINESBYPROPERTIES('{2:022}',$,$,$,(#{wall}),#{1});\n",
            id(0), id(1), id(2), wall = p + 100,
        )
    };
    let scales = |ifc: &str| {
        let result = analyze_authored_quantities(ifc.as_bytes(), None);
        [0, 1].map(|project| {
            let row = &result.products[&(project_id(project) + 100)].authored[0];
            row.unit.as_ref().map(|unit| unit.si_scale)
        })
    };
    for units in ORDERS {
        let ifc = two_projects(units, |_, p, _| quantity(p));
        assert_eq!(scales(&ifc), units.map(|unit| Some(1.0 / unit.per_metre)), "{units:?}");
    }
    let ifc = two_projects(ORDERS[1], |_, p, _| quantity(p));
    let own = format!("#{}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);", project_id(1) + 1);
    assert!(ifc.contains(&own));
    let ifc = ifc.replace(&own, &format!("#{}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);", project_id(1) + 1));
    assert_eq!(scales(&ifc), [Some(0.001); 2], "a project without a length unit");
}
