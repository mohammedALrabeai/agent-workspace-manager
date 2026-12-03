import { describe, expect, it } from 'vitest';
import { AwmError } from '../../../../src/core/errors';
import {
  buildCmdCommandLine,
  buildCmdInvocation,
  DEFAULT_COMSPEC,
  findUnsafeCmdCharacter,
  isUsableComSpec,
  resolveComSpec,
} from '../../../../src/infrastructure/process/windows-command-line';

const SHIM = 'C:\\Users\\example\\AppData\\Roaming\\npm\\claude.cmd';

function thrownBy(action: () => unknown): AwmError {
  try {
    action();
  } catch (error) {
    if (error instanceof AwmError) return error;
    throw error;
  }
  throw new Error('expected an AwmError to be thrown');
}

/** Every character cmd.exe interprets or that breaks quoting, with the code point reported for it. */
const REJECTED_CHARACTERS: ReadonlyArray<readonly [string, string]> = [
  ['"', 'U+0022'],
  ['%', 'U+0025'],
  ['!', 'U+0021'],
  ['^', 'U+005E'],
  ['&', 'U+0026'],
  ['|', 'U+007C'],
  ['<', 'U+003C'],
  ['>', 'U+003E'],
  ['(', 'U+0028'],
  [')', 'U+0029'],
  ['\n', 'U+000A'],
  ['\r', 'U+000D'],
  ['\0', 'U+0000'],
  ['`', 'U+0060'],
  [';', 'U+003B'],
  ['\t', 'U+0009'],
  ['\u001b', 'U+001B'],
  ['\u007f', 'U+007F'],
];

describe('buildCmdCommandLine', () => {
  it('quotes the executable and each argument and wraps the operand in the quote pair /s strips', () => {
    expect(buildCmdCommandLine(SHIM, ['auth', 'status', '--json'])).toBe(
      '""C:\\Users\\example\\AppData\\Roaming\\npm\\claude.cmd" "auth" "status" "--json""',
    );
  });

  it('produces only the quoted executable when there are no arguments', () => {
    expect(buildCmdCommandLine('C:\\npm\\claude.cmd', [])).toBe('""C:\\npm\\claude.cmd""');
  });

  it('keeps values with spaces together as one quoted token', () => {
    expect(
      buildCmdCommandLine('C:\\Program Files\\nodejs\\claude.cmd', ['--version', 'two words']),
    ).toBe('""C:\\Program Files\\nodejs\\claude.cmd" "--version" "two words""');
  });

  it('passes flags and UUIDs through unchanged', () => {
    const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(
      buildCmdCommandLine('C:\\npm\\claude.cmd', ['--resume', uuid, '--output-format=json']),
    ).toBe(`""C:\\npm\\claude.cmd" "--resume" "${uuid}" "--output-format=json""`);
  });

  it('doubles trailing backslashes so the closing quote is not escaped for the final program', () => {
    expect(buildCmdCommandLine('C:\\npm\\claude.cmd', ['C:\\dir\\'])).toBe(
      '""C:\\npm\\claude.cmd" "C:\\dir\\\\""',
    );
    expect(buildCmdCommandLine('C:\\npm\\claude.cmd', ['\\\\'])).toBe(
      '""C:\\npm\\claude.cmd" "\\\\\\\\""',
    );
  });

  it('leaves backslashes that are not followed by the closing quote alone', () => {
    expect(buildCmdCommandLine('C:\\npm\\claude.cmd', ['a\\b\\c'])).toBe(
      '""C:\\npm\\claude.cmd" "a\\b\\c""',
    );
  });

  it('represents an empty argument as an empty quoted token', () => {
    expect(buildCmdCommandLine('C:\\npm\\claude.cmd', [''])).toBe('""C:\\npm\\claude.cmd" """');
  });

  it('keeps non-ASCII text and single quotes literally (cmd.exe does not interpret them)', () => {
    expect(buildCmdCommandLine("C:\\Tools\\O'Brien\\claude.cmd", ['مرحبا', 'Zoë 😀'])).toBe(
      '""C:\\Tools\\O\'Brien\\claude.cmd" "مرحبا" "Zoë 😀""',
    );
  });

  it.each(REJECTED_CHARACTERS)('rejects %j inside an argument', (char, codePoint) => {
    const error = thrownBy(() => buildCmdCommandLine(SHIM, ['auth', `a${char}b`]));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({
      field: 'argument',
      index: 1,
      reason: 'cmd-metacharacter',
      codePoint,
    });
  });

  it.each(REJECTED_CHARACTERS)(
    'reports %j inside the executable path as AWM-CMP-007 (launcher location, not user input)',
    (char, codePoint) => {
      const error = thrownBy(() =>
        buildCmdCommandLine(`C:\\npm${char}x\\claude.cmd`, ['--version']),
      );
      expect(error.code).toBe('AWM-CMP-007');
      expect(error.recovery).toBe('installClaude');
      expect(error.details).toEqual({
        field: 'executable',
        reason: 'cmd-metacharacter',
        codePoint,
      });
    },
  );

  it('checks the executable before the arguments', () => {
    const error = thrownBy(() => buildCmdCommandLine('C:\\a&b\\claude.cmd', ['%PATH%']));
    expect(error.code).toBe('AWM-CMP-007');
  });

  it('keeps argument rejections as AWM-VAL-001 even when the executable is safe', () => {
    expect(thrownBy(() => buildCmdCommandLine(SHIM, ['a|b'])).code).toBe('AWM-VAL-001');
  });

  it('rejects an empty executable', () => {
    const error = thrownBy(() => buildCmdCommandLine('', ['--version']));
    expect(error.code).toBe('AWM-VAL-001');
    expect(error.details).toEqual({ field: 'executable', reason: 'empty' });
  });

  it('reports the first offending argument and never echoes its value', () => {
    const error = thrownBy(() =>
      buildCmdCommandLine(SHIM, ['ok', 'private-value&calc', 'later|x']),
    );
    expect(error.details).toMatchObject({ index: 1, codePoint: 'U+0026' });
    expect(JSON.stringify(error.details)).not.toContain('private-value');
    expect(error.message).not.toContain('private-value');
  });
});

describe('findUnsafeCmdCharacter', () => {
  it('returns undefined for safe values', () => {
    expect(findUnsafeCmdCharacter('C:\\Program Files\\x\\claude.cmd')).toBeUndefined();
    expect(findUnsafeCmdCharacter("--name=O'Brien,~#$@{}[]+")).toBeUndefined();
    expect(findUnsafeCmdCharacter('')).toBeUndefined();
  });

  it('reports the first unsafe character as a code point', () => {
    expect(findUnsafeCmdCharacter('a&b|c')).toBe('U+0026');
    expect(findUnsafeCmdCharacter('line\r\n')).toBe('U+000D');
  });

  it('treats characters outside the Basic Multilingual Plane as safe', () => {
    expect(findUnsafeCmdCharacter('😀𝒳')).toBeUndefined();
  });
});

describe('buildCmdInvocation', () => {
  it('starts cmd.exe with /d /s /c and passes the operand verbatim', () => {
    expect(buildCmdInvocation(DEFAULT_COMSPEC, 'C:\\npm\\claude.cmd', ['--version'])).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '""C:\\npm\\claude.cmd" "--version""'],
      windowsVerbatimArguments: true,
    });
  });

  it('propagates validation errors instead of building an unsafe command', () => {
    expect(() => buildCmdInvocation(DEFAULT_COMSPEC, 'C:\\npm\\claude.cmd', ['%COMSPEC%'])).toThrow(
      AwmError,
    );
  });
});

describe('isUsableComSpec', () => {
  it.each([
    'C:\\Windows\\System32\\cmd.exe',
    'c:\\windows\\system32\\CMD.EXE',
    'D:/Windows/System32/cmd.exe',
  ])('accepts %s', (candidate) => {
    expect(isUsableComSpec(candidate)).toBe(true);
  });

  it.each([
    'cmd.exe',
    'System32\\cmd.exe',
    'C:\\Windows\\System32\\powershell.exe',
    'C:\\Windows\\System32\\cmd.exe.bak',
    'C:\\Program Files\\cmd.exe',
    'C:\\a&b\\cmd.exe',
    'C:\\%SystemRoot%\\cmd.exe',
    '',
  ])('rejects %j', (candidate) => {
    expect(isUsableComSpec(candidate)).toBe(false);
  });
});

describe('resolveComSpec', () => {
  it('uses a usable value from the environment', () => {
    expect(resolveComSpec('D:\\Windows\\system32\\cmd.exe')).toBe('D:\\Windows\\system32\\cmd.exe');
  });

  it('falls back to the system cmd.exe when the variable is unset or unusable', () => {
    expect(resolveComSpec(undefined)).toBe(DEFAULT_COMSPEC);
    expect(resolveComSpec('C:\\Tools\\other-shell.exe')).toBe(DEFAULT_COMSPEC);
    expect(resolveComSpec('cmd.exe')).toBe(DEFAULT_COMSPEC);
  });
});
