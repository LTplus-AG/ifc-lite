// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Allocation accounting shared by every recursive branch of one tokenized
//! STEP record.

use crate::limits::{MAX_STEP_RECORD_TOKENS, MAX_STEP_RETAINED_BYTES};
use nom::error::{Error, ErrorKind};

pub(super) type BudgetResult<'a> = std::result::Result<(), nom::Err<Error<&'a [u8]>>>;

#[derive(Default)]
pub(super) struct TokenBudget {
    tokens: usize,
    retained_bytes: usize,
}

impl TokenBudget {
    /// Charge a token before parsing it, so an over-budget token is never
    /// materialized.
    pub(super) fn charge_token<'a>(&mut self, input: &'a [u8]) -> BudgetResult<'a> {
        self.tokens = self.tokens.checked_add(1).ok_or_else(|| too_large(input))?;
        if self.tokens > MAX_STEP_RECORD_TOKENS {
            return Err(too_large(input));
        }
        Ok(())
    }

    /// Grow an attacker-sized token vector geometrically, but account for the
    /// requested capacity first and use Rust's fallible reservation API.
    pub(super) fn reserve_for_push<'a, T>(
        &mut self,
        values: &mut Vec<T>,
        max_items: usize,
        input: &'a [u8],
    ) -> BudgetResult<'a> {
        if values.len() < values.capacity() {
            return Ok(());
        }

        let old_capacity = values.capacity();
        let desired_capacity = if old_capacity == 0 {
            4.min(max_items)
        } else {
            old_capacity.saturating_mul(2).min(max_items)
        };
        let additional = desired_capacity.saturating_sub(old_capacity).max(1);
        let requested_bytes = additional
            .checked_mul(std::mem::size_of::<T>())
            .ok_or_else(|| too_large(input))?;
        if self.retained_bytes.saturating_add(requested_bytes) > MAX_STEP_RETAINED_BYTES {
            return Err(too_large(input));
        }

        values.try_reserve_exact(additional).map_err(|_| too_large(input))?;
        let allocated_bytes = values
            .capacity()
            .saturating_sub(old_capacity)
            .checked_mul(std::mem::size_of::<T>())
            .ok_or_else(|| too_large(input))?;
        self.retained_bytes = self
            .retained_bytes
            .checked_add(allocated_bytes)
            .ok_or_else(|| too_large(input))?;
        if self.retained_bytes > MAX_STEP_RETAINED_BYTES {
            return Err(too_large(input));
        }
        Ok(())
    }
}

pub(super) fn too_large(input: &[u8]) -> nom::Err<Error<&[u8]>> {
    nom::Err::Failure(Error::new(input, ErrorKind::TooLarge))
}
