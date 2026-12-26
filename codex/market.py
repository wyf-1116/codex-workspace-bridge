"""Generate the self-contained Codex marketplace from the tested companion sources."""
import json
from pathlib import Path
import shutil
import sys

REPO = Path(__file__).resolve().parents[1]
MARKET = 'wyf-bridge'
NAME = 'dsh-bridge'


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2)+'\n',encoding='utf-8')


def build(root):
    version = json.loads((REPO/'package.json').read_text())['version']
    plugins = []
    for windows in (False, True):
        name = NAME + ('-windows' if windows else '')
        plugin = root/'plugins'/name
        plugins.append(dict(name=name,source={'source':'local','path':'./plugins/'+name},
                            policy=dict(installation='AVAILABLE',authentication='ON_INSTALL'),category='Development'))
        save(plugin/'.codex-plugin/plugin.json',dict(name=name,version=version,
            description='Local DeepSeek Harness delegation and workspace tools for '+('Windows' if windows else 'macOS'),
            skills='./skills/',mcpServers='./.mcp.json',
            interface=dict(displayName='DSH Bridge · '+('Windows' if windows else 'macOS'),category='Development')))
        servers={}
        for key, script, timeout in [('dsh_bridge','server.py',1800),('dsh_workspace','workspace_mcp.py',30)]:
            servers[key]=dict(cwd=".",command='py' if windows else 'python3',
                args=(['-3'] if windows else [])+['-I','-B','-X','utf8','./skills/dsh-bridge/scripts/'+script],
                tool_timeout_sec=timeout)
        save(plugin/'.mcp.json',dict(mcpServers=servers))
        source = REPO/'codex/dsh-bridge'
        dest = plugin/'skills'/NAME
        (dest/'scripts').mkdir(parents=True,exist_ok=True)
        for file in ('SKILL.md','scripts/bridge.py','scripts/server.py','scripts/account.yml'):
            shutil.copyfile(source/file,dest/file)
        shutil.copyfile(REPO/('windows_mcp.py' if windows else 'mcp_server.py'),dest/'scripts/workspace_mcp.py')
    save(root/'.agents/plugins/marketplace.json',dict(name=MARKET,plugins=plugins))


if __name__ == '__main__':
    build(Path(sys.argv[1]))
