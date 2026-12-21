#!/usr/bin/env python3
"""Tests for tools/release/notes.py. Run: python3 tools/release/test_notes.py"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from notes import render  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = (ROOT / ".github" / "release-notes.md").read_text(encoding="utf-8")

WINDOWS = ["GlobalBoost-Wallet_0.2.0_x64-setup.exe", "GlobalBoost-Wallet_0.2.0_x64_en-US.msi"]
LINUX = [
    "GlobalBoost-Wallet_0.2.0_amd64.deb",
    "GlobalBoost-Wallet-0.2.0-1.x86_64.rpm",
    "GlobalBoost-Wallet_0.2.0_amd64.AppImage",
]
MAC = ["GlobalBoost-Wallet_0.2.0_universal.dmg"]
SUMS = ["SHA256SUMS.txt"]


class Markers(unittest.TestCase):
    def test_if_keeps_a_line_only_when_a_file_matches(self):
        template = "always\nmac only <!-- if: *.dmg -->\nwindows or linux <!-- if: *.exe *.deb -->"
        self.assertEqual(render(template, MAC, "25.1.0"), "always\nmac only\n")
        self.assertEqual(render(template, LINUX, "25.1.0"), "always\nwindows or linux\n")

    def test_unless_keeps_a_line_only_when_no_file_matches(self):
        template = "no mac here <!-- unless: *.dmg -->"
        self.assertEqual(render(template, LINUX, "25.1.0"), "no mac here\n")
        self.assertEqual(render(template, MAC, "25.1.0"), "\n")

    def test_a_pattern_in_backticks_becomes_the_one_file_it_matches(self):
        self.assertEqual(render("get `*.deb`", LINUX, "25.1.0"), "get `GlobalBoost-Wallet_0.2.0_amd64.deb`\n")
        # No match, or more than one: the pattern stays, so nothing is guessed.
        self.assertEqual(render("get `*.dmg`", LINUX, "25.1.0"), "get `*.dmg`\n")
        self.assertEqual(render("get `*amd64*`", LINUX, "25.1.0"), "get `*amd64*`\n")
        # Backticks without a pattern are left alone.
        self.assertEqual(render("run `sha256sum -c SHA256SUMS.txt`", LINUX, "25.1.0"), "run `sha256sum -c SHA256SUMS.txt`\n")

    def test_matching_minds_capital_letters(self):
        self.assertEqual(render("x <!-- if: *.appimage -->", LINUX, "25.1.0"), "\n")

    def test_the_core_version_is_filled_in(self):
        self.assertEqual(render("Core {core}", [], "25.1.0"), "Core 25.1.0\n")

    def test_removed_lines_do_not_leave_gaps(self):
        template = "one\n\ngone <!-- if: *.dmg -->\n\ntwo"
        self.assertEqual(render(template, LINUX, "25.1.0"), "one\n\ntwo\n")

    def test_a_marker_that_is_written_wrongly_is_an_error_not_a_silent_keep(self):
        for wrong in ("x <!-- if *.dmg -->", "x <!-- if: *.dmg --> and more", "x <!-- unless *.dmg -->"):
            with self.assertRaises(ValueError, msg=wrong):
                render(wrong, MAC, "25.1.0")


class TheRealTemplate(unittest.TestCase):
    def notes(self, files):
        text = render(TEMPLATE, files + SUMS, "25.1.0")
        self.assertNotIn("<!--", text)
        self.assertNotIn("{core}", text)
        return text

    def test_windows_and_linux_only(self):
        text = self.notes(WINDOWS + LINUX)
        for name in WINDOWS + LINUX:
            self.assertIn(f"`{name}`", text)
        self.assertNotIn("`*", text, "every pattern was replaced by a file name")
        self.assertIn("There is no macOS version in this release.", text)
        self.assertNotIn("| macOS", text)
        self.assertNotIn("shasum -a 256", text)
        self.assertNotIn("Open Anyway", text)
        self.assertIn("Windows protected your PC", text)
        self.assertIn("Protection history", text)
        self.assertIn("GlobalBoost Core 25.1.0", text)

    def test_every_system(self):
        text = self.notes(WINDOWS + MAC + LINUX)
        self.assertIn(f"`{MAC[0]}`", text)
        self.assertIn("Open Anyway", text)
        self.assertNotIn("There is no", text)

    def test_linux_only(self):
        text = self.notes(LINUX)
        self.assertIn("There is no Windows version in this release.", text)
        self.assertIn("There is no macOS version in this release.", text)
        self.assertNotIn("Windows protected your PC", text)
        self.assertNotIn("Protection history", text)
        self.assertNotIn("Get-FileHash", text)
        self.assertIn("sha256sum -c SHA256SUMS.txt", text)

    def test_the_table_has_one_row_for_each_installer_and_no_others(self):
        text = self.notes(WINDOWS + LINUX)
        rows = [line for line in text.splitlines() if line.startswith("| ") and "`" in line]
        self.assertEqual(len(rows), len(WINDOWS + LINUX))
        for row in rows:
            self.assertRegex(row, r"^\| [^|]+ \| `[^`*]+`[^|]* \|$")


if __name__ == "__main__":
    unittest.main(verbosity=1)
