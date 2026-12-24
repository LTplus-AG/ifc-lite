// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: 2D symbols, grid lines, storeys, layers, placements and analytic
//! solids are read in the units of the project they belong to. Before, all were
//! read in the first project's.

#[path = "common/mixed_unit_drawings_14634.rs"]
mod mixed_unit_drawings;
#[path = "common/mixed_units_14634.rs"]
mod mixed_units;

use ifc_lite_geometry::analytic::AnalyticStatus;
use ifc_lite_geometry::extract_profiles_with_diagnostics;
use ifc_lite_processing::data_model::extract_data_model;
use ifc_lite_processing::data_model::rows::{build_export_model_with_options, ModelOptions};
use ifc_lite_processing::{
    extract_extrusion_definitions, extract_swept_disk_definitions, extract_swept_disk_descriptions, extract_symbolic_data,
    process, Features, ModelStructure, ProcessingRequest, ProcessingSink, SymbolicData,
};
use mixed_unit_drawings::{drawn, with_drawings, ALIGNMENT, BAR, GRID, NOTE, SHARED_BAR, SHARED_NOTE, STOREY};
use mixed_units::{id, with_a_refused_unit, Units, METRE, METRE_DEGREE, MILLIMETRE_DEGREE, WALL};
use std::f64::consts::FRAC_PI_2;

const PAIRS: [[Units; 2]; 4] = [
    [METRE, MILLIMETRE_DEGREE],
    [MILLIMETRE_DEGREE, METRE],
    [METRE, METRE_DEGREE],
    [METRE_DEGREE, METRE],
];

fn near(got: f64, want: f64) -> bool {
    (got - want).abs() <= 1e-3 * want.abs().max(1.0)
}

/// Width and height of every line of `element`, in the order they are drawn.
fn lines(data: &SymbolicData, element: u32) -> Vec<[f64; 2]> {
    let extent = |points: &[f32], axis: usize| {
        let along = points.iter().skip(axis).step_by(2).map(|&value| f64::from(value));
        let (min, max) = along.fold((f64::INFINITY, f64::NEG_INFINITY), |(min, max), v| (min.min(v), max.max(v)));
        max - min
    };
    let own = data.polylines.iter().filter(|line| line.express_id == element);
    own.map(|line| [extent(&line.points, 0), extent(&line.points, 1)]).collect()
}

#[test]
fn symbols_are_drawn_in_the_units_of_their_project() {
    for units in PAIRS {
        let data = extract_symbolic_data(&drawn(units)).expect("symbols");
        for (project, unit) in units.into_iter().enumerate() {
            let note = lines(&data, id(project, NOTE));
            let [line, arc] = note[..] else { panic!("{units:?}: project {project} draws {note:?}") };
            assert!(near(line[0], 2.0) && near(line[1], 0.0), "{units:?}: the line of project {project} is {line:?} m");
            assert!(near(arc[0], 1.0) && near(arc[1], 1.0), "{units:?}: the arc of project {project} is {arc:?} m");
            // One map drawn by both projects, at the size each gives it.
            let shared = lines(&data, id(project, SHARED_NOTE));
            assert_eq!(shared.len(), 1, "{units:?}: {shared:?}");
            assert!((shared[0][0] - 2.0 * unit.metres).abs() <= 1e-6, "{units:?}: project {project} draws {shared:?} m");
        }
    }
}

#[test]
fn grid_axes_of_the_plan_are_drawn_in_the_units_of_their_project() {
    for units in PAIRS {
        let data = extract_symbolic_data(&drawn(units)).expect("symbols");
        for project in [0, 1] {
            let axis = data.grid_axes.iter().find(|axis| axis.grid_express_id == id(project, GRID)).expect("an axis");
            let [x0, y0, x1, y1] = axis.endpoints.map(f64::from);
            assert!(near((x1 - x0).hypot(y1 - y0), 10.0), "{units:?}: project {project} has {:?}", axis.endpoints);
        }
    }
}

#[derive(Default)]
struct Structure(Option<ModelStructure>);

impl ProcessingSink for Structure {
    fn on_model_structure(&mut self, structure: ModelStructure) {
        self.0 = Some(structure);
    }
}

#[test]
fn storeys_and_layers_are_in_metres_whatever_their_project_writes() {
    for units in PAIRS {
        let file = drawn(units);
        let mut sink = Structure::default();
        let request = ProcessingRequest::full_pass().features(Features::default().model_structure(true));
        process(file.as_bytes(), &request, &mut sink);
        let structure = sink.0.expect("a model structure");
        let model = extract_data_model(&file);
        for project in [0, 1] {
            let storey = structure.storeys.iter().find(|storey| storey.express_id == id(project, STOREY)).expect("a storey");
            assert!(storey.elevation.is_some_and(|z| near(z, 3.0)), "{units:?}: {storey:?}");
            assert!(storey.placement_z.is_some_and(|z| near(z, 3.0)), "{units:?}: {storey:?}");
            for (reader, rows) in [("pass", &structure.materials), ("data model", &model.materials)] {
                let thickness: Vec<_> =
                    rows.iter().filter(|row| row.element_id == id(project, WALL)).map(|row| row.thickness).collect();
                assert!(
                    matches!(thickness[..], [Some(t)] if near(t, 0.3)),
                    "{units:?}: the {reader} gives project {project} layers of {thickness:?} m"
                );
            }
        }
    }
}

#[test]
fn exported_placements_are_in_metres_whatever_their_project_writes() {
    for units in PAIRS {
        let options = ModelOptions::default().with_placements(true);
        let model = build_export_model_with_options(drawn(units).as_bytes(), &options);
        for project in [0, 1] {
            let row = model.entities.iter().find(|row| row.express_id == id(project, STOREY)).expect("a storey row");
            let z = row.placement.as_ref().expect("a placement").translation()[2];
            assert!(near(z, 3.0), "{units:?}: the storey of project {project} is at {z} m");
        }
    }
}

#[test]
fn swept_disks_are_described_in_the_units_of_their_project() {
    for units in PAIRS {
        let result = extract_swept_disk_descriptions(drawn(units).as_bytes(), None);
        for (project, unit) in units.into_iter().enumerate() {
            let bar = &result.elements[&id(project, BAR)][0];
            assert_eq!(bar.status, AnalyticStatus::Complete, "{units:?}: {:?}", bar);
            assert!(near(bar.radius, 0.01), "{units:?}: project {project} has a radius of {} m", bar.radius);
            let length = bar.directrix_metrics().expect("metrics").total_length;
            assert!(near(length, FRAC_PI_2), "{units:?}: the bar of project {project} is {length} m long");
            let shared = &result.elements[&id(project, SHARED_BAR)][0];
            let length = shared.directrix_metrics().expect("metrics").total_length;
            let turn = if unit.degrees { 1f64.to_radians() } else { 1.0 };
            assert!(
                (length - turn * unit.metres).abs() <= 1e-9,
                "{units:?}: project {project} draws the shared bar {length} m long"
            );
        }
    }
}

/// A source holds the numbers of the file; its key and its matrix say what
/// they are worth.
#[test]
fn a_source_drawn_in_two_length_units_is_two_sources() {
    let units = [METRE, MILLIMETRE_DEGREE];
    let file = drawn(units);
    let disks = extract_swept_disk_definitions(file.as_bytes(), None);
    let extrusions = extract_extrusion_definitions(file.as_bytes(), None);
    assert_eq!(disks.sources.iter().filter(|source| source.key.solid_id == 72).count(), 2, "{:?}", disks.sources);
    for (project, unit) in units.into_iter().enumerate() {
        for instance in [&disks.instances[&id(project, SHARED_BAR)][0], &extrusions.instances[&id(project, WALL)][0]] {
            assert_eq!(instance.source.length_unit_scale_bits, format!("{:016x}", unit.metres.to_bits()));
            let matrix = instance.world_from_source.expect("a matrix");
            assert!((matrix[0] - unit.metres).abs() <= 1e-12, "project {project}: {matrix:?}");
        }
    }
}

/// Metres twice, so the key of the shared solid is the same, but its arc turns
/// one radian for one project and one degree for the other.
#[test]
fn a_source_that_only_the_angle_unit_tells_apart_is_reported() {
    let result = extract_swept_disk_definitions(drawn([METRE, METRE_DEGREE]).as_bytes(), None);
    assert!(result.instances.contains_key(&id(0, SHARED_BAR)));
    assert!(!result.instances.contains_key(&id(1, SHARED_BAR)), "it would point at the other project's arc");
    assert!(result.instances.contains_key(&id(1, BAR)), "its own source is not in doubt");
    let named = format!("product #{}: solid #72", id(1, SHARED_BAR));
    assert!(result.diagnostics.iter().any(|line| line.contains(&named)), "{:?}", result.diagnostics);
}

#[test]
fn profiles_are_extracted_in_the_units_of_their_project() {
    for units in PAIRS {
        let (profiles, skipped) = extract_profiles_with_diagnostics(&drawn(units), 0);
        assert!(skipped.iter().all(|skip| skip.express_id != id(1, WALL)), "{skipped:?}");
        for project in [0, 1] {
            let wall = profiles.iter().find(|profile| profile.express_id == id(project, WALL)).expect("a wall profile");
            let depth = f64::from(wall.extrusion_depth);
            assert!(near(depth, 3.0), "{units:?}: the wall of project {project} is {depth} m high");
            let width = wall.outer_points.iter().step_by(2).fold(0.0f32, |max, x| max.max(x.abs())) * 2.0;
            assert!(near(f64::from(width), 4.0), "{units:?}: the wall of project {project} is {width} m long");
        }
    }
}

/// #7678: what a refused unit would size wrongly is left out, for that project alone.
#[test]
fn a_refused_unit_leaves_out_the_drawings_of_its_own_project() {
    let file = with_drawings(&with_a_refused_unit(), [METRE, MILLIMETRE_DEGREE]);
    let data = extract_symbolic_data(&file).expect("symbols");
    assert_eq!(lines(&data, id(0, NOTE)).len(), 2);
    assert!(lines(&data, id(1, NOTE)).is_empty());
    let (profiles, skipped) = extract_profiles_with_diagnostics(&file, 0);
    assert!(profiles.iter().any(|profile| profile.express_id == id(0, WALL)));
    assert!(profiles.iter().all(|profile| profile.express_id != id(1, WALL)));
    assert!(skipped.iter().any(|skip| skip.express_id == id(1, WALL)), "{skipped:?}");
}

/// A bar contained in the sites of both projects is read once, in the units of
/// the first link in the file.
#[test]
fn a_bar_in_two_projects_is_read_by_its_first_link_and_reported() {
    let file = drawn([METRE, MILLIMETRE_DEGREE]);
    let both = file.replacen(
        "ENDSEC;\nEND-ISO",
        &format!(
            "#5000=IFCRELCONTAINEDINSPATIALSTRUCTURE('0both_________________',$,$,$,(#{}),#{});\nENDSEC;\nEND-ISO",
            id(0, BAR),
            id(1, 110)
        ),
        1,
    );
    assert_ne!(file, both, "premise: the relation is added");
    let result = extract_swept_disk_descriptions(both.as_bytes(), None);
    assert!(near(result.elements[&id(0, BAR)][0].radius, 0.01));
    let reported = |lines: &[String]| lines.iter().any(|line| line.contains("1 objects belong to more than one"));
    assert!(reported(&result.diagnostics), "{:?}", result.diagnostics);
    let without = extract_swept_disk_descriptions(file.as_bytes(), None).diagnostics;
    assert!(!reported(&without), "{without:?}");
}

/// What the first project holds does not depend on the units of the second, and
/// two projects in equal units are read as one.
#[test]
fn the_first_project_reads_the_same_beside_any_other() {
    let of_first = |units: [Units; 2]| {
        let file = drawn(units);
        let symbols = extract_symbolic_data(&file).expect("symbols");
        let own = |element: u32| (1000..2000).contains(&element);
        let lines: Vec<_> = symbols.polylines.into_iter().filter(|line| own(line.express_id)).map(|line| line.points).collect();
        let materials: Vec<_> = extract_data_model(&file).materials;
        let layers: Vec<_> = materials.into_iter().filter(|row| own(row.element_id)).map(|row| row.thickness).collect();
        let disks = extract_swept_disk_descriptions(file.as_bytes(), None);
        let bars = disks.elements.iter().filter(|(&element, _)| own(element));
        let bars: Vec<_> = bars.map(|(_, items)| serde_json::to_string(items).expect("json")).collect();
        (lines, layers, bars)
    };
    for first in [METRE, MILLIMETRE_DEGREE] {
        let alone = of_first([first, first]);
        assert!(!alone.0.is_empty() && !alone.1.is_empty() && !alone.2.is_empty(), "premise: {alone:?}");
        for second in [METRE, METRE_DEGREE, MILLIMETRE_DEGREE] {
            assert_eq!(alone, of_first([first, second]), "{first:?} beside {second:?}");
        }
    }
}

#[test]
fn an_alignment_belongs_to_the_drawings_of_its_project() {
    use ifc_lite_geometry::{sample_alignment_axes, AlignmentAxis};
    for units in PAIRS {
        let file = drawn(units);
        let report = sample_alignment_axes(&file, Default::default()).expect("a report");
        for project in [0, 1] {
            let id = id(project, ALIGNMENT);
            let sampled = report.axes.iter().find(|axis| axis.express_id == id).expect("an axis");
            let retained = AlignmentAxis::from_content(&file, id).expect("an axis");
            let want = 100.0 * FRAC_PI_2;
            for (reader, length) in [("sampler", sampled.geometric_horizontal_length_m), ("axis", retained.length_m())] {
                assert!((length - want).abs() <= 0.1, "{units:?}: the {reader} gives project {project} {length} m");
            }
        }
    }
}
