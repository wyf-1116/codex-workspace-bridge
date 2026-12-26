"""Per-user updater. Only the four companion files and this module are managed."""
import argparse
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time

REPO = "wyf-1116/codex-workspace-bridge"
ASSET = "companion.json"
LABEL = "com.wyf1116.codex-workspace-bridge"
HOME = Path.home()
BASE = HOME / ".local/state/codex-workspace-bridge"
SKILL = HOME / ".codex/skills/dsh-bridge"
STATE = BASE / "updates.json"
JOURNAL = BASE / "pending.json"
FILES = ("SKILL.md", "scripts/bridge.py", "scripts/server.py", "scripts/workspace_mcp.py", "update.py")
OLD = {
    "SKILL.md": "555dafdb15013b2188514dafb556431d1b71d6fa44598a5056a7a592b1abaf5b",
    "scripts/bridge.py": "928d2244c305d69bff3a7a792fe96ef10e54da912a7217cec0ed659d485b053d",
}
WINDOWS = os.name == "nt"


def sources(repo, windows=WINDOWS):
    data = {n: (repo/"codex/dsh-bridge"/n).read_text(encoding="utf-8") for n in FILES[:3]}
    data[FILES[3]] = (repo/("windows_mcp.py" if windows else "mcp_server.py")).read_text(encoding="utf-8")
    data["update.py"] = (repo/"codex/update.py").read_text(encoding="utf-8")
    return data


def target(name):
    return BASE/name if name == "update.py" else SKILL/name


def read(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def write(path, data):
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError("Unexpected link: " + str(path))
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data.encode("utf-8"))
        f.flush()
        os.fsync(f.fileno())
    try:
        os.replace(f.name, path)
    finally:
        Path(f.name).unlink(missing_ok=True)


def save(path, obj):
    write(path, json.dumps(obj, ensure_ascii=False, indent=2))


def hashes(data):
    return {n: hashlib.sha256(v.encode()).hexdigest() for n, v in data.items() if v is not None}


def current():
    return {n: target(n).read_bytes().decode() if target(n).exists() else None for n in FILES}


def guard(old, expected, new):
    for name in FILES:
        if target(name).is_symlink():
            raise ValueError("Unexpected link: " + name)
        if expected:
            if hashes(old).get(name) != expected.get(name):
                raise ValueError("Local change: " + name)
        elif old[name] is not None:
            normalized = old[name].replace("\r\n", "\n")
            if normalized != new[name] and hashes({name: normalized})[name] != OLD.get(name):
                raise ValueError("Unrecognized local file: " + name)


def probe(root):
    for script, expected in [
        ("server.py", {"dsh_"+a for a in ("status","run","review","fix","pass","close")}),
        ("workspace_mcp.py", {"dsh_workspace_ensure"}),
    ]:
        requests = [
            {"id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18",
             "capabilities": {}, "clientInfo": {"name": "check", "version": "1"}}},
            {"method": "notifications/initialized"},
            {"id": 2, "method": "tools/list"},
        ]
        lines = "".join(json.dumps(dict(r, jsonrpc="2.0"))+"\n" for r in requests)
        output = subprocess.check_output([sys.executable, "-I", "-B", "-X", "utf8", str(root/"scripts"/script)],
                                         input=lines, encoding="utf-8", timeout=15)
        responses = {r["id"]: r["result"] for r in map(json.loads, output.splitlines())}
        if not responses[1]["serverInfo"] or {t["name"] for t in responses[2]["tools"]} != expected:
            raise ValueError("MCP check failed: " + script)


@contextlib.contextmanager
def lock(path):
    with path.open("a+b") as f:
        if WINDOWS:
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def restore(snapshot):
    for n in FILES:
        value = snapshot["files"][n]
        if value is None:
            target(n).unlink(missing_ok=True)
        else:
            write(target(n), value)
    save(STATE, snapshot["state"])
    JOURNAL.unlink(missing_ok=True)


def apply(data, state, version, revision, rollback=False):
    if set(data) != set(FILES) or "name: dsh-bridge" not in data["SKILL.md"]:
        raise ValueError("Invalid companion payload")
    with tempfile.TemporaryDirectory(dir=BASE) as folder:
        root = Path(folder)
        (root/"scripts").mkdir()
        for name in FILES:
            if name.endswith(".py"):
                compile(data[name], name, "exec")
            write(root/name, data[name])
        probe(root)
    with contextlib.ExitStack() as stack:
        for directory in (HOME/".local/state/dsh-bridge").glob("*"):
            if directory.is_dir() and not directory.is_symlink():
                if (directory/"lock").exists():
                    stack.enter_context(lock(directory/"lock"))
                if read(directory/"state.json").get("phase") == "running":
                    raise BlockingIOError("Active delegation")
        old = current()
        guard(old, state.get("hashes"), data)
        snapshot = {"files": old, "state": state}
        if not state.get("hashes") and any(old.values()):
            save(BASE/"before-enrollment.json", snapshot)
        if state.get("hashes") and old != data and not rollback:
            save(BASE/f"backup-{time.time_ns()}.json", snapshot)
        save(JOURNAL, snapshot)
        try:
            for n in FILES:
                if old[n] != data[n]:
                    write(target(n), data[n])
            probe(SKILL)
            updated = dict(state, hashes=hashes(data), version=version, revision=revision, result="ok")
            save(STATE, updated)
            JOURNAL.unlink()
        except BaseException:
            restore(snapshot)
            raise
        for stale in sorted(BASE.glob("backup-*.json"))[:-3]:
            stale.unlink()
        return updated


def gh(state, *args):
    return subprocess.check_output([state["gh"], *args], cwd=BASE, encoding="utf-8", timeout=90,
                                   stderr=subprocess.DEVNULL, env=dict(os.environ, GH_PROMPT_DISABLED="1",
                                   GH_NO_UPDATE_NOTIFIER="1", GH_HOST="github.com")).strip()


def fetch(state):
    preview = state["channel"] == "preview"
    route = "repos/"+REPO+"/releases"
    if preview:
        releases = json.loads(gh(state, "api", route+"?per_page=100"))
        release = next(r for r in releases if not r["draft"] and r["tag_name"].startswith("preview-"))
    else:
        release = json.loads(gh(state, "api", route+"/latest"))
    tag = release["tag_name"]
    if not re.fullmatch(r"preview-[0-9a-f]{40}" if preview else r"v\d+\.\d+\.\d+", tag):
        raise ValueError("Invalid release tag")
    state["latest"] = tag
    if state.get("held") == tag:
        return dict(state, result="held")
    if state.get("revision") == tag:
        return dict(state, result="ok")
    if not preview and not state["revision"].startswith("preview-") and tuple(map(int, tag[1:].split("."))) < tuple(map(int, state["version"].split("."))):
        raise ValueError("Release downgrade refused")
    asset = next(a for a in release["assets"] if a["name"] == ASSET)
    if not 0 < asset["size"] < 2_000_000:
        raise ValueError("Invalid package size")
    with tempfile.TemporaryDirectory(dir=BASE) as d:
        path = Path(d)/ASSET
        gh(state, "release", "download", tag, "-R", REPO, "-p", ASSET, "-D", d)
        blob = path.read_bytes()
        if "sha256:"+hashlib.sha256(blob).hexdigest() != asset["digest"]:
            raise ValueError("Release digest mismatch")
        gh(state, "attestation", "verify", str(path), "--repo", REPO, "--deny-self-hosted-runners",
           "--signer-workflow", REPO+"/.github/workflows/release.yml", "--source-ref", "refs/heads/main",
           "--source-digest", release["target_commitish"])
        package = json.loads(blob)
    if package["sha"] != release["target_commitish"] or tag != ("preview-"+package["sha"] if preview else "v"+package["version"]):
        raise ValueError("Release metadata mismatch")
    state.pop("held", None)
    return apply(package["windows" if WINDOWS else "mac"], state, package["version"], tag)


def schedule(enable):
    script = str(BASE/"update.py")
    args = ["-I", "-B", "-X", "utf8", script, "--scheduled"]
    if WINDOWS:
        # Interactive, per-user task. A single recurring trigger and a logon trigger.
        ps = r"""
$ErrorActionPreference = 'Stop'
$name = $env:CWB_LABEL
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
if ($env:CWB_ENABLE -eq '1') {
  $action = New-ScheduledTaskAction -Execute $env:CWB_EXE -Argument $env:CWB_ARGS
  $login = New-ScheduledTaskTrigger -AtLogOn -User $user
  $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(6) -RepetitionInterval (New-TimeSpan -Hours 6)
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $name -Action $action -Trigger @($login,$repeat) -Principal $principal -Settings $settings -Force | Out-Null
} elseif (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
}
"""
        exe = Path(sys.executable).with_name("pythonw.exe")
        subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], check=True,
                       env=dict(os.environ, CWB_LABEL=LABEL+"-"+os.environ["USERNAME"],
                                CWB_ENABLE=str(int(enable)), CWB_EXE=str(exe if exe.exists() else sys.executable),
                                CWB_ARGS=subprocess.list2cmdline(args)))
    elif sys.platform == "darwin":
        path = HOME/"Library/LaunchAgents"/(LABEL+".plist")
        domain = "gui/"+str(os.getuid())
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists():
            subprocess.run(["launchctl","bootout",domain+"/"+LABEL], capture_output=True)
        if enable:
            write(path, plistlib.dumps(dict(Label=LABEL, ProgramArguments=[sys.executable,*args],
                                           RunAtLoad=True, StartInterval=21600, ProcessType="Background")).decode())
            subprocess.run(["launchctl","bootstrap",domain,str(path)], check=True)
        else:
            path.unlink(missing_ok=True)
    else:
        raise ValueError("Scheduling requires macOS or Windows")


def run(args, repo=None):
    if any(p.is_symlink() for p in (SKILL, SKILL/"scripts", BASE, STATE, JOURNAL)):
        raise ValueError("Check linked directories before updating")
    BASE.mkdir(parents=True, mode=0o700, exist_ok=True)
    with lock(BASE/"updater.lock"):
        if JOURNAL.exists():
            restore(read(JOURNAL))
        state = read(STATE)
        if args.status:
            print(json.dumps({k:v for k,v in state.items() if k != "hashes"}, indent=2))
            return
        if args.scheduled and not state.get("enabled"):
            return
        if args.disable_auto_update:
            schedule(False)
            save(STATE, dict(state, enabled=False))
            return
        if args.auto_update:
            executable = shutil.which("gh")
            if not executable:
                raise ValueError("Install GitHub CLI and sign in first")
            state.update(gh=str(Path(executable).absolute()), channel=args.channel or state.get("channel","stable"))
            gh(state, "auth", "status", "--hostname", "github.com")
            if not state.get("hashes"):
                state = apply(sources(repo), state, read(repo/"package.json")["version"], "bootstrap")
            else:
                guard(current(), state["hashes"], {})
            save(STATE, dict(state, enabled=False))
        elif not state.get("hashes"):
            raise ValueError("Run install.py --auto-update first")
        elif args.rollback:
            backups = sorted(BASE.glob("backup-*.json"))
            if not backups:
                raise ValueError("No previous managed version")
            backup = read(backups[-1])
            state["held"] = state["revision"]
            apply(backup["files"], state, backup["state"]["version"], backup["state"]["revision"], True)
            backups[-1].unlink()
            return
        else:
            state["checked"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
            try:
                guard(current(), state["hashes"], {})
                if args.channel:
                    state["channel"] = args.channel
                if args.update:
                    state.pop("held", None)
                state = fetch(state)
            except BlockingIOError:
                state["result"] = "busy"
            except Exception as exc:
                state["result"] = "failed"
                state["error"] = str(exc)[:300]
                save(STATE, state)
                raise
            if state["result"] != "failed":
                state.pop("error", None)
            save(STATE, state)
            print(state["version"], state["result"])
    if args.auto_update:
        save(STATE, dict(state, enabled=True))
        try:
            schedule(True)
        except Exception:
            save(STATE, dict(state, enabled=False))
            raise
        print("Enabled", state["channel"], BASE/"update.py")


def main(repo=None):
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    for name in ("status", "update", "rollback", "disable-auto-update", "scheduled"):
        group.add_argument("--"+name, action="store_true")
    if repo:
        group.add_argument("--auto-update", action="store_true")
    else:
        parser.set_defaults(auto_update=False)
    parser.add_argument("--channel", choices=("stable","preview"))
    args = parser.parse_args()
    if args.channel and not (args.auto_update or args.update):
        parser.error("Use --channel with --auto-update or --update")
    run(args, repo)


if __name__ == "__main__":
    main()
