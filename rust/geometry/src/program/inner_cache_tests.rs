// SPDX-License-Identifier: MPL-2.0
//! Item-cache publication happens only at validated acceptance, and a shared
//! hit skips the selected processor entirely.
use crate::program::GeometryProgram;
use crate::{GeometryProcessor, GeometryRouter, Mesh, Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use std::{cell::Cell, rc::Rc, sync::Arc};

const EXTRUSION: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);\
    #3=IFCDIRECTION((0.,0.,1.));#4=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,2.);\
    #5=IFCEXTRUDEDAREASOLID(#4,#2,#3,3.);";

struct Counted { calls: Rc<Cell<u32>> }
impl GeometryProcessor for Counted {
    fn process(&self, item: &DecodedEntity, decoder: &mut EntityDecoder, schema: &IfcSchema,
        quality: TessellationQuality) -> Result<Mesh> {
        self.calls.set(self.calls.get() + 1);
        crate::processors::ExtrudedAreaSolidProcessor::new(schema.clone()).process(item, decoder, schema, quality)
    }
    fn supported_types(&self) -> Vec<IfcType> { vec![IfcType::IfcExtrudedAreaSolid] }
}

fn counted_router(cache: &crate::ItemDedupCache) -> (GeometryRouter, Rc<Cell<u32>>) {
    let calls = Rc::new(Cell::new(0));
    let mut router = GeometryRouter::new();
    router.enable_content_dedup_shared(Arc::clone(cache));
    router.register(Box::new(Counted { calls: Rc::clone(&calls) }));
    (router, calls)
}

#[test]
fn miss_publishes_at_accepted_hash_and_a_shared_hit_skips_the_processor() {
    let cache = GeometryRouter::new_dedup_cache();
    let mut decoder = EntityDecoder::new(EXTRUSION);
    let item = decoder.decode_by_id(5).unwrap();
    let (first, first_calls) = counted_router(&cache);
    let mut program = GeometryProgram::representation_item(&item, first.rtc_offset());
    let mut published_at = None;
    let mut steps = 0;
    while let Some(request) = program.request().unwrap() {
        let reply = program.execute(request, &first, &mut decoder).unwrap();
        // Publication capability stays in the controller until acceptance:
        // a reply refused for a foreign router publishes nothing.
        let reply = match program.accept(reply, &GeometryRouter::new()) {
            Err(rejected) => rejected.reply,
            Ok(()) => panic!("a foreign router cannot accept cache work"),
        };
        assert_eq!(first.dedup_unique_count(), 0, "no publication before acceptance");
        program.accept(reply, &first).ok().unwrap();
        steps += 1;
        if published_at.is_none() && first.dedup_unique_count() == 1 {
            published_at = Some(steps);
        }
    }
    let miss = program.finish().unwrap();
    assert_eq!(first_calls.get(), 1);
    assert_eq!(published_at, Some(steps), "the accepted final hash step publishes");

    let (second, second_calls) = counted_router(&cache);
    let hit = second.process_representation_item(&item, &mut decoder).unwrap();
    assert_eq!(second_calls.get(), 0, "a shared hit never reaches the processor");
    assert_eq!(hit.positions, miss.positions);
    assert_eq!(hit.normals, miss.normals);
    assert_eq!(hit.indices, miss.indices);
    let rep = |mesh: &Mesh| mesh.instance_meta.as_ref().map(|meta| meta.rep_identity);
    assert_eq!(rep(&hit), rep(&miss));
    let (min, max) = hit.bounds();
    assert_eq!([max.x - min.x, max.y - min.y, max.z - min.z], [1., 2., 3.]);
}

#[test]
fn failed_item_is_never_published() {
    let cache = GeometryRouter::new_dedup_cache();
    // A zero-depth extrusion is refused by its processor.
    let source = EXTRUSION.replace(",3.);", ",0.);");
    let mut decoder = EntityDecoder::new(&source);
    let item = decoder.decode_by_id(5).unwrap();
    let (router, calls) = counted_router(&cache);
    let result = router.process_representation_item(&item, &mut decoder);
    assert_eq!(calls.get(), 1);
    assert!(result.is_err() || result.as_ref().is_ok_and(Mesh::is_empty));
    assert_eq!(router.dedup_unique_count(), 0);
}

// #13915: two differently placed occurrences of a hollow pipe. A translation
// at the map origin and a rotation at the second target expose caching after
// either bake. The polyline is read only by the swept disk constructor.
const PIPE: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((1.,0.,0.));\
    #3=IFCAXIS2PLACEMENT3D(#2,$,$);#4=IFCCARTESIANPOINT((3.,0.,0.));\
    #5=IFCPOLYLINE((#2,#4));#6=IFCSWEPTDISKSOLID(#5,0.1,0.08,$,$);\
    #7=IFCSHAPEREPRESENTATION($,'Body','AdvancedSweptSolid',(#6));\
    #8=IFCREPRESENTATIONMAP(#3,#7);#9=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\
    #10=IFCMAPPEDITEM(#8,#9);#11=IFCCARTESIANPOINT((10.,20.,30.));\
    #12=IFCDIRECTION((0.,1.,0.));#13=IFCDIRECTION((-1.,0.,0.));\
    #14=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#12,#13,#11,2.,$);#15=IFCMAPPEDITEM(#8,#14);";

fn flat_occurrence(router: &GeometryRouter, decoder: &mut EntityDecoder, id: u32) -> Mesh {
    let item = decoder.decode_by_id(id).unwrap();
    let mut parts = GeometryProgram::styled_item(
        &item, crate::SubMeshCollection::new(), false, None, router.rtc_offset(),
    ).drain_styled_parts(router, decoder).unwrap().parts;
    assert_eq!(parts.len(), 1);
    let part = parts.pop().unwrap();
    assert_eq!(part.occurrences, [id]);
    assert_eq!(part.sub.geometry_id, 6);
    part.sub.mesh
}

fn flat_router(cache: &crate::ItemDedupCache) -> GeometryRouter {
    let mut router = GeometryRouter::new();
    router.enable_content_dedup_shared(Arc::clone(cache));
    router
}

fn seeded(source: &str) -> EntityDecoder<'_> {
    let mut decoder = EntityDecoder::new(source).with_strict_reals();
    decoder.seed_unit_scales(1., 1.);
    decoder
}

#[test]
fn issue_13915_flat_source_is_tessellated_once_across_batches_before_mapping() {
    let cache = GeometryRouter::new_dedup_cache();
    let mut first = seeded(PIPE);
    let original = flat_occurrence(&flat_router(&cache), &mut first, 10);
    assert!(first.get_cached(5).is_some(), "the first batch read the directrix");

    let mut next = seeded(PIPE);
    let hit = flat_occurrence(&flat_router(&cache), &mut next, 15);
    let cold = flat_occurrence(&GeometryRouter::new(), &mut seeded(PIPE), 15);
    assert_ne!(original.positions, cold.positions);
    let bits = |values: &[f32]| values.iter().map(|v| v.to_bits()).collect::<Vec<_>>();
    assert_eq!(bits(&hit.positions), bits(&cold.positions));
    assert_eq!(bits(&hit.normals), bits(&cold.normals));
    assert_eq!(hit.indices, cold.indices);
    assert_eq!(hit.origin, cold.origin);
    let meta = hit.instance_meta.unwrap();
    let expected = cold.instance_meta.unwrap();
    assert_eq!(meta.rep_identity, expected.rep_identity);
    assert_eq!(meta.local_transform, expected.local_transform);
    assert!(next.get_cached(5).is_none(), "the next batch re-lowered the swept disk");
}

#[test]
fn issue_13915_quality_and_frame_changes_require_new_source_meshes() {
    let cache = GeometryRouter::new_dedup_cache();
    let mut router = flat_router(&cache);
    let medium = flat_occurrence(&router, &mut seeded(PIPE), 10);
    router.set_tessellation_quality(TessellationQuality::High);
    let high = flat_occurrence(&router, &mut seeded(PIPE), 10);
    assert!(high.triangle_count() > medium.triangle_count());

    let mut decoder = seeded(PIPE);
    router.set_rtc_offset((1_000_000., 0., 0.));
    let _ = flat_occurrence(&router, &mut decoder, 10);
    assert!(decoder.get_cached(5).is_some(), "new RTC frame reused old tessellation");
    let mut other_units = seeded(PIPE);
    other_units.seed_unit_scales(0.001, 1.);
    let _ = flat_occurrence(&router, &mut other_units, 10);
    assert!(other_units.get_cached(5).is_some(), "changed decoder scale must miss");
}

#[test]
fn issue_13915_partial_mapped_mesh_reports_missing_face_in_each_batch() {
    let content = PIPE.replace("#6=IFCSWEPTDISKSOLID(#5,0.1,0.08,$,$);",
        "#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));\
         #21=IFCINDEXEDPOLYGONALFACE((+1,2,3));#6=IFCPOLYGONALFACESET(#20,.F.,(#21,#999),$);");
    let cache = GeometryRouter::new_dedup_cache();
    for id in [10, 15] {
        let router = flat_router(&cache);
        let mesh = flat_occurrence(&router, &mut seeded(&content), id);
        assert_eq!(mesh.triangle_count(), 1);
        assert_eq!(router.take_unsupported_items().get("IfcIndexedPolygonalFace"), Some(&1));
    }
}
