import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from benchmark import run_supervisor


class SupervisorTest(unittest.TestCase):
    def test_probe_rss_excludes_large_generator_parent(self):
        generator_memory = bytearray(96 * 1024 * 1024)
        for offset in range(0, len(generator_memory), 4096):
            generator_memory[offset] = 1

        probe = shutil.which("true")
        self.assertIsNotNone(probe)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            status, code, peak_rss, _ = run_supervisor(
                [probe], 5, 64 * 1024 * 1024, root / "output", root / "errors"
            )
        self.assertEqual((status, code), ("completed", 0))
        self.assertLess(peak_rss, len(generator_memory))

    def test_cancellation_reaps_running_probe(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            marker = root / "probe-pid"
            command = [
                sys.executable, "-c",
                "import os, sys, time; from pathlib import Path; "
                "Path(sys.argv[1]).write_text(str(os.getpid())); time.sleep(30)",
                str(marker),
            ]
            with self.assertRaises(KeyboardInterrupt):
                run_supervisor(
                    command, 5, None, root / "output", root / "errors",
                    cancelled=lambda: marker.exists() and marker.stat().st_size > 0,
                )
            process_id = int(marker.read_text())
            with self.assertRaises(ProcessLookupError):
                os.kill(process_id, 0)
