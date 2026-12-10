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

/// Packed blocks contain base, left, and right start/end byte offsets followed
/// by a kind (unchanged, left, right, identical, or conflict).
#[wasm_bindgen]
pub fn verified_merge_ranges(
    base: &[u8],
    left: &[u8],
    right: &[u8],
    max_lines: u32,
) -> Result<Vec<u32>, JsError> {
    use diff_engine::merge::{MergeKind, plan_merge};

    let plan = plan_merge(base, left, right, max_lines as usize, &mut || false)
        .map_err(|error| JsError::new(&error.to_string()))?;
    Ok(plan
        .blocks()
        .iter()
        .flat_map(|block| {
            let kind = match block.kind {
                MergeKind::Unchanged => 0,
                MergeKind::Left => 1,
                MergeKind::Right => 2,
                MergeKind::Identical => 3,
                MergeKind::Conflict => 4,
            };
            [
                block.base.start as u32,
                block.base.end as u32,
                block.left.start as u32,
                block.left.end as u32,
                block.right.start as u32,
                block.right.end as u32,
                kind,
            ]
        })
        .collect())
}
