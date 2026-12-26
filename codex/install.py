"""Install the optional local Codex companion with no third-party modules."""
import json
import os
from pathlib import Path
import shutil
import sys
import tomllib

repo = Path(__file__).resolve().parents[1]
home = Path.home()
codex = home/'.codex'
if Path(os.environ.get('CODEX_HOME') or codex).resolve() != codex.resolve():
    sys.exit('Only default CODEX_HOME is supported.')
skill = codex/'skills/dsh-bridge'
config = codex/'config.toml'
runtime = home/'.local/state/codex-workspace-bridge'
if (runtime/'native.json').exists():
    sys.exit('Native plugin installed. Use codex plugin marketplace upgrade wyf-bridge.')
python = str(Path(sys.executable).absolute())
sys.path.insert(0, str(repo/'codex'))
import update
if len(sys.argv)>1 and '--auto-update' not in sys.argv:
    update.main(repo)
    sys.exit(0)
auto = '--auto-update' in sys.argv
if any(p.is_symlink() for p in (config, runtime, skill)):
    sys.exit('Review symlinks before installing.')
original = config.read_bytes() if config.exists() else b''
servers = tomllib.loads(original.decode('utf-8-sig')).get('mcp_servers', {})
files = {p:repo/'codex/dsh-bridge'/p for p in ['SKILL.md','scripts/bridge.py','scripts/server.py','scripts/account.yml']}
worker = 'windows_mcp.py' if os.name=='nt' else 'mcp_server.py'
files['scripts/workspace_mcp.py'] = repo/worker
extra = ''
for key,script,timeout in [('dsh_workspace','workspace_mcp.py',30),('dsh_bridge','server.py',1800)]:
    args = ['-I','-B','-X','utf8',str(skill/'scripts'/script)]
    if key in servers:
        if servers[key].get('args') != args or (servers[key].get('command') != python and not auto):
            sys.exit(f'Existing {key} differs. Review before changing it.')
        continue
    extra += f'\n[mcp_servers.{key}]\ncommand = {json.dumps(python,ensure_ascii=False)}\nargs = {json.dumps(args,ensure_ascii=False)}\ntool_timeout_sec = {timeout}\n'
tomllib.loads(original.decode('utf-8-sig')+extra)
if auto:
    if not shutil.which("gh"):
        sys.exit("Install GitHub CLI and sign in first")
    update.gh({"gh":shutil.which("gh")}, "auth", "status", "--hostname", "github.com")
    update.guard(update.current(), update.read(update.STATE).get("hashes"), update.sources(repo))
for name,source in files.items():
    if auto and name in update.FILES:
        continue
    target = skill/name
    if not source.is_file() or target.is_symlink() or (not auto and target.exists() and target.read_bytes()!=source.read_bytes()):
        sys.exit(f'Check existing skill file {name} before updating.')
runtime.mkdir(mode=0o700,parents=True,exist_ok=True)
for name,source in files.items():
    target = skill/name
    target.parent.mkdir(parents=True,exist_ok=True)
    if not target.exists() and not (auto and name in update.FILES):
        shutil.copyfile(source,target)
if extra:
    if (config.read_bytes() if config.exists() else b'') != original:
        sys.exit('Configuration changed during setup. Please retry.')
    with config.open('ab') as out:
        out.write(extra.encode())
(runtime/'runtime.json').write_text(json.dumps({'python':python}),encoding='utf-8')
if auto:
    update.main(repo)
print('Installed. Restart Harness and Codex.')
