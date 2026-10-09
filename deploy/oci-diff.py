"""Compare two single-platform OCI image archives (WP-76, deploy/reproducible.sh).

    python3 deploy/oci-diff.py --digest image.tar   # the image manifest's digest
    python3 deploy/oci-diff.py --arch image.tar arm64   # the image and every ELF file in it are
                                                        # for that architecture (amd64, arm64)
    python3 deploy/oci-diff.py a.tar b.tar          # what differs: config fields, then files

Files are compared layer by layer (by layer index): type, mode, owner, modification time, link
target and the SHA-256 of their content. Exits 1 when anything differs. Standard library only.
"""

import gzip
import hashlib
import io
import json
import sys
import tarfile
from typing import Any

type Entry = tuple[str, int, int, int, int, str, str]


def _blob(archive: tarfile.TarFile, digest: str) -> bytes:
    algorithm, value = digest.split(":", 1)
    member = archive.extractfile(f"blobs/{algorithm}/{value}")
    if member is None:
        raise SystemExit(f"oci-diff: {digest} is not in the archive")
    return member.read()


def _manifest(archive: tarfile.TarFile) -> tuple[str, dict[str, Any]]:
    """The digest and content of the image manifest the archive's index names (following one
    nested index, as BuildKit writes for a single platform)."""
    index = json.loads(_read(archive, "index.json"))
    for _ in range(3):
        manifests = index["manifests"]
        if len(manifests) != 1:
            raise SystemExit(f"oci-diff: expected one manifest, found {len(manifests)}")
        digest = manifests[0]["digest"]
        content = json.loads(_blob(archive, digest))
        if "layers" in content:
            return digest, content
        index = content
    raise SystemExit("oci-diff: no image manifest found")


def _read(archive: tarfile.TarFile, name: str) -> bytes:
    member = archive.extractfile(name)
    if member is None:
        raise SystemExit(f"oci-diff: {name} is not in the archive")
    return member.read()


def _layer_entries(data: bytes) -> dict[str, Entry]:
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    entries: dict[str, Entry] = {}
    with tarfile.open(fileobj=io.BytesIO(data)) as layer:
        for member in layer:
            content = ""
            if member.isfile():
                extracted = layer.extractfile(member)
                content = hashlib.sha256(extracted.read() if extracted else b"").hexdigest()
            entries[member.name] = (
                member.type.decode(errors="replace"),
                member.mode,
                member.uid,
                member.gid,
                int(member.mtime),
                member.linkname,
                content,
            )
    return entries


def _describe(path: str) -> tuple[str, dict[str, Any], list[dict[str, Entry]]]:
    with tarfile.open(path) as archive:
        digest, manifest = _manifest(archive)
        config = json.loads(_blob(archive, manifest["config"]["digest"]))
        layers = [_layer_entries(_blob(archive, layer["digest"])) for layer in manifest["layers"]]
    return digest, config, layers


ELF_MACHINES = {"amd64": 0x3E, "arm64": 0xB7}
"""`e_machine` of each architecture's ELF files."""


def _elf_machine(data: bytes) -> int | None:
    if len(data) < 20 or data[:4] != b"\x7fELF":
        return None
    return int.from_bytes(data[18:20], "little" if data[5] == 1 else "big")


def _check_arch(path: str, arch: str) -> int:
    """Exit status 1 unless the image's configuration and every ELF file it holds (the last layer
    that writes a path wins) are for ``arch``: a stage that ran on the build machine's platform
    must not leave its own binaries in another platform's image."""
    expected = ELF_MACHINES[arch]
    with tarfile.open(path) as archive:
        _, manifest = _manifest(archive)
        config = json.loads(_blob(archive, manifest["config"]["digest"]))
        machines: dict[str, int | None] = {}
        for layer in manifest["layers"]:
            data = _blob(archive, layer["digest"])
            if data[:2] == b"\x1f\x8b":
                data = gzip.decompress(data)
            with tarfile.open(fileobj=io.BytesIO(data)) as files:
                for member in files:
                    name = member.name
                    base = name.rsplit("/", 1)[-1]
                    if base.startswith(".wh."):
                        machines.pop(name.rsplit("/", 1)[0] + "/" + base[4:], None)
                        continue
                    if not member.isfile():
                        machines.pop(name, None)
                        continue
                    extracted = files.extractfile(member)
                    machines[name] = _elf_machine(extracted.read(20) if extracted else b"")
    wrong = sorted(name for name, machine in machines.items() if machine not in (None, expected))
    elves = sum(1 for machine in machines.values() if machine is not None)
    if config.get("architecture") != arch:
        print(f"oci-diff: the image is for {config.get('architecture')}, not {arch}")
        return 1
    for name in wrong[:20]:
        print(f"oci-diff: {name} is not an {arch} ELF file")
    if wrong:
        print(f"oci-diff: {len(wrong)} of {elves} ELF files are for another architecture")
        return 1
    print(f"{arch}: the image and its {elves} ELF files")
    return 0


def _flatten(value: Any, prefix: str = "") -> dict[str, Any]:
    if isinstance(value, dict):
        flat: dict[str, Any] = {}
        for key, item in value.items():
            flat.update(_flatten(item, f"{prefix}.{key}" if prefix else key))
        return flat
    return {prefix: value}


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "--digest":
        with tarfile.open(argv[1]) as archive:
            print(_manifest(archive)[0])
        return 0
    if len(argv) == 3 and argv[0] == "--arch":
        return _check_arch(argv[1], argv[2])
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    (digest_a, config_a, layers_a), (digest_b, config_b, layers_b) = map(_describe, argv)
    differences = 0
    flat_a, flat_b = _flatten(config_a), _flatten(config_b)
    for key in sorted(flat_a.keys() | flat_b.keys()):
        if flat_a.get(key) != flat_b.get(key):
            differences += 1
            print(f"config {key}: {flat_a.get(key)!r} != {flat_b.get(key)!r}")
    if len(layers_a) != len(layers_b):
        print(f"layers: {len(layers_a)} != {len(layers_b)}")
        differences += 1
    for number, (a, b) in enumerate(zip(layers_a, layers_b, strict=False), start=1):
        for name in sorted(a.keys() | b.keys()):
            if a.get(name) != b.get(name):
                differences += 1
                print(f"layer {number} {name}: {a.get(name)} != {b.get(name)}")
    print(f"{digest_a} vs {digest_b}: {differences} difference(s)")
    return 1 if differences else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
