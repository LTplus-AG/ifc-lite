// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

fn slow(bytes: &[u8], from: usize, set: &[u8]) -> Option<usize> {
    (from..bytes.len()).find(|&i| set.contains(&bytes[i]))
}

/// One window asked from every offset, forwards and then backwards, so both
/// a kept block and a reloaded one answer.
fn assert_every_offset(bytes: &[u8]) {
    let mut window = StructuralWindow::EMPTY;
    for from in (0..=bytes.len() + 70).chain((0..=bytes.len()).rev()) {
        assert_eq!(window.next(bytes, from), slow(bytes, from, b"';=/"), "from {from} of {}", bytes.len());
        assert_eq!(window.next_quote(bytes, from), slow(bytes, from, b"'"), "quote from {from}");
    }
}

#[test]
fn every_byte_value_is_a_hit_only_if_it_is_one_of_the_four() {
    let all: Vec<u8> = (0..=255u8).collect();
    let mut window = StructuralWindow::EMPTY;
    for (i, b) in all.iter().enumerate() {
        assert_eq!(window.next(&all, i) == Some(i), b"';=/".contains(b), "byte {b:#04x}");
    }
}

#[test]
fn one_hit_anywhere_is_found_from_anywhere() {
    for len in [0, 1, 15, 16, 63, 64, 65, 127, 128, 129, 200] {
        assert_every_offset(&vec![b'1'; len]);
        for place in 0..len {
            let mut bytes = vec![b'1'; len];
            bytes[place] = b"';=/"[place % 4];
            assert_every_offset(&bytes);
        }
    }
}

/// The search for the quote alone starts behind the first other mark, or
/// behind [`NEAR_BLOCKS`]: a quote on either side of both, and none at all.
#[test]
fn a_quote_behind_many_other_marks_is_the_first_one() {
    for len in [1, 63, 64, 65, 300] {
        for fill in *b"1;=/" {
            let mut bytes = vec![fill; len];
            assert_every_offset(&bytes);
            for place in [0, 1, len / 2, len - 1] {
                bytes[place.min(len - 1)] = b'\'';
                assert_every_offset(&bytes);
            }
        }
    }
}

/// Past [`NEAR_BLOCKS`] the search changes hands, and it works in runs of
/// [`FAR_BYTES`]: a hit on either side of both edges, `/` before and after it.
#[test]
fn a_hit_after_a_long_plain_run_is_the_first_one() {
    let first_far = BLOCK * (NEAR_BLOCKS + 1);
    for edge in [first_far, first_far + FAR_BYTES, first_far + 2 * FAR_BYTES] {
        for place in edge - 3..edge + 3 {
            for hit in *b"';=/" {
                for later in *b"';=/" {
                    let mut bytes = vec![b'1'; edge + 40];
                    bytes[place] = hit;
                    bytes[place + 9] = later;
                    let mut window = StructuralWindow::EMPTY;
                    assert_eq!(window.next(&bytes, 0), Some(place));
                    assert_eq!(window.next(&bytes, place + 1), Some(place + 9));
                    assert_eq!(window.next(&bytes, place + 10), None);
                }
            }
        }
    }
}

#[test]
fn plain_text_ends_at_the_first_byte_a_type_name_can_end_at() {
    for b in 0..=255u8 {
        let ends = !b.is_ascii() || b <= b' ' || b == b'(' || b == b'/';
        for len in [1, 15, 16, 17, 33, 48] {
            for place in 0..len {
                let mut bytes = vec![b'A'; len + 5];
                bytes[place] = b;
                assert_eq!(plain_text_end(&bytes, 0, len), if ends { place } else { len });
                assert_eq!(plain_text_end(&bytes, place, len), if ends { place } else { len });
            }
        }
    }
}
