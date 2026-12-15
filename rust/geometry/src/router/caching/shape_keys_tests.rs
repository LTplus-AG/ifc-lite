// SPDX-License-Identifier: MPL-2.0
//! #13748. Count wrapper decodes and signatures fed to the sort, not elapsed time.
use super::*;
use ifc_lite_core::sparse_source::SparseSource;
use std::fmt::Write;

const HEADER: &str = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n";

fn proxy(data: &mut String, id: u32, shape: u32) {
    writeln!(data, "#{id}=IFCPROXY('g',$,$,$,$,$,#{shape},.PRODUCT.,$);").unwrap();
}

fn fixture(n: u32, bad: bool, unique: bool) -> String {
    let mut data = HEADER.to_owned();
    let mut items = Vec::new();
    for i in 0..n {
        let id = i + 10;
        writeln!(data, "#{id}=IFCCARTESIANPOINT(({i}.,0.));").unwrap();
        items.push(format!("#{id}"));
    }
    let context = if bad { "1.E400" } else { "$" };
    writeln!(
        data,
        "#1=IFCSHAPEREPRESENTATION({context},'Body','Curve',({}));",
        items.join(",")
    )
    .unwrap();
    for i in 0..n {
        let shape = 10 + n + if unique { i } else { 0 };
        if unique || i == 0 {
            writeln!(data, "#{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#1));").unwrap();
        }
        proxy(&mut data, 10 + 2 * n + i, shape);
    }
    data.push_str("ENDSEC;\nEND-ISO-10303-21;");
    data
}

#[test]
fn shared_wrapper_work_is_linear() {
    for n in [512, 2048, 4096] {
        for (bad, unique) in [(false, false), (true, false), (true, true)] {
            let data = fixture(n, bad, unique);
            let mut decoder = EntityDecoder::new(&data).with_strict_reals();
            let router = GeometryRouter::new();
            let mut expected = None;
            for i in 0..n {
                let id = 10 + 2 * n + i;
                let key = router.geometry_item_key_from_bytes(id, &mut decoder);
                assert_eq!(key.is_some(), !bad);
                assert_eq!(*expected.get_or_insert(key), key);
                if bad {
                    assert_eq!(decoder.take_refused_record_ids(), [1]);
                }
            }
            let cache = router.content_sig_memo.borrow();
            let work = &cache.shapes.as_ref().unwrap().work;
            // Distinct PDS records still require one decode apiece. Their
            // common failed representation must be attempted only once.
            assert_eq!(
                work.decodes,
                if unique {
                    n as usize + 1
                } else if bad {
                    3
                } else {
                    4
                }
            );
            assert_eq!(work.folded, if bad { 0 } else { 2 * n as usize });
        }
    }
}

#[test]
fn mostly_unique_shapes_retain_only_repeated_keys() {
    let mut data = HEADER.to_owned();
    for i in 0..10_000 {
        let point = i + 1;
        let rep = i + 10_001;
        let shape = i + 20_001;
        writeln!(data, "#{point}=IFCCARTESIANPOINT(({i}.,0.));").unwrap();
        writeln!(
            data,
            "#{rep}=IFCSHAPEREPRESENTATION($,'Body','Curve',(#{point}));"
        )
        .unwrap();
        writeln!(data, "#{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep}));").unwrap();
        proxy(&mut data, i + 30_001, shape);
        if i % 100 == 0 {
            proxy(&mut data, i + 40_001, shape);
        }
    }
    data.push_str("ENDSEC;\nEND-ISO-10303-21;");
    let router = GeometryRouter::new();
    let mut decoder = EntityDecoder::new(&data);
    for i in 0..10_000 {
        let key = router.geometry_item_key_from_bytes(i + 30_001, &mut decoder);
        assert!(key.is_some());
        if i % 100 == 0 {
            assert_eq!(
                key,
                router.geometry_item_key_from_bytes(i + 40_001, &mut decoder)
            );
        }
    }
    let cache = router.content_sig_memo.borrow();
    let shapes = cache.shapes.as_ref().unwrap();
    assert_eq!(shapes.work.decodes, 0);
    assert_eq!(shapes.keys.len(), 100);
    assert!(shapes.keys.capacity() <= 224);
    assert_eq!(shapes.seen.capacity() * 8, 4096);
    assert_eq!(shapes.failures.capacity() + shapes.refusals.capacity(), 0);
    eprintln!(
        "shape cache: {} bitmap bytes, {} key capacity, {} bytes per entry, {} fixed bytes",
        shapes.seen.capacity() * 8,
        shapes.keys.capacity(),
        size_of::<(u32, Option<u128>)>(),
        size_of::<ShapeKeys>()
    );
}

#[test]
fn strict_mode_and_replacement_sources_do_not_inherit_answers() {
    let router = GeometryRouter::new();
    let data = fixture(4, true, false);
    let mut decoder = EntityDecoder::new(&data);
    let key = router
        .geometry_item_key_from_bytes(18, &mut decoder)
        .unwrap();
    assert_eq!(
        router.geometry_item_key_from_bytes(19, &mut decoder),
        Some(key)
    );
    decoder.enable_strict_reals();
    for id in 18..22 {
        assert_eq!(router.geometry_item_key_from_bytes(id, &mut decoder), None);
        assert_eq!(decoder.take_refused_record_ids(), [1]);
    }
    for (x, equal) in [("0.", true), ("42.", false)] {
        let data = fixture(4, false, false).replace("((0.,0.))", &format!("(({x},0.))"));
        let mut decoder = EntityDecoder::new(&data).with_strict_reals();
        assert_eq!(
            router
                .geometry_item_key_from_bytes(18, &mut decoder)
                .unwrap()
                == key,
            equal
        );
    }
}

#[test]
fn sparse_misses_survive_repeated_reads_and_installation() {
    let mut source = SparseSource::new(HEADER.as_bytes().to_vec());
    let router = GeometryRouter::new();
    for (id, record, missing) in [
        (1, "#1=IFCPROXY('g',$,$,$,$,$,#2,.PRODUCT.,$);", Some(2)),
        (2, "#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));", Some(3)),
        (
            3,
            "#3=IFCSHAPEREPRESENTATION($,'Body','Curve',(#4));",
            Some(4),
        ),
        (4, "#4=IFCCARTESIANPOINT((0.,0.));", None),
    ] {
        source.install(&[(id, 0, record.len())], record.as_bytes());
        let bytes = source.bytes();
        let mut decoder = EntityDecoder::with_sparse_index(bytes.as_slice(), source.index());
        for _ in 0..3 {
            let key = router.geometry_item_key_from_bytes(1, &mut decoder);
            assert_eq!(
                source.index().take_misses(),
                missing.into_iter().collect::<Vec<_>>()
            );
            if missing.is_none() {
                assert!(key.is_some());
            }
        }
    }
}

// Unlike a strict REAL refusal, an overflowing reference is a parse error
// even for the lossless decoder. Exercise the public decoded entry directly.
#[test]
fn malformed_representation_is_decoded_only_once_across_shapes() {
    let data = fixture(512, false, true).replace("Curve',(#10,", "Curve',(#4294967296,");
    let router = GeometryRouter::new();
    let mut decoder = EntityDecoder::new(&data);
    assert!(decoder.decode_by_id(1).is_err());
    for id in 1034..1546 {
        let product = decoder.decode_by_id(id).unwrap();
        assert_eq!(router.geometry_item_key(&product, &mut decoder), None);
    }
    let cache = router.content_sig_memo.borrow();
    let shapes = cache.shapes.as_ref().unwrap();
    assert_eq!(shapes.work.decodes, 513);
    assert_eq!(shapes.failures.len(), 1);
    assert!(shapes.keys.is_empty());
    assert_eq!(decoder.refused_records(), 0);
}

#[test]
fn index_replacement_and_bitmap_collisions_keep_distinct_keys() {
    let mut data = fixture(4, false, false);
    let extra = "#1048590=IFCPRODUCTDEFINITIONSHAPE($,$,(#1,#1));\n";
    let mut records = extra.to_owned();
    proxy(&mut records, 23, 1048590);
    data = data.replace("ENDSEC;\nEND-ISO", &format!("{records}ENDSEC;\nEND-ISO"));
    let mut decoder = EntityDecoder::new(&data);
    let router = GeometryRouter::new();
    let a = router
        .geometry_item_key_from_bytes(18, &mut decoder)
        .unwrap();
    let b = router
        .geometry_item_key_from_bytes(23, &mut decoder)
        .unwrap();
    let mut memo = FxHashMap::default();
    let signatures: Vec<_> = (10..14)
        .map(|id| item_signature(&mut decoder, id, &mut memo, &mut 0))
        .collect();
    assert_eq!(Some(a), fold_item_signatures(signatures.clone()));
    assert_eq!(Some(b), fold_item_signatures(signatures.repeat(2)));
    assert_ne!(a, b);
    assert_eq!(
        router.geometry_item_key_from_bytes(19, &mut decoder),
        Some(a)
    );
    assert_eq!(
        router.geometry_item_key_from_bytes(23, &mut decoder),
        Some(b)
    );
    let mut index = ifc_lite_core::build_entity_index(data.as_bytes());
    index.remove(&1);
    decoder.set_entity_index(std::sync::Arc::new(index));
    assert_eq!(router.geometry_item_key_from_bytes(20, &mut decoder), None);
}
