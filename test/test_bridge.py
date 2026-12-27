import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"codex/dsh-bridge/scripts"))
import bridge


class BridgeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.directory = self.root/"state"
        self.directory.mkdir()
        self.rules = self.root/"AGENTS.md"
        self.rules.write_bytes(b"existing\r\n")
        self.addCleanup(patch.stopall)
        patch("sys.stdout", io.StringIO()).start()
        patch("bridge.desktop", return_value="missing").start()
        self.mock_worker = patch("bridge.invoke", side_effect=self.fake)
        self.worker = self.mock_worker.start()

    def fake(self, root, prompt, session, record):
        record["session"] = "session-test"
        return "done"

    def call(self, action, arg=None):
        with patch("sys.stdin", io.StringIO("task")):
            bridge.execute(self.root, self.directory, action, arg)

    def test_desktop_status(self):
        for level in ("high", "medium", "low"):
            with self.subTest(level=level), patch("sys.stdout", io.StringIO()) as out:
                self.call("set", level)
                status = json.loads(out.getvalue())
                if level == "high":
                    self.assertNotIn("desktop", status)
                    bridge.desktop.assert_not_called()
                else:
                    self.assertEqual(status["desktop"], "missing")

    def test_policy(self):
        self.rules.write_text(bridge.block("low"), encoding="utf-8")
        with self.assertRaises(ValueError):
            self.call("run")
        self.call("set", "medium")
        self.rules.write_text(bridge.block("low"), encoding="utf-8")
        with self.assertRaises(ValueError):
            self.call("run")
        self.call("set", "high")
        with self.assertRaises(ValueError):
            self.call("run")
        self.worker.assert_not_called()

    def test_rules(self):
        for level in ("low","medium","medium"):
            self.call("set",level)
        self.assertTrue(self.rules.read_bytes().startswith(b"existing\r\n"))
        self.assertEqual(self.rules.read_text(encoding="utf-8").count(bridge.START),1)
        self.rules.write_text(bridge.START, encoding="utf-8")
        with self.assertRaises(ValueError):
            self.call("set","low")

    def test_review(self):
        self.call("set","low")
        self.call("review")
        self.worker.assert_not_called()
        self.call("fix")
        self.assertIsNone(self.worker.call_args.args[2])
        self.call("pass")
        with self.assertRaises(ValueError):
            self.call("fix")

    def test_retries(self):
        self.call("set","medium")
        self.call("run")
        with self.assertRaises(ValueError):
            self.call("run")
        for _ in range(3):
            self.call("fix")
            self.assertEqual(self.worker.call_args.args[2],"session-test")
        with self.assertRaises(ValueError):
            self.call("fix")

    def test_failure(self):
        self.call("set","medium")
        self.worker.side_effect = ValueError()
        for action in ("run","pass"):
            with self.assertRaises(ValueError):
                self.call(action)

    def test_protocol(self):
        patch("bridge.launcher",return_value=Path("/example/dsh")).start()
        self.mock_worker.stop()
        with patch("bridge.subprocess.Popen") as popen:
            proc = popen.return_value.__enter__.return_value
            for code,kind in [(0,"error"), (1,"completed"), (0,"completed")]:
                proc.returncode = code
                proc.stdout = [json.dumps(e) for e in [
                    dict(type="session",sessionId="s",cwd=str(self.root)),
                    dict(type="status",phase="step_end",usage=dict(totalTokens=42)),
                    dict(type="final",sessionId="s",reason=dict(kind=kind),text="ok")]]
                record = {"time": 1}
                if code or kind == "error":
                    with self.assertRaises(ValueError):
                        bridge.invoke(self.root,"test",None,record)
                else:
                    self.assertEqual(bridge.invoke(self.root,"test",None,record),"ok")
                    self.assertEqual(record["usage"]["totalTokens"],42)

    def test_readonly(self):
        old = self.rules.read_bytes()
        bridge.execute(self.root, self.directory, "set", "low", True)
        self.call("review")
        self.call("fix")
        self.assertEqual(self.rules.read_bytes(), old)
        self.rules.write_text("changed", encoding="utf-8")
        with self.assertRaises(ValueError):
            self.call("fix")

    def test_shared_instructions(self):
        self.rules.rename(self.root/"CLAUDE.md")
        try:
            self.rules.symlink_to("CLAUDE.md")
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                self.skipTest("Windows symlink privilege unavailable")
            raise
        self.call("set", "medium")
        self.assertTrue(self.rules.is_symlink())
        self.call("review")
        self.rules.unlink()
        self.rules.symlink_to("../CLAUDE.md")
        with self.assertRaises(ValueError):
            self.call("set", "medium")

    def test_archive(self):
        self.call("set", "medium")
        self.call("archive")
        with self.assertRaises(ValueError):
            self.call("run")
        self.call("set","medium")
        self.call("run")
