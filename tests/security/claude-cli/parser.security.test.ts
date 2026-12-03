/**
 * Robustness of the `auth status` parser against hostile or corrupted output: huge inputs, deep or
 * unbalanced braces, prototype-pollution keys and secrets in unknown fields. The parser must stay linear,
 * never throw, never pollute prototypes and never copy anything but validated known fields.
 */
import { describe, expect, it } from 'vitest';
import {
  extractFirstJsonObject,
  parseAuthStatusOutput,
} from '../../../src/adapters/claude/cli/auth-status-parser';
import type { AuthStatusResult } from '../../../src/adapters/claude/types';

function timed(fn: () => AuthStatusResult): { result: AuthStatusResult; ms: number } {
  const started = performance.now();
  const result = fn();
  return { result, ms: performance.now() - started };
}

describe('huge and pathological output', () => {
  it('refuses multi-megabyte output quickly', () => {
    const { result, ms } = timed(() => parseAuthStatusOutput('x'.repeat(8 * 1024 * 1024), 1));
    expect(result).toEqual({ kind: 'unparseable', exitCode: 1 });
    expect(ms).toBeLessThan(1000);
  });

  it('stays linear on hundreds of thousands of unbalanced opening braces', () => {
    const { result, ms } = timed(() => parseAuthStatusOutput('{'.repeat(500_000), 1));
    expect(result.kind).toBe('unparseable');
    expect(ms).toBeLessThan(2000);
  });

  it('stays linear on many small non-JSON regions', () => {
    const { result, ms } = timed(() => parseAuthStatusOutput('{x}'.repeat(300_000), 1));
    expect(result.kind).toBe('unparseable');
    expect(ms).toBeLessThan(2000);
  });

  it('survives deeply nested objects without a stack overflow', () => {
    const depth = 100_000;
    const nested = `${'{"a":'.repeat(depth)}1${'}'.repeat(depth)}`;
    expect(() => parseAuthStatusOutput(nested, 1)).not.toThrow();
    const withStatus = `{"loggedIn":false,"deep":${'['.repeat(50_000)}${']'.repeat(50_000)}}`;
    expect(parseAuthStatusOutput(withStatus, 1).kind).toBe('ok');
  });

  it('handles strings full of braces, quotes and escapes', () => {
    const tricky = JSON.stringify({ loggedIn: false, orgName: '}}}{{{"\\\\"}"\\u0000' });
    expect(parseAuthStatusOutput(`${tricky}\n`, 1).kind).toBe('ok');
    expect(parseAuthStatusOutput('{"loggedIn":false,"x":"unterminated }', 1).kind).toBe(
      'unparseable',
    );
  });

  it('handles control characters, lone surrogates and replacement characters', () => {
    expect(parseAuthStatusOutput('\u0000\u0007�\uD800{"loggedIn":false}\u0000', 1).kind).toBe('ok');
  });
});

describe('prototype pollution', () => {
  it('never pollutes Object.prototype through __proto__, constructor or prototype keys', () => {
    const hostile = [
      '{"__proto__":{"polluted":true,"loggedIn":true},"loggedIn":false}',
      '{"constructor":{"prototype":{"polluted":true}},"loggedIn":false}',
      '{"prototype":{"polluted":true},"loggedIn":false}',
      '{"loggedIn":false,"identity":{"__proto__":{"polluted":true}}}',
    ];
    for (const output of hostile) {
      const result = parseAuthStatusOutput(output, 1);
      expect(result.kind).toBe('ok');
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
      if (result.kind === 'ok') {
        expect(Object.getPrototypeOf(result.status)).toBe(Object.prototype);
        expect(Object.getPrototypeOf(result.status.identity)).toBe(Object.prototype);
        expect(result.status).not.toHaveProperty('polluted');
      }
    }
  });

  it('does not take loggedIn (or anything else) from a __proto__ key', () => {
    expect(parseAuthStatusOutput('{"__proto__":{"loggedIn":true}}', 0)).toEqual({
      kind: 'unparseable',
      exitCode: 0,
    });
    const result = parseAuthStatusOutput(
      '{"loggedIn":true,"__proto__":{"email":"injected@example.com"}}',
      0,
    );
    expect(result.kind).toBe('ok');
    expect(result.kind === 'ok' ? result.status.identity : undefined).toEqual({});
    expect(JSON.stringify(result)).not.toContain('injected@example.com');
  });

  it('is not confused by keys that shadow Object methods', () => {
    const output = '{"hasOwnProperty":1,"toString":"x","valueOf":null,"loggedIn":false}';
    expect(parseAuthStatusOutput(output, 1).kind).toBe('ok');
    const extracted = extractFirstJsonObject(output);
    expect(extracted).toBeDefined();
  });
});

describe('secrets in unexpected fields never reach the result', () => {
  it('copies only validated known fields', () => {
    const output = JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      accessToken: 'sk-ant-oat01-NOT-A-REAL-TOKEN-0123456789', // secret-scan:allow (synthetic hostile CLI output)
      refreshToken: 'sk-ant-ort01-NOT-A-REAL-TOKEN-0123456789', // secret-scan:allow (synthetic hostile CLI output)
      oauthAccount: { emailAddress: 'hidden@example.com' },
      email: 'shown@example.com',
    });
    const result = parseAuthStatusOutput(output, 0);
    const serialized = JSON.stringify(result);
    expect(serialized).toContain('shown@example.com');
    for (const secret of [
      'sk-ant-oat01',
      'sk-ant-ort01',
      'hidden@example.com',
      'accessToken',
      'oauthAccount',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('never returns raw output, even when unparseable', () => {
    const result = parseAuthStatusOutput('Login token: sk-ant-oat01-NOT-REAL {broken', 0);
    expect(result).toEqual({ kind: 'unparseable', exitCode: 0 });
  });
});
