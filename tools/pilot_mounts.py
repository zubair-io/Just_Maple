"""Prepare the two mounted data roots for the isolated Proxmox pilot.

Run as a privileged systemd ExecStartPre step, before the unprivileged app.
This deliberately accepts no paths from the command line.
"""

import grp
import os
import pwd
import re
import stat
from contextlib import ExitStack
from pathlib import Path


DATA = Path("/var/lib/justmaple")
JOURNAL = Path("/var/lib/justmaple-journal")
SOURCE = re.compile(r"^zfs-vms/subvol-([0-9]+)-disk-([12])$")
ESCAPE = re.compile(r"\\([0-7]{3})")


def unescape(value):
    return ESCAPE.sub(lambda match: chr(int(match.group(1), 8)), value)


def mounted_volumes(lines):
    volumes = {}
    for line in lines:
        before, separator, after = line.partition(" - ")
        if not separator:
            raise RuntimeError("Invalid mount table")
        fields = before.split()
        filesystem = after.split()
        if len(fields) < 5 or len(filesystem) < 2:
            raise RuntimeError("Invalid mount table")
        target = unescape(fields[4])
        volumes.setdefault(target, []).append((filesystem[0], unescape(filesystem[1])))
    return volumes


def verify_root(path, disk, volumes):
    if not path.is_absolute() or os.path.realpath(path) != str(path):
        raise RuntimeError(f"Expected an unsymlinked absolute mount: {path}")
    entries = volumes.get(str(path), [])
    if len(entries) > 1:
        raise RuntimeError(f"Ambiguous mount table at {path}")
    details = entries[0] if entries else None
    match = SOURCE.fullmatch(details[1]) if details and details[0] == "zfs" else None
    if not match or match.group(2) != str(disk):
        raise RuntimeError(f"Expected the pilot ZFS disk {disk} at {path}")
    info = os.lstat(path)
    if not stat.S_ISDIR(info.st_mode):
        raise RuntimeError(f"Expected a mounted directory at {path}")
    return match.group(1), info


def prepare(data=DATA, journal=JOURNAL, mountinfo=Path("/proc/self/mountinfo")):
    if os.geteuid() != 0:
        raise RuntimeError("Pilot mount preflight requires root")
    volumes = mounted_volumes(mountinfo.read_text().splitlines())
    data_id, data_info = verify_root(data, 1, volumes)
    journal_id, journal_info = verify_root(journal, 2, volumes)
    if data_id != journal_id:
        raise RuntimeError("Pilot data and journal mounts belong to different containers")
    uid = pwd.getpwnam("justmaple").pw_uid
    gid = grp.getgrnam("justmaple").gr_gid
    with ExitStack() as stack:
        roots = []
        for path, info in ((data, data_info), (journal, journal_info)):
            fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            stack.callback(os.close, fd)
            current = os.fstat(fd)
            if (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino):
                raise RuntimeError(f"Pilot mount changed during preflight: {path}")
            roots.append((fd, current))
        for fd, info in roots:
            if (info.st_uid, info.st_gid) != (uid, gid):
                os.fchown(fd, uid, gid)
            if stat.S_IMODE(info.st_mode) != 0o700:
                os.fchmod(fd, 0o700)


if __name__ == "__main__":
    prepare()
