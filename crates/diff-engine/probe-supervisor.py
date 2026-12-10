#!/usr/bin/env python3
"""Measure one native probe, in a process that never holds benchmark inputs."""

import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
import time


cancel_requested = False


def current_rss_bytes(pid):
    result = subprocess.run(
        ["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True, check=False
    )
    return int(result.stdout.strip()) * 1024 if result.stdout.strip().isdigit() else None


def run_probe(command, timeout, max_rss, output, errors):
    start = time.monotonic()
    process = subprocess.Popen(command, stdout=output, stderr=errors)
    status = usage = stop_reason = None
    try:
        while True:
            if cancel_requested:
                stop_reason = "cancelled"
                elapsed = time.monotonic() - start
                break
            finished, wait_status, usage = os.wait4(process.pid, os.WNOHANG)
            elapsed = time.monotonic() - start
            if finished:
                status = wait_status
                break
            if elapsed >= timeout:
                stop_reason = "deadline_exceeded"
                break
            if max_rss is not None:
                rss = current_rss_bytes(process.pid)
                if rss is not None and rss > max_rss:
                    stop_reason = "rss_budget_exceeded"
                    break
            time.sleep(0.02)
    finally:
        if status is None:
            try:
                process.kill()
                _, status, usage = os.wait4(process.pid, 0)
            except ChildProcessError:
                pass
        if status is not None:
            process.returncode = os.waitstatus_to_exitcode(status)

    multiplier = 1 if platform.system() == "Darwin" else 1024
    peak_rss = (usage.ru_maxrss * multiplier or None) if usage else None
    if stop_reason is not None:
        return stop_reason, process.returncode, peak_rss, elapsed
    if max_rss is not None and peak_rss is not None and peak_rss > max_rss:
        return "rss_budget_exceeded", process.returncode, peak_rss, elapsed
    if elapsed > timeout:
        return "deadline_exceeded", process.returncode, peak_rss, elapsed
    outcome = {0: "completed", 2: "invalid_utf8", 3: "line_budget_exceeded"}.get(
        process.returncode, "probe_failed"
    )
    return outcome, process.returncode, peak_rss, elapsed



def cancel(_signum, _frame):
    global cancel_requested
    cancel_requested = True


if __name__ == "__main__":
    signal.signal(signal.SIGINT, cancel)
    signal.signal(signal.SIGTERM, cancel)
    try:
        timeout, max_rss, output, errors, *command = sys.argv[1:]
        with Path(output).open("wb") as out, Path(errors).open("wb") as err:
            measurement = run_probe(
                command, float(timeout), int(max_rss) if max_rss else None, out, err
            )
        if cancel_requested:
            raise KeyboardInterrupt
        print(json.dumps(measurement))
    except KeyboardInterrupt:
        raise SystemExit(130)
