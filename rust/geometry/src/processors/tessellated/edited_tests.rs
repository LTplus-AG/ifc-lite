// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A face set, its points or its faces edited in memory must mesh like a file
//! that says the same. The raw-byte readers used the file's old record.

use super::{read_point_list_f64, PolygonalFaceSetProcessor, TriangulatedFaceSetProcessor};
use crate::router::GeometryProcessor;
use crate::TessellationQuality::Medium;
use ifc_lite_core::{EntityDecoder, IfcSchema};
use rustc_hash::FxHashMap;
use std::sync::Arc;

const POINTS: &str = "#1=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(10.,0.,0.),(0.,10.,0.),(0.,0.,10.)));\n";
const TRIANGLES: &str = "#2=IFCTRIANGULATEDFACESET(#1,$,.F.,((1,2,3)),$);\n";
const POLYGONS: &str = "#3=IFCPOLYGONALFACESET(#1,.F.,(#10),$);\n#10=IFCINDEXEDPOLYGONALFACE((1,2,3));\n";

type Meshes = Vec<(Vec<f32>, Vec<u32>)>;

/// Both face sets, each with and without an offset taken from its points.
fn meshes(decoder: &mut EntityDecoder) -> Meshes {
    let schema = IfcSchema::new();
    let (triangles, polygons) = (TriangulatedFaceSetProcessor::new(), PolygonalFaceSetProcessor::new());
    let face_sets: [(u32, &dyn GeometryProcessor); 2] = [(2, &triangles), (3, &polygons)];
    let mut out = Vec::new();
    for (id, processor) in face_sets {
        let entity = decoder.decode_by_id(id).expect("face set decodes");
        let plain = processor.process(&entity, decoder, &schema, Medium);
        let moved = processor.process_in_rtc_frame(&entity, decoder, &schema, Medium, (1., 2., 3.));
        for mesh in [plain, moved.expect("the offset is applied")] {
            let mesh = mesh.expect("face set meshes");
            assert!(!mesh.indices.is_empty(), "#{id}");
            out.push((mesh.positions, mesh.indices));
        }
    }
    out
}

#[test]
fn an_edited_face_set_meshes_like_a_file_that_says_the_same() {
    let file = format!("{POINTS}{TRIANGLES}{POLYGONS}");
    let before = meshes(&mut EntityDecoder::new(&file));
    // The edited record, what it says now, and which of the four meshes it changes.
    let cases = [
        (1, "(10.,0.,0.)", "(20.,0.,0.)", [true, true, true, true]),
        (2, "((1,2,3))", "((1,2,4))", [true, true, false, false]),
        (10, "((1,2,3))", "((1,2,4))", [false, false, true, true]),
    ];
    for (id, old, new, changes) in cases {
        let head = format!("#{id}=");
        let record = file.lines().find(|line| line.starts_with(&head)).expect("the record");
        let rewritten = file.replace(record, &record.replace(old, new));
        let mut rewritten = EntityDecoder::new(&rewritten);
        let expected = meshes(&mut rewritten);
        let changed: [bool; 4] = std::array::from_fn(|i| expected[i] != before[i]);
        assert_eq!(changed, changes, "#{id}: the edit shows");

        let mut edited = EntityDecoder::new(&file);
        let entity = Arc::new(rewritten.decode_by_id(id).expect("the edit decodes"));
        edited.inject_shared_cache(&FxHashMap::from_iter([(id, entity)]));
        assert_eq!(meshes(&mut edited), expected, "#{id}");
        let points = read_point_list_f64(&mut edited, 1).expect("points read");
        assert_eq!(points, read_point_list_f64(&mut rewritten, 1).expect("points read"), "#{id}");
    }
}
