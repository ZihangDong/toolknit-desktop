"""Prepare pinned resources in a new directory; never edits web configuration."""
import concurrent.futures
import hashlib
import json
import pathlib
import subprocess
import sys
import time

manifest = json.loads(pathlib.Path(sys.argv[1]).read_text())
root = pathlib.Path(sys.argv[2]).resolve()
root.mkdir(exist_ok=True)
public_base = sys.argv[3] if len(sys.argv) > 3 else None
if public_base is not None and public_base != 'https://hqyx.website/toolknit-mirror/':
    raise ValueError('Unexpected public mirror')

def prepare(item):
    start = time.monotonic()
    relative = pathlib.PurePosixPath(item['path'])
    if relative.is_absolute() or '..' in relative.parts:
        raise ValueError('Invalid manifest path')
    target = root.joinpath(*relative.parts)
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(target.name + '.part')
    if not target.exists():
        if public_base and not partial.exists():
            subprocess.run(['curl', '--fail', '--silent', '--show-error', '--proto', '=https',
                            '--max-time', '90', '--range', '0-' + str(min(1048576, item['bytes']) - 1),
                            '--output', str(partial), public_base + item['path']], check=True)
        if not partial.exists() or partial.stat().st_size < item['bytes']:
            subprocess.run(['curl', '--fail', '--silent', '--show-error', '--proto', '=https',
                            '--connect-timeout', '15', '--max-time', '2400', '--retry', '2',
                            '--continue-at', '-', '--output', str(partial),
                            public_base + item['path'] if public_base else item['source']], check=True)
        verify = partial
    else:
        verify = target
    digest = hashlib.sha256()
    with verify.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    if verify.stat().st_size != item['bytes'] or digest.hexdigest() != item['sha256']:
        raise ValueError('Pinned resource mismatch: ' + item['path'])
    if verify == partial:
        partial.rename(target)
    result = {'path': item['path'], 'bytes': item['bytes'], 'sha256': digest.hexdigest(),
              'verified': True, 'seconds': round(time.monotonic() - start, 2)}
    with target.open('rb') as stream:
        result['firstRangeSha256'] = hashlib.sha256(stream.read(min(1048576, item['bytes']))).hexdigest()
        stream.seek(max(0, item['bytes'] - 65536))
        result['lastRangeSha256'] = hashlib.sha256(stream.read()).hexdigest()
    print(json.dumps(result), flush=True)
    return result

with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    results = list(pool.map(prepare, manifest['files']))
(root / 'verification.json').write_text(json.dumps({'files': results}, indent=2))
