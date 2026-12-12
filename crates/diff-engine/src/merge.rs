use std::{fmt, ops::Range};

use super::{Change, DiffError, Side, check_cancelled, compare_lines};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Revision {
    Base,
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MergeKind {
    Unchanged,
    Left,
    Right,
    Identical,
    Conflict,
}

/// All ranges are UTF-8 byte ranges. Empty ranges represent an insertion or
/// deletion in one of the inputs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeBlock {
    pub base: Range<usize>,
    pub left: Range<usize>,
    pub right: Range<usize>,
    pub kind: MergeKind,
}

#[derive(Debug)]
pub enum MergeError {
    Compare {
        revision: Revision,
        error: DiffError,
    },
    Diff(DiffError),
    UnresolvedConflicts,
}

impl fmt::Display for MergeError {
    fn fmt(&self, text: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Compare { revision, error } => write!(text, "{revision:?} comparison: {error}"),
            Self::Diff(error) => error.fmt(text),
            Self::UnresolvedConflicts => text.write_str("merge has unresolved conflicts"),
        }
    }
}

impl std::error::Error for MergeError {}

#[derive(Debug)]
pub struct MergePlan<'input> {
    inputs: [&'input [u8]; 3],
    blocks: Vec<MergeBlock>,
}

impl MergePlan<'_> {
    pub fn blocks(&self) -> &[MergeBlock] {
        &self.blocks
    }

    pub fn project(&self, revision: Revision, mut output: impl FnMut(&[u8])) {
        for block in &self.blocks {
            output(self.segment(revision, block));
        }
    }

    /// Write a complete automatic merge. Conflicted plans call no writer.
    pub fn write_merged(&self, mut output: impl FnMut(&[u8])) -> Result<(), MergeError> {
        if self
            .blocks
            .iter()
            .any(|block| block.kind == MergeKind::Conflict)
        {
            return Err(MergeError::UnresolvedConflicts);
        }
        for block in &self.blocks {
            let revision = match block.kind {
                MergeKind::Unchanged => Revision::Base,
                MergeKind::Left | MergeKind::Identical => Revision::Left,
                MergeKind::Right => Revision::Right,
                MergeKind::Conflict => unreachable!("conflicts were checked before writing"),
            };
            output(self.segment(revision, block));
        }
        Ok(())
    }

    fn segment(&self, revision: Revision, block: &MergeBlock) -> &[u8] {
        match revision {
            Revision::Base => &self.inputs[0][block.base.clone()],
            Revision::Left => &self.inputs[1][block.left.clone()],
            Revision::Right => &self.inputs[2][block.right.clone()],
        }
    }
}

pub fn plan_merge<'input>(
    base: &'input [u8],
    left: &'input [u8],
    right: &'input [u8],
    max_lines: usize,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<MergePlan<'input>, MergeError> {
    let inputs = [base, left, right];
    let left_diff = verified_edits(base, left, Revision::Left, max_lines, cancelled)?;
    let right_diff = verified_edits(base, right, Revision::Right, max_lines, cancelled)?;
    assemble(inputs, left_diff, right_diff, cancelled)
}

type Edits = std::iter::Peekable<std::vec::IntoIter<Change>>;

/// Validate both edit streams before resolving any conflicts. Reconstruction
/// proves byte coverage, not uniqueness of the alignment of repeated lines.
pub fn merge_from_edits<'a>(
    inputs: [&'a [u8]; 3],
    edits: [Vec<Change>; 2],
    max_lines: usize,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<MergePlan<'a>, MergeError> {
    let [base, left, right] = inputs;
    let validate = |bytes: &'a [u8], revision, cancelled: &mut dyn FnMut() -> bool| {
        let side = if revision == Revision::Base {
            Side::Before
        } else {
            Side::After
        };
        let text = super::checked_text(bytes, side)
            .map_err(|error| MergeError::Compare { revision, error })?;
        for (index, _) in text.split_inclusive('\n').enumerate() {
            if index >= max_lines {
                return Err(MergeError::Compare {
                    revision,
                    error: DiffError::LineBudgetExceeded {
                        side,
                        limit: max_lines,
                    },
                });
            }
            if index % 4096 == 0 && cancelled() {
                return Err(MergeError::Diff(DiffError::Cancelled));
            }
        }
        Ok(text)
    };
    check_cancelled(cancelled).map_err(MergeError::Diff)?;
    let before = validate(base, Revision::Base, cancelled)?;
    let mut check = |bytes, revision, changes: Vec<Change>| {
        let after = validate(bytes, revision, cancelled)?;
        let boundary = |data: &[u8], pos: usize| {
            pos == 0 || pos == data.len() || data.get(pos - 1) == Some(&b'\n')
        };
        let mut previous = None;
        for change in &changes {
            check_cancelled(cancelled).map_err(MergeError::Diff)?;
            let (a, b) = (&change.before, &change.after);
            if !boundary(base, a.start)
                || !boundary(base, a.end)
                || !boundary(bytes, b.start)
                || !boundary(bytes, b.end)
                || previous.is_some_and(|end| a.start <= end)
                || base.get(a.clone()) == bytes.get(b.clone())
            {
                return Err(MergeError::Diff(DiffError::InvalidDiff));
            }
            previous = Some(a.end);
        }
        let diff = super::LineDiff {
            before,
            after,
            changes,
        };
        for side in [Side::Before, Side::After] {
            diff.reconstruct(side, cancelled, |_| {})
                .map_err(MergeError::Diff)?;
        }
        Ok(diff.changes.into_iter().peekable())
    };
    let [l, r] = edits;
    let l = check(left, Revision::Left, l)?;
    let r = check(right, Revision::Right, r)?;
    assemble(inputs, l, r, cancelled)
}

fn assemble<'a>(
    inputs: [&'a [u8]; 3],
    mut left_diff: Edits,
    mut right_diff: Edits,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<MergePlan<'a>, MergeError> {
    let [base, left, right] = inputs;
    let mut cursor = Cursor::default();
    let mut blocks = Vec::new();

    while let Some((first_is_left, first)) = next_edit(&mut left_diff, &mut right_diff) {
        check_cancelled(cancelled).map_err(MergeError::Diff)?;
        let start = first.before.start;
        if cursor.base < start {
            blocks.push(cursor.advance(inputs, start, None, None)?);
        }

        let mut end = first.before.end;
        let (mut last_left, mut last_right) = if first_is_left {
            (left_diff.next(), None)
        } else {
            (None, right_diff.next())
        };
        while let Some((is_left, candidate)) = next_edit(&mut left_diff, &mut right_diff) {
            let (other, other_input) = if is_left {
                (last_right.as_ref(), right)
            } else {
                (last_left.as_ref(), left)
            };
            if !overlaps(start..end, &candidate.before)
                && !loses_eof_line_boundary(base.len(), candidate, other, other_input)
            {
                break;
            }
            check_cancelled(cancelled).map_err(MergeError::Diff)?;
            end = end.max(candidate.before.end);
            if is_left {
                last_left = left_diff.next();
            } else {
                last_right = right_diff.next();
            }
        }
        blocks.push(cursor.advance(inputs, end, last_left.as_ref(), last_right.as_ref())?);
    }

    if cursor.base < base.len() {
        blocks.push(cursor.advance(inputs, base.len(), None, None)?);
    }
    if [cursor.base, cursor.left, cursor.right] != inputs.map(<[u8]>::len) {
        return Err(MergeError::Diff(DiffError::InvalidDiff));
    }
    check_cancelled(cancelled).map_err(MergeError::Diff)?;
    Ok(MergePlan { inputs, blocks })
}

fn verified_edits(
    base: &[u8],
    side: &[u8],
    revision: Revision,
    max_lines: usize,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<std::iter::Peekable<std::vec::IntoIter<Change>>, MergeError> {
    let wrap = |error| MergeError::Compare {
        revision: match &error {
            DiffError::InvalidUtf8 {
                side: Side::Before, ..
            }
            | DiffError::LineBudgetExceeded {
                side: Side::Before, ..
            } => Revision::Base,
            _ => revision,
        },
        error,
    };
    let diff = compare_lines(base, side, max_lines, cancelled).map_err(wrap)?;
    diff.reconstruct(Side::After, cancelled, |_| {})
        .map_err(wrap)?;
    Ok(diff.changes.into_iter().peekable())
}

fn next_edit<'edit>(
    left: &'edit mut std::iter::Peekable<std::vec::IntoIter<Change>>,
    right: &'edit mut std::iter::Peekable<std::vec::IntoIter<Change>>,
) -> Option<(bool, &'edit Change)> {
    match (left.peek(), right.peek()) {
        (Some(left), Some(right)) => {
            // An insertion at the start of a replacement is applied first.
            let position = |change: &Change| (change.before.start, change.before.end);
            if position(left) <= position(right) {
                Some((true, left))
            } else {
                Some((false, right))
            }
        }
        (Some(edit), None) => Some((true, edit)),
        (None, Some(edit)) => Some((false, edit)),
        (None, None) => None,
    }
}

// A replacement that removes the final LF cannot be followed by an
// independent EOF line insertion without joining the two edited lines.
fn loses_eof_line_boundary(
    base_end: usize,
    insertion: &Change,
    other: Option<&Change>,
    other_input: &[u8],
) -> bool {
    insertion.before == (base_end..base_end)
        && other.is_some_and(|change| {
            change.before.end == base_end
                && !change.before.is_empty()
                && !change.after.is_empty()
                && other_input[change.after.end - 1] != b'\n'
        })
}

fn overlaps(group: Range<usize>, edit: &Range<usize>) -> bool {
    if edit.is_empty() {
        if group.is_empty() {
            group.start == edit.start
        } else {
            group.start < edit.start && edit.start < group.end
        }
    } else {
        !group.is_empty() && edit.start < group.end
    }
}

#[derive(Default)]
struct Cursor {
    base: usize,
    left: usize,
    right: usize,
}

impl Cursor {
    fn advance(
        &mut self,
        inputs: [&[u8]; 3],
        base_end: usize,
        left: Option<&Change>,
        right: Option<&Change>,
    ) -> Result<MergeBlock, MergeError> {
        let end_for = |start, last: Option<&Change>| {
            let (base_anchor, side_anchor) =
                last.map_or((self.base, start), |edit| (edit.before.end, edit.after.end));
            let gap = base_end.checked_sub(base_anchor)?;
            side_anchor.checked_add(gap)
        };
        let invalid = || MergeError::Diff(DiffError::InvalidDiff);
        let left_end = end_for(self.left, left).ok_or_else(invalid)?;
        let right_end = end_for(self.right, right).ok_or_else(invalid)?;
        let base = self.base..base_end;
        let left = self.left..left_end;
        let right = self.right..right_end;
        let original = inputs[0].get(base.clone()).ok_or_else(invalid)?;
        let left_bytes = inputs[1].get(left.clone()).ok_or_else(invalid)?;
        let right_bytes = inputs[2].get(right.clone()).ok_or_else(invalid)?;

        let kind = match (left_bytes == original, right_bytes == original) {
            (true, true) => MergeKind::Unchanged,
            (false, true) => MergeKind::Left,
            (true, false) => MergeKind::Right,
            (false, false) if left_bytes == right_bytes => MergeKind::Identical,
            (false, false) => MergeKind::Conflict,
        };

        (self.base, self.left, self.right) = (base_end, left_end, right_end);
        Ok(MergeBlock {
            base,
            left,
            right,
            kind,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn merge<'a>(base: &'a str, left: &'a str, right: &'a str) -> MergePlan<'a> {
        let plan = plan_merge(
            base.as_bytes(),
            left.as_bytes(),
            right.as_bytes(),
            100,
            &mut || false,
        )
        .unwrap();
        for (revision, source) in [
            (Revision::Base, base),
            (Revision::Left, left),
            (Revision::Right, right),
        ] {
            let mut result = Vec::new();
            plan.project(revision, |part| result.extend_from_slice(part));
            assert_eq!(result, source.as_bytes());
        }
        plan
    }

    fn merged(plan: &MergePlan<'_>) -> Vec<u8> {
        let mut bytes = Vec::new();
        plan.write_merged(|part| bytes.extend_from_slice(part))
            .unwrap();
        bytes
    }

    #[test]
    fn reconstructs_short_inputs_across_all_binary_line_sequences() {
        let mut inputs = vec![String::new()];
        for lines in 1..=3 {
            for contents in 0..(1 << lines) {
                let input = (0..lines)
                    .map(|bit| {
                        if contents & (1 << bit) == 0 {
                            "A\n"
                        } else {
                            "B\n"
                        }
                    })
                    .collect::<String>();
                inputs.push(input);
            }
        }
        for base in &inputs {
            for left in &inputs {
                for right in &inputs {
                    let forward = merge(base, left, right);
                    let reverse = merge(base, right, left);
                    let mut output = Vec::new();
                    let left_result = forward.write_merged(|part| output.extend_from_slice(part));
                    let mut swapped = Vec::new();
                    let right_result = reverse.write_merged(|part| swapped.extend_from_slice(part));
                    assert_eq!(left_result.is_ok(), right_result.is_ok());
                    assert_eq!(output, swapped);
                }
            }
        }
    }

    #[test]
    #[ignore = "generates three 10-million-code-point inputs"]
    fn measures_large_three_way_merge() {
        use std::time::Instant;

        let middle = "A repeated line.\n".repeat(600_000);
        let middle = &middle[..9_999_990];
        let make = |head, tail| format!("{head}\n{middle}\n{tail}\n");
        let base = make("base", "end");
        let left = make("next", "end");
        let right = make("base", "new");
        let expected = make("next", "new");
        assert!(
            [&base, &left, &right]
                .iter()
                .all(|text| text.chars().count() == 10_000_000)
        );

        let start = Instant::now();
        let plan = plan_merge(
            base.as_bytes(),
            left.as_bytes(),
            right.as_bytes(),
            1_000_000,
            &mut || false,
        )
        .unwrap();
        let plan_time = start.elapsed();
        let mut output = Vec::new();
        plan.write_merged(|part| output.extend_from_slice(part))
            .unwrap();
        assert_eq!(output, expected.as_bytes());
        for (revision, source) in [
            (Revision::Base, &base),
            (Revision::Left, &left),
            (Revision::Right, &right),
        ] {
            output.clear();
            plan.project(revision, |part| output.extend_from_slice(part));
            assert_eq!(output, source.as_bytes());
        }
        println!(
            "plan_ms={:.2} total_ms={:.2} blocks={}",
            plan_time.as_secs_f64() * 1000.0,
            start.elapsed().as_secs_f64() * 1000.0,
            plan.blocks().len()
        );
    }

    #[test]
    fn combines_distinct_and_identical_edits_symmetrically() {
        let base = "A\nB\nC\nD\n";
        let left = "P\nA\nZ\nC\nD\n";
        let right = "A\nZ\nC\nZ\n";
        assert_eq!(merged(&merge(base, left, right)), b"P\nA\nZ\nC\nZ\n");
        assert_eq!(merged(&merge(base, right, left)), b"P\nA\nZ\nC\nZ\n");
        assert_eq!(merged(&merge("", "🐈\n", "🐈\n")), "🐈\n".as_bytes());
        assert_eq!(merged(&merge("A\n", "", "A\n")), b"");
    }

    #[test]
    fn preserves_insertion_order_at_replacement_edges() {
        let base = "A\nB\nC\n";
        let left = "A\nX\nB\nY\nC\n";
        let right = "A\nR\nC\n";
        assert_eq!(merged(&merge(base, left, right)), b"A\nX\nR\nY\nC\n");
    }

    #[test]
    fn conflicts_when_an_eof_insertion_would_join_a_changed_line() {
        let base = "A\nB\n";
        for (left, right) in [("A\nL", "A\nB\nX\n"), ("A\nB\nX\n", "A\nL")] {
            let plan = merge(base, left, right);
            assert_eq!(plan.blocks().last().unwrap().kind, MergeKind::Conflict);
            assert!(matches!(
                plan.write_merged(|_| panic!("wrote conflicted result")),
                Err(MergeError::UnresolvedConflicts)
            ));
        }
        assert_eq!(merged(&merge(base, "A\nL\n", "A\nB\nX\n")), b"A\nL\nX\n");
        assert_eq!(merged(&merge(base, "A\n", "A\nB\nX\n")), b"A\nX\n");
    }

    #[test]
    fn keeps_simultaneous_different_insertions_unresolved() {
        let plan = merge("A\nB\n", "A\nX\nB\n", "A\nY\nB\n");
        let conflicts: Vec<_> = plan
            .blocks()
            .iter()
            .filter(|block| block.kind == MergeKind::Conflict)
            .collect();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].base, 2..2);
        assert!(matches!(
            plan.write_merged(|_| panic!("wrote conflicted result")),
            Err(MergeError::UnresolvedConflicts)
        ));
    }

    #[test]
    fn groups_overlapping_changes_and_restores_unchanged_gaps() {
        let base = "A\nB\nC\nD\nE\nF\n";
        let left = "A\nX\nD\nY\nF\n";
        let right = "A\nB\nZ\nF\n";
        let plan = merge(base, left, right);
        let conflicts: Vec<_> = plan
            .blocks()
            .iter()
            .filter(|block| block.kind == MergeKind::Conflict)
            .collect();
        assert_eq!(conflicts.len(), 1);
        let conflict = conflicts[0];
        assert_eq!(&base[conflict.base.clone()], "B\nC\nD\nE\n");
        assert_eq!(&left[conflict.left.clone()], "X\nD\nY\n");
        assert_eq!(&right[conflict.right.clone()], "B\nZ\n");
    }

    #[test]
    fn conflicts_when_deletion_and_edit_touch_the_same_original_bytes() {
        let plan = merge("\u{feff}A\r\nB", "\u{feff}A\r\n", "\u{feff}A\r\nBL");
        assert!(
            plan.blocks()
                .iter()
                .any(|block| block.kind == MergeKind::Conflict)
        );
    }
}
