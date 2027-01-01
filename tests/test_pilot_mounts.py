"""The privileged pilot preflight must fail closed and never recurse."""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import pilot_mounts


class PilotMountTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.data = self.root / "justmaple"
        self.journal = self.root / "justmaple-journal"
        self.data.mkdir()
        self.journal.mkdir()
        (self.data / "keep").write_text("original")
        self.mountinfo = self.root / "mountinfo"
        self.write_mounts()

    def write_mounts(
        self,
        data_source="zfs-vms/subvol-139-disk-1",
        journal_source="zfs-vms/subvol-139-disk-2",
    ):
        self.mountinfo.write_text(
            f"1 0 0:1 / {self.data} rw - zfs {data_source} rw\n"
            f"2 0 0:2 / {self.journal} rw - zfs {journal_source} rw\n"
        )

    def run_prepare(self, error=None, uid=1234, gid=1234):
        with patch.object(pilot_mounts.os, "geteuid", return_value=0), patch.object(
            pilot_mounts.pwd, "getpwnam", return_value=SimpleNamespace(pw_uid=uid)
        ), patch.object(pilot_mounts.grp, "getgrnam", return_value=SimpleNamespace(gr_gid=gid)), patch.object(
            pilot_mounts.os, "fchown"
        ) as chown, patch.object(pilot_mounts.os, "fchmod") as chmod, patch.object(
            pilot_mounts.os, "open", wraps=os.open
        ) as opened:
            if error:
                with self.assertRaisesRegex(RuntimeError, error):
                    pilot_mounts.prepare(self.data, self.journal, self.mountinfo)
            else:
                pilot_mounts.prepare(self.data, self.journal, self.mountinfo)
        return chown, chmod, opened

    def test_repairs_only_both_mount_roots(self):
        chown, chmod, opened = self.run_prepare()
        self.assertEqual([call.args[0] for call in opened.call_args_list], [self.data, self.journal])
        self.assertEqual(chown.call_count, 2)
        self.assertEqual(chmod.call_count, 2)
        self.assertEqual((self.data / "keep").read_text(), "original")

    def test_missing_or_wrong_mount_does_not_repair_anything(self):
        self.write_mounts(journal_source="zfs-vms/subvol-140-disk-2")
        chown, chmod, opened = self.run_prepare("different containers")
        chown.assert_not_called()
        chmod.assert_not_called()
        opened.assert_not_called()
        self.mountinfo.write_text(f"1 0 0:1 / {self.data} rw - zfs zfs-vms/subvol-139-disk-1 rw\n")
        chown, chmod, opened = self.run_prepare("disk 2")
        chown.assert_not_called()
        chmod.assert_not_called()
        opened.assert_not_called()

    def test_symlink_and_wrong_source_are_rejected(self):
        self.journal.rmdir()
        self.journal.symlink_to(self.data)
        self.run_prepare("unsymlinked")
        self.journal.unlink()
        self.journal.mkdir()
        self.write_mounts(data_source="zfs-vms/subvol-139-disk-2")
        self.run_prepare("disk 1")

    def test_correct_roots_are_unchanged(self):
        self.data.chmod(0o700)
        self.journal.chmod(0o700)
        chown, chmod, opened = self.run_prepare(uid=os.getuid(), gid=os.getgid())
        chown.assert_not_called()
        chmod.assert_not_called()
        self.assertEqual(opened.call_count, 2)

    def test_unprivileged_preflight_fails_before_opening_mounts(self):
        with patch.object(pilot_mounts.os, "geteuid", return_value=1234), patch.object(
            pilot_mounts.os, "open"
        ) as opened:
            with self.assertRaisesRegex(RuntimeError, "requires root"):
                pilot_mounts.prepare(self.data, self.journal, self.mountinfo)
            opened.assert_not_called()

    def test_overmounted_root_is_rejected(self):
        self.mountinfo.write_text(self.mountinfo.read_text() + self.mountinfo.read_text().splitlines()[0] + "\n")
        chown, chmod, opened = self.run_prepare("Ambiguous mount table")
        chown.assert_not_called()
        chmod.assert_not_called()
        opened.assert_not_called()


if __name__ == "__main__":
    unittest.main()
