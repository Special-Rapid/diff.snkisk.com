use std::{fmt, ops::Range, str};

use imara_diff::{Algorithm, Diff, InternedInput, Token};

pub mod merge;

/// A changed byte range in each UTF-8 input. Range ends are exclusive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub before: Range<usize>,
    pub after: Range<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Before,
    After,
}

#[derive(Debug, PartialEq, Eq)]
pub enum DiffError {
    InvalidUtf8 { side: Side, offset: usize },
    LineBudgetExceeded { side: Side, limit: usize },
    Cancelled,
    InvalidDiff,
}

impl fmt::Display for DiffError {
    fn fmt(&self, text: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidUtf8 { side, offset } => {
                write!(text, "invalid UTF-8 in {side:?} at byte {offset}")
            }
            Self::LineBudgetExceeded { side, limit } => {
                write!(text, "{side:?} exceeds the line budget of {limit}")
            }
            Self::Cancelled => text.write_str("comparison cancelled"),
            Self::InvalidDiff => text.write_str("diff could not reconstruct the original inputs"),
        }
    }
}

impl std::error::Error for DiffError {}

#[derive(Debug)]
pub struct LineDiff<'input> {
    before: &'input str,
    after: &'input str,
    changes: Vec<Change>,
}

impl LineDiff<'_> {
    pub fn changes(&self) -> &[Change] {
        &self.changes
    }

    /// Apply the edits in the requested direction. Common bytes come from the
    /// opposite input, while changed bytes come from the target input.
    pub fn reconstruct(
        &self,
        side: Side,
        cancelled: &mut impl FnMut() -> bool,
        mut output: impl FnMut(&[u8]),
    ) -> Result<(), DiffError> {
        let (source, target) = match side {
            Side::Before => (self.after.as_bytes(), self.before.as_bytes()),
            Side::After => (self.before.as_bytes(), self.after.as_bytes()),
        };
        let (mut source_pos, mut target_pos) = (0, 0);
        for change in &self.changes {
            check_cancelled(cancelled)?;
            let (from, to) = match side {
                Side::Before => (&change.after, &change.before),
                Side::After => (&change.before, &change.after),
            };
            let common = source
                .get(source_pos..from.start)
                .ok_or(DiffError::InvalidDiff)?;
            if target.get(target_pos..to.start) != Some(common) {
                return Err(DiffError::InvalidDiff);
            }
            let replacement = target.get(to.clone()).ok_or(DiffError::InvalidDiff)?;
            source.get(from.clone()).ok_or(DiffError::InvalidDiff)?;
            output(common);
            output(replacement);
            (source_pos, target_pos) = (from.end, to.end);
        }

        let common = source.get(source_pos..).ok_or(DiffError::InvalidDiff)?;
        if target.get(target_pos..) != Some(common) {
            return Err(DiffError::InvalidDiff);
        }
        check_cancelled(cancelled)?;
        output(common);
        Ok(())
    }
}

/// Compute line changes without discarding line terminators or normalizing input.
/// The callback is polled around the underlying diff computation. A caller that
/// needs to interrupt that computation must also enforce a process/worker deadline.
pub fn compare_lines<'input>(
    before: &'input [u8],
    after: &'input [u8],
    max_lines: usize,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<LineDiff<'input>, DiffError> {
    check_cancelled(cancelled)?;
    let before = checked_text(before, Side::Before)?;
    let after = checked_text(after, Side::After)?;

    let limit = max_lines.min(i32::MAX as usize - 1);
    let mut input = InternedInput::default();
    let before_offsets = index_lines(
        before,
        Side::Before,
        limit,
        &mut input.before,
        &mut input.interner,
        cancelled,
    )?;
    let after_offsets = index_lines(
        after,
        Side::After,
        limit,
        &mut input.after,
        &mut input.interner,
        cancelled,
    )?;

    check_cancelled(cancelled)?;
    if let Some(shared) = only_shared_line(&input, cancelled)? {
        let changes =
            match_repeated_line(&input, shared, &before_offsets, &after_offsets, cancelled)?;
        return Ok(LineDiff {
            before,
            after,
            changes,
        });
    }
    let diff = Diff::compute(Algorithm::Histogram, &input);
    check_cancelled(cancelled)?;

    let mut changes = Vec::new();
    for hunk in diff.hunks() {
        check_cancelled(cancelled)?;
        changes.push(Change {
            before: byte_range(&before_offsets, hunk.before)?,
            after: byte_range(&after_offsets, hunk.after)?,
        });
    }
    check_cancelled(cancelled)?;
    Ok(LineDiff {
        before,
        after,
        changes,
    })
}

// If there is only one shared token, every possible matching line must be
// that token. Matching its occurrences in order maximizes the common lines.
fn only_shared_line(
    input: &InternedInput<&str>,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<Option<Token>, DiffError> {
    let mut before = vec![false; input.interner.num_tokens() as usize];
    for &token in &input.before {
        check_cancelled(cancelled)?;
        before[token.0 as usize] = true;
    }
    let mut shared = None;
    for &token in &input.after {
        check_cancelled(cancelled)?;
        if before[token.0 as usize] {
            if shared.is_some_and(|previous| previous != token) {
                return Ok(None);
            }
            shared = Some(token);
        }
    }
    Ok(shared)
}

fn match_repeated_line(
    input: &InternedInput<&str>,
    token: Token,
    before_offsets: &[usize],
    after_offsets: &[usize],
    cancelled: &mut impl FnMut() -> bool,
) -> Result<Vec<Change>, DiffError> {
    let mut prefix = 0;
    for (before, after) in input.before.iter().zip(&input.after) {
        check_cancelled(cancelled)?;
        if before != after {
            break;
        }
        prefix += 1;
    }
    let mut suffix = 0;
    for (before, after) in input.before[prefix..]
        .iter()
        .rev()
        .zip(input.after[prefix..].iter().rev())
    {
        check_cancelled(cancelled)?;
        if before != after {
            break;
        }
        suffix += 1;
    }
    let before_end = input.before.len() - suffix;
    let after_end = input.after.len() - suffix;
    let mut before = prefix;
    let mut after = prefix;
    let mut changes = Vec::new();
    loop {
        let before_match = next_match(&input.before, before..before_end, token, cancelled)?;
        let after_match = next_match(&input.after, after..after_end, token, cancelled)?;
        let (before_gap_end, after_gap_end) = match (before_match, after_match) {
            (Some(left), Some(right)) => (left, right),
            _ => (before_end, after_end),
        };
        if before_gap_end != before || after_gap_end != after {
            changes.push(Change {
                before: before_offsets[before]..before_offsets[before_gap_end],
                after: after_offsets[after]..after_offsets[after_gap_end],
            });
        }
        if before_gap_end == before_end {
            break;
        }
        (before, after) = (before_gap_end + 1, after_gap_end + 1);
    }
    check_cancelled(cancelled)?;
    Ok(changes)
}

fn next_match(
    tokens: &[Token],
    range: Range<usize>,
    token: Token,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<Option<usize>, DiffError> {
    for (offset, &candidate) in tokens[range.clone()].iter().enumerate() {
        check_cancelled(cancelled)?;
        if candidate == token {
            return Ok(Some(range.start + offset));
        }
    }
    Ok(None)
}

fn checked_text(input: &[u8], side: Side) -> Result<&str, DiffError> {
    str::from_utf8(input).map_err(|error| DiffError::InvalidUtf8 {
        side,
        offset: error.valid_up_to(),
    })
}

fn index_lines<'input>(
    text: &'input str,
    side: Side,
    limit: usize,
    tokens: &mut Vec<Token>,
    interner: &mut imara_diff::Interner<&'input str>,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<Vec<usize>, DiffError> {
    let mut offsets = vec![0];
    let mut end = 0;
    for line in text.split_inclusive('\n') {
        check_cancelled(cancelled)?;
        if tokens.len() == limit {
            return Err(DiffError::LineBudgetExceeded { side, limit });
        }
        tokens.push(interner.intern(line));
        end += line.len();
        offsets.push(end);
    }
    Ok(offsets)
}

fn byte_range(offsets: &[usize], lines: Range<u32>) -> Result<Range<usize>, DiffError> {
    let start = *offsets
        .get(lines.start as usize)
        .ok_or(DiffError::InvalidDiff)?;
    let end = *offsets
        .get(lines.end as usize)
        .ok_or(DiffError::InvalidDiff)?;
    Ok(start..end)
}

fn check_cancelled(cancelled: &mut impl FnMut() -> bool) -> Result<(), DiffError> {
    if cancelled() {
        Err(DiffError::Cancelled)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_comparison(before: &str, after: &str, expected: &[Change]) {
        let diff = compare_lines(before.as_bytes(), after.as_bytes(), 100, &mut || false).unwrap();
        assert_eq!(diff.changes(), expected);
        for (side, original) in [(Side::Before, before), (Side::After, after)] {
            let mut bytes = Vec::new();
            diff.reconstruct(side, &mut || false, |part| bytes.extend_from_slice(part))
                .unwrap();
            assert_eq!(bytes, original.as_bytes());
        }
    }

    #[test]
    fn preserves_empty_and_unchanged_inputs() {
        assert_comparison("", "", &[]);
        assert_comparison(
            "\u{feff}🐈\r\n\tか\u{3099}",
            "\u{feff}🐈\r\n\tか\u{3099}",
            &[],
        );
    }

    #[test]
    fn maps_additions_and_removals_to_byte_offsets() {
        assert_comparison(
            "日\n終",
            "新\n日\n終",
            &[Change {
                before: 0..0,
                after: 0..4,
            }],
        );
        assert_comparison(
            "日\n終",
            "日\n",
            &[Change {
                before: 4..7,
                after: 4..4,
            }],
        );
        assert_comparison(
            "",
            "猫",
            &[Change {
                before: 0..0,
                after: 0..3,
            }],
        );
    }

    #[test]
    fn treats_different_endings_as_changes() {
        assert_comparison(
            "🐈\r\nlast",
            "🐈\nlast\n",
            &[Change {
                before: 0..10,
                after: 0..10,
            }],
        );
        assert_comparison(
            "abcdef",
            "abcDef",
            &[Change {
                before: 0..6,
                after: 0..6,
            }],
        );
    }

    #[test]
    fn keeps_unrelated_lines_between_changes() {
        assert_comparison(
            "x\ncommon\ny\nend\n",
            "A\ncommon\nB\nend\n",
            &[
                Change {
                    before: 0..2,
                    after: 0..2,
                },
                Change {
                    before: 9..11,
                    after: 9..11,
                },
            ],
        );
    }

    #[test]
    fn pairs_uneven_occurrences_and_preserves_the_shared_suffix() {
        assert_comparison(
            "a\nx\na\nx\na\n",
            "a\ny\na\n",
            &[Change {
                before: 2..8,
                after: 2..4,
            }],
        );
    }

    #[test]
    fn does_not_force_position_matches_for_a_rotation() {
        let before = "a\nx\na\ny\na\nz\n";
        let after = "a\ny\na\nz\na\nx\n";
        let input = InternedInput::new(before, after);
        assert_eq!(only_shared_line(&input, &mut || false).unwrap(), None);
        let diff = compare_lines(before.as_bytes(), after.as_bytes(), 100, &mut || false).unwrap();
        let mut bytes = Vec::new();
        diff.reconstruct(Side::After, &mut || false, |part| {
            bytes.extend_from_slice(part)
        })
        .unwrap();
        assert_eq!(bytes, after.as_bytes());
    }

    #[test]
    fn rejects_false_common_ranges() {
        let diff = LineDiff {
            before: "a\n",
            after: "b\n",
            changes: vec![],
        };
        assert_eq!(
            diff.reconstruct(Side::After, &mut || false, |_| {}),
            Err(DiffError::InvalidDiff)
        );
    }

    #[test]
    fn reports_bad_utf8_cancellation_and_budget_separately() {
        assert_eq!(
            compare_lines(b"a", b"a\xff", 100, &mut || false).unwrap_err(),
            DiffError::InvalidUtf8 {
                side: Side::After,
                offset: 1
            },
        );
        assert_eq!(
            compare_lines(b"a", b"a\nb", 1, &mut || false).unwrap_err(),
            DiffError::LineBudgetExceeded {
                side: Side::After,
                limit: 1
            },
        );
        let mut checks = 0;
        let mut cancel_during_tokenization = || {
            checks += 1;
            checks >= 3
        };
        assert_eq!(
            compare_lines(b"a\nb", b"a", 100, &mut cancel_during_tokenization).unwrap_err(),
            DiffError::Cancelled,
        );
    }
}
