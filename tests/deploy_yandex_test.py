import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import urlopen

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
spec = importlib.util.spec_from_file_location("release", SCRIPTS / "yandex-release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

OLD = "a" * 40
NEW = "b" * 40
OTHER = "c" * 7


def make_build(folder, label):
    (folder / "assets").mkdir(parents=True)
    (folder / ".vite").mkdir()
    scripts = {"entry": f"assets/index-{label * 8}.js", "lazy": f"assets/lazy-{label * 8}.js"}
    style = f"assets/index-{label * 8}.css"
    (folder / "index.html").write_text(
        f'<script src="/{scripts["entry"]}"></script><link rel="stylesheet" href="/{style}">'
    )
    for name in scripts.values():
        (folder / name).write_text(f'export default "{label}"')
    (folder / style).write_text(f'/* {label} */')
    (folder / ".vite/manifest.json").write_text(json.dumps({
        "entry": {"file": scripts["entry"], "dynamicImports": ["lazy"], "css": [style]},
        "lazy": {"file": scripts["lazy"]},
    }))


class YandexReleaseTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = Path(temporary.name)
        self.root = self.base / "advent"
        self.releases = self.root / "releases"
        self.state = self.root / ".deploy-state"
        (self.state / "manifests").mkdir(parents=True)
        self.current = self.root / "current"
        self.journal = self.state / "history.json"
        make_build(self.releases / OLD, "a")
        self.current.symlink_to(f"releases/{OLD}")
        self.bad_releases = set()
        self.blocked_assets = set()
        self.served = []
        fixture = self

        class PublicSite(BaseHTTPRequestHandler):
            def do_GET(self):
                path = self.path.split("?", 1)[0]
                target = fixture.current.resolve(strict=True)
                fixture.served.append((target.name, path))
                if target.name in fixture.bad_releases:
                    self.send_error(503)
                    return
                if path.startswith("/assets/"):
                    file = target / path.lstrip("/")
                    if not file.is_file() or (target.name, path) in fixture.blocked_assets:
                        self.send_error(404)
                        return
                    mime = "text/css" if path.endswith(".css") else "text/javascript"
                    cache = "public, max-age=31536000, immutable"
                else:
                    file = target / "index.html"
                    mime = "text/html"
                    cache = "no-store"
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Cache-Control", cache)
                self.end_headers()
                self.wfile.write(file.read_bytes())

            def log_message(self, *_args):
                pass

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), PublicSite)
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(httpd.shutdown)
        self.url = f"http://127.0.0.1:{httpd.server_port}"
        self.make_upload()

    def make_upload(self):
        self.source = self.base / "dist"
        make_build(self.source, "b")
        self.checksums = self.base / "release-checksums.json"
        self.checksums.write_text(json.dumps(release.inventory(self.source)))

    def operation(self, kind, sha="", *, success=True):
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / "yandex-release.py"), kind, sha,
             "--root", str(self.root), "--url", self.url, "--source", str(self.source),
             "--checksums", str(self.checksums)],
            text=True, capture_output=True, timeout=20,
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result

    def active(self):
        return self.current.resolve(strict=True).name

    def history(self):
        return json.loads(self.journal.read_text())

    def test_switch_replaces_current_atomically_using_a_sibling_symlink(self):
        make_build(self.releases / NEW, "b")
        replace = os.replace

        def check_replace(source, target):
            self.assertEqual(source.parent, self.current.parent)
            self.assertEqual(target, self.current)
            self.assertEqual(self.active(), OLD)
            self.assertTrue(source.is_symlink())
            self.assertEqual(source.resolve(strict=True).name, NEW)
            replace(source, target)

        server = release.Releases(self.root, self.url)
        with patch.object(release.os, "replace", side_effect=check_replace) as atomic_replace:
            server.switch(NEW)
        atomic_replace.assert_called_once()
        self.assertEqual(self.active(), NEW)

    def test_preflight_and_bad_upload_leave_active_release_untouched(self):
        self.operation("preflight", NEW)
        self.assertEqual(self.active(), OLD)
        self.assertFalse((self.releases / NEW).exists())
        self.assertFalse(self.journal.exists())
        (self.source / "assets/lazy-bbbbbbbb.js").write_text("damaged during transfer")
        self.operation("deploy", NEW, success=False)
        self.assertEqual(self.active(), OLD)
        self.assertFalse((self.releases / NEW).exists())
        self.assertFalse(self.journal.exists())

    def test_retry_same_commit_preserves_current_and_retains_old_lazy_chunks(self):
        self.operation("deploy", NEW)
        self.assertEqual(self.history(), {"history": [OLD, NEW], "pending": None})
        self.assertIn((NEW, "/assets/index-aaaaaaaa.css"), self.served)
        with urlopen(self.url + "/assets/lazy-aaaaaaaa.js", timeout=2) as response:
            self.assertEqual(response.read(), b'export default "a"')
        current = self.current.lstat().st_ino
        self.make_upload()
        self.operation("deploy", NEW)
        self.assertEqual(self.current.lstat().st_ino, current)
        (self.source / "assets/lazy-bbbbbbbb.js").write_text("new bytes for same SHA")
        self.checksums.write_text(json.dumps(release.inventory(self.source)))
        self.operation("deploy", NEW, success=False)
        self.assertEqual(self.current.lstat().st_ino, current)
        self.assertEqual(self.history()["history"], [OLD, NEW])

    def test_failed_deploy_restores_previous_and_checks_it(self):
        self.bad_releases.add(NEW)
        result = self.operation("deploy", NEW, success=False)
        self.assertEqual(self.active(), OLD)
        self.assertEqual(self.history(), {"history": [OLD], "pending": None})
        self.assertIn(f"Restored {OLD}", result.stdout)
        check = self.served.index((NEW, "/"))
        self.assertIn((OLD, "/"), self.served[check + 1:])
        with urlopen(self.url + "/assets/lazy-bbbbbbbb.js", timeout=2) as response:
            self.assertEqual(response.read(), b'export default "b"')

    def test_failed_retained_asset_probe_rolls_back(self):
        self.blocked_assets.add((NEW, "/assets/index-aaaaaaaa.css"))
        self.operation("deploy", NEW, success=False)
        self.assertEqual(self.active(), OLD)

    def test_rollback_uses_successful_history_and_accepts_explicit_legacy_release(self):
        self.operation("deploy", NEW)
        make_build(self.releases / OTHER, "c")
        self.bad_releases.add(NEW)
        previous_version = self.operation("rollback")
        self.assertIn(f"Previous version: `{NEW}`", previous_version.stdout)
        self.assertIn(f"Active version: `{OLD}`", previous_version.stdout)
        self.assertIn(f"Health check: passed ({OLD})", previous_version.stdout)
        self.assertEqual(self.history()["history"], [OLD, NEW, OLD])
        self.operation("rollback", OTHER)
        self.assertEqual(self.active(), OTHER)
        self.assertEqual(self.history()["history"], [OLD, NEW, OLD, OTHER])
        self.assertTrue((self.state / "manifests" / f"{OTHER}.json").is_file())

    def test_failed_manual_rollback_restores_version_active_at_start(self):
        self.operation("deploy", NEW)
        self.bad_releases.add(OLD)
        self.operation("rollback", success=False)
        self.assertEqual(self.active(), NEW)
        self.assertEqual(self.history(), {"history": [OLD, NEW], "pending": None})

    def test_rollback_refuses_missing_legacy_chunk_and_rejects_sha_injection(self):
        make_build(self.releases / OTHER, "c")
        (self.releases / OTHER / "assets/lazy-cccccccc.js").unlink()
        self.operation("rollback", OTHER, success=False)
        for invalid in ("../" + OTHER, OTHER + ";whoami", "x" * 40):
            with self.subTest(invalid=invalid):
                self.operation("rollback", invalid, success=False)
        self.assertEqual(self.active(), OLD)
        self.assertFalse(self.journal.exists())

    def test_next_operation_recovers_unfinished_switch_before_proceeding(self):
        make_build(self.releases / NEW, "b")
        release.write_json(self.journal, {"history": [OLD], "pending": {"previous": OLD, "target": NEW}})
        release.Releases(self.root, self.url).switch(NEW)
        self.operation("preflight", NEW, success=False)
        self.assertEqual(self.active(), NEW)
        self.operation("rollback", success=False)
        self.assertEqual(self.active(), OLD)
        self.assertEqual(self.history(), {"history": [OLD], "pending": None})

    def test_ssh_transport_stream_and_server_lock(self):
        bin_dir = self.base / "bin"
        bin_dir.mkdir()
        ssh = bin_dir / "ssh"
        ssh.write_text(
            "#!/usr/bin/env python3\n"
            "import os, sys\n"
            "assert 'StrictHostKeyChecking=yes' in sys.argv\n"
            "assert 'BatchMode=yes' in sys.argv\n"
            "remote = sys.argv[-1].replace('/var/www/advent', os.environ['TEST_ROOT'])\n"
            "remote = remote.replace('flock -w 60', 'flock -w 0')\n"
            'remote = remote.replace(\'--source\', \'--root "$TEST_ROOT" --url "$TEST_URL" --source\')\n'
            "os.execl('/bin/sh', 'sh', '-c', remote)\n"
        )
        ssh.chmod(0o755)
        with tarfile.open(self.base / "release.tgz", "w:gz") as archive:
            archive.add(self.source, arcname="dist")
            archive.add(self.checksums, arcname=self.checksums.name)
        env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}",
               "TEST_ROOT": str(self.root), "TEST_URL": self.url, "PREFLIGHT_ONLY": "false",
               "GITHUB_SHA": NEW, "GITHUB_STEP_SUMMARY": str(self.base / "summary"),
               "YANDEX_SSH_HOST": "example.test", "YANDEX_SSH_PRIVATE_KEY": "fixture",
               "YANDEX_SSH_KNOWN_HOSTS": "fixture"}
        command = ["bash", str(SCRIPTS / "yandex-production.sh"), "deploy", str(self.base)]
        with (self.state / "lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            blocked = subprocess.run(command, env=env, capture_output=True, timeout=10)
            self.assertNotEqual(blocked.returncode, 0)
            self.assertEqual(self.active(), OLD)
            self.assertFalse(self.journal.exists())
        published = subprocess.run(command, env=env, text=True, capture_output=True, timeout=10)
        self.assertEqual(published.returncode, 0, published.stdout + published.stderr)
        self.assertEqual(self.active(), NEW)
        self.assertIn(f"Active version: `{NEW}`", (self.base / "summary").read_text())
