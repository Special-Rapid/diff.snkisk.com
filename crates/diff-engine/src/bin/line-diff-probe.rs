use std::{env, error::Error, fmt::Write, fs, process::ExitCode, time::Instant};

use diff_engine::{DiffError, Side, compare_lines};
use sha2::{Digest, Sha256};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            match error.downcast_ref::<DiffError>() {
                Some(DiffError::InvalidUtf8 { .. }) => ExitCode::from(2),
                Some(DiffError::LineBudgetExceeded { .. }) => ExitCode::from(3),
                _ => ExitCode::FAILURE,
            }
        }
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = env::args_os().skip(1);
    let (Some(before_path), Some(after_path), Some(limit), None) =
        (args.next(), args.next(), args.next(), args.next())
    else {
        return Err("usage: line-diff-probe BEFORE AFTER MAX_LINES".into());
    };
    let max_lines = limit.to_str().ok_or("invalid line limit")?.parse()?;
    let start = Instant::now();
    let before =
        fs::read(before_path).map_err(|error| format!("cannot read before input: {error}"))?;
    let after =
        fs::read(after_path).map_err(|error| format!("cannot read after input: {error}"))?;
    let read_time = start.elapsed();

    let start = Instant::now();
    let diff = compare_lines(&before, &after, max_lines, &mut || false)?;
    let compare_time = start.elapsed();

    let start = Instant::now();
    let before_hash = verify(&diff, Side::Before, &before)?;
    let after_hash = verify(&diff, Side::After, &after)?;
    let verify_time = start.elapsed();

    let changes = diff.changes();
    println!("status=verified");
    println!("read_ms={:.3}", read_time.as_secs_f64() * 1000.0);
    println!("compare_ms={:.3}", compare_time.as_secs_f64() * 1000.0);
    println!("verify_ms={:.3}", verify_time.as_secs_f64() * 1000.0);
    println!("hunks={}", changes.len());
    println!(
        "changed_before_bytes={}",
        changes
            .iter()
            .map(|change| change.before.len())
            .sum::<usize>()
    );
    println!(
        "changed_after_bytes={}",
        changes
            .iter()
            .map(|change| change.after.len())
            .sum::<usize>()
    );
    println!("range_bytes={}", size_of_val(changes));
    println!("before_sha256={before_hash}");
    println!("after_sha256={after_hash}");
    Ok(())
}

fn verify(
    diff: &diff_engine::LineDiff<'_>,
    side: Side,
    expected: &[u8],
) -> Result<String, Box<dyn Error>> {
    let mut reconstructed = Sha256::new();
    let mut remaining = expected;
    let mut mismatch = false;
    diff.reconstruct(side, &mut || false, |part| {
        if let Some(tail) = remaining.strip_prefix(part) {
            remaining = tail;
        } else {
            mismatch = true;
        }
        reconstructed.update(part);
    })?;

    let hash = reconstructed.finalize();
    if mismatch || !remaining.is_empty() || hash != Sha256::digest(expected) {
        return Err(format!("{side:?} reconstruction mismatch").into());
    }
    let mut hex = String::with_capacity(hash.len() * 2);
    for byte in hash {
        write!(&mut hex, "{byte:02x}")?;
    }
    Ok(hex)
}
