"""Tests for tools/research_check.py using inline string fixtures."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools" / "research_check.py"
sys.path.insert(0, str(ROOT / "tools"))

import research_check  # noqa: E402

PASSING = """# R1

## Summary
- Claude Code exposes hooks [https://example.com/hooks].
- Codex remote control is unknown.

## Findings
- Claude Code supports hooks [https://docs.example.com/hooks].
- Antigravity docs are unknown.
* Codex supports approvals https://example.com/approvals

## Table
| Tool | Supported | Available | Used by StunTerm | Official | yes/no | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | yes | YES | no | unknown | No | https://example.com/hooks |
| Codex | NO | Unknown | yes | Yes | yes | unknown |

## Unknowns
- Pricing for Antigravity is unknown.

## Sources
- https://example.com/hooks
- https://example.com/approvals
"""

FAIL_BAD_TABLE = PASSING.replace(
    "| Codex | NO | Unknown | yes | Yes | yes | unknown |",
    "| Codex | NO | maybe | yes | Yes | yes | unknown |",
)

FAIL_BAD_FINDINGS = PASSING.replace(
    "- Antigravity docs are unknown.",
    "- Antigravity has a hooks system.",
)

FAIL_HEADING_ORDER = PASSING.replace("## Table", "## TMoved").replace(
    "## Unknowns", "## Table"
).replace("## TMoved", "## Unknowns")

FAIL_TOO_LONG = PASSING + "\n" * 130

PASSING_LOCAL = PASSING.replace(
    "- Antigravity docs are unknown.",
    "- Antigravity docs live locally [local: notes/antigravity.md].",
)

FAIL_UNCLOSED_LOCAL = PASSING.replace(
    "- Antigravity docs are unknown.",
    "- Antigravity docs live locally [local: notes/antigravity.md.",
)


class ResearchCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="research-check-")
        self.addCleanup(self.tmp.cleanup)

    def write_fixture(self, name, text):
        path = Path(self.tmp.name) / name
        path.write_text(text, encoding="utf-8")
        return path

    def run_cli(self, *paths):
        return subprocess.run(
            [sys.executable, str(TOOL)] + [str(p) for p in paths],
            text=True,
            capture_output=True,
            timeout=20,
        )

    def line_of(self, text, needle):
        for idx, line in enumerate(text.splitlines(), 1):
            if needle in line:
                return idx
        self.fail("needle %r not found in fixture" % needle)

    def assert_has_failure(self, path, text, needle, reason_part, line=None):
        result = self.run_cli(path)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        if line is None:
            line = self.line_of(text, needle)
        expected_prefix = "%s:%d: " % (path, line)
        matching = [
            line for line in result.stdout.splitlines()
            if line.startswith(expected_prefix) and reason_part in line
        ]
        self.assertTrue(matching, "no failure like %r in: %r" % (reason_part, result.stdout))

    def test_passing_fixture(self):
        path = self.write_fixture("R1.md", PASSING)
        self.assertEqual(research_check.check_file(path), [])
        result = self.run_cli(path)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout, "")

    def test_fails_over_line_limit(self):
        path = self.write_fixture("R1.md", FAIL_TOO_LONG)
        self.assertGreater(len(FAIL_TOO_LONG.splitlines()), 150)
        self.assert_has_failure(path, FAIL_TOO_LONG, "", "maximum is 150", line=151)

    def test_fails_headings_out_of_order(self):
        path = self.write_fixture("R1.md", FAIL_HEADING_ORDER)
        self.assert_has_failure(path, FAIL_HEADING_ORDER, "## Unknowns", "out of order")

    def test_fails_findings_bullet_without_url_or_unknown(self):
        path = self.write_fixture("R1.md", FAIL_BAD_FINDINGS)
        self.assert_has_failure(
            path, FAIL_BAD_FINDINGS, "Antigravity has a hooks system",
            "Findings bullet has no http(s) URL and no 'unknown'",
        )

    def test_findings_bullet_with_local_marker_passes(self):
        path = self.write_fixture("R1.md", PASSING_LOCAL)
        self.assertEqual(research_check.check_file(path), [])
        result = self.run_cli(path)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(result.stdout, "")

    def test_fails_findings_bullet_with_unclosed_local_marker(self):
        path = self.write_fixture("R1.md", FAIL_UNCLOSED_LOCAL)
        self.assert_has_failure(
            path, FAIL_UNCLOSED_LOCAL, "Antigravity docs live locally",
            "Findings bullet has no http(s) URL and no 'unknown'",
        )

    def test_fails_table_cell_not_yes_no_unknown(self):
        path = self.write_fixture("R1.md", FAIL_BAD_TABLE)
        self.assert_has_failure(path, FAIL_BAD_TABLE, "| Codex | NO | maybe", "must be yes/no/unknown")

    def test_multiple_files_reports_each_failure(self):
        good = self.write_fixture("R1.md", PASSING)
        bad_a = self.write_fixture("R2.md", FAIL_BAD_FINDINGS.replace("# R1", "# R2", 1))
        bad_b = self.write_fixture("R3.md", FAIL_BAD_TABLE.replace("# R1", "# R3", 1))
        result = self.run_cli(good, bad_a, bad_b)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        lines = result.stdout.strip().splitlines()
        self.assertTrue(any(line.startswith("%s:" % bad_a) for line in lines))
        self.assertTrue(any(line.startswith("%s:" % bad_b) for line in lines))
        self.assertFalse(any(line.startswith("%s:" % good) for line in lines))


if __name__ == "__main__":
    unittest.main()
