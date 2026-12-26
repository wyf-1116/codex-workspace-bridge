"""One-time migration to the Codex Git marketplace. No new scheduled jobs."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib

sys.path.insert(0, str(Path(__file__).resolve().parent))
import market
import update
from compat import resolve

HOME = Path.home()
CODEX = HOME/'.codex'
CONFIG = CODEX/'config.toml'
SKILL = CODEX/'skills/dsh-bridge'
BASE = update.BASE
PLUGIN = 'dsh-bridge-windows' if os.name == 'nt' else 'dsh-bridge'
SELECTOR = PLUGIN+'@wyf-bridge'
SOURCE = 'https://github.com/wyf-1116/codex-workspace-bridge.git'
REPO = Path(__file__).resolve().parents[1]


def codex(*args):
    return json.loads(subprocess.check_output(['codex',*args,'--json'], encoding='utf-8', timeout=180))


def strip_servers(raw):
    config = tomllib.loads(raw.lstrip('\ufeff'))
    managed = config.get('mcp_servers', {})
    for key, script, seconds in [('dsh_bridge','server.py',1800),('dsh_workspace','workspace_mcp.py',30)]:
        if key not in managed:
            continue
        row = managed[key]
        if (row.get('args') != ['-I','-B','-X','utf8',str(SKILL/'scripts'/script)]
                or row.get('tool_timeout_sec',seconds) != seconds
                or set(row)-{'args','command','tool_timeout_sec'}):
            raise ValueError('Review custom MCP configuration: '+key)
        raw, count = re.subn(r'(?ms)^\[mcp_servers\.'+key+r'\][ \t]*\r?\n(?:(?:command|args|tool_timeout_sec)[ \t]*=[^\n]*\n?)+', '',raw)
        if count != 1:
            raise ValueError('Cannot safely migrate '+key)
        del managed[key]
    if not managed:
        config.pop('mcp_servers',None)
    if tomllib.loads(raw.lstrip('\ufeff')) != config:
        raise ValueError('Unexpected configuration changes')
    return raw


def verify(installed):
    expected = installed/'skills/dsh-bridge'
    if resolve(HOME) != expected/'scripts/bridge.py':
        raise ValueError('Harness lookup does not match the installed plugin')
    update.probe(expected)
    for name in ['dsh_bridge','dsh_workspace']:
        item = codex('mcp','get',name)
        if not item['enabled'] or Path(item['transport']['cwd']).resolve() != installed.resolve():
            raise ValueError('Not managed by plugin: '+name)


def install():
    if Path(os.getenv('CODEX_HOME') or CODEX).resolve() != CODEX.resolve():
        raise ValueError('Only default CODEX_HOME supported')
    if any(p.is_symlink() for p in (CODEX,CONFIG,SKILL,SKILL/'scripts',BASE)):
        raise ValueError('Review linked directories')
    BASE.mkdir(parents=True, mode=0o700, exist_ok=True)
    (SKILL/'scripts').mkdir(parents=True, exist_ok=True)
    with update.lock(BASE/'updater.lock'):
        if update.JOURNAL.exists():
            raise ValueError('Complete pending legacy update first')
        old = update.read(update.STATE)
        original = CONFIG.read_bytes() if CONFIG.exists() else b''
        config = tomllib.loads(original.decode('utf-8-sig'))
        if config.get('plugins',{}).get(SELECTOR,{}).get('enabled') and (BASE/'native.json').exists():
            verify(resolve(HOME).parents[3])
            print('Already installed:',SELECTOR)
            return
        if 'wyf-bridge' in config.get('marketplaces',{}) or SELECTOR in config.get('plugins',{}):
            raise ValueError('Review existing wyf-bridge installation')
        strip_servers(original.decode())
        files = update.current()
        if not old.get('hashes') and files['scripts/bridge.py'] is not None:
            normalized = files['scripts/bridge.py'].replace('\r\n','\n')
            if update.hashes({'bridge':normalized})['bridge'] == '98ac619e2bed8aad2b811fbf8d51284c362f8daf735593644b49861c96d853cb':
                files['scripts/bridge.py'] = None
        update.guard(files, old.get('hashes'), update.sources(REPO))
        for task in (HOME/'.local/state/dsh-bridge').glob('*/state.json'):
            if update.read(task).get('phase') == 'running':
                raise ValueError('Finish active Bridge task before migration')
        backup = Path(tempfile.mkdtemp(prefix='native-',dir=BASE))
        print('Backup:', backup, flush=True)
        (backup/'config.toml').write_bytes(original)
        shutil.copytree(SKILL,backup/'dsh-bridge')
        for file in ('updates.json','runtime.json'):
            if (BASE/file).exists():
                shutil.copyfile(BASE/file,backup/file)
        previous = original
        try:
            added = codex('plugin','marketplace','add',SOURCE,'--ref','stable')
            if added['marketplaceName'] != 'wyf-bridge':
                raise ValueError('Unexpected marketplace')
            version = update.read(REPO/'package.json')['version']
            market_root = Path(added['installedRoot'])
            # Compare the installed marketplace to the trusted release used for migration.
            with tempfile.TemporaryDirectory() as temp:
                expected = Path(temp)
                market.build(expected)
                for file in expected.rglob('*'):
                    if file.is_file():
                        actual = market_root/file.relative_to(expected)
                        if actual.read_bytes().replace(b'\r\n',b'\n') != file.read_bytes().replace(b'\r\n',b'\n'):
                            raise ValueError('Use the matching stable release to migrate: '+file.name)
            item = codex('plugin','add',SELECTOR)
            if item['pluginId'] != SELECTOR or item['version'] != version:
                raise ValueError('Plugin install mismatch')
            previous = CONFIG.read_bytes()
            updated = strip_servers(previous.decode())
            check = tomllib.loads(updated.lstrip('\ufeff'))
            del check['plugins'][SELECTOR],check['marketplaces']['wyf-bridge']
            for key in ('plugins','marketplaces'):
                if not check[key] and key not in config:
                    check.pop(key)
            if check != tomllib.loads(strip_servers(original.decode()).lstrip('\ufeff')):
                raise ValueError('Other settings changed, stopping')
            if CONFIG.read_bytes() != previous:
                raise ValueError('Concurrent configuration changes')
            update.write(CONFIG,updated)
            installed = Path(item['installedPath'])
            verify(installed)
            for relative in ('SKILL.md','scripts/server.py','scripts/workspace_mcp.py'):
                (SKILL/relative).unlink(missing_ok=True)
            update.write(SKILL/'scripts/bridge.py',(REPO/'codex/compat.py').read_text(encoding='utf-8'))
            runtime = BASE/'runtime.json'
            if not runtime.exists():
                update.save(runtime,{'python':sys.executable})
            update.save(BASE/'native.json',{'plugin':PLUGIN,'marketplace':'wyf-bridge','channel':'stable'})
            if old.get('enabled'):
                update.save(update.STATE,dict(old,enabled=False))
                update.schedule(False)
            print('Installed:',SELECTOR,version)
        except BaseException:
            # Keep Codex's cache, but undo only our registrations and managed files.
            now = tomllib.loads(CONFIG.read_bytes().decode('utf-8-sig')) if CONFIG.exists() else {}
            for section,key in [('plugins',SELECTOR),('marketplaces','wyf-bridge')]:
                if section in now:
                    now[section].pop(key,None)
                    if not now[section] and section not in config:
                        del now[section]
            if now == config or now == tomllib.loads(strip_servers(original.decode()).lstrip('\ufeff')):
                update.write(CONFIG,original.decode())
            else:
                print('Concurrent changes: check configuration against',backup)
            shutil.copytree(backup/'dsh-bridge',SKILL,dirs_exist_ok=True)
            (BASE/'native.json').unlink(missing_ok=True)
            if old:
                update.save(update.STATE,old)
            raise


if __name__ == '__main__':
    install()
