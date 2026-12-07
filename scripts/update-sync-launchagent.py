#!/usr/bin/env python3
"""Build the LaunchAgent while preserving existing environment and custom keys.

Only writes the requested plist; does not start or stop any service.
"""
from __future__ import annotations

import argparse
import datetime
import os
from pathlib import Path
import plistlib
import tempfile


def update(plist: Path, repo: Path, port: str | None) -> str:
    original = plist.read_bytes() if plist.exists() else None
    config = plistlib.loads(original) if original is not None else {}
    environment = dict(config.get("EnvironmentVariables", {}))
    selected_port = port or str(environment.get("PORT", "3000"))
    if not selected_port.isdecimal() or not 1 <= int(selected_port) <= 65535:
        raise ValueError("PORTは1〜65535の整数で指定してください")
    environment.setdefault("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
    environment["PORT"] = selected_port
    config.update({
        "Label": "com.ryon.timetable-sync",
        "ProgramArguments": ["/bin/bash", str(repo / "scripts/start-sync-server.sh")],
        "WorkingDirectory": str(repo),
        "EnvironmentVariables": environment,
    })
    for key, value in {
        "RunAtLoad": True, "KeepAlive": True,
        "StandardOutPath": "/tmp/timetable-sync.log",
        "StandardErrorPath": "/tmp/timetable-sync.err",
    }.items():
        config.setdefault(key, value)
    data = plistlib.dumps(config)
    plist.parent.mkdir(parents=True, exist_ok=True)
    if original is not None:
        # Keep a separate, private copy; never expose environment values in output.
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        backup = plist.with_name(plist.name + ".backup-" + stamp)
        with backup.open("xb") as stream:
            os.chmod(backup, 0o600)
            stream.write(original)
    fd, temporary = tempfile.mkstemp(prefix=plist.name + ".", dir=plist.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.replace(temporary, plist)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return selected_port


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plist", required=True, type=Path)
    parser.add_argument("--repo", required=True, type=Path)
    parser.add_argument("--port")
    args = parser.parse_args()
    print(update(args.plist, args.repo, args.port))
