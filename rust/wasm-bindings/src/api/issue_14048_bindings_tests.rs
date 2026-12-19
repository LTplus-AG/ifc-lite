// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048 (packet C268) regressions for `api` binding modules whose own
//! declarations sit behind feature cfgs the changed-test oracle cannot
//! attribute. Wired from `gpu_meshes/c4_11a_tests.rs` on a plain
//! `#[cfg(test)]` chain, and written against entry points main already has,
//! so reverting the production files still compiles and runs these.

#[cfg(feature = "core")]
mod alignment {
    use crate::api::alignment_lines::extract_alignment_line_vertices;
    use ifc_lite_processing::MeshFrame;

    fn alignments_on_one_axis(far: &str, count: usize) -> String {
        let mut content = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
             FILE_SCHEMA(('IFC4X1'));\nENDSEC;\nDATA;\n#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCCARTESIANPOINT(({far},0.,0.));\n#3=IFCPOLYLINE((#1,#2));\n"
        );
        for i in 0..count {
            content.push_str(&format!("#{}=IFCALIGNMENT('{i:022}',$,'A',$,$,$,$,#3,$);\n", 10 + i));
        }
        content.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
        content
    }

    /// Alignments that share one long axis are one short line each in the file
    /// but sampled `MAX_SAMPLES` times apiece. 400 of them on a 100 km axis
    /// must stay inside the file-wide budget of 1,000,000 segments (two
    /// vertices each) while every alignment is still drawn end to end.
    #[test]
    fn issue_14048_alignment_samples_share_one_file_budget() {
        let verts = extract_alignment_line_vertices(&alignments_on_one_axis("100000.", 400), Some(MeshFrame::RawIfc));
        let vertices = verts.len() / 3;
        assert!(vertices > 0, "the alignments must still draw");
        assert!(vertices <= 2 * 1_000_000, "{vertices} vertices exceed the file-wide segment budget");
        assert_eq!(vertices % 400, 0, "every alignment is sampled with the same share");
        let last_x = verts[verts.len() - 3];
        assert!((last_x - 100_000.0).abs() < 1.0, "the last alignment must reach the axis end, got {last_x}");
    }

    /// A sample beyond f32 range must not reach the overlay buffer as `inf`.
    #[test]
    fn issue_14048_alignment_samples_outside_f32_range_are_dropped() {
        let verts = extract_alignment_line_vertices(&alignments_on_one_axis("1.E39", 1), Some(MeshFrame::RawIfc));
        assert!(!verts.is_empty(), "samples inside f32 range still draw");
        assert_eq!((verts.len() / 3) % 2, 0, "line-list pairs stay paired");
        assert!(verts.iter().all(|v| v.is_finite()), "a non-finite vertex reached the overlay");
    }
}

#[cfg(feature = "appearance")]
mod appearance {
    use crate::api::appearance::decode_request;
    use ifc_lite_processing::appearance::{AnnotationPlaneRequest, CapturedMeshRequest};

    #[test]
    fn issue_14048_annotation_plane_requests_name_their_own_operation() {
        let Err(invalid) = decode_request::<AnnotationPlaneRequest>("{") else { panic!("truncated JSON is refused") };
        assert!(invalid.starts_with("Invalid annotation plane request: "), "{invalid}");
        let Err(oversized) = decode_request::<AnnotationPlaneRequest>(&" ".repeat(256 * 1024 + 1)) else {
            panic!("an oversized request is refused")
        };
        assert!(oversized.starts_with("Annotation plane request exceeds"), "{oversized}");
    }

    /// Captured meshes keep their own 64 MiB request ceiling through the shared
    /// decoder: a request past the 256 KiB appearance budget is parsed, not refused.
    #[test]
    fn issue_14048_captured_mesh_requests_keep_their_ceiling_and_name() {
        let Err(parsed) = decode_request::<CapturedMeshRequest>(&" ".repeat(256 * 1024 + 1)) else {
            panic!("whitespace is not a request")
        };
        assert!(parsed.starts_with("Invalid captured mesh request: "), "{parsed}");
    }
}
