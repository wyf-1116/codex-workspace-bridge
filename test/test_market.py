import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'codex'))
import market
import native
import update
from compat import resolve


class MarketplaceTests(unittest.TestCase):
    def test_platform_packages(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            market.build(path)
            catalog = update.read(path/'.agents/plugins/marketplace.json')
            self.assertEqual(len(catalog['plugins']),2)
            for entry in catalog['plugins']:
                package = path/entry['source']['path']
                manifest = update.read(package/'.codex-plugin/plugin.json')
                self.assertEqual(manifest['version'],update.read(ROOT/'package.json')['version'])
                servers = update.read(package/manifest['mcpServers'])['mcpServers']
                self.assertEqual(set(servers),{'dsh_bridge','dsh_workspace'})
                for row in servers.values():
                    self.assertEqual(row['cwd'],'.')
                    self.assertTrue((package/row['args'][-1]).is_file())
                windows = entry['name'].endswith('-windows')
                self.assertEqual(servers['dsh_bridge']['command'],'py' if windows else 'python3')
                if windows == (os.name == 'nt'):
                    update.probe(package/'skills/dsh-bridge')

    def test_compat(self):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            market.build(home)
            codex = home/'.codex'
            cache = codex/'plugins/cache/wyf-bridge'/native.PLUGIN
            cache.mkdir(parents=True)
            version = update.read(ROOT/'package.json')['version']
            (home/'plugins'/native.PLUGIN).rename(cache/version)
            cfg = codex/'config.toml'
            cfg.write_text(f'[plugins."{native.SELECTOR}"]\nenabled = true')
            self.assertEqual(resolve(home),cache/version/'skills/dsh-bridge/scripts/bridge.py')
            cfg.write_text('')
            with self.assertRaises(ValueError):
                resolve(home)

    def test_conservative_migration(self):
        text = '[other]\nx=42\n'
        for key, file in [('dsh_workspace','workspace_mcp.py'),('dsh_bridge','server.py')]:
            args = ['-I','-B','-X','utf8',str(native.SKILL/'scripts'/file)]
            text += f'[mcp_servers.{key}]\ncommand = "python3"\nargs = {json.dumps(args)}\n'
        self.assertEqual(native.strip_servers(text),'[other]\nx=42\n')
        with self.assertRaises(ValueError):
            native.strip_servers(text+'enabled = false\n')
