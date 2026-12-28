"""Idempotent, reversible Nginx proxy_pass port update for studio.flowsee.ir."""
from pathlib import Path
import os
import re
import shutil
import subprocess
import sys
import tempfile

SITE_DOMAIN = 'studio.flowsee.ir'
API_PROXY_PATTERN = re.compile(
    r'(location\s+(?:\^~\s+)?/api/\s*\{[^{}]*?proxy_pass\s+http://)(?:127\.0\.0\.1|localhost):\d+((?:/[^\s;]*)?\s*;)',
    re.DOTALL,
)


def parse_port(raw):
    text = str(raw).strip()
    if not text.isdigit():
        raise ValueError(f'Invalid port: {raw!r}')
    port = int(text)
    if not (1024 <= port <= 65535):
        raise ValueError(f'Port out of range (1024-65535): {port}')
    return port


def transform(text, port):
    port = parse_port(port)
    matches = list(API_PROXY_PATTERN.finditer(text))
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one /api/ proxy_pass directive, found {len(matches)}')
    match = matches[0]
    replacement = f'{match.group(1)}127.0.0.1:{port}{match.group(2)}'
    if match.group(0) == replacement:
        return text
    return text[:match.start()] + replacement + text[match.end():]


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        raise SystemExit('Usage: update_studio_proxy.py <port>')
    port = parse_port(args[0])
    if os.geteuid() != 0:
        raise SystemExit('Run as root.')

    path = (Path('/etc/nginx/sites-enabled') / SITE_DOMAIN).resolve(strict=True)
    if not path.is_relative_to(Path('/etc/nginx')) or not path.is_file():
        raise ValueError('Unexpected nginx configuration path')

    old = path.read_bytes()
    new = transform(old.decode('utf-8'), port).encode('utf-8')
    if new == old:
        print(f'Studio nginx proxy already points to 127.0.0.1:{port}.')
        return

    backup = Path(tempfile.mkdtemp(prefix='flowsee-studio-proxy-', dir='/var/backups'))
    shutil.copy2(path, backup / SITE_DOMAIN)
    try:
        path.write_bytes(new)
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
    except Exception:
        path.write_bytes(old)
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        raise
    print(f'Studio nginx proxy updated to 127.0.0.1:{port}. Backup: {backup}')


if __name__ == '__main__':
    main()
