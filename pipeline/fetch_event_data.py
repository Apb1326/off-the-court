#!/usr/bin/env python3
"""Fetch the 2015-16 touch-level event tables into data/external/ (gitignored).

Two public packages derived from the 2015-16 SportVU release: nbacore (passes,
handoffs, touches, screens, shots, possession ledger) and ghosting_defence
(matchups, switches, help, closeouts). The underlying data belongs to the NBA
and the authors share the tables for research, so this repository commits only
this script, never the tables.

Usage: python pipeline/fetch_event_data.py

Archives are pinned by SHA-256. A verified archive already on disk is reused.
"""

import hashlib
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

DEST = Path(__file__).resolve().parents[1] / "data" / "external"
BASE = "https://github.com/yangzhou-tysportsanalytics"
PACKAGES = [
    (f"{BASE}/nbacore/releases/download/data-v1.6/nbacore-derived-v1.6-shot-p1.zip",
     "d44a4a92f584204f10972d56a3ed5c3c9cc278df39fbe53d5c305aacd7c0a92f"),
    (f"{BASE}/ghosting_defence/releases/download/data-v1.3/ghost-defense-derived-v1.3.zip",
     "a9303612b7edb5b66d02b05b5b888434dc2b619bb17559ece2c1d4eb59e0aefa"),
]
# Trained model weights are not data we need, and loading them can run code.
KEEP_SUFFIXES = {".parquet", ".csv", ".json", ".md"}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    DEST.mkdir(parents=True, exist_ok=True)
    root = DEST.resolve()
    for url, expected in PACKAGES:
        archive = DEST / url.rsplit("/", 1)[1]
        if not archive.exists():
            print(f"downloading {url}")
            partial = archive.with_suffix(".part")
            with urllib.request.urlopen(url, timeout=60) as r, open(partial, "wb") as f:
                shutil.copyfileobj(r, f)
            partial.replace(archive)
        actual = sha256(archive)
        if actual != expected:
            print(f"ERROR: {archive.name} has SHA-256 {actual}, expected {expected}")
            return 1
        with zipfile.ZipFile(archive) as z:
            members = [m for m in z.infolist()
                       if not m.is_dir() and Path(m.filename).suffix in KEEP_SUFFIXES]
            for m in members:
                if not (DEST / m.filename).resolve().is_relative_to(root):
                    print(f"ERROR: unsafe path in {archive.name}: {m.filename}")
                    return 1
            z.extractall(DEST, members=members)
        print(f"ok {archive.name}: {len(members)} files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
