// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#[path = "conic_axis_tests.rs"]
mod conic_axis_tests;
#[path = "curve_segment_placement_tests.rs"]
mod curve_segment_placement_tests;

use super::*;
use super::outline::trim_polyline;

    #[test]
    fn malformed_line_mesh_defaults_remain_available_6402() {
        // A mesh historically recovers these malformed IfcVector fields. Both
        // a bare line and a trimmed line must use the same recovered basis.
        for (vector, direction, expected_step) in [
            ("IFCVECTOR(#2,$)", "IFCDIRECTION((1.,0.,0.))", 1.0),
            ("IFCVECTOR($,2.)", "IFCDIRECTION((1.,0.,0.))", 2.0),
            ("IFCVECTOR(#2,2.)", "IFCDIRECTION((0.,0.,0.))", 2.0),
        ] {
            let data = format!(
                "#1=IFCCARTESIANPOINT((5.,6.,7.));\n#2={direction};\n#3={vector};\n#4=IFCLINE(#1,#3);\n#5=IFCTRIMMEDCURVE(#4,(IFCPARAMETERVALUE(2.)),(IFCPARAMETERVALUE(4.)),.T.,.PARAMETER.);"
            );
            let mut decoder = EntityDecoder::new(&data);
            let processor = ProfileProcessor::new(IfcSchema::new());
            let bare = decoder.decode_by_id(4).unwrap();
            let trimmed = decoder.decode_by_id(5).unwrap();
            assert_eq!(
                processor
                    .get_curve_points(&bare, &mut decoder, TessellationQuality::Medium)
                    .unwrap(),
                vec![
                    Point3::new(5.0, 6.0, 7.0),
                    Point3::new(5.0 + expected_step, 6.0, 7.0)
                ]
            );
            assert_eq!(
                processor
                    .get_curve_points(&trimmed, &mut decoder, TessellationQuality::Medium)
                    .unwrap(),
                vec![
                    Point3::new(5.0 + 2.0 * expected_step, 6.0, 7.0),
                    Point3::new(5.0 + 4.0 * expected_step, 6.0, 7.0)
                ]
            );
        }
    }

    #[test]
    fn trimmed_line_descending_false_sense_follows_ifc_first_trim_6402() {
        // IFC4.3 IfcTrimmedCurve: Trim1 is the first point; false sense on an
        // open line corresponds to descending basis parameters (10 to 2).
        let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((1.,0.,0.));\n#3=IFCVECTOR(#2,1.);\n#4=IFCLINE(#1,#3);\n#5=IFCTRIMMEDCURVE(#4,(IFCPARAMETERVALUE(10.)),(IFCPARAMETERVALUE(2.)),.F.,.PARAMETER.);";
        let mut decoder = EntityDecoder::new(data);
        let curve = decoder.decode_by_id(5).unwrap();
        let points = ProfileProcessor::new(IfcSchema::new())
            .get_curve_points(&curve, &mut decoder, TessellationQuality::Medium).unwrap();
        assert_eq!(points, vec![Point3::new(10.0, 0.0, 0.0), Point3::new(2.0, 0.0, 0.0)]);
    }

    #[test]
    fn trimmed_line_master_representation_selects_cartesian_or_parameter_6402() {
        let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((1.,0.,0.));\n#3=IFCVECTOR(#2,2.);\n#4=IFCLINE(#1,#3);\n#5=IFCCARTESIANPOINT((3.,0.,0.));\n#6=IFCCARTESIANPOINT((7.,0.,0.));\n#7=IFCTRIMMEDCURVE(#4,(#5,IFCPARAMETERVALUE(10.)),(#6,IFCPARAMETERVALUE(2.)),.F.,.CARTESIAN.);\n#8=IFCTRIMMEDCURVE(#4,(#5,IFCPARAMETERVALUE(10.)),(#6,IFCPARAMETERVALUE(2.)),.F.,.PARAMETER.);";
        let mut decoder = EntityDecoder::new(data);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let cartesian = decoder.decode_by_id(7).unwrap();
        let parameter = decoder.decode_by_id(8).unwrap();
        let a = processor.get_curve_points(&cartesian, &mut decoder, TessellationQuality::Medium).unwrap();
        let b = processor.get_curve_points(&parameter, &mut decoder, TessellationQuality::Medium).unwrap();
        assert_eq!(a, vec![Point3::new(3.0, 0.0, 0.0), Point3::new(7.0, 0.0, 0.0)]);
        assert_eq!(b, vec![Point3::new(20.0, 0.0, 0.0), Point3::new(4.0, 0.0, 0.0)]);
    }

    #[test]
    fn trimmed_line_mesh_recovers_bad_cartesian_ref_using_parameter_6402() {
        let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((1.,0.,0.));\n#3=IFCVECTOR(#2,1.);\n#4=IFCLINE(#1,#3);\n#5=IFCTRIMMEDCURVE(#4,(#999,IFCPARAMETERVALUE(2.)),(IFCPARAMETERVALUE(5.)),.T.,.CARTESIAN.);";
        let mut decoder = EntityDecoder::new(data);
        let curve = decoder.decode_by_id(5).unwrap();
        let points = ProfileProcessor::new(IfcSchema::new())
            .get_curve_points(&curve, &mut decoder, TessellationQuality::Medium).unwrap();
        assert_eq!(points, vec![Point3::new(2.0, 0.0, 0.0), Point3::new(5.0, 0.0, 0.0)]);
    }

    #[test]
    fn trimmed_circle_rotated_wrap_and_clockwise_follow_authored_trims_6402() {
        let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((0.,1.,0.));\n#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n#5=IFCCIRCLE(#4,2.);\n#6=IFCTRIMMEDCURVE(#5,(IFCPARAMETERVALUE(5.5)),(IFCPARAMETERVALUE(0.5)),.T.,.PARAMETER.);\n#7=IFCTRIMMEDCURVE(#5,(IFCPARAMETERVALUE(0.5)),(IFCPARAMETERVALUE(5.5)),.F.,.PARAMETER.);";
        let mut decoder = EntityDecoder::new(data);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let forward = decoder.decode_by_id(6).unwrap();
        let backward = decoder.decode_by_id(7).unwrap();
        let a = processor.get_curve_points(&forward, &mut decoder, TessellationQuality::Medium).unwrap();
        let b = processor.get_curve_points(&backward, &mut decoder, TessellationQuality::Medium).unwrap();
        let point_at = |angle: f64| Point3::new(-2.0 * angle.sin(), 2.0 * angle.cos(), 0.0);
        assert!(approx_eq_p3(a[0], point_at(5.5), 1e-9));
        assert!(approx_eq_p3(*a.last().unwrap(), point_at(0.5), 1e-9));
        assert!(approx_eq_p3(b[0], point_at(0.5), 1e-9));
        assert!(approx_eq_p3(*b.last().unwrap(), point_at(5.5), 1e-9));
        assert_eq!(a.len(), b.len());
    }

    #[test]
    fn trimmed_circle_parameter_bounds_use_project_plane_angle_unit_6402() {
        let data = "#1=IFCPROJECT('guid',$,'Test',$,$,$,$,(#2),#3);\n#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n#3=IFCUNITASSIGNMENT((#5,#10));\n#4=IFCAXIS2PLACEMENT3D(#7,$,$);\n#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCCARTESIANPOINT((0.,0.,0.));\n#8=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n#9=IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.0174532925199433),#8);\n#10=IFCCONVERSIONBASEDUNIT(#11,.PLANEANGLEUNIT.,'DEGREE',#9);\n#11=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n#12=IFCCIRCLE(#4,2.);\n#13=IFCTRIMMEDCURVE(#12,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);";
        let mut decoder = EntityDecoder::new(data);
        let curve = decoder.decode_by_id(13).unwrap();
        let points = ProfileProcessor::new(IfcSchema::new())
            .get_curve_points(&curve, &mut decoder, TessellationQuality::Medium).unwrap();
        assert!(approx_eq_p3(points[0], Point3::new(2.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(*points.last().unwrap(), Point3::new(0.0, 2.0, 0.0), 1e-9));
    }

    #[test]
    fn malformed_circle_spans_keep_mesh_raw_single_wrap_recovery_6402() {
        // IFC4.3 forbids out-of-domain/cyclic-equal bounds, but old mesh files
        // may contain them. The 3D sampler used one seam correction, not modulo.
        let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCCIRCLE(#2,2.);\n#4=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(9.42477796076938)),.T.,.PARAMETER.);\n#5=IFCTRIMMEDCURVE(#3,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(9.42477796076938)),.F.,.PARAMETER.);\n#6=IFCTRIMMEDCURVE(#3,(),(),.F.,.PARAMETER.);";
        let mut decoder = EntityDecoder::new(data);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let sample = |id, decoder: &mut EntityDecoder| {
            let curve = decoder.decode_by_id(id).unwrap();
            processor.get_curve_points(&curve, decoder, TessellationQuality::Medium).unwrap()
        };
        let one_and_half_turns = sample(4, &mut decoder);
        let half_turn = sample(5, &mut decoder);
        let absent_false = sample(6, &mut decoder);
        assert!(one_and_half_turns.len() > half_turn.len());
        assert!(one_and_half_turns[one_and_half_turns.len() / 2].y < -1.0);
        assert!(approx_eq_p3(*one_and_half_turns.last().unwrap(), Point3::new(-2.0, 0.0, 0.0), 1e-9));
        assert!(half_turn[half_turn.len() / 2].y > 1.0);
        assert!(absent_false.iter().all(|point| approx_eq_p3(*point, Point3::new(2.0, 0.0, 0.0), 1e-9)));
    }

    #[test]
    fn test_rectangle_profile() {
        let content = r#"
#1=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,100.0,200.0);
"#;

        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);

        let profile_entity = decoder.decode_by_id(1).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();

        assert_eq!(profile.outer.len(), 4);
        assert!(!profile.outer.is_empty());
    }

    #[test]
    fn test_circle_profile() {
        let content = r#"
#1=IFCCIRCLEPROFILEDEF(.AREA.,$,$,50.0);
"#;

        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);

        let profile_entity = decoder.decode_by_id(1).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();

        assert_eq!(profile.outer.len(), 36); // Circle with 36 segments
        assert!(!profile.outer.is_empty());
    }

    #[test]
    fn test_i_shape_profile() {
        let content = r#"
#1=IFCISHAPEPROFILEDEF(.AREA.,$,$,200.0,300.0,10.0,15.0,$,$,$,$);
"#;

        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);

        let profile_entity = decoder.decode_by_id(1).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();

        assert_eq!(profile.outer.len(), 12); // I-shape has 12 vertices
        assert!(!profile.outer.is_empty());
    }

    /// Shoelace area of a profile's outer boundary.
    fn outer_area(profile: &Profile2D) -> f64 {
        let p = &profile.outer;
        let n = p.len();
        let mut a = 0.0;
        for i in 0..n {
            let b = p[(i + 1) % n];
            a += p[i].x * b.y - b.x * p[i].y;
        }
        a.abs() * 0.5
    }

    // I-shape FilletRadius rounds the four web↔flange junctions (concave, adds
    // root-fillet material). ISSUE_021 I-beam #4416: W180 D171 tw6 tf9.5,
    // FilletRadius 15. Closed-form area: sharp 4332 + 4·r²(1−π/4) ≈ 4525.1 mm².
    #[test]
    fn test_i_shape_honours_fillet_radius() {
        let sharp = process_content(
            "#1=IFCISHAPEPROFILEDEF(.AREA.,$,$,180.,171.,6.,9.5,$,$,$);\n",
            1,
        );
        let filleted = process_content(
            "#1=IFCISHAPEPROFILEDEF(.AREA.,$,$,180.,171.,6.,9.5,15.,$,$);\n",
            1,
        );
        assert_eq!(sharp.outer.len(), 12, "sharp I should stay 12 points");
        assert!(
            filleted.outer.len() > 12,
            "fillets not generated: {} points",
            filleted.outer.len()
        );
        // Closed-form uses ideal arcs; the 6-segment-per-corner tessellation of
        // four concave fillets over-estimates by ~8 mm² (chords bow outward on a
        // concave fillet). Tolerance absorbs that while still pinning the sign
        // (filleted ≈ 4525, clearly above sharp 4332).
        let k = 1.0 - std::f64::consts::FRAC_PI_4;
        let expected = 4332.0 + 4.0 * 15.0 * 15.0 * k;
        let area = outer_area(&filleted);
        assert!(
            (area - expected).abs() < 15.0 && area > outer_area(&sharp) + 100.0,
            "I fillet area {area:.2} vs expected {expected:.2} (sharp {:.2})",
            outer_area(&sharp)
        );
        // bbox unchanged (fillets are interior).
        let (mnx, mny, mxx, mxy) = outer_bbox(&filleted);
        assert!((mxx - mnx - 180.0).abs() < 1e-6 && (mxy - mny - 171.0).abs() < 1e-6);
    }

    // U-shape (channel): FilletRadius rounds the 2 inner web↔flange junctions
    // (concave, +), EdgeRadius rounds the 2 flange toes (convex, −). Depth 200,
    // FlangeWidth 80, WebThickness 10, FlangeThickness 12, FilletRadius 12,
    // EdgeRadius 6. Sharp 3680 + 2·12²(1−π/4) − 2·6²(1−π/4) ≈ 3726.3 mm².
    #[test]
    fn test_u_shape_honours_radii() {
        let sharp = process_content(
            "#1=IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,80.,10.,12.,$,$,$,$);\n",
            1,
        );
        let filleted = process_content(
            "#1=IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,80.,10.,12.,12.,6.,$,$);\n",
            1,
        );
        assert_eq!(sharp.outer.len(), 8);
        assert!(filleted.outer.len() > 8, "U fillets not generated");
        let k = 1.0 - std::f64::consts::FRAC_PI_4;
        let expected = 3680.0 + 2.0 * 144.0 * k - 2.0 * 36.0 * k;
        let area = outer_area(&filleted);
        assert!(
            (area - expected).abs() < 12.0,
            "U area {area:.2} vs expected {expected:.2}"
        );
        // bbox unchanged: FlangeWidth × Depth.
        let (mnx, mny, mxx, mxy) = outer_bbox(&filleted);
        assert!((mxx - mnx - 80.0).abs() < 1e-6 && (mxy - mny - 200.0).abs() < 1e-6);
    }

    // T-shape: FilletRadius at the 2 web↔flange junctions (concave, +),
    // FlangeEdgeRadius at the 2 flange toes and WebEdgeRadius at the 2 web-end
    // corners (convex, −). Depth 100, FlangeWidth 80, WebThickness 10,
    // FlangeThickness 12, FilletRadius 8, FlangeEdgeRadius 4, WebEdgeRadius 3.
    // Sharp 1840 + 2·8²(1−π/4) − 2·4²(1−π/4) − 2·3²(1−π/4) ≈ 1856.8 mm².
    #[test]
    fn test_t_shape_honours_radii() {
        let sharp = process_content(
            "#1=IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,10.,12.,$,$,$,$,$);\n",
            1,
        );
        let filleted = process_content(
            "#1=IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,10.,12.,8.,4.,3.,$,$);\n",
            1,
        );
        assert_eq!(sharp.outer.len(), 8);
        assert!(filleted.outer.len() > 8, "T fillets not generated");
        let k = 1.0 - std::f64::consts::FRAC_PI_4;
        let expected = 1840.0 + 2.0 * 64.0 * k - 2.0 * 16.0 * k - 2.0 * 9.0 * k;
        let area = outer_area(&filleted);
        assert!(
            (area - expected).abs() < 10.0,
            "T area {area:.2} vs expected {expected:.2}"
        );
        // bbox unchanged: FlangeWidth × Depth.
        let (mnx, mny, mxx, mxy) = outer_bbox(&filleted);
        assert!((mxx - mnx - 80.0).abs() < 1e-6 && (mxy - mny - 100.0).abs() < 1e-6);
    }

    /// (min_x, min_y, max_x, max_y) of a profile's outer boundary.
    fn outer_bbox(profile: &Profile2D) -> (f64, f64, f64, f64) {
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for p in &profile.outer {
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            max_x = max_x.max(p.x);
            max_y = max_y.max(p.y);
        }
        (min_x, min_y, max_x, max_y)
    }

    fn process_content(content: &str, id: u32) -> Profile2D {
        process_content_at(content, id, TessellationQuality::Medium)
    }

    fn process_content_at(content: &str, id: u32, quality: TessellationQuality) -> Profile2D {
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let entity = decoder.decode_by_id(id).unwrap();
        processor.process(&entity, &mut decoder, quality).unwrap()
    }

    // A U-shape (channel) is centred on its bounding box: X spans
    // -FlangeWidth/2..+FlangeWidth/2, not 0..FlangeWidth. Regression for channels
    // being offset by half the flange width.
    #[test]
    fn test_u_shape_is_centered() {
        // Depth 160, FlangeWidth 64, WebThickness 5, FlangeThickness 8.4
        let profile =
            process_content("#1=IFCUSHAPEPROFILEDEF(.AREA.,$,$,160.,64.,5.,8.4,$,$,$,$);\n", 1);
        let (min_x, min_y, max_x, max_y) = outer_bbox(&profile);
        assert!((min_x + max_x).abs() < 1e-9, "X not centred: {min_x}..{max_x}");
        assert!((min_y + max_y).abs() < 1e-9, "Y not centred: {min_y}..{max_y}");
        assert!((max_x - min_x - 64.0).abs() < 1e-9, "width should be FlangeWidth");
        assert!((max_y - min_y - 160.0).abs() < 1e-9, "height should be Depth");
    }

    // An L-shape (angle) is centred on its bounding box rather than having its
    // corner at the origin.
    #[test]
    fn test_l_shape_is_centered() {
        // Depth 100, Width 80, Thickness 10
        let profile =
            process_content("#1=IFCLSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,10.,$,$,$,$,$);\n", 1);
        let (min_x, min_y, max_x, max_y) = outer_bbox(&profile);
        assert!((min_x + max_x).abs() < 1e-9, "X not centred: {min_x}..{max_x}");
        assert!((min_y + max_y).abs() < 1e-9, "Y not centred: {min_y}..{max_y}");
        assert!((max_x - min_x - 80.0).abs() < 1e-9, "width should be Width");
        assert!((max_y - min_y - 100.0).abs() < 1e-9, "height should be Depth");
    }

    // L-shape FilletRadius (inner re-entrant corner, adds material) and
    // EdgeRadius (leg toes, removes material) must be honoured — pre-fix the
    // section was a sharp 6-point polygon (~5% oversized convex hull on steel
    // angles, ISSUE_021 beams). L100/100/10 with FilletRadius=12, EdgeRadius=6.
    #[test]
    fn test_l_shape_honours_fillet_and_edge_radii() {
        let profile = process_content(
            "#1=IFCLSHAPEPROFILEDEF(.AREA.,$,$,100.,100.,10.,12.,6.,$,$,$);\n",
            1,
        );
        // Rounded corners => far more than the 6 sharp vertices.
        assert!(
            profile.outer.len() > 6,
            "fillets not generated: {} points",
            profile.outer.len()
        );
        // bbox is still Width × Depth (radii sit inside the legs).
        let (min_x, min_y, max_x, max_y) = outer_bbox(&profile);
        assert!((max_x - min_x - 100.0).abs() < 1e-6, "width {}", max_x - min_x);
        assert!((max_y - min_y - 100.0).abs() < 1e-6, "height {}", max_y - min_y);
        // Closed-form area: sharp 1900 + inner fillet r1²(1−π/4) − two toe
        // edges 2·r2²(1−π/4) = 1900 + (144−72)(1−π/4) ≈ 1915.45 mm². The
        // 6-segment arc tessellation introduces a small inscribed-polygon error.
        let k = 1.0 - std::f64::consts::FRAC_PI_4;
        let expected = 1900.0 + (144.0 - 72.0) * k;
        let n = profile.outer.len();
        let mut area = 0.0;
        for i in 0..n {
            let a = profile.outer[i];
            let b = profile.outer[(i + 1) % n];
            area += a.x * b.y - b.x * a.y;
        }
        area = area.abs() * 0.5;
        assert!(
            (area - expected).abs() < 5.0,
            "L fillet area {area:.2} vs expected {expected:.2} — wrong fillet sign/placement"
        );
    }

    // A T-shape is centred on its bounding box: Y spans -Depth/2..+Depth/2,
    // not 0..Depth.
    #[test]
    fn test_t_shape_is_centered() {
        // Depth 100, FlangeWidth 80, WebThickness 10, FlangeThickness 12
        let profile = process_content(
            "#1=IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,10.,12.,$,$,$,$,$);\n",
            1,
        );
        let (min_x, min_y, max_x, max_y) = outer_bbox(&profile);
        assert!((min_x + max_x).abs() < 1e-9, "X not centred: {min_x}..{max_x}");
        assert!((min_y + max_y).abs() < 1e-9, "Y not centred: {min_y}..{max_y}");
        assert!((max_x - min_x - 80.0).abs() < 1e-9, "width should be FlangeWidth");
        assert!((max_y - min_y - 100.0).abs() < 1e-9, "height should be Depth");
    }

    // A C-shape (lipped channel) must span its full Width × Depth. Pre-fix
    // `process_c_shape` dropped the Width attribute (4) and used Girth (6) as
    // the X extent, so the channel came out only ~Girth wide.
    #[test]
    fn test_c_shape_spans_width_and_depth() {
        // Depth 200, Width 80, WallThickness 6, Girth 20.
        let profile = process_content(
            "#1=IFCCSHAPEPROFILEDEF(.AREA.,$,$,200.,80.,6.,20.,$);\n",
            1,
        );
        let (min_x, min_y, max_x, max_y) = outer_bbox(&profile);
        assert!((min_x + max_x).abs() < 1e-9, "X not centred: {min_x}..{max_x}");
        assert!((min_y + max_y).abs() < 1e-9, "Y not centred: {min_y}..{max_y}");
        assert!(
            (max_x - min_x - 80.0).abs() < 1e-9,
            "width should be Width (80), got {}",
            max_x - min_x
        );
        assert!(
            (max_y - min_y - 200.0).abs() < 1e-9,
            "height should be Depth (200), got {}",
            max_y - min_y
        );
    }

    #[test]
    fn test_arbitrary_profile() {
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0));
#2=IFCCARTESIANPOINT((100.0,0.0));
#3=IFCCARTESIANPOINT((100.0,100.0));
#4=IFCCARTESIANPOINT((0.0,100.0));
#5=IFCPOLYLINE((#1,#2,#3,#4,#1));
#6=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#5);
"#;

        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);

        let profile_entity = decoder.decode_by_id(6).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();

        assert_eq!(profile.outer.len(), 5); // 4 corners + closing point
        assert!(!profile.outer.is_empty());
    }

    #[test]
    fn test_derived_profile_applies_translation_rotation_and_scale() {
        let content = r#"
#1=IFCDIRECTION((0.0,1.0));
#2=IFCCARTESIANPOINT((10.0,20.0));
#3=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#1,$,#2,2.0);
#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,4.0);
#5=IFCDERIVEDPROFILEDEF(.AREA.,$,#4,#3,$);
"#;

        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);

        let profile_entity = decoder.decode_by_id(5).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();

        assert_eq!(profile.outer.len(), 4);
        assert!(profile.outer.contains(&Point2::new(14.0, 18.0)));
        assert!(profile.outer.contains(&Point2::new(14.0, 22.0)));
        assert!(profile.outer.contains(&Point2::new(6.0, 22.0)));
        assert!(profile.outer.contains(&Point2::new(6.0, 18.0)));
    }

    /// #7791 item 1: a derived profile's 2D operator goes through the one
    /// operator reader, so a non-orthogonal Axis2 is projected perpendicular to
    /// Axis1 (IfcSecondProjAxis) instead of being used raw, and a zero Axis1 /
    /// 3-ratio direction cannot skew the frame.
    #[test]
    fn derived_profile_operator_2d_orthogonalises_axis2_7791() {
        let content = r#"
#1=IFCDIRECTION((1.0,0.0));
#2=IFCDIRECTION((1.0,1.0));
#3=IFCCARTESIANPOINT((0.0,0.0));
#4=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#1,#2,#3,1.0);
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,4.0);
#6=IFCDERIVEDPROFILEDEF(.AREA.,$,#5,#4,$);
"#;
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let profile_entity = decoder.decode_by_id(6).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();
        // Axis2 = (1,1) projected against Axis1 = +X is +Y: the rectangle is
        // unchanged. Used raw, the corner (1,2) lands at (1+sqrt(.5)*2, ..).
        for p in &profile.outer {
            assert!(
                (p.x.abs() - 1.0).abs() < 1e-12 && (p.y.abs() - 2.0).abs() < 1e-12,
                "corner {p:?} skewed by an unprojected Axis2"
            );
        }
    }

    /// #7791 review: IfcBaseAxis 2D with Axis1 omitted takes X as Axis2's
    /// clockwise perpendicular. Axis2 = -X therefore rotates the profile by
    /// +90 degrees (X -> +Y), as the replaced derived-profile reader did.
    #[test]
    fn derived_profile_operator_2d_axis2_only_rotates_7791() {
        let content = r#"
#2=IFCDIRECTION((-1.0,0.0));
#3=IFCCARTESIANPOINT((0.0,0.0));
#4=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,#2,#3,1.0);
#5=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.0,4.0);
#6=IFCDERIVEDPROFILEDEF(.AREA.,$,#5,#4,$);
"#;
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let profile_entity = decoder.decode_by_id(6).unwrap();
        let profile = processor
            .process(&profile_entity, &mut decoder, TessellationQuality::Medium)
            .unwrap();
        // The 2 x 4 rectangle becomes 4 wide (X) and 2 tall (Y).
        for p in &profile.outer {
            assert!(
                (p.x.abs() - 2.0).abs() < 1e-12 && (p.y.abs() - 1.0).abs() < 1e-12,
                "corner {p:?}: an Axis2-only 2D operator must rotate the frame"
            );
        }
    }

    /// An ASYMMETRIC parent, so the mirror is observable at all.
    ///
    /// The previous fixture here mirrored a `2.0 x 4.0` rectangle about its own
    /// Y-axis: the corner SET maps onto itself, and the assertions were
    /// `contains()` (order-blind), so `mirror_profile_about_y_axis` could be
    /// deleted outright and the test still passed. Verified by mutation:
    /// replacing the outer loop's `p.x = -p.x` with `p.x = p.x` and dropping
    /// its `reverse()` left the whole `ifc-lite-geometry` lib suite green, and
    /// `issue_828_sectioned_solid_horizontal` — the only other in-crate
    /// `IfcMirroredProfileDef` coverage — green too. Stated as a property
    /// rather than a pass count on purpose: the count was 718 when first
    /// measured and is 724 today, so a number here goes stale on the next
    /// commit while "no other test observes the mirror" stays checkable.
    ///
    /// This L-shaped outer contour with an off-centre hole pins both halves of
    /// the reflection: every point's x negates, and each contour's winding
    /// reverses so an orientation-reversing reflection still hands the earcut
    /// tessellator a CCW outer loop.
    const L_WITH_HOLE_IFC: &str = r#"
#1=IFCCARTESIANPOINT((0.0,0.0));
#2=IFCCARTESIANPOINT((6.0,0.0));
#3=IFCCARTESIANPOINT((6.0,2.0));
#4=IFCCARTESIANPOINT((2.0,2.0));
#5=IFCCARTESIANPOINT((2.0,5.0));
#6=IFCCARTESIANPOINT((0.0,5.0));
#7=IFCPOLYLINE((#1,#2,#3,#4,#5,#6,#1));
#8=IFCCARTESIANPOINT((3.0,0.5));
#9=IFCCARTESIANPOINT((5.0,0.5));
#10=IFCCARTESIANPOINT((5.0,1.5));
#11=IFCPOLYLINE((#8,#9,#10,#8));
#12=IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#7,(#11));
#13=IFCMIRROREDPROFILEDEF(.AREA.,$,#12,$,$);
"#;

    /// Twice the signed area of a closed contour (shoelace). Positive is CCW.
    fn signed_area2(points: &[Point2<f64>]) -> f64 {
        let n = points.len();
        (0..n)
            .map(|i| {
                let a = points[i];
                let b = points[(i + 1) % n];
                a.x * b.y - b.x * a.y
            })
            .sum()
    }

    /// `Profile2D::outer`'s contract is counter-clockwise. The T and Z
    /// builders listed their points clockwise (measured signed areas -16 and
    /// -22 for the fixtures below while I/L/U/C/Rect were positive), which
    /// the extrusion and earcut paths hid by re-deriving orientation and the
    /// 2D drawing path emitted verbatim. `process_parametric` now pins the
    /// contract for every parametric shape in one place.
    #[test]
    fn every_parametric_profile_outer_loop_is_counter_clockwise() {
        let fixtures: [(&str, &str, f64); 7] = [
            ("T", "#1=IFCTSHAPEPROFILEDEF(.AREA.,'T',$,5.,8.,2.,1.,$,$,$,$,$);\n", 16.0),
            ("Z", "#1=IFCZSHAPEPROFILEDEF(.AREA.,'Z',$,10.,3.,2.,1.,$,$);\n", 22.0),
            ("I", "#1=IFCISHAPEPROFILEDEF(.AREA.,'I',$,6.,8.,1.,1.,$,$,$);\n", 18.0),
            ("L", "#1=IFCLSHAPEPROFILEDEF(.AREA.,'L',$,10.,8.,2.,$,$,$);\n", 32.0),
            ("U", "#1=IFCUSHAPEPROFILEDEF(.AREA.,'U',$,10.,4.,1.,2.,$,$,$);\n", 22.0),
            ("C", "#1=IFCCSHAPEPROFILEDEF(.AREA.,'C',$,10.,5.,1.,2.,$);\n", 20.0),
            ("Rect", "#1=IFCRECTANGLEPROFILEDEF(.AREA.,'R',$,4.,2.);\n", 8.0),
        ];
        for (name, content, area) in fixtures {
            let profile = process_content(content, 1);
            let signed = signed_area2(&profile.outer) * 0.5;
            assert!(
                (signed.abs() - area).abs() < 1e-9,
                "{name}: fixture area drifted, got {signed}"
            );
            assert!(signed > 0.0, "{name}: outer loop must be CCW, signed area {signed}");
        }
    }

    #[test]
    fn test_mirrored_profile_negates_x_and_reverses_winding() {
        let mut decoder = EntityDecoder::new(L_WITH_HOLE_IFC);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);

        let parent = processor
            .process(
                &decoder.decode_by_id(12).unwrap(),
                &mut decoder,
                TessellationQuality::Medium,
            )
            .unwrap();
        let mirrored = processor
            .process(
                &decoder.decode_by_id(13).unwrap(),
                &mut decoder,
                TessellationQuality::Medium,
            )
            .unwrap();

        // Sanity: the parent really is asymmetric about x, so a dropped
        // negation cannot hide, and it is authored CCW with a hole.
        assert!(
            parent.outer.iter().any(|p| p.x != 0.0),
            "fixture must be off the mirror axis"
        );
        assert!(
            signed_area2(&parent.outer) > 0.0,
            "fixture outer contour must be authored CCW"
        );
        assert_eq!(parent.holes.len(), 1, "fixture must carry a hole");

        // x -> -x, and the point order reverses.
        let n = parent.outer.len();
        assert_eq!(mirrored.outer.len(), n);
        for i in 0..n {
            let src = parent.outer[n - 1 - i];
            let got = mirrored.outer[i];
            assert!(
                (got.x + src.x).abs() < 1e-9 && (got.y - src.y).abs() < 1e-9,
                "outer[{i}]: expected ({}, {}), got ({}, {})",
                -src.x,
                src.y,
                got.x,
                got.y
            );
        }

        // The hole travels with it — same negation, same reversal.
        assert_eq!(mirrored.holes.len(), 1);
        let (ph, mh) = (&parent.holes[0], &mirrored.holes[0]);
        assert_eq!(mh.len(), ph.len());
        for i in 0..ph.len() {
            let src = ph[ph.len() - 1 - i];
            let got = mh[i];
            assert!(
                (got.x + src.x).abs() < 1e-9 && (got.y - src.y).abs() < 1e-9,
                "hole[{i}]: expected ({}, {}), got ({}, {})",
                -src.x,
                src.y,
                got.x,
                got.y
            );
        }

        // The reflection is orientation-reversing; the compensating `reverse()`
        // must hand the tessellator the SAME chirality it started with, or
        // downstream earcut emits inside-out triangles.
        assert!(
            signed_area2(&mirrored.outer) > 0.0,
            "mirrored outer must stay CCW, got area2 {}",
            signed_area2(&mirrored.outer)
        );
        assert!(
            signed_area2(mh).signum() == signed_area2(ph).signum(),
            "mirrored hole must keep the parent's chirality"
        );
    }

    /// `IfcMirroredProfileDef` redeclares `Operator` as derived (`*`) in IFC4,
    /// so `process_derived_with_depth` short-circuits on the subtype and never
    /// reads attribute 3. Pin that with an Operator that WOULD move the profile
    /// if it were applied: the result must be the bare mirror.
    #[test]
    fn test_mirrored_profile_ignores_any_supplied_operator() {
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0));
#2=IFCCARTESIANPOINT((6.0,0.0));
#3=IFCCARTESIANPOINT((6.0,2.0));
#4=IFCCARTESIANPOINT((2.0,2.0));
#5=IFCCARTESIANPOINT((2.0,5.0));
#6=IFCCARTESIANPOINT((0.0,5.0));
#7=IFCPOLYLINE((#1,#2,#3,#4,#5,#6,#1));
#12=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#7);
#14=IFCDIRECTION((0.0,1.0));
#15=IFCCARTESIANPOINT((100.0,200.0));
#16=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#14,$,#15,3.0);
#17=IFCMIRROREDPROFILEDEF(.AREA.,$,#12,#16,$);
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let mirrored = processor
            .process(
                &decoder.decode_by_id(17).unwrap(),
                &mut decoder,
                TessellationQuality::Medium,
            )
            .unwrap();

        // Bare mirror of (6,0) is (-6,0). Had the operator (rotate +90 deg,
        // scale 3, translate (100,200)) been applied on top, no point would
        // sit anywhere near it.
        assert!(
            mirrored
                .outer
                .iter()
                .any(|p| (p.x + 6.0).abs() < 1e-9 && p.y.abs() < 1e-9),
            "expected the bare mirror; got {:?}",
            mirrored.outer
        );
        assert!(
            mirrored.outer.iter().all(|p| p.x <= 1e-9 && p.y <= 5.0 + 1e-9),
            "no point may be displaced by the ignored operator; got {:?}",
            mirrored.outer
        );
    }

    // ── trim_polyline / SweptDiskSolid trim-param coverage ────────────────────
    fn approx_eq_p3(a: Point3<f64>, b: Point3<f64>, tol: f64) -> bool {
        (a.x - b.x).abs() < tol && (a.y - b.y).abs() < tol && (a.z - b.z).abs() < tol
    }

    #[test]
    fn test_trim_polyline_full_range() {
        let pts = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 0.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
        ];
        let out = trim_polyline(&pts, 0.0, 1.0);
        assert_eq!(out.len(), 3);
        assert!(approx_eq_p3(out[0], pts[0], 1e-9));
        assert!(approx_eq_p3(out[1], pts[1], 1e-9));
        assert!(approx_eq_p3(out[2], pts[2], 1e-9));
    }

    #[test]
    fn test_trim_polyline_halves() {
        // 3 points evenly spaced from x=0 to x=2; trim to [0, 0.5] should give x ∈ [0, 1]
        let pts = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 0.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
        ];
        let first_half = trim_polyline(&pts, 0.0, 0.5);
        assert_eq!(first_half.len(), 2);
        assert!(approx_eq_p3(first_half[0], Point3::new(0.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(first_half[1], Point3::new(1.0, 0.0, 0.0), 1e-9));

        let second_half = trim_polyline(&pts, 0.5, 1.0);
        assert_eq!(second_half.len(), 2);
        assert!(approx_eq_p3(second_half[0], Point3::new(1.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(second_half[1], Point3::new(2.0, 0.0, 0.0), 1e-9));
    }

    #[test]
    fn test_trim_polyline_strict_interior() {
        // Trim [0.25, 0.75] over 5 evenly-spaced points (params 0, 0.25, 0.5, 0.75, 1)
        // Strict interior: only points at param 0.5 are added; boundaries are lerp'd.
        let pts: Vec<Point3<f64>> = (0..5)
            .map(|i| Point3::new(i as f64, 0.0, 0.0))
            .collect();
        let out = trim_polyline(&pts, 0.25, 0.75);
        // Expected: lerp(0.25)=x=1.0, mid=x=2.0, lerp(0.75)=x=3.0
        assert_eq!(out.len(), 3);
        assert!(approx_eq_p3(out[0], Point3::new(1.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(out[1], Point3::new(2.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(out[2], Point3::new(3.0, 0.0, 0.0), 1e-9));
    }

    #[test]
    fn test_trim_polyline_invalid_range() {
        let pts = vec![Point3::new(0.0, 0.0, 0.0), Point3::new(1.0, 0.0, 0.0)];
        // start >= end
        assert!(trim_polyline(&pts, 0.5, 0.5).is_empty());
        assert!(trim_polyline(&pts, 0.6, 0.4).is_empty());
        // too few points
        assert!(trim_polyline(&pts[..1], 0.0, 1.0).is_empty());
    }

    #[test]
    fn test_trim_polyline_two_points_partial() {
        let pts = vec![Point3::new(0.0, 0.0, 0.0), Point3::new(10.0, 0.0, 0.0)];
        let out = trim_polyline(&pts, 0.3, 0.7);
        assert_eq!(out.len(), 2);
        assert!(approx_eq_p3(out[0], Point3::new(3.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(out[1], Point3::new(7.0, 0.0, 0.0), 1e-9));
    }

    #[test]
    fn test_composite_curve_trim_first_segment_only() {
        // 3-segment composite curve along +Y, each segment 2.0 long
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCCARTESIANPOINT((0.0,4.0,0.0));
#4=IFCCARTESIANPOINT((0.0,6.0,0.0));
#5=IFCPOLYLINE((#1,#2));
#6=IFCPOLYLINE((#2,#3));
#7=IFCPOLYLINE((#3,#4));
#8=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#9=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#6);
#10=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#7);
#11=IFCCOMPOSITECURVE((#8,#9,#10),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(11).unwrap();

        // [0,1] → first segment only → points (0,0,0) and (0,2,0)
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(1.0))
            .unwrap();
        assert_eq!(pts.len(), 2);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 2.0, 0.0), 1e-9));

        // [1,2] → middle segment only
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(1.0), Some(2.0))
            .unwrap();
        assert_eq!(pts.len(), 2);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 2.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 4.0, 0.0), 1e-9));

        // [0,3] → all three segments concatenated (4 points after de-dup)
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(3.0))
            .unwrap();
        assert_eq!(pts.len(), 4);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[3], Point3::new(0.0, 6.0, 0.0), 1e-9));
    }

    #[test]
    fn test_composite_curve_trim_clamps_out_of_range() {
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCPOLYLINE((#1,#2));
#4=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#3);
#5=IFCCOMPOSITECURVE((#4),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(5).unwrap();

        // Negative start clamps to 0
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(-5.0), Some(1.0))
            .unwrap();
        assert_eq!(pts.len(), 2);

        // End beyond num_segments clamps to num_segments
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(99.0))
            .unwrap();
        assert_eq!(pts.len(), 2);

        // start == end → empty
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.5), Some(0.5))
            .unwrap();
        assert!(pts.is_empty());

        // start > end → empty
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.8), Some(0.2))
            .unwrap();
        assert!(pts.is_empty());
    }

    #[test]
    fn test_composite_curve_trim_fractional_multi_segment() {
        // 3-seg polyline along Y at 2.0 each; trim [0.5, 2.5] should yield
        // 2nd half of seg 0 + all of seg 1 + 1st half of seg 2:
        //   y = 1.0, 2.0, 4.0, 5.0
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCCARTESIANPOINT((0.0,4.0,0.0));
#4=IFCCARTESIANPOINT((0.0,6.0,0.0));
#5=IFCPOLYLINE((#1,#2));
#6=IFCPOLYLINE((#2,#3));
#7=IFCPOLYLINE((#3,#4));
#8=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#9=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#6);
#10=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#7);
#11=IFCCOMPOSITECURVE((#8,#9,#10),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(11).unwrap();

        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.5), Some(2.5))
            .unwrap();
        // Expected: lerp into seg0 at 0.5 → y=1, end of seg0/start of seg1 → y=2 (kept once),
        // end of seg1/start of seg2 → y=4 (kept once), lerp into seg2 at 0.5 → y=5
        let ys: Vec<f64> = pts.iter().map(|p| p.y).collect();
        assert_eq!(ys.len(), 4, "got points: {:?}", pts);
        assert!((ys[0] - 1.0).abs() < 1e-9);
        assert!((ys[1] - 2.0).abs() < 1e-9);
        assert!((ys[2] - 4.0).abs() < 1e-9);
        assert!((ys[3] - 5.0).abs() < 1e-9);
    }

    #[test]
    fn test_polyline_trim_first_segment() {
        // 4-point polyline along Y: (0,0,0)→(0,2,0)→(0,4,0)→(0,6,0)
        // Parameter range is [0, 3]. Trim [0,1] = first segment only.
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCCARTESIANPOINT((0.0,4.0,0.0));
#4=IFCCARTESIANPOINT((0.0,6.0,0.0));
#5=IFCPOLYLINE((#1,#2,#3,#4));
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(5).unwrap();

        let pts = processor
            .get_polyline_points_trimmed(&curve, &mut decoder, Some(0.0), Some(1.0))
            .unwrap();
        assert_eq!(pts.len(), 2);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 2.0, 0.0), 1e-9));

        // Trim [1, 2] = middle segment
        let pts = processor
            .get_polyline_points_trimmed(&curve, &mut decoder, Some(1.0), Some(2.0))
            .unwrap();
        assert_eq!(pts.len(), 2);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 2.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 4.0, 0.0), 1e-9));

        // Trim [0.5, 2.5] = half + full + half across 3 segments
        let pts = processor
            .get_polyline_points_trimmed(&curve, &mut decoder, Some(0.5), Some(2.5))
            .unwrap();
        let ys: Vec<f64> = pts.iter().map(|p| p.y).collect();
        assert_eq!(ys.len(), 4, "got points: {:?}", pts);
        assert!((ys[0] - 1.0).abs() < 1e-9);
        assert!((ys[1] - 2.0).abs() < 1e-9);
        assert!((ys[2] - 4.0).abs() < 1e-9);
        assert!((ys[3] - 5.0).abs() < 1e-9);
    }

    #[test]
    fn test_polyline_trim_clamps_and_inverts() {
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCPOLYLINE((#1,#2));
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(3).unwrap();

        // No params → full polyline
        let pts = processor
            .get_polyline_points_trimmed(&curve, &mut decoder, None, None)
            .unwrap();
        assert_eq!(pts.len(), 2);

        // Inverted → empty
        let pts = processor
            .get_polyline_points_trimmed(&curve, &mut decoder, Some(0.8), Some(0.2))
            .unwrap();
        assert!(pts.is_empty());

        // Out-of-range clamps
        let pts = processor
            .get_polyline_points_trimmed(&curve, &mut decoder, Some(-5.0), Some(99.0))
            .unwrap();
        assert_eq!(pts.len(), 2);
    }

    #[test]
    fn test_composite_curve_trim_keeps_non_coincident_junction() {
        // Two segments whose endpoints don't coincide at the boundary
        // (a real-world artefact: model drift, mismatched cartesian points).
        // seg 0: (0,0,0)→(0,2,0); seg 1: (0,2.5,0)→(0,4.5,0).
        // Concatenating segments [0,2] must preserve all 4 distinct points —
        // dropping the first point of seg 1 would erase the gap and bend the
        // directrix.
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCCARTESIANPOINT((0.0,2.5,0.0));
#4=IFCCARTESIANPOINT((0.0,4.5,0.0));
#5=IFCPOLYLINE((#1,#2));
#6=IFCPOLYLINE((#3,#4));
#7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#8=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#6);
#9=IFCCOMPOSITECURVE((#7,#8),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(9).unwrap();

        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(2.0))
            .unwrap();
        assert_eq!(pts.len(), 4, "got points: {:?}", pts);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 0.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 2.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[2], Point3::new(0.0, 2.5, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[3], Point3::new(0.0, 4.5, 0.0), 1e-9));
    }

    #[test]
    fn test_composite_curve_trim_same_sense_false() {
        // Single segment with SameSense=F should reverse before trim.
        // Polyline (0,0,0)→(0,10,0) reversed = (0,10,0)→(0,0,0).
        // Trim [0, 0.3] of reversed → first 30% of reversed → from y=10 to y=7.
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,10.0,0.0));
#3=IFCPOLYLINE((#1,#2));
#4=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#3);
#5=IFCCOMPOSITECURVE((#4),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let schema = IfcSchema::new();
        let processor = ProfileProcessor::new(schema);
        let curve = decoder.decode_by_id(5).unwrap();

        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(0.3))
            .unwrap();
        assert_eq!(pts.len(), 2);
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 10.0, 0.0), 1e-9));
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 7.0, 0.0), 1e-9));
    }

    #[test]
    fn composite_curve_trim_uses_polyline_parent_span_5566() {
        // #5566: a composite's parameter is the running sum of its parents'
        // spans. A 3-point polyline parent spans [0, 2] (one unit per edge,
        // whatever the edge length), so the composite spans [0, 3] and
        // [1, 2.5] is the second polyline edge plus half of the second
        // segment. Unit-per-segment read [1, 2.5] as "all of seg 1 and half
        // of seg 2"; an arc-length reading would cut elsewhere on these
        // unequal edges.
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCCARTESIANPOINT((0.0,5.0,0.0));
#4=IFCCARTESIANPOINT((0.0,9.0,0.0));
#5=IFCPOLYLINE((#1,#2,#3));
#6=IFCPOLYLINE((#3,#4));
#7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#8=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#6);
#9=IFCCOMPOSITECURVE((#7,#8),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let curve = decoder.decode_by_id(9).unwrap();
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(1.0), Some(2.5))
            .unwrap();
        let ys: Vec<f64> = pts.iter().map(|p| p.y).collect();
        assert_eq!(ys.len(), 3, "got points: {pts:?}");
        assert!((ys[0] - 2.0).abs() < 1e-9);
        assert!((ys[1] - 5.0).abs() < 1e-9);
        assert!((ys[2] - 7.0).abs() < 1e-9);
    }

    #[test]
    fn composite_curve_trim_counts_a_reversed_segment_from_its_new_start_5566() {
        // #5566: SameSense=.F. traverses the parent backwards, so the
        // composite's parameter runs from the parent's END. Segment 2 is
        // (0,4)->(0,8) reversed: [1, 1.25] is its first quarter, y 8 -> 7.
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,8.0,0.0));
#3=IFCCARTESIANPOINT((0.0,4.0,0.0));
#5=IFCPOLYLINE((#1,#2));
#6=IFCPOLYLINE((#3,#2));
#7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#8=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.F.,#6);
#9=IFCCOMPOSITECURVE((#7,#8),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let curve = decoder.decode_by_id(9).unwrap();
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(1.0), Some(1.25))
            .unwrap();
        assert_eq!(pts.len(), 2, "got points: {pts:?}");
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 8.0, 0.0), 1e-9), "{pts:?}");
        assert!(approx_eq_p3(pts[1], Point3::new(0.0, 7.0, 0.0), 1e-9), "{pts:?}");
    }

    #[test]
    fn composite_curve_trim_survives_a_parent_the_analytic_reader_rejects_5566() {
        // A negative circle Radius: the sampler draws it, the stricter
        // analytic reader errors. The span is then unknown and the
        // composite is swept whole; the solid must not fail.
        let content = r#"
#1=IFCCARTESIANPOINT((0.0,0.0,0.0));
#2=IFCCARTESIANPOINT((0.0,2.0,0.0));
#3=IFCPOLYLINE((#1,#2));
#4=IFCDIRECTION((0.0,0.0,1.0));
#5=IFCDIRECTION((1.0,0.0,0.0));
#6=IFCAXIS2PLACEMENT3D(#2,#4,#5);
#7=IFCCIRCLE(#6,-1.0);
#8=IFCTRIMMEDCURVE(#7,(IFCPARAMETERVALUE(0.0)),(IFCPARAMETERVALUE(1.0)),.T.,.PARAMETER.);
#9=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#3);
#10=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#8);
#11=IFCCOMPOSITECURVE((#9,#10),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let curve = decoder.decode_by_id(11).unwrap();
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(0.5))
            .expect("an unreadable span must not fail the directrix");
        assert!(pts.len() > 2, "{pts:?}");
    }

    #[test]
    fn composite_curve_trim_with_unsupported_parent_span_sweeps_whole_curve_5566() {
        // An IfcIndexedPolyCurve parent has no span the analytic reader
        // supports, so the composite has no well-defined parameter: the
        // whole directrix is swept instead of guessing a unit span.
        let content = r#"
#1=IFCCARTESIANPOINTLIST3D(((0.0,0.0,0.0),(0.0,2.0,0.0),(0.0,4.0,0.0)));
#2=IFCINDEXEDPOLYCURVE(#1,$,.F.);
#3=IFCCARTESIANPOINT((0.0,4.0,0.0));
#4=IFCCARTESIANPOINT((0.0,6.0,0.0));
#5=IFCPOLYLINE((#3,#4));
#6=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#2);
#7=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#5);
#8=IFCCOMPOSITECURVE((#6,#7),.F.);
"#;
        let mut decoder = EntityDecoder::new(content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        let curve = decoder.decode_by_id(8).unwrap();
        let pts = processor
            .get_composite_curve_points_trimmed(&curve, &mut decoder, Some(0.0), Some(0.5))
            .unwrap();
        assert!(approx_eq_p3(pts[0], Point3::new(0.0, 0.0, 0.0), 1e-9), "{pts:?}");
        assert!(approx_eq_p3(*pts.last().unwrap(), Point3::new(0.0, 6.0, 0.0), 1e-9), "{pts:?}");
    }

    // A negative Thickness / WebThickness on a parametric L/U/T/C/Z profile is
    // schema-invalid (IfcPositiveLengthMeasure) and (for L/U/T) previously panicked
    // f64::clamp (release too) via a negative fillet-radius bound. All are now
    // rejected as an Err at read time (element skipped), never a panic and never
    // mirrored/self-intersecting garbage.
    #[test]
    fn negative_profile_thickness_errors_not_panics() {
        let bad = [
            "#1=IFCLSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,-10.,$,$,$,$,$);\n",
            "#1=IFCUSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,-10.,12.,$,$,$);\n",
            "#1=IFCTSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,-10.,12.,$,$,$,$,$);\n",
            "#1=IFCCSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,-10.,20.,$);\n",
            "#1=IFCZSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,-10.,12.,$,$);\n",
        ];
        for content in bad {
            let mut decoder = EntityDecoder::new(content);
            let processor = ProfileProcessor::new(IfcSchema::new());
            let entity = decoder.decode_by_id(1).unwrap();
            let result = processor.process(&entity, &mut decoder, TessellationQuality::Medium);
            assert!(result.is_err(), "expected Err for malformed profile: {content}");
        }
        // A well-formed L-shape still processes fine (validation is not over-eager).
        let mut decoder = EntityDecoder::new("#1=IFCLSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,10.,$,$,$,$,$);\n");
        let processor = ProfileProcessor::new(IfcSchema::new());
        let entity = decoder.decode_by_id(1).unwrap();
        assert!(processor
            .process(&entity, &mut decoder, TessellationQuality::Medium)
            .is_ok());
    }

    // Issue #1809: at Low/Lowest the parametric steel-section fillet and edge
    // radii collapse to sharp corners — a filleted I-section costs the same 12
    // outline vertices as an unfilleted one, cutting the cross-section triangle
    // count on slender members where the root fillet is sub-pixel anyway.
    #[test]
    fn steel_fillets_drop_to_sharp_corners_below_medium() {
        // ISSUE_021 W180 I-beam with FilletRadius 15 (same fixture as
        // `test_i_shape_honours_fillet_radius`).
        const I_BEAM: &str = "#1=IFCISHAPEPROFILEDEF(.AREA.,$,$,180.,171.,6.,9.5,15.,$,$);\n";
        for q in [TessellationQuality::Low, TessellationQuality::Lowest] {
            let profile = process_content_at(I_BEAM, 1, q);
            assert_eq!(
                profile.outer.len(),
                12,
                "{q:?} I-shape should be the 12-point sharp section"
            );
            // Sharp section area (closed form): 180·171 − (180−6)·(171−2·9.5).
            let expected = 180.0 * 171.0 - 174.0 * 152.0;
            let area = outer_area(&profile);
            assert!(
                (area - expected).abs() < 1e-6,
                "{q:?} sharp I area {area:.3} vs {expected:.3}"
            );
            // Fillets are interior, so the bbox is the nominal section either way.
            let (mnx, mny, mxx, mxy) = outer_bbox(&profile);
            assert!((mxx - mnx - 180.0).abs() < 1e-6 && (mxy - mny - 171.0).abs() < 1e-6);
        }
    }

    // Medium and above are untouched by #1809 — the arcs must stay byte-identical
    // to the pre-change output, which is the `TessellationQuality` identity
    // invariant the whole enum rests on.
    #[test]
    fn steel_fillets_unchanged_at_medium_and_above() {
        const I_BEAM: &str = "#1=IFCISHAPEPROFILEDEF(.AREA.,$,$,180.,171.,6.,9.5,15.,$,$);\n";
        let medium = process_content_at(I_BEAM, 1, TessellationQuality::Medium);
        assert!(
            medium.outer.len() > 12,
            "Medium must keep the fillet arcs, got {} points",
            medium.outer.len()
        );
        for q in [TessellationQuality::High, TessellationQuality::Highest] {
            let profile = process_content_at(I_BEAM, 1, q);
            assert_eq!(profile.outer.len(), medium.outer.len(), "{q:?} vertex count");
            for (a, b) in profile.outer.iter().zip(medium.outer.iter()) {
                assert_eq!((a.x, a.y), (b.x, b.y), "{q:?} must be byte-identical to Medium");
            }
        }
    }

    // Profiles carrying several independent radii collapse all of them together,
    // leaving the plain sharp corner counts: L = 6, U = 8, T = 8. The L-shape
    // separates FilletRadius (concave root) from EdgeRadius (convex toes), and
    // the T-shape splits its edge radius into flange and web variants, so this
    // covers the mixed concave/convex cases the I-shape alone does not.
    #[test]
    fn asymmetric_steel_radii_drop_together_below_medium() {
        let cases = [
            // Depth 100, Width 80, Thickness 10, FilletRadius 12, EdgeRadius 8.
            ("#1=IFCLSHAPEPROFILEDEF(.AREA.,$,$,100.,80.,10.,12.,8.,$,$,$);\n", 6),
            // Depth 200, FlangeWidth 80, Web 10, Flange 12, Fillet 12, Edge 6.
            ("#1=IFCUSHAPEPROFILEDEF(.AREA.,$,$,200.,80.,10.,12.,12.,6.,$,$);\n", 8),
            // Depth 200, FlangeWidth 100, Web 10, Flange 15, Fillet 12,
            // FlangeEdgeRadius 6, WebEdgeRadius 4.
            ("#1=IFCTSHAPEPROFILEDEF(.AREA.,$,$,200.,100.,10.,15.,12.,6.,4.,$,$);\n", 8),
        ];
        for (content, sharp_points) in cases {
            for q in [TessellationQuality::Low, TessellationQuality::Lowest] {
                let profile = process_content_at(content, 1, q);
                assert_eq!(
                    profile.outer.len(),
                    sharp_points,
                    "{q:?} expected {sharp_points} sharp points for {content}"
                );
            }
            assert!(
                process_content(content, 1).outer.len() > sharp_points,
                "Medium must still round {content}"
            );
        }
    }

    #[test]
    fn asymmetric_bottom_flange_follows_the_declared_schema_13373() {
        for schema in ["IFC2X3", "IFC4X1", "IFC4X3"] {
            let data = format!(
                "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
                 #1=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,8.,12.,$,150.,18.,$);\n\
                 #2=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,8.,12.,$,150.,$,$);\n\
                 ENDSEC;\nEND-ISO-10303-21;"
            );
            for (id, upper_inset) in [(1, 132.), (2, 138.)] {
                let profile = process_content(&data, id);
                let points = &profile.outer;
                assert_eq!(points.len(), 12, "{schema} #{id}");
                assert_eq!(points[0], Point2::new(-100., -150.));
                assert_eq!(points[2], Point2::new(100., -138.));
                assert_eq!(points[4], Point2::new(4., upper_inset));
                assert_eq!(points[6], Point2::new(75., 150.));
            }
        }
    }

#[test]
fn asymmetric_roots_and_invalid_dimensions_13783() {
    for (schema, width, thickness) in [
        ("IFC2X3", "OverallWidth", "FlangeThickness"),
        ("IFC4", "BottomFlangeWidth", "BottomFlangeThickness"),
    ] {
        let content = format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n\
            #1=IFCISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,20.);\n\
            #2=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,20.,200.,15.,20.);\n\
            #3=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,20.,150.,15.,$);\n\
            #4=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,$,300.,10.,15.,$,150.,15.,$);\n\
            #5=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,$,$,150.,15.,$);\n\
            #6=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,150.,15.,$,150.,15.,$);\n\
            #7=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,100.,300.,101.,15.,$,150.,15.,$);\n\
            #8=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,0.,$,150.,15.,$);\n\
            #9=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,$,150.,-1.,$);\n\
            #10=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,$,150.,'bad',$);\n\
            #11=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,$,150.,15.,-2.);\n\
            #12=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,$,150.,15.,20.);\n\
            #13=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,60.,10.,15.,100.,150.,15.,$);\n\
            #14=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,-1.,150.,15.,$);\n\
            #15=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,$,150.,0.,$);\n\
            ENDSEC;\nEND-ISO-10303-21;");
        let rounded = process_content(&content, 2);
        assert!(rounded.outer.len() > 12);
        assert_eq!(rounded.outer, process_content(&content, 1).outer);
        // An omitted TopFlangeFilletRadius. IFC2X3: "If not given, the value of
        // the inherited FilletRadius attribute applies to both, the top and
        // bottom fillet." IFC4: "0 if sharp-edged, omitted if unknown" (#16108).
        let bottom = process_content(&content, 3);
        assert_eq!(bottom.outer.contains(&Point2::new(5., 135.)), schema == "IFC4");
        assert!(!bottom.outer.contains(&Point2::new(5., -135.)));
        let top = process_content(&content, 12);
        assert!(!top.outer.contains(&Point2::new(5., 135.)));
        assert!(top.outer.contains(&Point2::new(5., -135.)));
        assert_eq!(process_content_at(&content, 2, TessellationQuality::Low).outer.len(), 12);

        // The clear web is 30 units. An oversized bottom root must round
        // up to the top junction without crossing it or reverting to sharp.
        let clamped = process_content(&content, 13);
        assert!(clamped.outer.len() > 12);
        assert!(!clamped.outer.contains(&Point2::new(5., -15.)));
        let radius = if schema == "IFC2X3" { "FilletRadius" } else { "BottomFlangeFilletRadius" };
        let mut decoder = EntityDecoder::new(&content);
        let processor = ProfileProcessor::new(IfcSchema::new());
        for (id, name) in [(4, width), (5, thickness), (6, "WebThickness"),
                           (7, "WebThickness"), (8, thickness), (9, "TopFlangeThickness"),
                           (10, "TopFlangeThickness"), (11, "TopFlangeFilletRadius"),
                           (14, radius), (15, "TopFlangeThickness")] {
            let profile = decoder.decode_by_id(id).unwrap();
            let err = processor.process(&profile, &mut decoder, TessellationQuality::Medium).unwrap_err();
            assert!(err.to_string().contains(name), "{schema} #{id}: {err}");
            assert_eq!(decoder.take_refused_record_ids(), vec![id]);
        }
    }
}

/// Pin five-schema + undeclared-schema equivalence between
/// `decoder.slot(IfcAsymmetricIShapeProfileDef::BOTTOM_FLANGE_EDGE_RADIUS)`
/// and `decoder.attribute_index("IfcAsymmetricIShapeProfileDef", "BottomFlangeWidth")`,
/// including when the record omits the edge-radius value (`$`).
#[test]
fn asymmetric_i_edge_radius_slot_matches_bottom_flange_width_across_schemas() {
    use ifc_lite_core::slot::IfcAsymmetricIShapeProfileDef as Shape;

    let cases: &[(&str, Option<&str>, bool, &str)] = &[
        ("IFC2X3", Some("IFC2X3"), false, "OverallWidth"),
        ("IFC4", Some("IFC4"), true, "BottomFlangeWidth"),
        ("IFC4X1", Some("IFC4X1"), true, "BottomFlangeWidth"),
        ("IFC4X2", Some("IFC4X2"), true, "BottomFlangeWidth"),
        ("IFC4X3", Some("IFC4X3_ADD2"), true, "BottomFlangeWidth"),
        ("undeclared", None, true, "BottomFlangeWidth"),
        ("unknown", Some("NOT_A_SCHEMA"), true, "BottomFlangeWidth"),
    ];
    let processor = ProfileProcessor::new(IfcSchema::new());
    for &(label, schema, expect_ifc4_names, expected_width_name) in cases {
        let header_schema = match schema {
            Some(s) => format!("FILE_SCHEMA(('{s}'));\n"),
            None => String::new(),
        };
        // #1 omits BottomFlangeEdgeRadius (`$`) and has a valid profile.
        // #2 omits both BottomFlangeWidth/OverallWidth and BottomFlangeEdgeRadius (`$`)
        //    so the error message proves schema-name selection independent of radius presence.
        let content = format!(
            "ISO-10303-21;\nHEADER;\n{header_schema}ENDSEC;\nDATA;\n\
             #1=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,200.,300.,10.,15.,$,150.,15.,$,$,$,$,$);\n\
             #2=IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,$,$,300.,10.,15.,$,150.,15.,$,$,$,$,$);\n\
             ENDSEC;\nEND-ISO-10303-21;\n"
        );
        let mut decoder = EntityDecoder::new(&content);
        let via_slot = decoder.slot(Shape::BOTTOM_FLANGE_EDGE_RADIUS).is_some();
        let via_registry = decoder
            .attribute_index("IfcAsymmetricIShapeProfileDef", "BottomFlangeWidth")
            .is_some();
        assert_eq!(via_slot, expect_ifc4_names, "{label}: slot presence");
        assert_eq!(via_slot, via_registry, "{label}: slot vs registry parity");

        let valid = decoder.decode_by_id(1).unwrap();
        let profile = processor
            .process(&valid, &mut decoder, TessellationQuality::Medium)
            .expect(label);
        assert_eq!(profile.outer.len(), 12, "{label}: valid omitted-radius profile");

        let invalid = decoder.decode_by_id(2).unwrap();
        let err = processor
            .process(&invalid, &mut decoder, TessellationQuality::Medium)
            .unwrap_err();
        assert!(
            err.to_string().contains(expected_width_name),
            "{label}: expected {expected_width_name} in {err}"
        );
    }
}
