#!/usr/bin/env python3
"""Generate UTF-8 inputs and measure the line-diff prototype on macOS or Linux."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import platform
import signal
import subprocess
import tempfile
import sys


cancel_requested = False


METRICS = {
    "read_ms": float,
    "compare_ms": float,
    "verify_ms": float,
    "hunks": int,
    "changed_before_bytes": int,
    "changed_after_bytes": int,
    "range_bytes": int,
}


def repeat_to(pattern, count):
    repeats, tail = divmod(count, len(pattern))
    return pattern.encode() * repeats + pattern[:tail].encode()


def fixtures(size):
    ascii_text = repeat_to("a line, surrounding text\nother lines\n", size)
    yield "identical-ascii", ascii_text, ascii_text

    japanese = repeat_to("元の文章の一行目\n二行目\r\n", size)
    yield "insert-japanese-line", japanese, "追加\n".encode() + japanese

    before = repeat_to("🐈‍⬛ former\n🐈‍⬛ alpha\n", size)
    after = repeat_to("🦁‍🌙 changed\n🦁‍🌙 delta\n", size)
    yield "all-lines-changed", before, after

    before = repeat_to("か\u3099\t繰り返し\r\ncommon\n", size)
    after = repeat_to("か\u3099\t繰り返し\r\nchanged\n", size)
    yield "repeated-combining", before, after

    single = repeat_to("🦁", size)
    offset = size // 2 * 4
    after = single[:offset] + "🐈".encode() + single[offset + 4 :]
    yield "one-long-emoji-line", single, after

    before = "\ufeff\t元\r\n".encode() + repeat_to("line\r\n", size)
    after = "\t元\n".encode() + repeat_to("line\n", size) + b"\n"
    yield "bom-and-line-endings", before, after


def run_supervisor(command, timeout, max_rss, output, errors, cancelled=lambda: False):
    supervisor = Path(__file__).with_name("probe-supervisor.py")
    arguments = [
        sys.executable, str(supervisor), str(timeout), str(max_rss or ""),
        str(output), str(errors), *command,
    ]
    with subprocess.Popen(arguments, stdout=subprocess.PIPE, text=True) as process:
        while not cancelled():
            try:
                stdout, _ = process.communicate(timeout=0.1)
                break
            except subprocess.TimeoutExpired:
                continue
        if cancelled():
            process.terminate()
            process.wait()
            raise KeyboardInterrupt
        if process.returncode == 130:
            raise KeyboardInterrupt
        if process.returncode != 0:
            raise RuntimeError(f"probe supervisor exited with status {process.returncode}")
    return json.loads(stdout)


def describe(data):
    text = data.decode("utf-8")
    return {
        "bytes": len(data),
        "code_points": len(text),
        "lines": data.count(b"\n") + int(bool(data) and not data.endswith(b"\n")),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def measure(probe, paths, name, before, after, options):
    before_path, after_path, out_path, err_path = paths
    before_path.write_bytes(before)
    after_path.write_bytes(after)
    before_info, after_info = describe(before), describe(after)

    command = [str(probe), str(before_path), str(after_path), str(options.max_lines)]
    outcome, exit_code, peak_rss, elapsed = run_supervisor(
        command, options.timeout, options.max_rss, out_path, err_path, lambda: cancel_requested
    )

    result = {
        "case": name, "status": outcome, "before": before_info, "after": after_info,
        "deadline_seconds": options.timeout, "max_lines_per_side": options.max_lines,
        "rss_budget_bytes": options.max_rss, "peak_rss_bytes": peak_rss,
        "elapsed_seconds": round(elapsed, 4), "exit_code": exit_code,
    }
    if outcome == "completed":
        try:
            record = dict(line.split("=", 1) for line in out_path.read_text().splitlines())
            if (
                record["status"] != "verified"
                or record["before_sha256"] != before_info["sha256"]
                or record["after_sha256"] != after_info["sha256"]
            ):
                raise ValueError("verification record did not match original inputs")
            result["metrics"] = {key: parse(record[key]) for key, parse in METRICS.items()}
            result["status"] = "verified" if peak_rss is not None else "peak_rss_unavailable"
        except (OSError, KeyError, ValueError):
            result["status"] = "invalid_probe_output"
    elif outcome in {"probe_failed", "invalid_utf8", "line_budget_exceeded"}:
        result["error"] = err_path.read_text(errors="replace")[:500].strip()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe", type=Path, required=True)
    parser.add_argument("--code-points", type=int, default=10_000_000)
    parser.add_argument("--timeout", type=float, default=30.0, help="wall seconds per case")
    parser.add_argument("--max-lines", type=int, default=10_000_000)
    parser.add_argument("--max-rss", type=int, help="sampled RSS budget in bytes")
    options = parser.parse_args()
    if platform.system() not in {"Darwin", "Linux"}:
        parser.error("peak RSS measurement requires macOS or Linux")
    if options.code_points < 1 or not math.isfinite(options.timeout) or options.timeout <= 0 or options.max_lines < 0:
        parser.error("code points and timeout must be positive and max lines nonnegative")
    if options.max_rss is not None and options.max_rss < 1:
        parser.error("RSS budget must be positive")
    probe = options.probe.resolve(strict=True)
    print(json.dumps({
        "platform": platform.platform(), "machine": platform.machine(),
        "algorithm": "Histogram with single-shared-line matching", "input_generator": "deterministic fixed patterns",
    }), flush=True)
    successes = True
    with tempfile.TemporaryDirectory(prefix="line-diff-bench-") as directory:
        root = Path(directory)
        paths = [root / name for name in ("before", "after", "output", "errors")]
        for name, before, after in fixtures(options.code_points):
            result = measure(probe, paths, name, before, after, options)
            successes = successes and result["status"] == "verified"
            print(json.dumps(result), flush=True)
    return 0 if successes else 1


def cancel(_signum, _frame):
    global cancel_requested
    cancel_requested = True


if __name__ == "__main__":
    signal.signal(signal.SIGINT, cancel)
    signal.signal(signal.SIGTERM, cancel)
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print(json.dumps({"status": "cancelled"}), flush=True)
        raise SystemExit(130)
