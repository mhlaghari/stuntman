#!/usr/bin/env python3
"""Check research files for the required structure and citation rules.

Usage: python tools/research_check.py FILE [FILE...]
Exit 0 when every file passes, otherwise exit 1 and print one
"FILE:LINE: reason" line per failure.
"""

import re
import sys
from pathlib import Path

MAX_LINES = 150
SECTIONS = ("## Summary", "## Findings", "## Table", "## Unknowns", "## Sources")
BOOL_COLUMNS = ("supported", "available", "used by stunterm", "official", "yes/no")
ALLOWED_CELLS = ("yes", "no", "unknown")
URL_RE = re.compile(r"https?://\S+")
UNKNOWN_RE = re.compile(r"\bunknown\b", re.IGNORECASE)
LOCAL_RE = re.compile(r"\[local:.*\]")
BULLET_RE = re.compile(r"^\s*[-*+]\s+")
SEP_CELL_RE = re.compile(r"^:?-+:?$")


def _norm(text):
    return re.sub(r"\s+", " ", text.strip().lower())


def _split_row(line):
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


def _is_separator(cells):
    return bool(cells) and all(SEP_CELL_RE.match(cell) for cell in cells)


def _section_range(lines, heading_index):
    """Return (start, end) indexes for body lines under a heading."""
    start = heading_index + 1
    end = len(lines)
    for i in range(start, len(lines)):
        if lines[i].strip().startswith("## "):
            end = i
            break
    return start, end


def check_text(text, stem):
    """Return a list of (line_no, reason) failures for one file's content."""
    failures = []
    lines = text.splitlines()
    expected_h1 = "# " + stem
    required = (expected_h1,) + SECTIONS

    if len(lines) > MAX_LINES:
        failures.append(
            (MAX_LINES + 1, "file has %d lines; maximum is %d" % (len(lines), MAX_LINES))
        )

    found = {}
    search_from = 0
    for heading in required:
        idx = None
        for i in range(search_from, len(lines)):
            if lines[i].strip() == heading:
                idx = i
                break
        if idx is None:
            earlier = [i for i, line in enumerate(lines) if line.strip() == heading]
            if earlier:
                failures.append((earlier[0] + 1, "heading %r out of order" % heading))
            else:
                failures.append((1, "missing heading %r" % heading))
        else:
            found[heading] = idx
            search_from = idx + 1

    if "## Findings" in found:
        start, end = _section_range(lines, found["## Findings"])
        for i in range(start, end):
            if BULLET_RE.match(lines[i]):
                if not (
                    URL_RE.search(lines[i])
                    or UNKNOWN_RE.search(lines[i])
                    or LOCAL_RE.search(lines[i])
                ):
                    failures.append(
                        (i + 1, "Findings bullet has no http(s) URL and no 'unknown'")
                    )

    if "## Table" in found:
        start, end = _section_range(lines, found["## Table"])
        i = start
        while i < end:
            if "|" not in lines[i]:
                i += 1
                continue
            block = []
            while i < end and "|" in lines[i] and lines[i].strip():
                block.append((i + 1, _split_row(lines[i])))
                i += 1
            rows = [(no, cells) for no, cells in block if not _is_separator(cells)]
            if not rows:
                continue
            header = rows[0][1]
            constrained = [
                (idx, header[idx])
                for idx in range(len(header))
                if _norm(header[idx]) in BOOL_COLUMNS
            ]
            for line_no, cells in rows[1:]:
                for idx, name in constrained:
                    value = cells[idx] if idx < len(cells) else ""
                    if value.strip().lower() not in ALLOWED_CELLS:
                        failures.append(
                            (
                                line_no,
                                "Table column %r must be yes/no/unknown, got %r"
                                % (name.strip(), value.strip()),
                            )
                        )
    return failures


def check_file(path):
    path = Path(path)
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError as exc:
        return [(0, "cannot read file: %s" % exc)]
    return check_text(text, path.stem)


def main(argv):
    if len(argv) < 2:
        sys.stderr.write("usage: python tools/research_check.py FILE [FILE...]\n")
        return 2
    any_failed = False
    for name in argv[1:]:
        failures = check_file(name)
        if failures:
            any_failed = True
        for line_no, reason in failures:
            print("%s:%d: %s" % (name, line_no, reason))
    return 1 if any_failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
