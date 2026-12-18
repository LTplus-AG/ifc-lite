// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded collection of sibling STEP tokens.

use super::{token_at_depth, ws, Token};
use crate::limits::MAX_STEP_TOP_LEVEL_TOKENS;
use crate::parser::tokenizer_budget::{too_large, TokenBudget};
use nom::{
    character::complete::char,
    sequence::{pair, tuple},
    IResult,
};

pub(super) fn token_list_at_depth<'a>(
    input: &'a [u8],
    depth: u32,
    max_items: usize,
    budget: &mut TokenBudget,
) -> IResult<&'a [u8], Vec<Token<'a>>> {
    let (mut rest, _) = ws(input)?;
    let mut values = Vec::new();
    if rest.first() == Some(&b')') {
        return Ok((rest, values));
    }

    loop {
        if values.len() >= max_items {
            return Err(too_large(rest));
        }
        budget.charge_token(rest)?;
        budget.reserve_for_push(&mut values, max_items, rest)?;
        let (next, value) = token_at_depth(rest, depth, budget)?;
        values.push(value);
        let (next, _) = ws(next)?;
        if next.first() != Some(&b',') {
            return Ok((next, values));
        }
        let (next, _) = ws(&next[1..])?;
        rest = next;
    }
}

pub(super) fn entity_arguments<'a>(
    input: &'a [u8], budget: &mut TokenBudget,
) -> IResult<&'a [u8], Vec<Token<'a>>> {
    let (input, _) = pair(char('('), ws)(input)?;
    let (input, args) = token_list_at_depth(input, 0, MAX_STEP_TOP_LEVEL_TOKENS, budget)?;
    let (input, _) = tuple((ws, char(')'), ws, char(';')))(input)?;
    Ok((input, args))
}
