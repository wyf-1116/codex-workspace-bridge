import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"codex/dsh-bridge/scripts"))
import bridge
import server


class DelegationTests(unittest.TestCase):
    def test_desktop_environment(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp).resolve()
            file = home / ".dsh/storages/workspace.json"
            file.parent.mkdir(parents=True)
            data = {"global": {"workspaceIds": ["one"]}, "tables": {
                "workspaces": {"one": {"defaultEnvironmentId": "env"}},
                "environments": {"env": {"resources": [
                    {"kind": "dir", "path": str(home)}, {"kind": "dir", "path": str(file.parent)}]}}}}
            file.write_text(json.dumps(data), encoding="utf-8")
            with patch.object(Path, "home", return_value=home):
                self.assertEqual(bridge.desktop(home), "registered")
                self.assertEqual(bridge.desktop(file.parent), "missing")

    def test_session_receipts(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(bridge, "STATE", Path(temp)):
            root = Path(temp).resolve()
            bridge.queue_session(root, "session-../invalid", 2)
            self.assertFalse((root/"session-links").exists())
            for timestamp in (1, 2):
                bridge.queue_session(root, "session-test", timestamp)
            receipt, = (root/"session-links").iterdir()
            self.assertEqual(json.loads(receipt.read_text()), {
                "session": "session-test", "root": str(root), "time": 2})

    def test_usage(self):
        data = {"runs": [{"usage": {"totalTokens": 100, "cacheReadTokens": 80}},
                         {"usage": {"totalTokens": 30, "cacheReadTokens": 20}}]}
        result = bridge.usage_summary(data, 120, 100)
        self.assertEqual(result["deepseek_total"], 130)
        self.assertEqual(result["deepseek_cache_read"], 100)
        self.assertEqual(result["codex_saved_percent"], -20)
        data["runs"].append({})
        result = bridge.usage_summary(data)
        for key in ("deepseek_total", "codex_total", "codex_saved_percent"):
            self.assertIsNone(result[key])
        self.assertEqual(bridge.usage_summary({"runs":[]})["deepseek_total"], 0)
        for args in ((None, 100), (-1, None), (20, 0)):
            with self.assertRaises(ValueError):
                bridge.usage_summary(data, *args)

    def test_status_parameters(self):
        self.assertEqual(server.schema("status")["inputSchema"]["required"], ["root"])
        for name, value in (("run", True), ("status", "true")):
            with self.assertRaisesRegex(ValueError, "参数不匹配"):
                server.call("dsh_"+name, dict(root="/", compact=value))

    def test_workflow(self):
        def fake(root, prompt, session, record):
            record.update(session="sample", usage={"totalTokens": 42})
            return "done"

        for level, instruction in (("low", "自行定位"), ("medium", "已定方案")):
            with self.subTest(level=level), tempfile.TemporaryDirectory() as temp, \
                    patch.object(bridge, "invoke", side_effect=fake) as worker, \
                    patch.object(bridge, "desktop", return_value="missing"), \
                    patch("sys.stdout", io.StringIO()), patch("sys.stdin", io.StringIO("task")):
                root = Path(temp).resolve()
                bridge.execute(root, root, "set", level)
                bridge.execute(root, root, "run")
                prompt = worker.call_args.args[1]
                self.assertIn(instruction, prompt)
                self.assertIn("风险必须写全", prompt)
                with patch("sys.stdin", io.StringIO("fix")):
                    bridge.execute(root, root, "fix")
                self.assertEqual(worker.call_args.args[2], "sample")
                self.assertIn("相关回归", worker.call_args.args[1])
                for compact in (True, False):
                    with patch("sys.stdout", io.StringIO()) as out:
                        bridge.execute(root, root, "status", compact=compact)
                        status = json.loads(out.getvalue())
                    self.assertTrue(status["rules_match"])
                    self.assertEqual(status["fixes"], 1)
                    self.assertEqual(status["phase"], "review")
                    self.assertEqual("session" in status, not compact)
                    self.assertEqual("runs" in status, not compact)
