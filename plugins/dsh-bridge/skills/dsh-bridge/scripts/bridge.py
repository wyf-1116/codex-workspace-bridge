"""Codex supervisor for DeepSeek Harness on macOS. Run at project root."""
import argparse
from collections import Counter
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import time

MAC_CLI = Path("/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh")
PATCH = Path(__file__).with_name("account.yml").resolve()
# The native plugin cache is replaced by Codex. Keep personal settings outside it.
local_patch = Path.home()/'.codex/skills/dsh-bridge/scripts/account.yml'
if (Path(__file__).resolve().parents[3]/'.codex-plugin/plugin.json').is_file() and local_patch.is_file():
    PATCH = local_patch
STATE = Path.home() / ".local/state/dsh-bridge"
START = "<!-- dsh-bridge -->"
END = "<!-- /dsh-bridge -->"
ROLES = {
    "high": "由 Codex 独立完成。禁止通过 Bridge 向 DeepSeek 发送项目内容。",
    "medium": "Codex 负责需求、架构、流程和验收标准。DeepSeek 负责实现、测试和返修。",
    "low": "DeepSeek 自主设计、实现、测试和返修。Codex 负责审查和验收。",
}


def launcher():
    if sys.platform == "darwin" and MAC_CLI.is_file():
        return MAC_CLI
    # Never resolve a launcher supplied by the project directory.
    for folder in os.get_exec_path():
        base = Path(folder)
        if not base.is_absolute() or base.resolve() == Path.cwd():
            continue
        for name in (("dsh.exe", "dsh.cmd", "dsh.bat") if os.name == "nt" else ("dsh",)):
            candidate = base/name
            if candidate.is_file() and os.access(candidate, os.X_OK):
                return candidate
    raise ValueError("请在 DeepSeek Harness 的 Manage dsh Command 中安装命令并重启 Codex")


def lock_project(lock):
    if os.name == "nt":
        import msvcrt
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)


def state_dir(root):
    return STATE/hashlib.sha256(os.fsencode(os.path.normcase(str(root)))).hexdigest()


def block(level):
    return f"""{START}
## AI 开发协作

项目优先级：{level}

{ROLES[level]}
Codex 在开发和验收前使用 $dsh-bridge 核对本机登记和分工。
DeepSeek 直接在当前项目完成指派任务，禁止再次调用桥接器或委派其他代理。
未经用户明确授权，不构建 Docker 镜像，不提交、推送、部署或操作生产环境。
{END}"""


def update_rules(path, level):
    if path.is_symlink():
        raise ValueError("拒绝修改符号链接")
    old = path.read_bytes().decode() if path.exists() else ""
    if START in old or END in old:
        if old.count(START) != 1 or old.count(END) != 1 or old.index(END) < old.index(START):
            raise ValueError("AGENTS.md 的管理标记异常")
        new = old[:old.index(START)] + block(level) + old[old.index(END)+len(END):]
    else:
        new = old + ("\n\n" if old else "") + block(level) + "\n"
    if new != old:
        path.write_bytes(new.encode())


def desktop(root):
    # Read only. Registration belongs to Harness itself.
    try:
        data = json.loads((Path.home()/".dsh/storages/workspace.json").read_text(encoding="utf-8"))
        for key in data["global"]["workspaceIds"]:
            workspace = data["tables"]["workspaces"][key]
            directory = workspace.get("path")
            if "defaultEnvironmentId" in workspace:
                env = data["tables"]["environments"].get(workspace["defaultEnvironmentId"], {})
                resources = env.get("resources")
                directory = resources[0].get("path") if resources else None
            if directory and Path(directory).is_absolute() and Path(directory).resolve() == root:
                return "registered"
        return "missing"
    except (OSError, KeyError, TypeError, ValueError):
        return "unknown"


def save(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(f.name, path)


def queue_session(root, session, timestamp):
    if not isinstance(session, str) or not re.fullmatch(r"session-[A-Za-z0-9_-]{1,128}", session):
        return
    directory = STATE / "session-links"
    try:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        save(directory / (session + ".json"),
             {"root": str(root), "session": session, "time": timestamp})
    except OSError:
        print("无法记录侧栏归类请求，派工结果不受影响", file=sys.stderr)


def invoke(root, prompt, session, record):
    cmd = [str(launcher()), "--profile", "headless", "--patch", str(PATCH),
           "--permission-mode", "workspace-write", "--json"]
    if os.name == "nt" and Path(cmd[0]).suffix.lower() in (".cmd", ".bat"):
        if any(c in value for value in (cmd[0], str(PATCH)) for c in '%!&|<>^"'):
            raise ValueError("Windows 命令路径含特殊字符，请使用 dsh.exe")
    if session:
        if not all(c.isascii() and (c.isalnum() or c in "-_") for c in session):
            raise ValueError("无效会话编号")
        cmd.extend(["--session-id", session])
    usage = Counter()
    final = {}
    started = time.monotonic()
    try:
        with subprocess.Popen(cmd + ["-"], cwd=root, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True, encoding="utf-8") as proc:
            try:
                proc.stdin.write(prompt)
                proc.stdin.close()
                for line in proc.stdout:
                    event = json.loads(line)
                    kind = event["type"]
                    if kind == "session":
                        sid = event["sessionId"]
                        if (session and session != sid) or Path(event["cwd"]).resolve() != root:
                            raise ValueError("会话或目录不匹配")
                        record["session"] = sid
                        queue_session(root, sid, record["time"])
                    elif kind == "status" and event.get("phase") == "step_end":
                        usage.update({k:v for k,v in (event.get("usage") or {}).items()
                                      if k.endswith("Tokens") and isinstance(v,int)})
                    elif kind == "tool_call":
                        print("DSH", event.get("tool"), file=sys.stderr, flush=True)
                    elif kind == "error":
                        raise ValueError(event.get("message", "DSH 启动失败"))
                    elif kind == "final":
                        final = event
            except BaseException:
                proc.kill()
                raise
        reason = final.get("reason") or {}
        if (proc.returncode or reason.get("kind") != "completed" or
                not record.get("session") or record["session"] != final.get("sessionId")):
            raise ValueError(f"DSH 未完成，退出码 {proc.returncode}，{reason.get('kind')}")
        return final["text"]
    finally:
        record.update(seconds=round(time.monotonic()-started, 2), usage=dict(usage))


def usage_summary(data, codex=None, baseline=None):
    runs = data.get("runs", [])
    usage = [run.get("usage") or {} for run in runs]

    def total(key):
        if any(type(row.get(key)) is not int or row[key] < 0 for row in usage):
            return None
        return sum(row[key] for row in usage)

    if codex is not None and codex < 0:
        raise ValueError("Codex 用量不能为负")
    if baseline is not None and (baseline <= 0 or codex is None):
        raise ValueError("对照需要 Codex 实测用量和正数基线")
    return dict(rounds=len(runs), deepseek_total=total("totalTokens"),
                deepseek_cache_read=total("cacheReadTokens"), codex_total=codex,
                codex_baseline=baseline,
                codex_saved_percent=round(100 * (baseline - codex) / baseline, 2)
                if baseline is not None else None)


def execute(root, directory, action, arg=None, local_only=False, *, compact=False):
    path = directory/"state.json"
    rules = root/"AGENTS.md"
    if rules.is_symlink() and os.readlink(rules) == "CLAUDE.md" and (root/"CLAUDE.md").is_file():
        rules = root/"CLAUDE.md"
    if rules.is_symlink():
        raise ValueError("不支持此项目指令链接")
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"level":"high"}
    if action == "archive":
        data["archived"] = True
        save(path, data)
        action = "status"
    if action == "set":
        data.pop("archived", None)
        if not local_only:
            update_rules(rules, arg)
        if data["level"] != arg or local_only != ("rules_hash" in data):
            data = {"level":arg}
        if local_only:
            if START in rules.read_text(encoding="utf-8") or not rules.read_text(encoding="utf-8").strip():
                raise ValueError("只读登记需要已有且未托管的项目指令")
            data["rules_hash"] = hashlib.sha256(rules.read_bytes()).hexdigest()
        save(path, data)
        action = "status"
    level = data["level"]
    content = rules.read_text(encoding="utf-8") if rules.is_file() else ""
    match = (not rules.is_symlink() and content.count(START) == content.count(END) == 1
             and block(level) in content and not (root/"AGENTS.override.md").exists())
    if "rules_hash" in data:
        match = (rules.is_file() and hashlib.sha256(rules.read_bytes()).hexdigest() == data["rules_hash"]
                 and not (root/"AGENTS.override.md").exists())
    if action == "status":
        status = dict(data, root=str(root), rules_match=match)
        if level != "high":
            status["desktop"] = desktop(root)
        if compact:
            status.pop("runs", None)
            status.pop("session", None)
            status.pop("rules_hash", None)
        print(json.dumps(status, ensure_ascii=False, indent=None if compact else 2))
        return
    if data.get("archived"):
        raise ValueError("已归档，不派工")
    if level == "high" or not match:
        raise ValueError("高优先级、未登记或规则冲突，停止派工")
    phase = data.get("phase", "idle")
    if action in ("pass", "close"):
        if phase == "idle" or (action == "pass" and phase != "review"):
            raise ValueError("当前状态不能执行此操作")
        data.update(phase="idle", outcome=action)
        save(path, data)
        return
    if action in ("run", "review"):
        if phase != "idle":
            raise ValueError("先验收或关闭上一任务")
        data = dict(level=level, phase="review", fixes=0, runs=[], **{k:data[k] for k in ("rules_hash",) if k in data})
        if action == "review":  # An existing implementation, no model call.
            save(path, data)
            return
    else:
        if phase not in ("review", "failed") or data["fixes"] >= 3:
            raise ValueError("没有待审任务或已达到三轮返修上限")
        data["fixes"] += 1
    task = sys.stdin.read().strip()
    if not task:
        raise ValueError("请从标准输入提供任务或返修意见")
    scope = ("沿用本次会话，仅处理反馈和相关回归。" if data.get("session") else
             "按已定方案实现，遇到架构冲突先报告。" if level == "medium" else
             "自行定位和设计，优先采用满足目标的简单方案。")
    prompt = (ROLES[level] + scope + " 你是 DeepSeek。遵守项目 AGENTS.md 和既有目录约定。"
              "只修改任务涉及的文件，保留用户改动。不读取凭据、不部署、不提交或推送，"
              "不构建镜像，不再委派。用路径定位，按需读取，先做针对性测试，保留必要的完整检查。"
              "最终回复力争在 500 字内，列出变更路径与行为、测试命令与结果、未验证项及风险。"
              "省略过程、完整代码和长日志，阻塞或风险必须写全。\n" + task)
    record = {"time":int(time.time()), "action":action}
    data["runs"].append(record)
    data["phase"] = "running"
    save(path, data)
    try:
        result = invoke(root, prompt, data.get("session"), record)
        data["phase"] = "review"
        print(result)
    finally:
        if data["phase"] == "running":
            data["phase"] = "failed"
        if record.get("session"):
            data["session"] = record["session"]
        record["phase"] = data["phase"]
        save(path, data)


def main():
    if os.name == "nt":
        for stream in (sys.stdin, sys.stdout):
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    setting = commands.add_parser("set")
    setting.add_argument("level", choices=ROLES)
    setting.add_argument("--local-only", action="store_true")
    commands.add_parser("status").add_argument("--compact", action="store_true")
    usage = commands.add_parser("usage")
    usage.add_argument("--codex-total", type=int)
    usage.add_argument("--baseline", type=int)
    for name in ("archive", "run", "review", "fix", "pass", "close"):
        commands.add_parser(name)
    args = parser.parse_args()
    root = Path.cwd().resolve()
    directory = state_dir(root)
    if args.action == "status":
        execute(root, directory, "status", compact=args.compact)
        return
    if args.action == "usage":
        data = json.loads((directory/"state.json").read_text(encoding="utf-8"))
        if "runs" not in data:
            raise ValueError("暂无任务记录")
        report = usage_summary(data, args.codex_total, args.baseline)
        print(json.dumps(dict(level=data["level"], phase=data["phase"], **report)))
        return
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory/"lock").open("a") as lock:
        lock_project(lock)
        execute(root, directory, args.action, getattr(args, "level", None), getattr(args, "local_only", False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError) as exc:
        sys.exit(str(exc))
