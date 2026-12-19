// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use std::cell::Cell;
struct Arc;
impl CorridorAxis for Arc {
    fn length_m(&self) -> f64 { 100.0 }
    fn boundaries_m(&self) -> Result<Vec<f64>, String> { Ok(vec![0.0, 100.0]) }
    fn evaluate(&self, distance_m: f64) -> Result<CorridorPoint, String> {
        Ok(CorridorPoint { distance_m, xy_m: [100.0*(distance_m/100.0).sin(), 100.0*(1.0-(distance_m/100.0).cos())], station_m: None })
    }
}
fn request() -> CorridorRequest {
    CorridorRequest {
        frame: CorridorFrame { id: "controlled-local-metre-frame".into(), qualification: "Synthetic analytic invariant; not a geographic release control".into(), geographic_bounds: [8.0, 46.0, 9.0, 47.0], metric_bounds: [-1000.0,-1000.0,1000.0,1000.0] },
        distance_range_m: [0.0,100.0], half_width_m: 2.0, chord_error_m: 0.01, max_step_m: 20.0,
        max_evaluations: 10_000, max_work_units: 100_000, max_windows: 1000,
        partitions: vec![CorridorPartition { source: "west".into(), frame_id: "controlled-local-metre-frame".into(), distance_range_m: [0.0,50.0], frame: None },
            CorridorPartition { source: "east".into(), frame_id: "controlled-local-metre-frame".into(), distance_range_m: [50.0,100.0], frame: None }],
    }
}
#[test]
fn p5_arc_controls_source_seam_and_chord_error() {
    let r = request(); let p = plan_corridor(&Arc, &r, || false).unwrap();
    assert_eq!(p.stop, CorridorStop::Complete);
    assert_eq!(p.planned_distance_end_m,100.0);
    assert!(p.windows.iter().any(|w| w.end.distance_m == 50.0 && w.source == "west"));
    assert!(p.windows.iter().any(|w| w.start.distance_m == 50.0 && w.source == "east"));
    for w in &p.windows {
        // Independent circle sagitta, not the sampler's measured controls.
        let sagitta = 100.0*(1.0-((w.end.distance_m-w.start.distance_m)/200.0).cos());
        assert!(sagitta <= r.chord_error_m);
    }
}
#[test]
fn p5_limits_and_midroute_cancellation_report_omitted_chainage() {
    let mut r = request(); r.max_windows = 2;
    let p = plan_corridor(&Arc,&r,|| false).unwrap();
    assert_eq!(p.stop,CorridorStop::WindowLimit);
    assert!(p.planned_distance_end_m > 0.0 && p.planned_distance_end_m < 50.0);
    assert_eq!(p.omitted_distance_range_m,Some([p.planned_distance_end_m,100.0]));
    r.max_windows = 1000; r.max_evaluations = 100;
    let p = plan_corridor(&Arc,&r,|| false).unwrap();
    assert_eq!(p.stop,CorridorStop::EvaluationLimit);
    assert!(p.evaluations <= 100);
    let calls = Cell::new(0);
    let p = plan_corridor(&Arc,&request(),|| { calls.set(calls.get()+1); calls.get() > 130 }).unwrap();
    assert_eq!(p.stop,CorridorStop::Cancelled);
    assert!(p.planned_distance_end_m > 0.0 && p.planned_distance_end_m < 100.0);
}
#[test]
fn p5_refuses_unqualified_frames_and_coverage_gaps() {
    for bounds in [[170.0,1.0,-170.0,2.0], [8.0,-85.0,9.0,-81.0], [8.0,85.0,9.0,86.0]] {
        let mut r = request(); r.frame.geographic_bounds = bounds;
        assert!(plan_corridor(&Arc,&r,|| false).is_err());
    }
    let mut r = request(); r.partitions[1].frame_id = "untransformed".into();
    assert!(plan_corridor(&Arc,&r,|| false).is_err());
    r.partitions[1].frame_id = r.frame.id.clone(); r.partitions[1].distance_range_m[0] = 51.0;
    assert!(plan_corridor(&Arc,&r,|| false).is_err());
}

#[test]
fn p5_supports_southern_hemisphere_in_one_frame() {
    let mut r = request();
    r.frame.id = "EPSG:32734".into();
    r.frame.geographic_bounds = [18.0, -34.5, 19.0, -33.5];
    for p in &mut r.partitions { p.frame_id = "EPSG:32734".into(); }
    let plan = plan_corridor(&Arc, &r, || false).unwrap();
    assert_eq!(plan.stop, CorridorStop::Complete);

    let json_in = serde_json::json!({
        "points": [[0.0, 0.0], [50.0, 0.0], [100.0, 0.0]],
        "request": r,
    }).to_string();
    let planned = plan_polyline_corridor_json(&json_in).unwrap();
    assert_eq!(planned.stop, CorridorStop::Complete);
    assert_eq!(planned.planned_distance_end_m, 100.0);
}
/// #14197: one axis cannot have the same coordinates in two CRSs. Relabelling
/// them placed [500050, 6200000] in both EPSG:32734 and EPSG:32735.
#[test]
fn p5_refuses_to_relabel_axis_coordinates_in_another_frame() {
    let mut r = request();
    r.frame.id = "EPSG:32734".into();
    r.partitions[0].frame_id = "EPSG:32734".into();
    r.partitions[1].frame_id = "EPSG:32735".into();
    let other = CorridorFrame { id: "EPSG:32735".into(), ..r.frame.clone() };
    r.partitions[1].frame = Some(other.clone());
    assert!(plan_corridor(&Arc, &r, || false).unwrap_err().contains("another frame"));
    r.partitions[1].frame = None;
    assert!(plan_corridor(&Arc, &r, || false).unwrap_err().contains("another frame"));
    r.partitions[1].frame_id = "EPSG:32734".into();
    r.partitions[1].frame = Some(other);
    assert!(plan_corridor(&Arc, &r, || false).unwrap_err().contains("another frame"));
}
#[test]
fn p5_partition_frame_can_only_narrow_applicability() {
    let mut r = request();
    let frame = r.frame.clone();
    r.partitions[1].frame = Some(CorridorFrame { metric_bounds: [-1000.0, -1000.0, 60.0, 1000.0], ..frame.clone() });
    assert!(plan_corridor(&Arc, &r, || false).unwrap_err().contains("applicability"));
    r.partitions[1].frame = Some(frame);
    r.frame.metric_bounds = [-1000.0, -1000.0, 60.0, 1000.0];
    assert!(plan_corridor(&Arc, &r, || false).unwrap_err().contains("applicability"));
}
#[test]
fn p5_filters_crossing_buildings_deduplicates_and_shares_work_budget() {
    let p = plan_corridor(&Arc,&request(),|| false).unwrap();
    let w = &p.windows[0];
    let x = (w.start.xy_m[0]+w.end.xy_m[0])*0.5;
    // All vertices outside buffer; edges cross the route. Vertex-only filtering fails.
    let crossing = [[x-0.1,-10.0],[x+0.1,-10.0],[x+0.1,10.0],[x-0.1,10.0],[x-0.1,-10.0]];
    let outside = [[0.0,40.0],[1.0,40.0],[1.0,41.0],[0.0,41.0],[0.0,40.0]];
    let mut f = CorridorFilter::new(3,100).unwrap();
    assert_eq!(f.filter(&p,0,"crossing",&crossing,|| false).unwrap(),CorridorFilterResult::Included);
    assert_eq!(f.filter(&p,0,"crossing",&crossing,|| false).unwrap(),CorridorFilterResult::Duplicate);
    assert_eq!(f.filter(&p,0,"outside",&outside,|| false).unwrap(),CorridorFilterResult::Outside);
    assert_eq!(f.filter(&p,1,"other-window",&crossing,|| false).unwrap(),CorridorFilterResult::Limit);
    assert_eq!(f.candidates,3);
}

#[test]
fn p5_receipts_report_source_chainage_separately_from_planning() {
    let r = request();
    let p = plan_corridor(&Arc,&r,|| false).unwrap();
    let mut receipt = CorridorReceipt::new(&p,&r);
    for (i,w) in p.windows.iter().enumerate() {
        if w.source == "west" { receipt.record(i,CorridorCoverageState::Received).unwrap(); }
    }
    let coverage = receipt.coverage();
    assert_eq!(coverage.len(),2);
    assert_eq!(coverage[0].distance_range_m,[0.0,50.0]);
    assert_eq!(coverage[0].state,CorridorCoverageState::Received);
    assert_eq!(coverage[1].distance_range_m,[50.0,100.0]);
    assert_eq!(coverage[1].state,CorridorCoverageState::Omitted);
}

#[cfg(feature = "corridor-adapters")]
#[test]
fn p5_real_3d_win_encoding_is_explicitly_refused() {
    let Some(bytes) = ifc_lite_testkit::fixture_bytes("landxml/producers/3d-win-6.6.4-m3-road-alignment.xml") else { return; };
    let error = ifc_lite_landxml::alignment::parse_landxml_alignments(&bytes).unwrap_err();
    assert!(error.to_string().contains("unsupported XML encoding declaration"));
}

#[cfg(feature = "corridor-adapters")]
#[test]
fn p5_real_openroads_survey_foot_numeric_controls_without_crs_claim() {
    use adapters::LandXmlCorridorAxis;
    let Some(bytes) = ifc_lite_testkit::fixture_bytes("landxml/producers/bentley-openroads-designer-10.09-us-survey-foot-alignment.xml") else { return; };
    let document = ifc_lite_landxml::alignment::parse_landxml_alignments(&bytes).unwrap();
    let axis = LandXmlCorridorAxis::new(&document.alignments[0],document.units.as_ref()).unwrap();
    let scale = 1200.0/3937.0;
    let p = axis.evaluate(741.37139133935671*scale).unwrap();
    assert!((p.xy_m[0]-1_321_137.269_316_862*scale).abs()<0.00001);
    assert!((p.xy_m[1]-628_515.242_269_948_4*scale).abs()<0.00001);
    assert!((p.station_m.unwrap()[0]-(2103.72056+741.37139133935671)*scale).abs()<0.00001);
    // CRS is undeclared in source. No northern geographic frame is fabricated.
    let mut r = request(); r.frame.id.clear();
    assert!(plan_corridor(&axis,&r,|| false).unwrap_err().contains("qualified"));
}

#[cfg(feature = "corridor-adapters")]
#[test]
fn p5_declared_foot_station_equation_and_discontinuity() {
    use adapters::LandXmlCorridorAxis;
    let xml = br#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Units><Imperial linearUnit="USSurveyFoot"/></Units><Alignments><Alignment name="a" length="100" staStart="100"><CoordGeom><Line length="100"><Start>0 0</Start><End>100 0</End></Line></CoordGeom><StaEquation staInternal="150" staBack="150" staAhead="200" staIncrement="increasing"/></Alignment></Alignments></LandXML>"#;
    let d = ifc_lite_landxml::alignment::parse_landxml_alignments(xml).unwrap();
    let axis = LandXmlCorridorAxis::new(&d.alignments[0],d.units.as_ref()).unwrap();
    let scale = 1200.0/3937.0;
    let p = axis.evaluate(50.0*scale).unwrap();
    assert_eq!(p.station_m,Some([150.0*scale,200.0*scale]));
    assert!(axis.boundaries_m().unwrap().contains(&(50.0*scale)));
    let discontinuous = String::from_utf8(xml.to_vec()).unwrap().replace("length=\"100\" staStart", "length=\"200\" staStart").replace("</Line></CoordGeom>","</Line><Line length=\"100\"><Start>200 0</Start><End>300 0</End></Line></CoordGeom>");
    let d = ifc_lite_landxml::alignment::parse_landxml_alignments(discontinuous.as_bytes()).unwrap();
    assert!(LandXmlCorridorAxis::new(&d.alignments[0],d.units.as_ref()).err().unwrap().contains("discontinuous"));
}

#[cfg(feature = "corridor-adapters")]
#[test]
fn p5_ifc_adapter_preserves_polyline_breakpoints_in_metres() {
    let content = b"ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4X1'));ENDSEC;DATA;
#1=IFCPROJECT('p',$,$,$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.,0.));#11=IFCCARTESIANPOINT((50.,0.,0.));#13=IFCCARTESIANPOINT((50.,50.,0.));
#12=IFCPOLYLINE((#10,#11,#13));#20=IFCALIGNMENT('a',$,'Road',$,$,$,$,#12);ENDSEC;END-ISO-10303-21;";
    let axis = adapters::IfcCorridorAxis(ifc_lite_geometry::AlignmentAxis::from_content(content,20).unwrap());
    assert_eq!(axis.boundaries_m().unwrap(),vec![0.0,50.0,100.0]);
    let p = plan_corridor(&axis,&request(),|| false).unwrap();
    assert_eq!(p.stop,CorridorStop::Complete);
    assert_eq!(p.windows.last().unwrap().end.xy_m,[50.0,50.0]);
    assert!(p.windows.iter().all(|w| w.start.station_m.is_none()));
}

#[test]
fn p5_evaluator_complexity_charges_aggregate_work() {
    struct Expensive;
    impl CorridorAxis for Expensive {
        fn length_m(&self) -> f64 { Arc.length_m() }
        fn boundaries_m(&self) -> Result<Vec<f64>,String> { Arc.boundaries_m() }
        fn evaluate(&self,d: f64) -> Result<CorridorPoint,String> { Arc.evaluate(d) }
        fn evaluation_work(&self) -> usize { 10 }
    }
    let mut r = request(); r.max_work_units = 50;
    let p = plan_corridor(&Expensive,&r,|| false).unwrap();
    assert_eq!(p.stop,CorridorStop::EvaluationLimit);
    assert_eq!(p.evaluations,5);
    assert_eq!(p.work_units,50);
    assert_eq!(p.omitted_distance_range_m,Some([0.0,100.0]));
}

/// #14197: 0.3 + (0.9 - 0.3) is larger than 0.9, so the last sample lay past the axis.
#[test]
fn endpoint_samples_never_round_past_the_axis() {
    struct Short;
    impl CorridorAxis for Short {
        fn length_m(&self) -> f64 { 0.9 }
        fn boundaries_m(&self) -> Result<Vec<f64>, String> { Ok(vec![0.0, 0.3, 0.9]) }
        fn evaluate(&self, distance_m: f64) -> Result<CorridorPoint, String> {
            if distance_m > 0.9 { return Err("past the end".into()); }
            Ok(CorridorPoint { distance_m, xy_m: [distance_m, 0.0], station_m: None })
        }
    }
    let (start, end) = std::hint::black_box((0.3, 0.9));
    assert!(start + (end - start) > end, "the fixture must round up");
    let mut r = request();
    r.distance_range_m = [0.0, 0.9];
    r.partitions.truncate(1);
    r.partitions[0].distance_range_m = [0.0, 0.9];
    assert_eq!(plan_corridor(&Short, &r, || false).unwrap().stop, CorridorStop::Complete);
}
