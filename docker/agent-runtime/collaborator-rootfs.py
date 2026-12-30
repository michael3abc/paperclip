"""Stream a minimal Linux rootfs for a private, local collaborator image.

Run only on trusted, pinned, standalone ELF binaries. No build context, user
directories, CLI settings, host environment files or login data are collected.
"""
import argparse
import io
from pathlib import Path
import re
import subprocess
import sys
import tarfile


def collect(binary: Path, name: str, files: dict[str, Path]) -> None:
    with binary.open("rb") as handle:
        if handle.read(4) != b"\x7fELF":
            raise ValueError(f"Use a native {name} executable, not a wrapper")
    files["usr/local/bin/" + name] = binary
    output = subprocess.check_output(
        ["/usr/bin/ldd", str(binary.resolve())], text=True,
        env={"PATH": "/usr/bin:/bin", "LANG": "C"},
    )
    if "not found" in output:
        raise ValueError(f"Missing {name} runtime library")
    for lib in re.findall(r"(/\S+)\s+\(0x", output):
        path = Path(lib)
        if not path.resolve().is_relative_to(Path("/usr/lib")) and not path.resolve().is_relative_to(Path("/usr/lib64")):
            raise ValueError("Only system libraries are supported")
        files[lib[1:]] = path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("node", "codex", "claude"):
        parser.add_argument("--" + name, required=True, type=Path)
    binaries = vars(parser.parse_args())
    if sys.stdout.isatty():
        parser.error("Pipe the archive to an image importer")
    files = {"etc/ssl/certs/ca-certificates.crt": Path("/etc/ssl/certs/ca-certificates.crt")}
    for name, binary in binaries.items():
        collect(binary, name, files)
    with tarfile.open(mode="w|", fileobj=sys.stdout.buffer) as tar:
        for dest, src in sorted(files.items()):
            info = tarfile.TarInfo(dest)
            info.size = src.stat().st_size
            info.mode = 0o444 if dest.startswith("etc/") else 0o555
            with src.open("rb") as handle:
                tar.addfile(info, handle)
        for dest, data in (
            ("etc/passwd", b"member:x:65532:65532:member:/work:/bin/false\n"),
            ("etc/group", b"member:x:65532:\n"),
        ):
            info = tarfile.TarInfo(dest)
            info.mode, info.size = 0o444, len(data)
            tar.addfile(info, io.BytesIO(data))


if __name__ == "__main__":
    main()
