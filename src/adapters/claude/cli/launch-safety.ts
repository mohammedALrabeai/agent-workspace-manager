/**
 * Launch-safety helpers shared by the CLI adapter: mapping of process start failures and the Windows
 * batch-file (cmd.exe) argument rules. Background: a `.cmd` shim such as npm's `claude.cmd` always runs
 * through cmd.exe, which re-parses its command line (%VAR% expansion, & | < > ^ ...); unsafe characters
 * are refused, never escaped (infrastructure/process/windows-command-line.ts, "BatBadBut").
 */
import { AwmError, isAwmError, toAwmError } from '../../../core/errors';
import { buildCmdCommandLine, isBatchFile } from '../../../infrastructure/process';
import type { PlatformId } from '../../platforms';

/** AWM-VAL-001 raised by the process layer for a cmd.exe metacharacter (details.reason). */
const CMD_METACHARACTER_REASON = 'cmd-metacharacter';

/**
 * Normalizes a failure to start the CLI. The cmd.exe refusal becomes AWM-CMP-007 ("the launcher cannot
 * be started safely from its current location"), whose recovery is installing claude.exe.
 */
export function mapLaunchFailure(error: unknown): AwmError {
  if (
    isAwmError(error) &&
    error.code === 'AWM-VAL-001' &&
    error.details.reason === CMD_METACHARACTER_REASON
  ) {
    return new AwmError('AWM-CMP-007', { cause: error, details: { ...error.details } });
  }
  return toAwmError(error);
}

/**
 * Refuses (AWM-CMP-007) to hand a Windows batch launcher an executable path or argument that cmd.exe
 * would interpret, with exactly the rules the process runner applies (buildCmdCommandLine). No-op on
 * other platforms and for real executables such as claude.exe.
 */
export function assertBatchLaunchSafe(
  executable: string,
  args: readonly string[],
  platform: PlatformId,
): void {
  if (platform !== 'win32' || !isBatchFile(executable)) return;
  try {
    buildCmdCommandLine(executable, args);
  } catch (error) {
    throw mapLaunchFailure(error);
  }
}
