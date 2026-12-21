#!/usr/bin/env python3
"""Release notes for the installers that were actually built.

usage: python3 tools/release/notes.py <folder with the installers> [template]

The template (.github/release-notes.md) is ordinary Markdown with four additions:

  <!-- if: PATTERN ... -->      at the end of a line: keep the line only when a file in
                                the folder matches one of the patterns (*.dmg, *.msi ...)
  <!-- unless: PATTERN ... -->  the opposite: keep the line only when no file matches
  `PATTERN`                     a pattern in backticks becomes the name of the file it
                                matches, when it matches exactly one
  {core}                        the GlobalBoost Core version in src-tauri/binaries/CORE_REF

Nothing else is changed. The notes go to standard output.
"""
import fnmatch
import re
import sys
from pathlib import Path

MARK = re.compile(r"\s*<!--\s*(if|unless):\s*(.*?)\s*-->\s*$")
TICKED = re.compile(r"`([^`]*\*[^`]*)`")
LEFTOVER = re.compile(r"<!--\s*(if|unless)\b")


def render(template: str, files: list[str], core: str) -> str:
    def matching(pattern: str) -> list[str]:
        return [f for f in files if fnmatch.fnmatchcase(f, pattern)]

    def named(ticked: re.Match) -> str:
        hits = matching(ticked.group(1))
        return f"`{hits[0]}`" if len(hits) == 1 else ticked.group(0)

    kept = []
    for line in template.splitlines():
        mark = MARK.search(line)
        if mark:
            found = any(matching(p) for p in mark.group(2).split())
            if found != (mark.group(1) == "if"):
                continue
            line = line[: mark.start()]
        if LEFTOVER.search(line):
            raise ValueError(f'a marker must end its line and read "<!-- if: ... -->" or "<!-- unless: ... -->": {line.strip()}')
        kept.append(TICKED.sub(named, line).replace("{core}", core).rstrip())
    # Lines taken out can leave several blank lines in a row.
    return re.sub(r"\n{3,}", "\n\n", "\n".join(kept)).strip() + "\n"


def main(argv: list[str]) -> int:
    if len(argv) not in (2, 3):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    root = Path(__file__).resolve().parents[2]
    folder = Path(argv[1])
    template = Path(argv[2]) if len(argv) == 3 else root / ".github" / "release-notes.md"
    files = sorted(p.name for p in folder.iterdir() if p.is_file())
    core = (root / "src-tauri" / "binaries" / "CORE_REF").read_text(encoding="utf-8").strip().lstrip("v")
    sys.stdout.write(render(template.read_text(encoding="utf-8"), files, core))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
