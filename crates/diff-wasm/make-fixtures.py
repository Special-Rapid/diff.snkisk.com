"""Stage generated inputs for the localhost benchmark."""

import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "diff-engine"))
from benchmark import describe, fixtures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--code-points", type=int, default=10_000_000)
    parser.add_argument("--output", type=Path, default=Path("target/probe-web/fixtures"))
    options = parser.parse_args()
    if options.code_points < 1:
        parser.error("code points must be positive")
    options.output.mkdir(parents=True, exist_ok=True)
    manifest = []
    for name, before, after in fixtures(options.code_points):
        (options.output / f"{name}-before.txt").write_bytes(before)
        (options.output / f"{name}-after.txt").write_bytes(after)
        manifest.append({"name": name, "before": describe(before), "after": describe(after)})
    (options.output / "manifest.json").write_text(json.dumps(manifest))


if __name__ == "__main__":
    main()
