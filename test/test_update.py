import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

repo = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(repo/"codex"))
import update as u


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        home = Path(temp.name)
        base = home/"state"
        base.mkdir()
        (home/"skill/scripts").mkdir(parents=True)
        self.enterContext(patch.multiple(u, HOME=home, SKILL=home/"skill", BASE=base,
                                         STATE=base/"updates.json", JOURNAL=base/"pending.json"))
        self.files = u.sources(repo)
        self.state = u.apply(self.files, {"channel":"stable"}, "0.3.0", "v0.3.0")
        self.new = dict(self.files)
        self.new["SKILL.md"] += "\nNew version\n"

    def test_backup_and_rollback(self):
        local = u.SKILL/"scripts/account.yml"
        local.write_text("custom")
        u.apply(self.new, self.state, "0.3.1", "v0.3.1")
        u.run(SimpleNamespace(status=False, scheduled=False, auto_update=False,
                              disable_auto_update=False, rollback=True))
        self.assertEqual(self.files, u.current())
        self.assertEqual("v0.3.1", u.read(u.STATE)["held"])
        self.assertEqual("custom", local.read_text())

    def test_changed(self):
        u.write(u.SKILL/"SKILL.md", "local edits")
        with self.assertRaises(ValueError):
            u.apply(self.new, self.state, "0.3.1", "v0.3.1")
        self.assertEqual("local edits", (u.SKILL/"SKILL.md").read_text())

    def test_busy(self):
        d = u.HOME/".local/state/dsh-bridge/test"
        d.mkdir(parents=True)
        u.save(d/"state.json", {"phase":"running"})
        with self.assertRaises(BlockingIOError):
            u.apply(self.new, self.state, "0.3.1", "v0.3.1")
        self.assertEqual(self.files, u.current())

    def test_post_check_failure(self):
        with patch.object(u, "probe", side_effect=[None,ValueError()]), self.assertRaises(ValueError):
            u.apply(self.new, self.state, "0.3.1", "v0.3.1")
        self.assertEqual(self.files, u.current())
        self.assertFalse(u.JOURNAL.exists())

    def test_reject_bad_signature(self):
        blob = json.dumps({"mac":self.new, "windows":self.new}).encode()
        def fake(state, command, *args):
            if command == "api":
                return json.dumps(dict(tag_name="v0.3.1",target_commitish="a"*40, assets=[
                    dict(name=u.ASSET,size=len(blob),digest="sha256:"+u.hashlib.sha256(blob).hexdigest())]))
            if command == "release":
                (Path(args[-1])/u.ASSET).write_bytes(blob)
                return ""
            self.assertEqual("attestation", command)
            raise RuntimeError("signature rejected")
        with patch.object(u,"gh", fake), self.assertRaises(RuntimeError):
            u.fetch(self.state)
        self.assertEqual(self.files, u.current())

    def test_mcp_platform(self):
        expected = "windows_mcp.py" if u.WINDOWS else "mcp_server.py"
        self.assertEqual(self.files[u.FILES[3]], (repo/expected).read_text(encoding="utf-8"))
