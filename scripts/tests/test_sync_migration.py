"""Exercise migration with a fake SSH transport and synthetic data only."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.source_repo = root / "source repo"
        self.target_repo = root / "target repo with spaces"
        (self.source_repo / "scripts").mkdir(parents=True)
        self.target_repo.mkdir()
        for name in ["migrate-sync-data.sh", "sync-data-manifest.py"]:
            shutil.copy2(SCRIPTS / name, self.source_repo / "scripts" / name)
        self.source = self.source_repo / ".sync-data"
        self.source.mkdir()
        (self.source / "snapshot.json").write_text('{"synthetic": true}')
        (self.source / "token.txt").write_text("synthetic-secret-only")
        (self.source / "versions").mkdir()
        (self.source / "versions/1.json").write_text('{"syntheticVersion": 1}')
        binaries = root / "bin"
        binaries.mkdir()
        # Never contacts a host: run the quoted remote command locally in this temp tree.
        (binaries / "ssh").write_text('#!/bin/bash\nexec /bin/bash -c "$2"\n')
        (binaries / "launchctl").write_text('#!/bin/bash\nexit 1\n')
        for binary in binaries.iterdir():
            binary.chmod(0o700)
        self.env = dict(os.environ, PATH=str(binaries) + os.pathsep + os.environ["PATH"])
        self.env.pop("SYNC_DATA_DIR", None)

    def tearDown(self):
        self.temp.cleanup()

    def run_migration(self):
        return subprocess.run(["bash", str(self.source_repo / "scripts/migrate-sync-data.sh"), "synthetic-host", str(self.target_repo)],
                              input="y\n", text=True, capture_output=True, env=self.env)

    def test_copies_checks_contents_and_keeps_original_without_secret_output(self):
        result = self.run_migration()
        self.assertEqual(result.returncode, 0, result.stderr)
        destination = self.target_repo / ".sync-data"
        for relative in ["snapshot.json", "token.txt", "versions/1.json"]:
            self.assertEqual((self.source / relative).read_bytes(), (destination / relative).read_bytes())
        self.assertEqual((destination / "token.txt").stat().st_mode & 0o777, 0o600)
        self.assertNotIn("synthetic-secret-only", result.stdout + result.stderr)

    def test_refuses_existing_destination_without_overwriting(self):
        destination = self.target_repo / ".sync-data"
        destination.mkdir()
        (destination / "snapshot.json").write_text("preserve synthetic destination")
        result = self.run_migration()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((destination / "snapshot.json").read_text(), "preserve synthetic destination")
        self.assertEqual(list(self.target_repo.glob(".sync-data.incoming-*")), [])

    def test_rejects_symbolic_links_before_transfer(self):
        (self.source / "external").symlink_to(self.source_repo)
        result = self.run_migration()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.target_repo / ".sync-data").exists())


if __name__ == "__main__":
    unittest.main()
