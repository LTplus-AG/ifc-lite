// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: the readers beside the mesh pass that used one unit for the whole
//! file. Each test reads the same building twice, once from a metre project
//! and once from a millimetre project of one file, in both orders, and expects
//! the same metres.

#[path = "support/mixed_unit_projects.rs"]
mod mixed;

use std::collections::HashMap;
use std::sync::Arc;

use ifc_lite_core::build_entity_index;
use ifc_lite_geometry::AlignmentSamplingOptions;
use ifc_lite_processing::data_model::rows::{stream_export_model_with_options, ModelOptions};
use ifc_lite_processing::{
    extract_symbolic_data, process, Features,
    ModelStructure, ProcessingRequest, ProcessingSink, QuickMetadataBootstrap,
};
use mixed::{close, conversion, degrees, plain, project_id, two_projects, wall, wall_place, with_unit, Unit, MILLI, NEAR, ORDERS};

/// The readers of a whole file. `ifc-lite-processing` has them since #14634 and
/// its glob wins over the older ones around it, which know one project only.
/// So these tests also compile, and fail, without the change.
mod readers {
    #[allow(unused_imports)]
    use ifc_lite_geometry::{extract_profiles_with_diagnostics, sample_alignment_axes};
    use ifc_lite_geometry::{AlignmentAxis, AlignmentSamplingOptions, AlignmentSamplingReport, ExtractedProfile};

    #[allow(dead_code)]
    fn alignment_axis(content: &[u8], id: u32) -> ifc_lite_geometry::Result<AlignmentAxis> {
        AlignmentAxis::from_content(content, id)
    }

    /// The profiles and how many elements were skipped.
    pub fn profiles(content: &[u8]) -> (Vec<ExtractedProfile>, usize) {
        #[allow(unused_imports)]
        use ifc_lite_processing::*;
        let (profiles, skipped) = extract_profiles_with_diagnostics(content, 0);
        (profiles, skipped.len())
    }

    pub fn axes(content: &[u8], options: AlignmentSamplingOptions) -> AlignmentSamplingReport {
        #[allow(unused_imports)]
        use ifc_lite_processing::*;
        sample_alignment_axes(content, options).unwrap()
    }

    pub fn axis(content: &[u8], id: u32) -> ifc_lite_geometry::Result<AlignmentAxis> {
        #[allow(unused_imports)]
        use ifc_lite_processing::*;
        alignment_axis(content, id)
    }
}

#[test]
fn section_profiles_have_the_size_and_place_of_their_own_project() {
    for units in ORDERS {
        let (profiles, skipped) = readers::profiles(plain(units).as_bytes());
        assert_eq!(skipped, 0, "{units:?}");
        for project in 0..2 {
            let profile = profiles.iter().find(|p| p.express_id == wall(project)).expect("a wall profile");
            let span = |axis: usize| {
                let values = || profile.outer_points.iter().skip(axis).step_by(2).copied();
                f64::from(values().fold(f32::MIN, f32::max) - values().fold(f32::MAX, f32::min))
            };
            let size = [span(0), span(1), f64::from(profile.extrusion_depth)];
            let (east, north) = wall_place(NEAR, project, 0);
            // WebGL Y-up: north is -Z.
            let place = [profile.transform[12], -profile.transform[14]];
            assert!(
                close(size[0], 2.0) && close(size[1], 1.0) && close(size[2], 3.0)
                    && close(place[0], east) && close(place[1], north),
                "{units:?} project {project}: size {size:?} place {place:?}"
            );
        }
    }
}

#[test]
fn data_rows_place_products_in_the_units_of_their_own_project() {
    for units in ORDERS {
        let ifc = plain(units);
        let index = Arc::new(build_entity_index(ifc.as_bytes()));
        let mut places = HashMap::new();
        let options = ModelOptions::default().with_placements(true);
        stream_export_model_with_options(ifc.as_bytes(), &index, &options, |row, _| {
            places.insert(row.express_id, row.placement.map(|p| p.translation()));
        });
        for project in 0..2 {
            let (east, north) = wall_place(NEAR, project, 0);
            let [x, y, _] = places[&wall(project)].expect("a placement");
            assert!(close(x, east) && close(y, north), "{units:?} project {project}: {x}, {y}");
        }
    }
}

/// `two_projects` with a 10 m road, rising 1 m, on the placement of each wall.
fn roads(units: [Unit; 2]) -> String {
    two_projects(units, |_, p, n| {
        let id = |k: u32| p + 60 + k;
        format!(
            "#{0}=IFCCARTESIANPOINT((0.,0.,0.));\n#{1}=IFCCARTESIANPOINT(({4},0.,{5}));\n\
             #{2}=IFCPOLYLINE((#{0},#{1}));\n#{3}=IFCALIGNMENT('{3:022}',$,'Road',$,$,#{6},$,#{2});\n\
             #{7}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{7:022}',$,$,$,(#{3}),#{8});\n",
            id(0), id(1), id(2), id(3), n(10.0), n(1.0), p + 103, id(4), p + 5,
        )
    })
}

fn assert_roads_in_metres(ifc: &str, name: &str) {
    let options = AlignmentSamplingOptions { spacing_m: 5.0, ..Default::default() };
    let report = readers::axes(ifc.as_bytes(), options);
    assert!(report.diagnostics.is_empty(), "{name}: {:?}", report.diagnostics);
    assert_eq!(report.axes.len(), 2);
    // The section along one axis reads that axis alone.
    let last = |project: usize| readers::axis(ifc.as_bytes(), project_id(project) + 63).and_then(|axis| axis.evaluate(10.0));
    for (project, axis) in report.axes.iter().enumerate() {
        assert_eq!(last(project).unwrap().point, axis.samples.last().unwrap().point, "{name} project {project}");
        let (east, north) = wall_place(NEAR, project, 0);
        let [x, y, z] = axis.samples.last().unwrap().point;
        assert!(close(axis.geometric_horizontal_length_m, 10.0), "{name} project {project}");
        assert!(close(x, east + 10.0) && close(y, north) && close(z, 1.0), "{name} project {project}: {x} {y} {z}");
    }
}

#[test]
fn alignment_samples_are_in_the_units_of_their_own_project() {
    for units in ORDERS {
        assert_roads_in_metres(&roads(units), &format!("{units:?}"));
    }
}

/// The second project states degrees and no length unit: it takes the first one's, as its walls do.
#[test]
fn an_alignment_takes_the_length_unit_its_project_leaves_out() {
    let ifc = with_unit(&roads([MILLI, MILLI]), 1, &degrees(project_id(1) + 1));
    assert_roads_in_metres(&ifc, "no length unit");
}

/// The second project's FOOT has a factor of its own, so its name says 0.3048 m
/// and its record 1 mm. That is refused (#7678), and stays so where the name
/// happens to give the first project's unit.
#[test]
fn an_alignment_whose_own_length_unit_contradicts_itself_is_refused() {
    let foot = |p: u32, factor: &str| conversion(p + 1, "LENGTHUNIT", "FOOT", "(1,0,0,0,0,0,0)", factor, ".METRE.");
    let ifc = with_unit(&roads([MILLI, MILLI]), 0, &foot(project_id(0), "IFCLENGTHMEASURE(0.3048)"));
    let ifc = with_unit(&ifc, 1, &foot(project_id(1), "IFCLENGTHMEASURE(0.001)"));
    let report = readers::axes(ifc.as_bytes(), AlignmentSamplingOptions::default());
    let sampled: Vec<u32> = report.axes.iter().map(|axis| axis.express_id).collect();
    assert_eq!(sampled, [project_id(0) + 63]);
    assert!(readers::axis(ifc.as_bytes(), project_id(1) + 63).is_err());
}

#[derive(Default)]
struct Structure {
    pass: ModelStructure,
    quick: Option<QuickMetadataBootstrap>,
}

impl ProcessingSink for Structure {
    fn on_model_structure(&mut self, structure: ModelStructure) {
        self.pass = structure;
    }
    fn on_bootstrap(&mut self, bootstrap: &QuickMetadataBootstrap) {
        self.quick = Some(bootstrap.clone());
    }
}

#[test]
fn storeys_and_material_layers_are_in_the_units_of_their_own_project() {
    for units in ORDERS {
        let ifc = two_projects(units, |_, p, n| {
            let id = |k: u32| p + 60 + k;
            format!(
                "#{0}=IFCMATERIAL('Concrete',$,$);\n#{1}=IFCMATERIALLAYER(#{0},{height},$,$,$,$,$);\n\
                 #{2}=IFCMATERIALLAYERSET((#{1}),'Set',$);\n\
                 #{3}=IFCRELASSOCIATESMATERIAL('{3:022}',$,$,$,(#{wall}),#{2});\n\
                 #{4}=IFCCARTESIANPOINT((0.,0.,{height}));\n#{5}=IFCAXIS2PLACEMENT3D(#{4},$,$);\n\
                 #{6}=IFCLOCALPLACEMENT($,#{5});\n\
                 #{7}=IFCBUILDINGSTOREY('{7:022}',$,'Up',$,$,#{6},$,$,.ELEMENT.,{height});\n\
                 #{8}=IFCRELAGGREGATES('{8:022}',$,$,$,#{p},(#{7}));\n",
                id(0), id(1), id(2), id(3), id(4), id(5), id(6), id(7), id(8),
                height = n(0.25), wall = p + 100,
            )
        });
        let mut seen = Structure::default();
        let request = ProcessingRequest::full_pass().features(Features::default().model_structure(true));
        process(ifc.as_bytes(), &request, &mut seen);
        for project in 0..2 {
            let id = project_id(project) + 67;
            let storey = seen.pass.storeys.iter().find(|s| s.express_id == id).expect("the storey");
            assert!(
                close(storey.elevation.unwrap(), 0.25) && close(storey.placement_z.unwrap(), 0.25),
                "{units:?} project {project}: {storey:?}"
            );
            let row = seen.pass.materials.iter().find(|m| m.element_id == wall(project)).expect("the layer");
            assert!(close(row.thickness.unwrap(), 0.25), "{units:?} project {project}: {:?}", row.thickness);
        }
    }
}

/// The quick tree starts at the project with the lowest id. Here that is the
/// second project in the file, so its storey is not in the file's first unit.
#[test]
fn the_quick_tree_reads_storeys_in_the_units_of_their_own_project() {
    for units in ORDERS {
        let ifc = plain(units).replace(".ELEMENT.,0.);", &format!(".ELEMENT.,{:?});", 0.25 * units[0].per_metre));
        let (head, data) = ifc.split_once("DATA;\n").unwrap();
        let (records, tail) = data.split_once("ENDSEC;").unwrap();
        let mut lines: Vec<&str> = records.lines().collect();
        lines.sort_by_key(|line| line.starts_with("#1") && line.find('=').is_some_and(|at| at == 5));
        let ifc = format!("{head}DATA;\n{}\nENDSEC;{tail}", lines.join("\n"));
        let mut seen = Structure::default();
        let request = ProcessingRequest::full_pass().features(Features::default().quick_metadata_bootstrap(true));
        process(ifc.as_bytes(), &request, &mut seen);
        let tree = seen.quick.and_then(|quick| quick.spatial_tree).expect("the tree");
        assert_eq!(tree.summary.express_id, project_id(0));
        let elevation = tree.children[0].summary.elevation.expect("an elevation");
        assert!(close(elevation, 0.25), "{units:?}: {elevation}");
    }
}

/// A plan symbol placed by a mapped item 3 m east of its wall.
#[test]
fn mapped_plan_symbols_are_placed_in_the_units_of_their_own_project() {
    for units in ORDERS {
        let ifc = two_projects(units, |_, p, n| {
            let id = |k: u32| p + 60 + k;
            format!(
                "#{0}=IFCCARTESIANPOINT(({one},0.));\n#{1}=IFCPOLYLINE((#7,#{0}));\n\
                 #{2}=IFCSHAPEREPRESENTATION(#{context},'Plan','Curve2D',(#{1}));\n#{3}=IFCREPRESENTATIONMAP(#8,#{2});\n\
                 #{4}=IFCCARTESIANPOINT(({three},0.,0.));\n\
                 #{5}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#{4},$,$);\n#{6}=IFCMAPPEDITEM(#{3},#{5});\n\
                 #{7}=IFCSHAPEREPRESENTATION(#{context},'Plan','MappedRepresentation',(#{6}));\n\
                 #{8}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{7}));\n\
                 #{9}=IFCFURNITURE('{9:022}',$,'F',$,$,#{place},#{8},$,$);\n\
                 #{10}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{10:022}',$,$,$,(#{9}),#{storey});\n",
                id(0), id(1), id(2), id(3), id(4), id(5), id(6), id(7), id(8), id(9), id(10),
                one = n(1.0), three = n(3.0), context = p + 3, place = p + 103, storey = p + 5,
            )
        });
        let data = extract_symbolic_data(ifc.as_bytes()).expect("extraction completes");
        let starts: Vec<f64> = (0..2)
            .map(|project| {
                let line = data.polylines.iter().find(|l| l.express_id == project_id(project) + 69).expect("the symbol");
                assert!(close(f64::from(line.points[2] - line.points[0]), 1.0), "{units:?} project {project}: {:?}", line.points);
                f64::from(line.points[0])
            })
            .collect();
        assert!(starts.iter().all(|x| close(*x, NEAR.0 + 3.0)), "{units:?}: {starts:?}");
    }
}

/// A structural member has no storey: its analysis model alone leads to the project.
#[test]
fn structural_members_belong_to_the_project_of_their_analysis_model() {
    for units in ORDERS {
        let ifc = two_projects(units, |_, p, _| {
            let id = |k: u32| p + 60 + k;
            format!(
                "#{0}=IFCSTRUCTURALCURVEMEMBER('{0:022}',$,'M',$,$,#{place},$,.RIGID_JOINED_MEMBER.,#6);\n\
                 #{1}=IFCSTRUCTURALANALYSISMODEL('{1:022}',$,'A',$,$,.LOADING_3D.,$,$,$,$);\n\
                 #{2}=IFCRELASSIGNSTOGROUP('{2:022}',$,$,$,(#{0}),$,#{1});\n\
                 #{3}=IFCRELDECLARES('{3:022}',$,$,$,#{p},(#{1}));\n",
                id(0), id(1), id(2), id(3), place = p + 103,
            )
        });
        let index = Arc::new(build_entity_index(ifc.as_bytes()));
        let mut places = HashMap::new();
        let options = ModelOptions::default().with_placements(true);
        stream_export_model_with_options(ifc.as_bytes(), &index, &options, |row, _| {
            places.insert(row.express_id, row.placement.map(|p| p.translation()));
        });
        for project in 0..2 {
            let (east, north) = wall_place(NEAR, project, 0);
            let [x, y, _] = places[&(project_id(project) + 60)].expect("a placement");
            assert!(close(x, east) && close(y, north), "{units:?} project {project}: {x}, {y}");
        }
    }
}
