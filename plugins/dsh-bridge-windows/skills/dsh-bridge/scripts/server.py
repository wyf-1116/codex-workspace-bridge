"""Local MCP stdio adapter. Only the separate CLI may change enrollment."""
import json
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import bridge

ACTIONS = {
    "status": "Read the local Bridge state for one enrolled project.",
    "run": "Send an authorized task to DeepSeek in an enrolled medium or low project.",
    "fix": "Send review findings to DeepSeek for a bounded revision.",
    "review": "Mark existing work ready for independent review without a model call.",
    "pass": "Record acceptance after independent verification.",
    "close": "Close the current task without acceptance or rollback.",
}


def schema(action):
    fields = {"root": {"type":"string", "description":"Absolute local project root"}}
    if action == "status":
        fields["compact"] = {"type":"boolean", "description":"Omit session, rules hash and per-round usage"}
    if action in ("run", "fix"):
        fields["task"] = {"type":"string", "minLength":1}
    return {"name":"dsh_"+action, "description":ACTIONS[action],
            "inputSchema":{"type":"object", "properties":fields,
                           "required":[k for k in fields if k != "compact"], "additionalProperties":False}}


def call(name, args):
    action = name.removeprefix("dsh_")
    if name != "dsh_"+action or action not in ACTIONS:
        raise ValueError("未知操作")
    spec = schema(action)["inputSchema"]
    if not set(spec["required"]) <= set(args) <= set(spec["properties"]):
        raise ValueError("参数不匹配")
    compact = args.get("compact", False)
    if not isinstance(compact, bool):
        raise ValueError("参数不匹配")
    raw = args["root"]
    if not isinstance(raw, str) or not Path(raw).is_absolute() or raw.replace(chr(92),"/").startswith("//"):
        raise ValueError("需要本机绝对路径")
    root = Path(raw).resolve()
    if not (bridge.state_dir(root)/"state.json").is_file() or not root.is_dir():
        raise ValueError("未登记或目录不可用")
    task = args.get("task","")
    if not isinstance(task,str) or (action in ("run","fix") and not task.strip()):
        raise ValueError("任务不能为空")
    result = subprocess.run([sys.executable,"-I","-X","utf8",str(HERE/"bridge.py"),action, *(["--compact"] if compact else [])],
                            input=task, cwd=root, capture_output=True, encoding="utf-8")
    if result.returncode:
        raise ValueError(result.stderr.strip()[-1000:] or "Bridge 调用失败，先查询状态")
    return result.stdout.strip() or "OK"


def dispatch(msg):
    method = msg.get("method")
    if "id" not in msg:
        return None
    response = {"jsonrpc":"2.0","id":msg["id"]}
    params = msg.get("params") or {}
    if method == "initialize":
        version = params.get("protocolVersion")
        if version not in ("2024-11-05","2025-03-26","2025-06-18","2025-11-25"):
            version = "2025-11-25"
        result = {"protocolVersion":version,"capabilities":{"tools":{}},
                  "serverInfo":{"name":"dsh_bridge","version":"1.0.0"}}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools":[schema(a) for a in ACTIONS]}
    elif method == "tools/call":
        try:
            text = call(params["name"],params.get("arguments",{}))
            failed = False
        except (KeyError, ValueError, OSError, TypeError, AttributeError) as exc:
            text, failed = str(exc), True
        result = {"content":[{"type":"text","text":text}],"isError":failed}
    else:
        return dict(response,error={"code":-32601,"message":"Method not found"})
    return dict(response,result=result)


if __name__ == "__main__":
    for line in sys.stdin.buffer:
        try:
            reply = dispatch(json.loads(line))
        except (ValueError,TypeError,AttributeError):
            reply = {"jsonrpc":"2.0","id":None,"error":{"code":-32600,"message":"Invalid request"}}
        if reply is not None:
            print(json.dumps(reply),flush=True)
