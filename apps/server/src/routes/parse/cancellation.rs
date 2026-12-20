// SPDX-License-Identifier: MPL-2.0
//! Request-lifetime cancellation for detached native parse work.

use crate::error::ApiError;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

/// Signals detached native work when its owning handler is dropped by the
/// timeout layer or a disconnected client. Successful handlers disarm it only
/// after the blocking task has returned its admission guard.
pub(crate) struct CancelBlockingParseOnDrop {
    cancel: Arc<AtomicBool>,
    armed: bool,
}

impl CancelBlockingParseOnDrop {
    pub(crate) fn new() -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            armed: true,
        }
    }

    pub(crate) fn token(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel)
    }

    pub(crate) fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for CancelBlockingParseOnDrop {
    fn drop(&mut self) {
        if self.armed {
            self.cancel.store(true, Ordering::Release);
        }
    }
}

pub(crate) fn refuse_cancelled(cancel: &AtomicBool) -> Result<(), ApiError> {
    if cancel.load(Ordering::Acquire) {
        Err(ApiError::Processing("parse request cancelled".into()))
    } else {
        Ok(())
    }
}
