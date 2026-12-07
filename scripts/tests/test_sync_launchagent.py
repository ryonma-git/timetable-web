import importlib.util
import plistlib
from pathlib import Path
import tempfile
import unittest

MODULE = Path(__file__).resolve().parents[1] / "update-sync-launchagent.py"
spec = importlib.util.spec_from_file_location("sync_launchagent", MODULE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LaunchAgentTests(unittest.TestCase):
    def test_preserves_configuration_and_private_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            plist = Path(directory) / "synthetic.plist"
            original = {
                "EnvironmentVariables": {"PORT": "4567", "GOOGLE_CLIENT_SECRET": "synthetic-only", "PUBLIC_HOST": "synthetic.example", "SYNC_DATA_DIR": "/synthetic/data", "PATH": "/custom/bin"},
                "KeepAlive": {"SuccessfulExit": False}, "CustomKey": "retain",
            }
            plist.write_bytes(plistlib.dumps(original))
            self.assertEqual(module.update(plist, Path("/synthetic/repo with spaces & symbols"), None), "4567")
            updated = plistlib.loads(plist.read_bytes())
            self.assertEqual(updated["EnvironmentVariables"], original["EnvironmentVariables"])
            self.assertEqual(updated["KeepAlive"], original["KeepAlive"])
            self.assertEqual(updated["CustomKey"], "retain")
            backups = list(plist.parent.glob("synthetic.plist.backup-*"))
            self.assertEqual(len(backups), 1)
            self.assertEqual(plistlib.loads(backups[0].read_bytes()), original)
            self.assertEqual(plist.stat().st_mode & 0o777, 0o600)
            self.assertEqual(backups[0].stat().st_mode & 0o777, 0o600)

    def test_explicit_port_changes_only_port(self):
        with tempfile.TemporaryDirectory() as directory:
            plist = Path(directory) / "synthetic.plist"
            plist.write_bytes(plistlib.dumps({"EnvironmentVariables": {"PORT": "4567", "SYNC_TOKEN": "synthetic-only"}}))
            self.assertEqual(module.update(plist, Path("/synthetic/repo"), "5678"), "5678")
            self.assertEqual(plistlib.loads(plist.read_bytes())["EnvironmentVariables"]["SYNC_TOKEN"], "synthetic-only")

    def test_invalid_port_does_not_write_or_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            plist = Path(directory) / "synthetic.plist"
            original = plistlib.dumps({"EnvironmentVariables": {"PORT": "4567"}})
            plist.write_bytes(original)
            with self.assertRaises(ValueError):
                module.update(plist, Path("/synthetic/repo"), "70000")
            self.assertEqual(plist.read_bytes(), original)
            self.assertEqual(len(list(plist.parent.iterdir())), 1)


if __name__ == "__main__":
    unittest.main()
