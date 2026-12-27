import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]/"codex/dsh-bridge/scripts"


class MCP(unittest.TestCase):
    def test_stdio(self):
        import os
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()/"测试 project"
            root.mkdir()
            env = dict(os.environ, HOME=temp, USERPROFILE=temp)
            def cli(*args):
                subprocess.run([sys.executable,"-I","-X","utf8",str(SCRIPTS/"bridge.py"),*args],
                               env=env,cwd=root,check=True,capture_output=True)
            def send(*requests):
                stream = "".join(json.dumps(dict(jsonrpc="2.0",id=i,method=m,params=p))+"\n"
                                 for i,(m,p) in enumerate(requests))
                proc = subprocess.run([sys.executable,"-I","-B","-X","utf8",str(SCRIPTS/"server.py")],
                    env=env,cwd=root,input=stream,encoding="utf-8",capture_output=True,check=True)
                return [json.loads(line)["result"] for line in proc.stdout.splitlines()]
            def call(name,**kw):
                return ("tools/call",dict(name="dsh_"+name,arguments=dict(root=str(root),**kw)))
            init,listing,denied = send(("initialize",{}),("tools/list",{}),call("status"))
            self.assertEqual(len(listing["tools"]),6)
            self.assertTrue(denied["isError"])
            cli("set","high")
            self.assertTrue(send(call("run",task="test"))[0]["isError"])
            cli("set","medium")
            for r in send(call("review"),call("status"),call("pass")):
                self.assertFalse(r["isError"],r)
            cli("archive")
            self.assertTrue(send(call("review"))[0]["isError"])
            self.assertTrue(send(call("set",level="low"))[0]["isError"])
