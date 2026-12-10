use std::{
    env,
    error::Error,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    str,
};

use diff_engine::{
    Side, compare_lines,
    merge::{MergeKind, plan_merge},
};
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_INPUT: usize = 40_000_000;
const MAX_CODE_POINTS: usize = 10_000_000;
const MAX_OUTPUT: usize = 64 * 1024 * 1024;

fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    let bind = env::var("DIFF_BIND").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let inputs = env::var_os("DIFF_INPUT_DIRECTORY")
        .map_or_else(|| env::temp_dir().join("diff-inputs"), PathBuf::from);
    fs::create_dir_all(&inputs)?;
    let server = Server::http(bind)?;
    for mut request in server.incoming_requests() {
        let (status, bytes, content_type) = response(&mut request, &inputs);
        let mut response = Response::from_data(bytes).with_status_code(status);
        response
            .add_header(Header::from_bytes("Content-Type", content_type).expect("valid header"));
        response.add_header(Header::from_bytes("Cache-Control", "no-store").expect("valid header"));
        // A disconnected caller must not stop the container.
        let _ = request.respond(response);
    }
    Ok(())
}

fn response(request: &mut Request, root: &Path) -> (u16, Vec<u8>, &'static str) {
    let result = match (request.method(), request.url()) {
        (&Method::Get, "/health") => return (200, b"ok".to_vec(), "text/plain"),
        (&Method::Put, "/slots/base") => return save_slot(request, root, "base"),
        (&Method::Put, "/slots/left") => return save_slot(request, root, "left"),
        (&Method::Put, "/slots/right") => return save_slot(request, root, "right"),
        (&Method::Post, "/compare/2") => compare_two(root),
        (&Method::Post, "/compare/3") => compare_three(root),
        _ => return failure(404, "not_found"),
    };
    match result {
        Ok(bytes) => (200, bytes, "application/octet-stream"),
        Err(reason) => failure(422, reason),
    }
}

fn failure(code: u16, reason: &str) -> (u16, Vec<u8>, &'static str) {
    (code, reason.as_bytes().to_vec(), "text/plain")
}

fn save_slot(request: &mut Request, root: &Path, name: &str) -> (u16, Vec<u8>, &'static str) {
    let Some(bytes) = request.body_length() else {
        return failure(411, "length_required");
    };
    if bytes > MAX_INPUT {
        return failure(413, "input_budget_exceeded");
    }
    let partial = root.join(format!("{name}.part"));
    let save = (|| {
        let mut file = File::create(&partial)?;
        let actual = io::copy(&mut request.as_reader().take(bytes as u64 + 1), &mut file)?;
        if actual != bytes as u64 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "wrong input length",
            ));
        }
        fs::rename(&partial, root.join(name))
    })();
    if save.is_err() {
        let _ = fs::remove_file(partial);
        return failure(400, "incomplete_input");
    }
    (204, Vec::new(), "text/plain")
}

fn read(root: &Path, slot: &str) -> Result<Vec<u8>, &'static str> {
    let file = File::open(root.join(slot)).map_err(|_| "missing_input")?;
    let mut bytes = Vec::new();
    file.take(MAX_INPUT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "input_read_failed")?;
    let text = str::from_utf8(&bytes).map_err(|_| "invalid_utf8")?;
    if bytes.len() > MAX_INPUT || text.chars().count() > MAX_CODE_POINTS {
        return Err("input_budget_exceeded");
    }
    Ok(bytes)
}

fn compare_two(root: &Path) -> Result<Vec<u8>, &'static str> {
    let before = read(root, "left")?;
    let after = read(root, "right")?;
    let diff = compare_lines(&before, &after, MAX_CODE_POINTS, &mut || false)
        .map_err(|_| "comparison_failed")?;
    for side in [Side::Before, Side::After] {
        diff.reconstruct(side, &mut || false, |_| {})
            .map_err(|_| "verification_failed")?;
    }
    encode(
        diff.changes().iter().map(|change| {
            [
                change.before.start,
                change.before.end,
                change.after.start,
                change.after.end,
            ]
        }),
        diff.changes().len(),
    )
}

fn compare_three(root: &Path) -> Result<Vec<u8>, &'static str> {
    let base = read(root, "base")?;
    let left = read(root, "left")?;
    let right = read(root, "right")?;
    let plan = plan_merge(&base, &left, &right, MAX_CODE_POINTS, &mut || false)
        .map_err(|_| "comparison_failed")?;
    encode(
        plan.blocks().iter().map(|block| {
            [
                block.base.start,
                block.base.end,
                block.left.start,
                block.left.end,
                block.right.start,
                block.right.end,
                match block.kind {
                    MergeKind::Unchanged => 0,
                    MergeKind::Left => 1,
                    MergeKind::Right => 2,
                    MergeKind::Identical => 3,
                    MergeKind::Conflict => 4,
                },
            ]
        }),
        plan.blocks().len(),
    )
}

fn encode<const N: usize>(
    records: impl Iterator<Item = [usize; N]>,
    count: usize,
) -> Result<Vec<u8>, &'static str> {
    let size = count
        .checked_mul(N * 4)
        .filter(|&size| size <= MAX_OUTPUT)
        .ok_or("output_budget_exceeded")?;
    let mut output = Vec::new();
    output
        .try_reserve_exact(size)
        .map_err(|_| "output_budget_exceeded")?;
    for record in records {
        for value in record {
            let encoded = u32::try_from(value).map_err(|_| "output_budget_exceeded")?;
            output.extend_from_slice(&encoded.to_le_bytes());
        }
    }
    Ok(output)
}
