#!/usr/bin/env python3
"""Emit only a digest of relative paths and file contents for migration verification."""
import hashlib
from pathlib import Path
import sys

root = Path(sys.argv[1])
if not root.is_dir():
    raise SystemExit("同期データのディレクトリがありません")
manifest = hashlib.sha256()
for item in sorted(root.rglob("*")):
    if item.is_symlink():
        raise SystemExit("シンボリックリンクが含まれるため転送を中止します")
    if item.is_file():
        manifest.update(str(item.relative_to(root)).encode("utf-8"))
        manifest.update(b"\0")
        manifest.update(hashlib.sha256(item.read_bytes()).digest())
print(manifest.hexdigest())
