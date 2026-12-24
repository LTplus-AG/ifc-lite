// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where a model's geometry sits must be judged from the entities as edited:
//! an edited model answers like a file that says the same.
use super::sample_window::MAX_SAMPLES;
use super::*;
use rustc_hash::FxHashMap;
use std::sync::Arc;

const FILE: &str = "\
#1=IFCCARTESIANPOINTLIST3D(((1000.,0.,0.),(1010.,0.,0.),(1000.,10.,0.)));
#2=IFCTRIANGULATEDFACESET(#1,$,.F.,((1,2,3)),$);
#3=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#2));
#4=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));
#5=IFCCARTESIANPOINT((500000.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCLOCALPLACEMENT($,#6);
#8=IFCBUILDINGSTOREY('g',$,$,$,$,#7,$,$,.ELEMENT.,0.);
";

/// `FILE` with `old` replaced in record `id`, as an edit and as a file.
fn with_edit<T>(id: u32, old: &str, new: &str, read: impl Fn(&mut EntityDecoder) -> T) -> (T, T, T) {
    let text = FILE.replace(old, new);
    assert_ne!(text, FILE);
    with_text(id, FILE, &text, |_, decoder| read(decoder))
}

/// `read` of `file`, of `file` with record `id` edited to what `text` says,
/// and of `text`. `read` gets the bytes its decoder is over.
fn with_text<T>(id: u32, file: &str, text: &str, read: impl Fn(&[u8], &mut EntityDecoder) -> T) -> (T, T, T) {
    let mut rewritten = EntityDecoder::new(text);
    let entity = Arc::new(rewritten.decode_by_id(id).expect("the edit decodes"));
    let mut edited = EntityDecoder::new(file);
    edited.inject_shared_cache(&FxHashMap::from_iter([(id, entity)]));
    let (old, new) = (file.as_bytes(), text.as_bytes());
    (read(old, &mut EntityDecoder::new(file)), read(old, &mut edited), read(new, &mut rewritten))
}

/// Points moved 5 000 km out must be rebased by where they are now: centred on
/// where they were, both ends of the 0.125 m edge narrow to one `f32`.
#[test]
fn points_edited_far_away_keep_their_short_edge() {
    fn mesh(decoder: &mut EntityDecoder) -> (Vec<f32>, [f64; 3]) {
        let mut router = GeometryRouter::with_scale_and_local_frame(1.0, true);
        router.set_rtc_offset((1., 0., 0.));
        let item = decoder.decode_by_id(2).expect("the face set decodes");
        let mesh = router.process_representation_item(&item, decoder).expect("the face set meshes");
        (mesh.positions, mesh.origin)
    }
    let near = "(1000.,0.,0.),(1010.,0.,0.),(1000.,10.,0.)";
    let far = "(5000000.,0.,0.),(5000000.125,0.,0.),(5000000.,1.,0.)";
    let (before, edited, file) = with_edit(1, near, far, mesh);
    assert_ne!(before, file);
    assert_eq!(edited, file);
    let xs: Vec<f32> = edited.0.chunks_exact(3).map(|point| point[0]).collect();
    let width = xs.iter().copied().fold(f32::MIN, f32::max) - xs.iter().copied().fold(f32::MAX, f32::min);
    assert_eq!(width, 0.125);
}

/// The whole-file window samples the products of the edited model: one that
/// moved, one that was something else, and one the file does not have.
#[test]
fn the_file_window_samples_edited_products() {
    let placed = "\
#10=IFCCARTESIANPOINT((2000.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#20=IFCBUILDINGELEMENTPROXY('p',$,$,$,$,#12,#4,$,$);
";
    let file = format!("{FILE}{placed}");
    fn sample(content: &[u8], decoder: &mut EntityDecoder) -> Option<(f64, f64, f64)> {
        GeometryRouter::new().detect_rtc_anchor_for_file(content, decoder)
    }
    let (before, edited, moved) = with_text(20, &file, &file.replace("$,#12,#4", "$,#7,#4"), sample);
    assert_eq!((before, moved), (Some((2000., 0., 0.)), Some((500000., 0., 0.))));
    assert_eq!(edited, moved);

    let retyped = file.replace("#20=IFCBUILDINGELEMENTPROXY('p',$,$,$,$,#12,#4,$,$);", "#20=IFCDIRECTION((1.,0.));");
    let (_, edited, gone) = with_text(20, &file, &retyped, sample);
    assert_eq!((edited, gone), (None, None));
    let (_, edited, back) = with_text(20, &retyped, &file, sample);
    assert_eq!((edited, back), (before, before));

    let added = format!("{retyped}#30=IFCBUILDINGELEMENTPROXY('q',$,$,$,$,#12,#4,$,$);\n");
    let (_, edited, one) = with_text(30, &retyped, &added, sample);
    assert_eq!((edited, one), (before, before));
}

/// The window ends at its 50th usable product, also among added ones: the next
/// one, whose placement a strict decoder refuses, is not looked at.
#[test]
fn the_file_window_reads_no_added_product_past_its_end() {
    let placed = "\
#10=IFCCARTESIANPOINT((2000.,0.,0.));
#11=IFCAXIS2PLACEMENT3D(#10,$,$);
#12=IFCLOCALPLACEMENT($,#11);
#13=IFCCARTESIANPOINT((1.E400,0.,0.));
#14=IFCAXIS2PLACEMENT3D(#13,$,$);
#15=IFCLOCALPLACEMENT($,#14);
";
    let added = "\
#200=IFCBUILDINGELEMENTPROXY('p',$,$,$,$,#12,#4,$,$);
#201=IFCBUILDINGELEMENTPROXY('q',$,$,$,$,#15,#4,$,$);
";
    fn read(content: &str, decoder: &mut EntityDecoder) -> (Option<(f64, f64, f64)>, bool) {
        let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(content.as_bytes(), decoder);
        (anchor, decoder.refused_records() > 0)
    }
    for (in_file, refused) in [(MAX_SAMPLES - 1, false), (MAX_SAMPLES - 2, true)] {
        let products: String =
            (0..in_file).map(|i| format!("#{}=IFCBUILDINGELEMENTPROXY('p',$,$,$,$,#12,#4,$,$);\n", 100 + i)).collect();
        let file = format!("{FILE}{placed}{products}");
        let text = format!("{file}{added}");
        let mut source = EntityDecoder::new(&text);
        let edits = FxHashMap::from_iter([200, 201].map(|id| (id, Arc::new(source.decode_by_id(id).expect("the edit decodes")))));
        let mut edited = EntityDecoder::new(&file).with_strict_reals();
        edited.inject_shared_cache(&edits);
        let mut rewritten = EntityDecoder::new(&text).with_strict_reals();
        let expected = read(&text, &mut rewritten);
        assert_eq!(expected.1, refused, "{in_file} products in the file");
        assert_eq!(read(&file, &mut edited), expected, "{in_file} products in the file");
    }
}

#[test]
fn an_edited_point_list_moves_the_anchor_of_its_face_set() {
    let (before, edited, file) = with_edit(1, "(1010.,0.,0.)", "(3000.,0.,0.)", |decoder| {
        let item = decoder.decode_by_id(2).expect("the face set decodes");
        GeometryRouter::new().representation_item_anchor_meters(&item, decoder)
    });
    assert_eq!(before, Some((1005., 5., 0.)));
    assert_eq!(file, Some((2000., 5., 0.)));
    assert_eq!(edited, file);
}

#[test]
fn a_storey_edited_to_have_a_shape_is_sampled() {
    let (before, edited, file) = with_edit(8, "#7,$,$,.ELEMENT.", "#7,#4,$,.ELEMENT.", |decoder| {
        GeometryRouter::new().sample_rtc_anchor_for_ids(&[8], decoder)
    });
    assert_eq!(before, (None, 0), "a storey without a shape is no geometry");
    assert_eq!(file.1, 1);
    assert_eq!(edited, file);
}
