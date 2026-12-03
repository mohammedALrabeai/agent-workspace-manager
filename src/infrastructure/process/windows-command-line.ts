/**
 * Explicit cmd.exe invocation for Windows batch shims (.cmd/.bat), such as the `claude.cmd` shim that npm
 * installs.
 *
 * Security background - the "BatBadBut" class of vulnerabilities (CVE-2024-24576 in Rust,
 * CVE-2024-27980 and CVE-2024-36138 in Node.js, and similar issues in other runtimes): CreateProcess
 * cannot start a batch file by itself, so Windows silently runs cmd.exe with the raw command line, and
 * cmd.exe applies its own parsing (%VAR% expansion, ^ escapes, & | < > ( ) command syntax) on top of the
 * usual argument quoting. Escaping that is correct for ordinary programs is therefore NOT safe for batch
 * files, and arguments become a command-injection vector. Current Node.js versions refuse to spawn batch
 * files without a shell (EINVAL), so the runner starts cmd.exe explicitly with a command line built here.
 *
 * Because no escaping scheme is reliably safe against cmd.exe and the scripts it runs, nothing is
 * escaped: any executable path or argument containing a character that cmd.exe interprets, or that could
 * break the quoting, is refused. The arguments we pass are fixed protocol tokens (`auth`, `status`,
 * `--json`, `--version`, UUIDs), so an unsafe argument is invalid input (AWM-VAL-001). An unsafe
 * executable path is a property of where the launcher is installed (e.g. a user folder named
 * "Tom & Jerry"), so it is reported as AWM-CMP-007, whose recovery is reinstalling or moving the CLI.
 */
import path from 'node:path';
import { AwmError } from '../../core/errors';

/** Used when neither the runner options nor the environment provide a usable %ComSpec%. */
export const DEFAULT_COMSPEC = 'C:\\Windows\\System32\\cmd.exe';

/**
 * Printable characters rejected in the executable path and in every argument:
 *  - `"`             ends the quoted token (the core BatBadBut vector);
 *  - `%` and `!`     variable expansion, which cmd.exe performs even inside double quotes
 *                    (`!` when delayed expansion is enabled, e.g. through the registry);
 *  - `^ & | < > ( )` escape, command chaining, redirection and grouping: shims that expand their
 *                    arguments or their own location unquoted (`%~1`, `SET dp0=%~dp0`) would execute them;
 *  - `` ` `` and `;` defense in depth: command quoting in `for /f usebackq` and argument splitting.
 * Control characters (U+0000-U+001F, U+007F) are rejected as well: CR/LF end the command, NUL truncates
 * it, and none of them can occur in a Windows file name.
 */
const CMD_METACHARACTERS: ReadonlySet<string> = new Set([
  '"',
  '%',
  '!',
  '^',
  '&',
  '|',
  '<',
  '>',
  '(',
  ')',
  '`',
  ';',
]);

const FIRST_PRINTABLE = 0x20;
const DELETE = 0x7f;

function isUnsafeCmdCharacter(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < FIRST_PRINTABLE || code === DELETE || CMD_METACHARACTERS.has(char);
}

function formatCodePoint(code: number): string {
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Returns the first character cmd.exe would interpret (as "U+XXXX"), or undefined when the value is safe. */
export function findUnsafeCmdCharacter(value: string): string | undefined {
  for (const char of value) {
    if (isUnsafeCmdCharacter(char)) return formatCodePoint(char.charCodeAt(0));
  }
  return undefined;
}

/** The launcher's own location cannot be passed safely through cmd.exe (AWM-CMP-007). */
function assertCmdSafeExecutable(executable: string): void {
  const codePoint = findUnsafeCmdCharacter(executable);
  if (codePoint !== undefined) {
    throw new AwmError('AWM-CMP-007', {
      details: { field: 'executable', reason: 'cmd-metacharacter', codePoint },
    });
  }
}

/** An argument cmd.exe would interpret is invalid input (AWM-VAL-001); its value is never echoed. */
function assertCmdSafeArgument(value: string, index: number): void {
  const codePoint = findUnsafeCmdCharacter(value);
  if (codePoint !== undefined) {
    throw new AwmError('AWM-VAL-001', {
      details: { field: 'argument', index, reason: 'cmd-metacharacter', codePoint },
    });
  }
}

/**
 * Quotes an argument for the program the shim finally starts (e.g. node.exe, which splits its command
 * line with the MSVCRT rules): backslashes directly before the closing quote are doubled so that they do
 * not escape it. Embedded quotes cannot occur because they are rejected.
 */
function quoteArgument(value: string): string {
  return `"${value.replace(/\\+$/, (run) => run + run)}"`;
}

/**
 * Builds the complete operand of `cmd.exe /d /s /c`: the executable and every argument individually
 * quoted, wrapped in one more pair of quotes that `/s` strips, e.g.
 * `""C:\npm\claude.cmd" "auth" "status""`.
 * Throws AWM-CMP-007 when the executable path contains a character cmd.exe interprets, and AWM-VAL-001
 * when the executable is empty or an argument contains such a character.
 */
export function buildCmdCommandLine(executable: string, args: readonly string[]): string {
  if (executable.length === 0) {
    throw new AwmError('AWM-VAL-001', { details: { field: 'executable', reason: 'empty' } });
  }
  assertCmdSafeExecutable(executable);
  args.forEach((arg, index) => assertCmdSafeArgument(arg, index));
  const tokens = [`"${executable}"`, ...args.map(quoteArgument)];
  return `"${tokens.join(' ')}"`;
}

/** Spawn parameters for running a batch file through cmd.exe. */
export interface CmdInvocation {
  readonly file: string;
  readonly args: readonly string[];
  /** The operand is already quoted for cmd.exe; Node must pass it through untouched. */
  readonly windowsVerbatimArguments: true;
}

/**
 * `/d` skips the AutoRun commands configured in the registry, `/s` makes cmd.exe strip exactly the outer
 * quote pair of the operand (no heuristics), and `/c` runs the command and exits.
 */
export function buildCmdInvocation(
  comSpec: string,
  executable: string,
  args: readonly string[],
): CmdInvocation {
  return {
    file: comSpec,
    args: ['/d', '/s', '/c', buildCmdCommandLine(executable, args)],
    windowsVerbatimArguments: true,
  };
}

/**
 * A command interpreter we are willing to start: an absolute path to a file named cmd.exe (the switches
 * and quoting above are cmd.exe-specific) without whitespace or characters cmd.exe would interpret.
 */
export function isUsableComSpec(candidate: string): boolean {
  return (
    path.win32.isAbsolute(candidate) &&
    path.win32.basename(candidate).toLowerCase() === 'cmd.exe' &&
    !/\s/.test(candidate) &&
    findUnsafeCmdCharacter(candidate) === undefined
  );
}

/** %ComSpec% from the environment when usable, otherwise the default system cmd.exe. */
export function resolveComSpec(fromEnvironment: string | undefined): string {
  return fromEnvironment !== undefined && isUsableComSpec(fromEnvironment)
    ? fromEnvironment
    : DEFAULT_COMSPEC;
}
