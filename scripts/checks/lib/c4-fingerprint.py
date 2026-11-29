"""Hash npm payloads independently of gzip headers, tar order and ownership."""
import hashlib
import json
import sys
import tarfile
from pathlib import Path, PurePosixPath


def inspect(filename, installed=None):
    entries = {}
    with tarfile.open(filename, "r:gz") as archive:
        for member in archive:
            parts = PurePosixPath(member.name).parts
            if not parts or parts[0] != "package" or ".." in parts:
                raise ValueError("unsafe-member-path")
            if member.isdir():
                continue
            if not member.isfile():
                raise ValueError("invalid-package-member")
            name = "/".join(parts[1:])
            if name in entries or not name:
                raise ValueError("duplicate-package-member")
            with archive.extractfile(member) as stream:
                entries[name] = [member.mode & 0o111, hashlib.file_digest(stream, "sha256").hexdigest()]
            if installed:
                with (Path(installed) / name).open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest() != entries[name][1]:
                        raise ValueError("installed-payload-mismatch: " + name)
        manifest = json.load(archive.extractfile("package/package.json"))
    if manifest["name"] != "her-world":
        raise ValueError("unexpected-package-name")
    payload = json.dumps(sorted(entries.items()), separators=(",", ":")).encode()
    return dict(version=manifest["version"], files=len(entries),
                contentSha256=hashlib.sha256(payload).hexdigest())


print(json.dumps(inspect(*sys.argv[1:])))
