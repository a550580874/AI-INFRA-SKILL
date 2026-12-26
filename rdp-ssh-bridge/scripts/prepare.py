#!/usr/bin/env python3
"""Materialize a fresh, identity-bound deployment in an RDP-shared folder."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import uuid

SKILL = Path(__file__).resolve().parent.parent
ASSETS = SKILL / "assets/bridge"
TOKEN = b"__DG_PR_BRIDGE_ID__"
CHANNEL = ("requests/sent", "responses", "status/jobs", "status/conflicts")
SOURCES = {
    "PROTOCOL.md": ASSETS / "PROTOCOL.md",
    "DEPLOY_WINDOWS.md": SKILL / "references/windows-manual-steps.md",
    "WORKBUDDY_DEPLOY_WINDOWS.txt": SKILL / "references/windows-agent-prompt.txt",
    "WINDOWS_QUICK.md": SKILL / "references/windows-manual-quick.md",
    "WINDOWS_SSH.md": SKILL / "references/windows-ssh.md",
    "AGENTS.md": ASSETS / "AGENTS.md",
    **{f"windows/{name}": ASSETS / "windows" / name for name in
       ("start.ps1", "worker.ps1", "config.example.json", "install.ps1")},
    **{f"mac/{name}": ASSETS / "mac" / name for name in ("bridge.py", "test_bridge.py", "live.py")},
}


def encode(document):
    return (json.dumps(document, ensure_ascii=False, indent=2) + "\n").encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def publish(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    try:
        os.link(temporary, path)
    finally:
        temporary.unlink()


def verify_existing(root):
    manifest_path = root / "deployment.ready.json"
    if manifest_path.is_symlink():
        raise ValueError("Manifest is a symbolic link.")
    raw = manifest_path.read_bytes()
    manifest = json.loads(raw)
    required = {"bridge.json", "AGENTS.md", "DEPLOY_WINDOWS.md", "PROTOCOL.md", "mac/bridge.py",
                "windows/start.ps1", "windows/worker.ps1", "windows/config.example.json"}
    if not required <= set(manifest["sha256"]):
        raise ValueError("Deployment manifest is incomplete.")
    for name, expected in manifest["sha256"].items():
        rel = Path(name)
        path = root / rel
        if rel.is_absolute() or len(rel.parts) not in (1,2) or (
            len(rel.parts) == 2 and rel.parts[0] not in ("mac","windows")
        ) or path.resolve() != path or ".." in rel.parts or digest(path.read_bytes()) != expected:
            raise ValueError(f"Unsafe path or checksum mismatch {name}.")
    metadata = json.loads((root / "bridge.json").read_bytes())
    if metadata["protocol_version"] != 1 or str(uuid.UUID(metadata["bridge_id"])) != metadata["bridge_id"]:
        raise ValueError("Invalid bridge identity.")
    if any(metadata[k] != manifest[k] for k in ("bridge_id", "protocol_version", "deployment_version")):
        raise ValueError("Bridge release metadata mismatch.")
    return dict(metadata, verified_files=len(manifest["sha256"]), manifest_sha256=digest(raw))


def prepare(target):
    root = target.expanduser().absolute()
    if root.is_symlink():
        raise ValueError("Provide the actual shared directory rather than a symbolic link.")
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    release = root / "deployment.ready.json"
    if release.is_file():
        return {"reused": True, "path": str(root), **verify_existing(root)}

    paths = [Path(path) for path in SOURCES] + [Path("bridge.json"), Path(release.name)]
    for rel in paths:
        if (root / rel).exists() or (root / rel).is_symlink():
            raise ValueError(f"Existing incomplete or conflicting bundle at {rel}; preserve it and use a fresh folder.")
        for parent in rel.parents:
            if (root / parent).is_symlink():
                raise ValueError(f"Symbolic link at {parent}.")
    dirs = {str(path.parent) for path in paths} | set(CHANNEL)
    for name in ("requests", "responses", "status", *CHANNEL):
        directory = root / name
        if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
            raise ValueError(f"Unsafe channel directory {name}.")
        if directory.is_dir() and next(directory.rglob("*.json"), None):
            raise ValueError(f"Existing queue or state in {name}; choose a fresh shared directory.")
    metadata = dict(bridge_id=str(uuid.uuid4()), protocol_version=1, deployment_version="1.0.0")
    files = {}
    for name, source in SOURCES.items():
        data = source.read_bytes().replace(TOKEN, metadata["bridge_id"].encode())
        if name.endswith(".txt"):
            data = data.decode("utf-8-sig").replace("\r\n", "\n").replace("\n", "\r\n").encode("utf-8-sig")
        files[name] = data
    files["bridge.json"] = encode(metadata)
    manifest = dict(metadata, generated_at=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                    sha256={name: digest(data) for name, data in sorted(files.items())})
    for name in sorted(dirs):
        (root / name).mkdir(mode=0o700, parents=True, exist_ok=True)
    created = []
    try:
        for name, data in files.items():
            path = root / name
            publish(path, data)
            created.append((path, data))
            if path.read_bytes() != data:
                raise OSError(f"Readback mismatch for {name}.")
        release_data = encode(manifest)
        publish(release, release_data)
        created.append((release, release_data))
        result = verify_existing(root)
    except Exception:
        for path, data in reversed(created):
            if path.is_file() and not path.is_symlink() and path.read_bytes() == data:
                path.unlink()
        raise
    return {"reused": False, "path": str(root), **result}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("share", type=Path, help="Mac directory selected for RDP redirection")
    try:
        result = prepare(parser.parse_args().share)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, KeyError, ValueError, RuntimeError) as exc:
        parser.exit(2, f"Cannot prepare deployment: {exc}\n")
