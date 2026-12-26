"""Stable entry point used by Harness. No network or Codex process is required."""
import json
import os
from pathlib import Path
import re
import runpy
import sys
import tomllib


def resolve(home):
    codex = home/'.codex'
    name = 'dsh-bridge-windows' if os.name == 'nt' else 'dsh-bridge'
    config = tomllib.loads((codex/'config.toml').read_text(encoding='utf-8-sig'))
    if config.get('plugins', {}).get(name+'@wyf-bridge', {}).get('enabled') is not True:
        raise ValueError('DSH Bridge plugin disabled')
    cache = codex/'plugins/cache/wyf-bridge'/name
    candidates = []
    for path in cache.iterdir():
        if path.is_symlink() or not re.fullmatch(r'\d+\.\d+\.\d+', path.name):
            continue
        file = path/'skills/dsh-bridge/scripts/bridge.py'
        manifest = path/'.codex-plugin/plugin.json'
        if not file.is_file() or not manifest.is_file() or not file.resolve().is_relative_to(path.resolve()):
            continue
        meta = json.loads(manifest.read_text(encoding='utf-8'))
        if meta.get('name') == name and meta.get('version') == path.name:
            candidates.append((tuple(map(int, path.name.split('.'))), file))
    if not candidates:
        raise ValueError('No installed DSH Bridge release')
    return max(candidates)[1]


if __name__ == '__main__':
    try:
        script = resolve(Path.home())
    except (OSError, ValueError) as error:
        sys.exit(str(error))
    runpy.run_path(str(script), run_name='__main__')
