/**
 * Writers of SYNTHETIC Claude Code transcripts for tests. Every value is invented; nothing is copied from a
 * real config dir. Record shapes follow docs/research/SESSION_STORAGE_RESEARCH.md §2.3 and §3.1
 * (Claude Code 2.1.221–2.1.334): conversation records carry uuid/parentUuid/sessionId/timestamp/cwd/
 * gitBranch/version/entrypoint/isSidechain, metadata records (custom-title, ai-title, last-prompt, summary,
 * tag, relocated, session-owner, hybrid-organization) carry only their own fields.
 * Files are written only below the temp directories the tests create.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

export type JsonRecord = Record<string, unknown>;

/** Deterministic, valid UUIDs: testUuid(1) = "00000000-0000-4000-8000-000000000001". */
export function testUuid(n: number, group = '00000000'): string {
  return `${group}-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export interface SessionDefaults {
  readonly sessionId: string;
  /** Recorded working directory (default "/work/app"). */
  readonly cwd?: string;
  readonly gitBranch?: string;
  readonly version?: string;
  readonly entrypoint?: string;
  /** Subagent transcripts carry isSidechain: true on every record. */
  readonly isSidechain?: boolean;
  /** Timestamp of the first record; each following record is one second later. */
  readonly startedAt?: string;
}

export interface OwnerFields {
  readonly accountUuid?: unknown;
  readonly organizationUuid?: unknown;
  readonly via?: string;
  /** Omitted when undefined (sessions of ordinary organizations). */
  readonly restricted?: unknown;
}

/** Fields of a `hybrid-organization` record (SESSION_STORAGE_RESEARCH.md §3.1 record table). */
export interface HybridOrganizationFields {
  readonly organizationUuid?: unknown;
  /** Optional account field; omitted when undefined. */
  readonly accountUuid?: unknown;
  /** Omitted when undefined. */
  readonly vetoedAgainstAccountUuid?: unknown;
}

/** Builds the JSONL text of one transcript, line by line. */
export class TranscriptBuilder {
  private readonly lines: string[] = [];
  private sequence = 0;
  private parentUuid: string | null = null;
  private readonly cwd: string;
  private readonly gitBranch: string;
  private readonly version: string;
  private readonly entrypoint: string;
  private readonly startMs: number;

  constructor(readonly defaults: SessionDefaults) {
    this.cwd = defaults.cwd ?? '/work/app';
    this.gitBranch = defaults.gitBranch ?? 'main';
    this.version = defaults.version ?? '2.1.334';
    this.entrypoint = defaults.entrypoint ?? 'cli';
    this.startMs = Date.parse(defaults.startedAt ?? '2026-11-30T10:00:00.000Z');
  }

  get sessionId(): string {
    return this.defaults.sessionId;
  }

  /** A user prompt (string content or content blocks). */
  user(content: string | readonly JsonRecord[], extra: JsonRecord = {}): this {
    return this.message('user', { role: 'user', content }, extra);
  }

  /** An assistant reply with one text block. */
  assistant(text: string, extra: JsonRecord = {}): this {
    return this.message(
      'assistant',
      { role: 'assistant', model: 'synthetic-model', content: [{ type: 'text', text }] },
      extra,
    );
  }

  /** A tool result, recorded by Claude Code as a user message (never a prompt). */
  toolResult(output: string): this {
    return this.message(
      'user',
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_synthetic', content: output }],
      },
      { toolUseResult: { stdout: output } },
    );
  }

  /** A meta user message (caveats, hook context): never a prompt. */
  meta(text: string): this {
    return this.user(text, { isMeta: true });
  }

  /** The summary message written after compaction: never a prompt. */
  compactSummary(text: string): this {
    return this.user(text, { isCompactSummary: true });
  }

  /** A slash command as Claude Code records it. */
  command(name: string, args = ''): this {
    return this.user(
      `<command-message>${name.replace(/^\//, '')} is running</command-message>\n<command-name>${name}</command-name>\n<command-args>${args}</command-args>`,
    );
  }

  /** Output of a local slash command, recorded as a user message. */
  commandOutput(text: string): this {
    return this.user(`<local-command-stdout>${text}</local-command-stdout>`);
  }

  customTitle(customTitle: unknown): this {
    return this.record({ type: 'custom-title', customTitle, sessionId: this.sessionId });
  }

  aiTitle(aiTitle: unknown): this {
    return this.record({ type: 'ai-title', aiTitle, sessionId: this.sessionId });
  }

  lastPrompt(lastPrompt: unknown): this {
    return this.record({ type: 'last-prompt', lastPrompt, leafUuid: this.parentUuid });
  }

  summary(summary: unknown): this {
    return this.record({ type: 'summary', summary, leafUuid: this.parentUuid });
  }

  tag(tag: unknown): this {
    return this.record({ type: 'tag', tag, sessionId: this.sessionId });
  }

  relocated(relocatedCwd: unknown): this {
    return this.record({ type: 'relocated', relocatedCwd, sessionId: this.sessionId });
  }

  /** `session-owner` (2.1.332+): account/organization identity, optional limited-retention marker. */
  sessionOwner(owner: OwnerFields): this {
    return this.record({
      type: 'session-owner',
      accountUuid: owner.accountUuid,
      organizationUuid: owner.organizationUuid,
      via: owner.via ?? 'login',
      ...(owner.restricted === undefined ? {} : { restricted: owner.restricted }),
      sessionId: this.sessionId,
    });
  }

  /** `hybrid-organization` (2.1.332+): the conversation ran under this organization. */
  hybridOrganization(fields: HybridOrganizationFields): this {
    return this.record({
      type: 'hybrid-organization',
      organizationUuid: fields.organizationUuid,
      ...(fields.accountUuid === undefined ? {} : { accountUuid: fields.accountUuid }),
      ...(fields.vetoedAgainstAccountUuid === undefined
        ? {}
        : { vetoedAgainstAccountUuid: fields.vetoedAgainstAccountUuid }),
      sessionId: this.sessionId,
    });
  }

  /** Checkpoint bookkeeping (no conversation). */
  fileHistorySnapshot(): this {
    return this.record({
      type: 'file-history-snapshot',
      messageId: testUuid(9000 + this.sequence, 'ffffffff'),
      snapshot: { trackedFileBackups: {} },
      isSnapshotUpdate: false,
    });
  }

  /** Any record, written verbatim as one JSON line. */
  record(record: JsonRecord): this {
    this.lines.push(JSON.stringify(record));
    return this;
  }

  /** A raw line (invalid JSON, blank line, hostile text, ...). */
  raw(line: string): this {
    this.lines.push(line);
    return this;
  }

  /** Appends assistant messages of `chunkBytes` padding until the text is at least `bytes` long. */
  padTo(bytes: number, chunkBytes = 4096): this {
    while (this.byteLength() < bytes) this.assistant(`padding ${'x'.repeat(chunkBytes)}`);
    return this;
  }

  /** One assistant record whose JSON line is about `bytes` long (a huge tool output). */
  hugeRecord(bytes: number): this {
    return this.assistant('y'.repeat(bytes));
  }

  /** JSONL text: every line terminated by "\n", as Claude Code appends records. */
  text(): string {
    return this.lines.map((line) => `${line}\n`).join('');
  }

  byteLength(): number {
    return Buffer.byteLength(this.text(), 'utf8');
  }

  private message(type: 'user' | 'assistant', message: JsonRecord, extra: JsonRecord): this {
    const uuid = testUuid(++this.sequence, 'aaaaaaaa');
    const record: JsonRecord = {
      parentUuid: this.parentUuid,
      isSidechain: this.defaults.isSidechain ?? false,
      userType: 'external',
      cwd: this.cwd,
      sessionId: this.sessionId,
      version: this.version,
      gitBranch: this.gitBranch,
      entrypoint: this.entrypoint,
      type,
      message,
      uuid,
      timestamp: new Date(this.startMs + this.sequence * 1000).toISOString(),
      ...extra,
    };
    this.parentUuid = uuid;
    return this.record(record);
  }
}

/** `<configDir>/projects/<projectDirName>`. */
export function projectDir(configDir: string, projectDirName: string): string {
  return path.join(configDir, 'projects', projectDirName);
}

/** `<configDir>/projects/<projectDirName>/<sessionId>.jsonl`. */
export function transcriptPath(
  configDir: string,
  projectDirName: string,
  sessionId: string,
): string {
  return path.join(projectDir(configDir, projectDirName), `${sessionId}.jsonl`);
}

/** Writes a transcript (builder or raw text) and returns its path. */
export async function writeTranscript(
  configDir: string,
  projectDirName: string,
  content: TranscriptBuilder | { readonly sessionId: string; readonly text: string | Buffer },
): Promise<string> {
  const file = transcriptPath(configDir, projectDirName, content.sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content instanceof TranscriptBuilder ? content.text() : content.text, {
    mode: 0o600,
  });
  return file;
}

/** `<projectDir>/<sessionId>/custom-title.json`: a `{ customTitle, by, at }` document or raw text. */
export async function writeCustomTitleSidecar(
  projectFolder: string,
  sessionId: string,
  content: { readonly customTitle: unknown } | string,
): Promise<string> {
  const folder = path.join(projectFolder, sessionId);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, 'custom-title.json');
  const text =
    typeof content === 'string'
      ? content
      : JSON.stringify({
          customTitle: content.customTitle,
          by: 'user',
          at: '2026-11-30T12:00:00.000Z',
        });
  await writeFile(file, text, { mode: 0o600 });
  return file;
}

/**
 * Session sidecar folders (`<projectDir>/<sessionId>/<name>`) with a synthetic file in each; `subagents/`
 * gets a sidechain transcript. Returns the folder paths in the given order.
 */
export async function createSessionSidecarDirs(
  projectFolder: string,
  sessionId: string,
  names: readonly string[] = ['subagents', 'tool-results'],
): Promise<string[]> {
  const folders: string[] = [];
  for (const name of names) {
    const folder = path.join(projectFolder, sessionId, name);
    await mkdir(folder, { recursive: true });
    if (name === 'subagents') {
      const agent = new TranscriptBuilder({ sessionId, isSidechain: true })
        .user('synthetic subagent task')
        .assistant('done');
      await writeFile(path.join(folder, 'agent-synthetic.jsonl'), agent.text(), { mode: 0o600 });
    } else {
      await writeFile(path.join(folder, 'synthetic-output.txt'), 'synthetic tool output\n', {
        mode: 0o600,
      });
    }
    folders.push(folder);
  }
  return folders;
}

/** `<configDir>/file-history/<sessionId>` with one synthetic checkpoint file. */
export async function createFileHistoryDir(configDir: string, sessionId: string): Promise<string> {
  const folder = path.join(configDir, 'file-history', sessionId);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'synthetic@v1'), 'synthetic checkpoint\n', { mode: 0o600 });
  return folder;
}

/** A typical small session: prompt, reply, AI title, last prompt and owner record. */
export function typicalSession(
  sessionId: string,
  defaults: Omit<SessionDefaults, 'sessionId'> = {},
): TranscriptBuilder {
  return new TranscriptBuilder({ sessionId, ...defaults })
    .user('Add a synthetic feature to the demo app')
    .assistant('Synthetic reply')
    .aiTitle('Synthetic feature work')
    .lastPrompt('Add a synthetic feature to the demo app')
    .sessionOwner({
      accountUuid: testUuid(1, '11111111'),
      organizationUuid: testUuid(2, '22222222'),
    });
}
