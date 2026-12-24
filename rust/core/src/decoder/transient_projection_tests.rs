// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::{EntityDecoder, EntityIndex};
use std::sync::Arc;

fn indexed(source: &[u8]) -> EntityDecoder<'_> {
    let mut index = EntityIndex::default();
    index.insert(1, (0, source.len()));
    EntityDecoder::with_index(source, index)
}

// #3987: projection retains Name's exact string contract, including IFC
// escaping and non-string/absent fields. Other fields are still fully parsed.
#[test]
fn transient_string_projection_preserves_name_semantics_3987() {
    for (name, expected) in [
        ("'ePSet_MapConversion'", Some("ePSet_MapConversion")),
        ("''", Some("")),
        ("'O''Brien'", Some("O'Brien")),
        (r"'ePSet_\X2\004D00610070\X0\Conversion'", Some("ePSet_MapConversion")),
        ("$", None),
        ("*", None),
        ("42", None),
        (".TRUE.", None),
        ("IFCLABEL('ePSet_MapConversion')", Some("ePSet_MapConversion")),
        ("IFCLABEL(42)", None),
        ("('ePSet_MapConversion')", None),
    ] {
        let source = format!("#1=IFCPROPERTYSET('g',$,{name},'unused',(#2,#3,#2));");
        let mut decoder = indexed(source.as_bytes());
        let actual = decoder.decode_string_by_id_transient(1, 2).unwrap();
        assert_eq!(actual.as_deref(), expected, "{name}");
        let original = decoder.decode_at_uncached(0, source.len()).unwrap();
        assert_eq!(actual.as_deref(), original.get_string(2));
        assert_eq!(decoder.cache_size(), 0, "transient reads retain no entity");
    }
    let mut empty = indexed(b"#1=IFCPROPERTYSET();");
    assert_eq!(empty.decode_string_by_id_transient(1, 2).unwrap(), None);
    let source = b"#1=IFCPROPERTYSET('g',$,'invalid \xff',$,());";
    let mut decoder = indexed(source);
    assert_eq!(decoder.decode_string_by_id_transient(1, 2).unwrap().as_deref(), Some("invalid \u{fffd}"));
}

// #3987: a readable Name does not excuse invalid unused fields, even if those
// fields would never be converted into AttributeValue by the projection.
#[test]
fn transient_string_projection_validates_unused_tail_3987() {
    for source in [
        "#1=IFCPROPERTYSET('g',$,'readable',$,(#4294967296));",
        "#1=IFCPROPERTYSET('g',$,'readable',$,(@));",
        "#1=IFCPROPERTYSET('g',$,'readable',$,('unterminated));",
        "#1=IFCPROPERTYSET('g',$,'readable',$,(1e999999));",
        "#1=IFCPROPERTYSET('g',$,'readable',$,(#2));/*",
    ] {
        let mut decoder = indexed(source.as_bytes());
        let original = decoder.decode_at_uncached(0, source.len());
        let projected = decoder.decode_string_by_id_transient(1, 2);
        // parse_entity historically accepts bytes after the terminating ';'.
        // Preserve that too: do not add a stricter full-slice grammar here.
        match original {
            Ok(entity) => assert_eq!(projected.unwrap().as_deref(), entity.get_string(2)),
            Err(error) => assert_eq!(projected.unwrap_err().to_string(), error.to_string()),
        }
        assert_eq!(decoder.cache_size(), 0);
    }
    let source = b"#1=IFCPROPERTYSET('g',$,'readable',$,(@));";
    assert!(indexed(source).decode_string_by_id_transient(1, 2).is_err());
}

// #3987 + #13690: transient string projection must match `decode_by_id`
// cache/span precedence without adding cache entries:
// - injected requested-id cache hits bypass parsing;
// - parsed-id hits only fire when the cached entry came from that exact span;
// - a different duplicate span decodes its own record instead of returning an
//   earlier cached span for the same declared id.
#[test]
fn transient_string_projection_preserves_alias_cache_precedence_3987() {
    let records = [
        "#1=IFCPROPERTYSET('g',$,'requested cache',$,());",
        "#2=IFCPROPERTYSET('g',$,'parsed cache',$,());",
        "#2=IFCPROPERTYSET('g',$,'uncached alias',$,());",
        "#2=IFCPROPERTYSET('g',$,'malformed alias',$,(@));",
    ];
    let mut source = String::new();
    let mut spans = Vec::new();
    for record in records {
        let start = source.len();
        source.push_str(record);
        spans.push((start, source.len()));
    }
    let mut donor = EntityDecoder::new(&source);
    let injected_one = donor.decode_at(spans[0].0, spans[0].1).unwrap();
    let mut injected = rustc_hash::FxHashMap::default();
    injected.insert(1, Arc::new(injected_one));

    let mut decoder = EntityDecoder::new(&source);
    decoder.inject_shared_cache(&injected);
    decoder.decode_at(spans[1].0, spans[1].1).unwrap();
    let mut index = EntityIndex::default();
    index.insert(1, (source.len() + 10, 0));
    index.insert(2, spans[1]);
    index.insert(8, spans[1]);
    index.insert(9, spans[2]);
    index.insert(10, spans[3]);
    index.insert(11, (source.len() + 10, 0));
    decoder.set_entity_index(Arc::new(index));
    assert_eq!(decoder.decode_string_by_id_transient(1, 2).unwrap().as_deref(), Some("requested cache"));
    assert_eq!(decoder.decode_string_by_id_transient(8, 2).unwrap().as_deref(), Some("parsed cache"));
    assert_eq!(decoder.decode_string_by_id_transient(9, 2).unwrap().as_deref(), Some("uncached alias"));
    assert!(decoder.decode_string_by_id_transient(10, 2).is_err());
    let original = decoder.decode_at_uncached(source.len() + 10, 0).unwrap_err();
    assert_eq!(decoder.decode_string_by_id_transient(11, 2).unwrap_err().to_string(), original.to_string());
    assert_eq!(decoder.decode_string_by_id_transient(99, 2).unwrap_err().to_string(), "Parse error at position 0: Entity #99 not found");
    assert_eq!(decoder.cache_size(), 2);
}

/// #13610: every way into the decoder refuses a record too wide to build and
/// counts it, strict or not, so the refusal reaches the load's diagnostics
/// rather than passing as a record that was never there.
#[test]
fn every_decode_path_refuses_and_counts_a_record_too_wide_13610() {
    let source = format!("#1=IFCWALL({});", vec!["$"; 257].join(","));
    type Decode = fn(&mut EntityDecoder, usize) -> crate::Result<()>;
    let paths: [(&str, Decode); 5] = [
        ("decode_by_id", |d, _| d.decode_by_id(1).map(drop)),
        ("decode_at", |d, end| d.decode_at(0, end).map(drop)),
        ("decode_at_with_id", |d, end| d.decode_at_with_id(1, 0, end).map(drop)),
        ("decode_at_uncached", |d, end| d.decode_at_uncached(0, end).map(drop)),
        ("transient", |d, _| d.decode_string_by_id_transient(1, 2).map(drop)),
    ];
    for (name, decode) in paths {
        let mut decoder = indexed(source.as_bytes());
        let error = decode(&mut decoder, source.len()).unwrap_err();
        assert!(error.to_string().contains("#1 holds more than 256 attributes"), "{name}: {error}");
        assert_eq!(decoder.refused_record_ids(), vec![1], "{name}");
        assert_eq!(decoder.cache_size(), 0, "{name}");
    }
}

/// A transient read is `decode_by_id` without the retained copy: the same
/// value, an injected edit included, and the same refusals.
#[test]
fn transient_entity_read_matches_decode_by_id_and_retains_nothing() {
    let source: &[u8] = b"#1=IFCPROPERTYSET('g',$,'File',$,(#2));#2=IFCPROPERTYSINGLEVALUE('n',$,IFCREAL(1.E400),$);";
    let second = source.iter().position(|&byte| byte == b';').unwrap() + 1;
    let index = EntityIndex::from_iter([(1, (0, second)), (2, (second, source.len()))]);
    let mut decoder = EntityDecoder::with_index(source, index).with_strict_reals();

    let read = decoder.decode_by_id_transient(1, true).unwrap();
    assert_eq!(read.get_string(2), Some("File"));
    assert!(decoder.decode_by_id_transient(3, true).is_err(), "a dangling id");
    assert!(decoder.decode_by_id_transient(2, false).is_ok(), "read losslessly");
    assert!(decoder.refused_record_ids().is_empty());
    assert!(decoder.decode_by_id_transient(2, true).is_err(), "refused when strict");
    assert_eq!(decoder.refused_record_ids(), [2]);
    assert_eq!(decoder.cache_size(), 0);

    let edited: &[u8] = b"#1=IFCPROPERTYSET('g',$,'Edited',$,(#2));";
    let edited = EntityDecoder::new(edited).decode_at_uncached(0, edited.len()).unwrap();
    decoder.inject_shared_cache(&rustc_hash::FxHashMap::from_iter([(1, Arc::new(edited))]));
    let read = decoder.decode_by_id_transient(1, true).unwrap();
    assert_eq!(read.get_string(2), decoder.decode_by_id(1).unwrap().get_string(2));
    assert_eq!(read.get_string(2), Some("Edited"));
}
