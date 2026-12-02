/**
 * Process port. Processes are always started WITHOUT a shell, with an argument array, a timeout and an
 * output cap. Environment handling is explicit: either inherit the extension-host environment with an
 * overlay (where `undefined` deletes a variable) or use a strict environment.
 *
 * Implementation notes (NodeProcessRunner): `executable` and `cwd` must be absolute (AWM-VAL-001); callers
 * validate the executable first (validateExecutable). 'strict' starts from exactly STRICT_ENV_ALLOWLIST
 * (PATH/Path, HOME, USERPROFILE, SystemRoot, windir, ComSpec, TEMP, TMP, TMPDIR, LANG, LC_ALL, APPDATA,
 * LOCALAPPDATA); Node.js itself may still add NODE_V8_COVERAGE. Windows .cmd/.bat shims run through
 * cmd.exe only with fixed-token arguments (unsafe characters are rejected, never escaped).
 */

export interface ProcessSpec {
  /** Absolute path of a validated executable. */
  readonly executable: string;
  readonly args: readonly string[];
  /** Overlay applied on top of the base environment; `undefined` removes a variable. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 'inherit' (default) starts from process.env; 'strict' starts from an empty environment + PATH/HOME essentials. */
  readonly envMode?: 'inherit' | 'strict';
  /** Working directory; must be a neutral directory (never an untrusted workspace for probes). */
  readonly cwd: string;
  readonly timeoutMs: number;
  /**
   * What happens when `timeoutMs` elapses (default 'kill'):
   *  - 'kill': SIGTERM, then SIGKILL after 2 s (child.kill on Windows);
   *  - 'abandon': stop waiting and resolve with `timedOut: true, abandoned: true`, but leave the process
   *    running — its output keeps being drained and discarded and the child is unref'd. Required for
   *    `claude auth status`, which must never be interrupted mid token refresh (ADR-0012).
   */
  readonly onTimeout?: 'kill' | 'abandon';
  /**
   * Maximum bytes captured per stream (default 1 MiB). When exceeded the process is killed — except with
   * onTimeout 'abandon', where extra output is discarded (the pipes keep draining) and nothing is killed.
   */
  readonly maxOutputBytes?: number;
}

export interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** True when the timeout elapsed with onTimeout 'abandon' (the process may still be running). */
  readonly abandoned?: boolean;
  readonly outputTruncated: boolean;
  readonly durationMs: number;
}

export interface ProcessRunner {
  /** Resolves with the result even for non-zero exit codes; rejects only when the process cannot start. */
  run(spec: ProcessSpec): Promise<ProcessResult>;
}
