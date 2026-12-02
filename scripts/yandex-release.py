#!/usr/bin/env python3
"""Validate, switch and verify Advent releases while the caller holds the server lock."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import uuid

SHA = re.compile(r"[0-9a-f]{7,40}")
CHUNK = re.compile(r"[\w.-]+-[A-Za-z0-9_-]{8}\.[a-zA-Z0-9]+", re.ASCII)
INDEX_ASSET = re.compile(rb'(?:src|href)="(/assets/[\w.-]+\.(?:js|css))"')
STATE = ".deploy-state"


class ReleaseError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def is_sha(value):
    return isinstance(value, str) and SHA.fullmatch(value) is not None


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def directory(path):
    require(path.is_dir() and not path.is_symlink(), f"Expected a real directory: {path}")
    return path


def fingerprinted(path):
    parts = path.split("/")
    return len(parts) == 2 and parts[0] == "assets" and CHUNK.fullmatch(parts[1]) is not None


def inventory(root, expected=None, *, exact=False):
    directory(root)
    files = {}
    for path in sorted(root.rglob("*")):
        require(not path.is_symlink(), f"Unexpected symlink in release: {path}")
        if path.is_dir():
            continue
        require(path.is_file(), f"Unexpected file type in release: {path}")
        files[path.relative_to(root).as_posix()] = digest(path)

    require("index.html" in files, f"Missing index.html: {root}")
    references = INDEX_ASSET.findall((root / "index.html").read_bytes())
    require(references, f"No compiled JS/CSS references in index.html: {root}")
    required = {ref.decode("ascii").lstrip("/") for ref in references}

    if ".vite/manifest.json" in files:
        manifest = json.loads((root / ".vite/manifest.json").read_text())
        for entry in manifest.values():
            required.update([entry["file"], *entry.get("css", []), *entry.get("assets", [])])
            require(all(key in manifest for key in [*entry.get("imports", []),
                                                     *entry.get("dynamicImports", [])]),
                    f"Unresolved import in Vite manifest: {root}")
    require(required <= files.keys(), f"Missing compiled resources: {sorted(required - files.keys())}")

    if expected is not None:
        require(all(files.get(path) == value for path, value in expected.items()),
                f"Release files do not match their recorded checksums: {root}")
        extras = files.keys() - expected.keys()
        require(not extras or (not exact and all(map(fingerprinted, extras))),
                f"Release contains unexpected files: {root}")
    return files


def write_json(path, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temporary:
        pending = Path(temporary.name)
        try:
            json.dump(value, temporary, sort_keys=True)
            temporary.write("\n")
            temporary.flush()
            os.fsync(temporary.fileno())
            os.replace(pending, path)
            sync_directory(path.parent)
        finally:
            pending.unlink(missing_ok=True)


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class Releases:
    def __init__(self, root, url):
        self.root = root.resolve(strict=True)
        self.releases = directory(self.root / "releases")
        self.current = self.root / "current"
        self.state = directory(self.root / STATE)
        self.receipts = directory(self.state / "manifests")
        self.journal = self.state / "history.json"
        self.url = url
        self.before = "unknown"
        self.health = "not run"

    def release(self, sha):
        require(is_sha(sha), "Invalid release SHA (expected 7–40 lowercase hexadecimal characters)")
        return directory(self.releases / sha)

    def active(self):
        require(self.current.is_symlink(), "current must be a symlink")
        active = self.current.resolve(strict=True)
        require(active.parent == self.releases and self.release(active.name) == active,
                "current must resolve to a SHA directory directly under releases")
        return active.name

    def read_journal(self, active):
        if not self.journal.exists():
            return {"history": [active], "pending": None}
        record = json.loads(self.journal.read_text())
        history, pending = record["history"], record["pending"]
        require(isinstance(history, list) and history and all(map(is_sha, history)),
                "Invalid release history")
        if pending is None:
            require(history[-1] == active, "current differs from the recorded history; reconcile before running")
        else:
            require(pending["previous"] == history[-1] and is_sha(pending["target"])
                    and active in (pending["previous"], pending["target"]),
                    "Unfinished switch conflicts with current or history; inspect it on the server")
        return record

    def validate(self, sha):
        receipt = self.receipts / f"{sha}.json"
        expected = json.loads(receipt.read_text()) if receipt.exists() else None
        return inventory(self.release(sha), expected)

    def remember(self, sha, files):
        receipt = self.receipts / f"{sha}.json"
        if receipt.exists():
            require(all(files.get(path) == value for path, value in json.loads(receipt.read_text()).items()),
                    f"Release files differ from previously recorded checksums: {sha}")
        else:
            write_json(receipt, files)

    def switch(self, sha):
        self.release(sha)
        temporary = self.root / f".current-{uuid.uuid4().hex}"
        try:
            temporary.symlink_to(Path("releases") / sha)
            os.replace(temporary, self.current)
            sync_directory(self.root)
        finally:
            temporary.unlink(missing_ok=True)

    def check(self, sha, *, cache_probe=None):
        self.health = f"failed ({sha})"
        command = [sys.executable, str(Path(__file__).with_name("verify-publication.py")),
                   "--dist", str(self.release(sha)), "--url", self.url]
        if cache_probe is not None:
            command += ["--asset", cache_probe]
        subprocess.run(command, check=True, stdout=sys.stderr, timeout=120)
        self.health = f"passed ({sha})"

    def restore(self, record):
        previous = record["pending"]["previous"]
        if self.active() != previous:
            self.switch(previous)
        self.check(previous)
        write_json(self.journal, {"history": record["history"], "pending": None})

    def assets(self, candidate, sha):
        # Keep the union from existing releases, including legacy releases.
        paths = {path.name: self.release(path.name) for path in self.releases.iterdir()
                 if is_sha(path.name)}
        paths[sha] = candidate
        assets = {}
        for version, release in paths.items():
            folder = directory(release / "assets")
            for path in sorted(folder.iterdir()):
                relative = f"assets/{path.name}"
                if not fingerprinted(relative):
                    continue
                require(not path.is_symlink() and path.is_file(), f"Invalid fingerprinted asset: {path}")
                checksum = digest(path)
                present = assets.setdefault(relative, (version, checksum))
                require(checksum == present[1], f"Different contents at immutable asset URL /{relative}")
        return assets

    def retain(self, sha, files, assets):
        release = self.release(sha)
        for relative, (version, checksum) in assets.items():
            if relative in files:
                continue
            target = release / relative
            with tempfile.NamedTemporaryFile(dir=self.state, prefix="retain-") as temporary:
                source = self.release(version) / relative
                with source.open("rb") as contents:
                    shutil.copyfileobj(contents, temporary)
                temporary.flush()
                os.fchmod(temporary.fileno(), 0o644)
                require(digest(Path(temporary.name)) == checksum, f"Source asset changed: {source}")
                os.link(temporary.name, target)

    def apply(self, operation, sha, source, checksums):
        self.before = self.active()
        record = self.read_journal(self.before)
        if record["pending"] is not None:
            require(operation != "preflight", "Unfinished switch; run deploy or rollback to restore it first")
            self.restore(record)
            raise ReleaseError("Restored the release from an unfinished switch; review the result and rerun")

        previous = self.before
        old_files = self.validate(previous)
        if operation == "rollback" and not sha:
            sha = next((version for version in reversed(record["history"][:-1]) if version != previous), "")
            require(sha, "No previous successful release in history; specify release_sha")

        new_release = False
        if operation in ("deploy", "preflight"):
            manifest = json.loads(checksums.read_text())
            require(".vite/manifest.json" in manifest, "Missing Vite manifest in uploaded build")
            inventory(source, manifest, exact=True)
            candidate = self.releases / sha
            new_release = not os.path.lexists(candidate)
            if new_release:
                target_files = manifest
            else:
                candidate = self.release(sha)
                target_files = self.validate(sha)
                inventory(candidate, manifest)
            self.check(previous)
        else:
            candidate = self.release(sha)
            target_files = self.validate(sha)

        assets = self.assets(source if new_release else candidate, sha)
        for target, files in [(self.release(previous), old_files),
                              (source if new_release else candidate, target_files)]:
            if assets.keys() - files.keys():
                folder = target / "assets"
                require(os.access(folder, os.W_OK) and folder.stat().st_dev == self.state.stat().st_dev,
                        f"Retaining assets requires a writable directory on the state filesystem: {folder}")
        if new_release:
            require(os.access(self.releases, os.W_OK) and self.releases.stat().st_dev == source.stat().st_dev,
                    "Preparing a release requires writable releases and state on the same filesystem")
        require(os.access(self.root, os.W_OK) and os.access(self.receipts, os.W_OK),
                "The deploy user needs write access to the application root and manifests")
        collections = {path for path in old_files.keys() | target_files.keys()
                       if path.startswith("collections/") and old_files.get(path) != target_files.get(path)}
        if collections:
            print(f"{len(collections)} files in collections/ differ between these releases.", file=sys.stderr)

        if operation == "preflight":
            print(f"Prepared and verified upload for {sha}; current was not switched.", file=sys.stderr)
            return
        if previous == sha:
            self.check(previous)
            return

        if new_release:
            for path in source.rglob("*"):
                path.chmod(0o755 if path.is_dir() else 0o644)
            source.chmod(0o755)
            self.remember(sha, manifest)
            os.rename(source, candidate)
            sync_directory(self.releases)

        # Both sides need every hashed URL, including when users receive the
        # new HTML shortly before an automatic restoration.
        self.retain(previous, old_files, assets)
        self.retain(sha, target_files, assets)
        cache_probe = next((path for path in sorted(old_files.keys() - target_files.keys())
                            if path in assets and path.endswith((".js", ".css"))), None)
        pending = {"history": record["history"], "pending": {"previous": previous, "target": sha}}
        try:
            write_json(self.journal, pending)
            self.switch(sha)
            self.check(sha, cache_probe=cache_probe)
            self.remember(previous, old_files)
            self.remember(sha, target_files)
            write_json(self.journal, {"history": [*record["history"], sha], "pending": None})
        except BaseException:
            if self.read_journal(self.active()) == pending:
                print(f"Switch did not complete; restoring {previous}.", file=sys.stderr)
                try:
                    self.restore(pending)
                    self.health = f"switch to {sha} failed. Restored {previous} and verified its public URLs"
                except BaseException:
                    self.health = f"restoration failed ({previous})"
                    raise
            raise

    def summary(self):
        try:
            active = self.active()
        except (ReleaseError, OSError, RuntimeError):
            active = "unknown"
        print(f"### Production release\n\n- Previous version: `{self.before}`"
              f"\n- Active version: `{active}`\n- Health check: {self.health}")


def interrupt(signum, _frame):
    raise ReleaseError(f"Interrupted by signal {signum}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("manifest", "preflight", "deploy", "rollback"))
    parser.add_argument("sha", nargs="?", default="")
    parser.add_argument("--source", type=Path)
    parser.add_argument("--checksums", type=Path)
    parser.add_argument("--root", type=Path, default=Path("/var/www/advent"))
    parser.add_argument("--url", default="https://geropharm-advent.ru")
    args = parser.parse_args()
    server = None
    try:
        if args.operation == "manifest":
            print(json.dumps(inventory(args.source), sort_keys=True))
            return 0
        require(is_sha(args.sha) or (args.operation == "rollback" and not args.sha),
                "Invalid release SHA (expected 7–40 lowercase hexadecimal characters)")
        for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, interrupt)
        server = Releases(args.root, args.url)
        server.apply(args.operation, args.sha, args.source, args.checksums)
        return 0
    except (ReleaseError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"Production operation failed: {error}", file=sys.stderr)
        return 1
    finally:
        if server is not None:
            server.summary()


if __name__ == "__main__":
    sys.exit(main())
