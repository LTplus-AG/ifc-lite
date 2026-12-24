// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `EntityScanner` against the byte-by-byte scan of `support/scan_reference.rs`:
//! same records, same order, same refusals, wherever a scan starts and
//! wherever a token falls against a 16- or 64-byte edge.

#[path = "support/grammar_oracle.rs"]
mod oracle;

use ifc_lite_core::EntityScanner;
use oracle::{engine_scan, scan_reference};

fn assert_same(bytes: &[u8], from: usize) {
    assert_eq!(
        engine_scan(EntityScanner::new_at(bytes, from)),
        scan_reference::scan(bytes, from),
        "from {from} in {:?}",
        String::from_utf8_lossy(bytes)
    );
}

/// xorshift64*: deterministic, no dependency.
struct Rng(u64);

impl Rng {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 33) as usize % n
    }
}

/// Whole records and loose tokens: strings with `;`, `=` and `''`, comments,
/// CRLF, ids out of order, repeated, padded and too large, and broken ends.
const PIECES: &[&[u8]] = &[
    b"#1=IFCCARTESIANPOINT((0.,1.,2.));\n",
    b"#12=IFCWALL('it''s; #5=X(1);',$,#3);\r\n",
    b"#7 /* c; ' */ = IfcDoor ( 'a' /* ) */ , .T. ) ;\n",
    b"#4294967295=IFCA();#4294967296=IFCB();#4294967297=IFCC('x');\n",
    b"#000000000012=IFCD(1/2,/* = */3);\n",
    b"#123456789=IFCRELASSOCIATESCLASSIFICATIONREFERENCE_LONG('5\\S\\'',(#1,#2));\n",
    b"#9=(IFCA(1)IFCB('b'));",
    b"#8=!USER_DEFINED(1);\n",
    b"#3=IFCTEXT('wrapped '\n' quote');\n",
    b"#5=IFCBROKEN(1\n", b"#6=IFCNOPAREN;\n", b"#2=IFCSTRAY('it's');\n", b"#=X();", b"# 1=X();",
    b"#1", b"#", b"=", b";", b"'", b"''", b"(", b")", b",", b"/", b"/*", b"*/", b"*", b"\\S\\",
    b" ", b"\n", b"\r\n", b"\t", b"\x0b", b"\x0c", b"<", b"/<", b"\x00", b"\xc3\xa9", b"\xff",
    b"IFCX(", b"12345678", b"0.123456789E-10,", b"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
];

#[test]
fn random_mixes_of_records_and_loose_tokens_scan_like_the_reference() {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    for _ in 0..30_000 {
        let mut bytes = Vec::new();
        for _ in 0..1 + rng.below(14) {
            // Half whole records, so that recovery has something to recover to.
            let pick = if rng.below(2) == 0 { rng.below(9) } else { rng.below(PIECES.len()) };
            bytes.extend_from_slice(PIECES[pick]);
        }
        assert_same(&bytes, 0);
        assert_same(&bytes, rng.below(bytes.len() + 1));
        bytes.truncate(rng.below(bytes.len() + 1));
        assert_same(&bytes, 0);
    }
}

/// Every token at every offset of a block, and a scan from every byte.
#[test]
fn a_token_on_a_block_edge_reads_like_the_reference() {
    let text: Vec<u8> = PIECES[..9].concat();
    for pad in 0..130 {
        let mut bytes = vec![b' '; pad];
        bytes.extend_from_slice(&text);
        assert_same(&bytes, 0);
    }
    for from in 0..=text.len() {
        assert_same(&text, from);
    }
}

/// A record far longer than a block, ended by each byte the search looks for,
/// with that byte at offsets around the run and block sizes.
#[test]
fn a_long_plain_run_ends_at_its_first_structural_byte() {
    for gap in (0..200).chain(1000..1300).chain(4000..4200) {
        for tail in [&b");\n#2=B();"[..], b"'s;=/');", b"/2);", b"/* ; ' */);", b"\n#2=B();", b""] {
            let mut bytes = b"#1=A(".to_vec();
            bytes.resize(bytes.len() + gap, b'1');
            bytes.extend_from_slice(tail);
            assert_same(&bytes, 0);
        }
    }
}
