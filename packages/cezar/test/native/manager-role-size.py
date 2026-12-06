"""Compare the installed 947ac81 manager role and a built terminal manager with tiktoken.
Run with a path to the reference cezar package and an optional path to the candidate.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

import tiktoken


# Render both roles through their production functions. A fixed tool path gives the terminal
# the same command length on a developer checkout and a packaged build.
RENDER = """
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [reference, candidate, root] = process.argv.slice(1);
const load = (pkg, file) => import(pathToFileURL(join(pkg, 'dist/managers', file)));
const { managerSystemPrompt } = await load(reference, 'prompts.js');
const { terminalRole } = await load(candidate, 'terminal-cli.js');
const manager = { id: '6dfd11fb-de69-43d2-9ce5-a6ec2b4ac1a7', name: 'Sales manager', instructions: 'Prepare the quarterly sales report.' };
const project = { id: 'sales', name: 'Sales', root };
const tool = join('/home/client/.cezar/managers', manager.id, 'terminal/1b8df95c-2321-416f-9a5d-f05c6dd66fcc-cez-manager');
const terminal = terminalRole({ manager, root, project, config: {} }, tool);
if (!terminal.includes('- client-intake: ')) throw new Error('The procedure index is missing.');
console.log(JSON.stringify({
  reference: managerSystemPrompt(manager, [project], '', { full: true }),
  candidate: terminal,
}));
"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('reference', type=Path)
    parser.add_argument('candidate', type=Path, nargs='?', default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    encoding = tiktoken.get_encoding('o200k_base')
    with tempfile.TemporaryDirectory(prefix='cezar-role-') as root:
        command = ['node', '--input-type=module', '-e', RENDER, str(args.reference.resolve()), str(args.candidate.resolve()), root]
        roles = json.loads(subprocess.check_output(command, env={**os.environ, 'CEZ_HOME': root, 'HOME': root}))
    counts = {name: len(encoding.encode_ordinary(role)) for name, role in roles.items()}
    print(json.dumps({'encoding': encoding.name, **counts}))
    # The manager-skills design (2026-12-05) lets the role grow by 900 characters for the shared framing
    # and the skill index; o200k_base averages about four characters a token, so allow 225 tokens.
    if counts['candidate'] > counts['reference'] + 225:
        raise SystemExit('The default terminal manager grew past the 900-character allowance.')
