// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The width bound on one tokenized STEP record (#13610): every list the
//! tokenizer collects goes through [`token_list`], and all lists of a record
//! charge one [`RecordBudget`].

use super::tokenizer::{token_at_depth, ws, Token};
use crate::error::RecordWidthLimit;
use super::StepListItems;
use crate::limits::{MAX_STEP_RECORD_ATTRIBUTES, MAX_STEP_RECORD_TOKENS};
use nom::error::{Error, ErrorKind};
use nom::IResult;
use std::cell::Cell;

/// Values one record may still build, and the bound that stopped it, if any.
pub(super) struct RecordBudget {
    left: Cell<usize>,
    refused: Cell<Option<RecordWidthLimit>>,
}

impl Default for RecordBudget {
    fn default() -> Self {
        Self::of(MAX_STEP_RECORD_TOKENS)
    }
}

impl RecordBudget {
    fn of(tokens: usize) -> Self {
        Self { left: Cell::new(tokens), refused: Cell::new(None) }
    }

    /// The bound this record passed; `None` when it stayed inside both.
    pub(super) fn refused_limit(&self) -> Option<RecordWidthLimit> {
        self.refused.get()
    }

    /// Stop the parse. A `Failure`, so no `alt` branch retries the input.
    #[cold]
    fn refuse<'a, T>(&self, at: &'a [u8], limit: RecordWidthLimit) -> IResult<&'a [u8], T> {
        self.refused.set(Some(limit));
        Err(nom::Err::Failure(Error::new(at, ErrorKind::TooLarge)))
    }
}

/// The values between a pair of parentheses, separated by commas: nom's
/// `separated_list0`, stopped at `max_items` siblings or an empty `budget`
/// before the vector grows past either. Like it, this matches zero items
/// without consuming anything and leaves a trailing separator unread.
pub(super) fn token_list<'a>(
    input: &'a [u8], depth: u32, max_items: usize, budget: &RecordBudget,
) -> IResult<&'a [u8], Vec<Token<'a>>> {
    let mut items = Vec::new();
    let mut end = input;
    let mut next = input;
    loop {
        if items.len() == max_items {
            return budget.refuse(next, RecordWidthLimit::Attributes);
        }
        match token_at_depth(next, depth, budget) {
            Ok((rest, token)) => {
                let Some(left) = budget.left.get().checked_sub(1) else {
                    return budget.refuse(next, RecordWidthLimit::Tokens);
                };
                budget.left.set(left);
                items.push(token);
                end = rest;
            }
            Err(nom::Err::Error(_)) => return Ok((end, items)),
            Err(e) => return Err(e),
        }
        // `token_at_depth` consumed the trivia before the separator.
        if end.first() != Some(&b',') {
            return Ok((end, items));
        }
        (next, ()) = ws(&end[1..])?;
    }
}

/// Whether a record whose first attribute holds `tokens` values stays inside
/// both bounds with the attributes in `rest`, the bytes after that attribute.
/// For a reader that builds the first attribute itself (#14546). A syntax error
/// in `rest` is no width refusal, so it answers `true`.
pub(crate) fn record_tail_fits(rest: &[u8], tokens: usize) -> bool {
    let Some(left) = MAX_STEP_RECORD_TOKENS.checked_sub(tokens) else { return false };
    let Ok((tail, ())) = ws(rest) else { return true };
    let Some(b',') = tail.first() else { return true };
    let max_items = MAX_STEP_RECORD_ATTRIBUTES - 1;
    // Too short to pass the value bound: only the attributes need a count. Over
    // it, the tokenizer decides, as it stops at a syntax error.
    if tail.len() <= left && StepListItems::at(tail, 1).take(max_items + 1).count() <= max_items {
        return true;
    }
    let budget = RecordBudget::of(left);
    let _ = ws(&tail[1..]).and_then(|(items, ())| token_list(items, 0, max_items, &budget));
    budget.refused_limit().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(input: &str, tokens: usize) -> (bool, Option<RecordWidthLimit>) {
        let budget = RecordBudget::of(tokens);
        let ok = token_list(input.as_bytes(), 0, usize::MAX, &budget).is_ok();
        (ok, budget.refused_limit())
    }

    /// #13610: the budget is the record's, not one list's, and it counts a list
    /// or typed value as well as what it holds. `step-record-width.test.ts`
    /// pins the same counts for the TypeScript readers.
    #[test]
    fn every_nesting_level_charges_one_budget() {
        for (input, tokens) in [
            ("$)", 1),
            ("())", 1),
            ("( /* , */ ))", 1),
            ("(1,2,3))", 4),
            ("(1,2),(3,4))", 6),
            ("IFCLABEL('a,(b'),$)", 3),
            ("((1,2,3),(4,5,6)),.T.)", 10),
        ] {
            assert_eq!(list(input, tokens), (true, None), "{input}");
            assert_eq!(list(input, tokens - 1), (false, Some(RecordWidthLimit::Tokens)), "{input}");
        }
    }
    /// #14546: the attributes after a point list count with what it holds.
    #[test]
    fn the_rest_of_a_record_shares_its_bounds_14546() {
        let attributes = |count: usize| format!("{});", ",$".repeat(count));
        assert!(record_tail_fits(attributes(255).as_bytes(), 1));
        assert!(!record_tail_fits(attributes(256).as_bytes(), 1));
        let max = MAX_STEP_RECORD_TOKENS;
        assert!(record_tail_fits(b");", max));
        assert!(!record_tail_fits(b");", max + 1));
        assert!(record_tail_fits(b", ('a,b', $));", max - 3));
        assert!(!record_tail_fits(b", ('a,b', $));", max - 2));
        assert!(record_tail_fits(b",,;", max - 1), "a syntax error is no width refusal");
        let malformed = format!(",!{}", attributes(300));
        assert!(record_tail_fits(malformed.as_bytes(), 1), "nor is one before the attribute bound");
    }
}
