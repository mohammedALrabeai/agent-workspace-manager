import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { normalizeRemoteUrl, remoteHashOf } from '../../../../src/modules/workspaces/remote-url';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('normalizeRemoteUrl', () => {
  it.each([
    'https://github.com/acme/app.git',
    'https://github.com/acme/app',
    'https://github.com/acme/app/',
    'https://github.com/acme/app.git/',
    'HTTPS://GitHub.COM/acme/app.git',
    'https://alice:s3cret@github.com/acme/app.git',
    'https://x-access-token:ghp_abcdefghijklmnop@github.com/acme/app.git',
    'https://github.com:443/acme/app.git',
    'https://github.com/acme/app.git?access_token=abc#readme',
    'ssh://git@github.com/acme/app.git',
    'ssh://git@github.com:22/acme/app.git',
    'git+ssh://git@github.com/acme/app',
    'git://github.com/acme/app.git',
    'git@github.com:acme/app.git',
    'git@GITHUB.com:acme/app',
    'github.com:acme/app.git',
    'git@github.com:/acme/app.git',
    '  git@github.com:acme/app.git  ',
  ])('%s -> github.com/acme/app', (url) => {
    expect(normalizeRemoteUrl(url)).toBe('github.com/acme/app');
  });

  it('keeps the case of the repository path', () => {
    expect(normalizeRemoteUrl('https://GitHub.com/Acme/App.git')).toBe('github.com/Acme/App');
  });

  it('keeps IPv6 hosts in brackets and drops their port', () => {
    expect(normalizeRemoteUrl('ssh://git@[2001:DB8::1]:2222/acme/app.git')).toBe(
      '[2001:db8::1]/acme/app',
    );
  });

  it('drops a userinfo that contains "@"', () => {
    expect(normalizeRemoteUrl('https://me@corp:pa@ss@git.corp.example/team/repo.git')).toBe(
      'git.corp.example/team/repo',
    );
  });

  it('treats local paths (POSIX, file://, Windows drives, ./x:y) as paths', () => {
    expect(normalizeRemoteUrl('/srv/git/app.git')).toBe('/srv/git/app');
    expect(normalizeRemoteUrl('file:///srv/git/app.git/')).toBe('/srv/git/app');
    expect(normalizeRemoteUrl('C:\\repos\\app.git')).toBe('C:\\repos\\app');
    expect(normalizeRemoteUrl('C:/repos/app.git')).toBe('C:/repos/app');
    expect(normalizeRemoteUrl('./vendor:lib')).toBe('./vendor:lib');
    expect(normalizeRemoteUrl('../shared.git')).toBe('../shared');
  });

  it('follows git\'s scp-like rule: a user part, then a host without "@" or separators before the colon', () => {
    expect(normalizeRemoteUrl('@Host:org/repo')).toBe('host/org/repo');
    expect(normalizeRemoteUrl('a@b@host:org/repo')).toBe('a@b@host:org/repo');
    expect(normalizeRemoteUrl('user@:org/repo')).toBe('user@:org/repo');
    expect(normalizeRemoteUrl(':org/repo')).toBe(':org/repo');
    expect(normalizeRemoteUrl('dir\\x:repo')).toBe('dir\\x:repo');
    expect(normalizeRemoteUrl('1http://host/repo')).toBe('1http/host/repo');
  });

  it('never throws on malformed authorities', () => {
    expect(normalizeRemoteUrl('ssh://[::1/repo')).toBeDefined();
    expect(normalizeRemoteUrl('https://@/x')).toBe('/x');
  });

  it('host-only URLs keep the host', () => {
    expect(normalizeRemoteUrl('https://git.example.com/')).toBe('git.example.com');
    expect(normalizeRemoteUrl('example:')).toBe('example');
  });

  it('returns undefined for values without any identity', () => {
    for (const value of ['', '   ', '/', '.git', 'https://', 'a\u0000b', 'a\nb', 'tab\there']) {
      expect(normalizeRemoteUrl(value)).toBeUndefined();
    }
  });

  it('normalizes Unicode to NFC', () => {
    const nfd = 'https://git.example/\u0627\u0654\u062d\u0645\u062f/app.git';
    const nfc = nfd.normalize('NFC');
    expect(normalizeRemoteUrl(nfd)).toBe(normalizeRemoteUrl(nfc));
  });
});

describe('remoteHashOf', () => {
  it('is the SHA-256 (hex) of the normalized URL', () => {
    expect(remoteHashOf('git@github.com:acme/app.git')).toBe(sha256('github.com/acme/app'));
  });

  it('gives https, ssh and scp spellings of one repository the same hash', () => {
    const hashes = new Set(
      [
        'https://u:p@github.com/acme/app.git',
        'ssh://git@github.com/acme/app',
        'git@github.com:acme/app',
      ].map(remoteHashOf),
    );
    expect(hashes.size).toBe(1);
  });

  it('differs between repositories', () => {
    expect(remoteHashOf('git@github.com:acme/app.git')).not.toBe(
      remoteHashOf('git@github.com:acme/api.git'),
    );
  });

  it('contains nothing of the URL (64 lower-case hex characters only)', () => {
    const hash = remoteHashOf('https://alice:s3cret@git.corp.example/client-x/secret.git');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    for (const fragment of ['alice', 's3cret', 'corp', 'client-x', 'secret']) {
      expect(hash).not.toContain(fragment);
    }
  });

  it('is undefined for unusable URLs', () => {
    expect(remoteHashOf('')).toBeUndefined();
    expect(remoteHashOf('bad\u0007url')).toBeUndefined();
  });
});
