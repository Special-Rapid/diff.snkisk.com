# Diff engine prototype

This crate evaluates UTF-8 line diffing in native Rust. Line terminators and original UTF-8 bytes are preserved. A changed line is reported at line granularity, even when a change affects only one character.

The algorithm maps line changes to byte ranges. When only one distinct line is shared between the inputs, it pairs that line's occurrences in order while preserving any equal prefix and suffix. Other inputs use Histogram. The probe applies changes in both directions, verifies the reconstructed bytes and SHA-256 digests, and reports only measurements and digests. It never publishes or transmits the input text.

## Reproduce

Run from the repository root with the pinned Rust toolchain and Python 3 on macOS or Linux.

```sh
cargo test --workspace --locked
cargo build --release --locked --bin line-diff-probe
python3 crates/diff-engine/benchmark.py --probe target/release/line-diff-probe
```

The deterministic corpus includes ASCII, Japanese, four-byte Unicode characters, combining characters, repeated and fully changed lines, a very long single line, BOM, and mixed line endings. Each case reports byte, code point and line counts, hashes, changed bytes, wall time, read/diff/verification times, and the child process's peak resident memory. A lightweight supervisor launches the probe in a separate process so the generator's resident memory is excluded from the measurement. Range size measures in-memory change ranges, independent of input storage.

The benchmark deadline stops an individual probe process and marks that result incomplete. An optional RSS budget also checks sampled process RSS and the reported peak. Sampling may miss a short-lived overrun before the process is stopped. The engine checks cooperative cancellation around the library computation. The probe supervisor provides cancellation during that computation.
