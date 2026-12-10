#![cfg(target_arch = "wasm32")]

use diff_engine::{Side, compare_lines};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn verified_line_ranges(
    before: &[u8],
    after: &[u8],
    max_lines: u32,
) -> Result<Vec<u32>, JsError> {
    let mut cancelled = || false;
    let diff = compare_lines(before, after, max_lines as usize, &mut cancelled)
        .map_err(|error| JsError::new(&error.to_string()))?;

    // Each reconstruction checks that common bytes from the opposite input
    // match and that the result consumes the entire target input.
    for side in [Side::Before, Side::After] {
        diff.reconstruct(side, &mut cancelled, |_| {})
            .map_err(|error| JsError::new(&error.to_string()))?;
    }

    Ok(diff
        .changes()
        .iter()
        .flat_map(|change| {
            [
                change.before.start as u32,
                change.before.end as u32,
                change.after.start as u32,
                change.after.end as u32,
            ]
        })
        .collect())
}
