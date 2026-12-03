/**
 * Writes git repository layouts by hand (no git process is ever run): a main checkout's `.git`
 * directory, linked worktrees with their `<common dir>/worktrees/<id>/` administrative files, and
 * repositories kept elsewhere (submodule / --separate-git-dir style). Used by the unit, integration and
 * security tests of the workspaces module. Every path lives under a temp dir created by the test.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export function writeText(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Text of a git config file with an optional `[remote "origin"]` section. */
export function gitConfig(originUrl?: string, extra = ''): string {
  const core = '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n';
  const remote =
    originUrl === undefined
      ? ''
      : `[remote "origin"]\n\turl = ${originUrl}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
  return `${core}${remote}${extra}`;
}

/** Creates the minimum git considers a repository: HEAD, objects/ and refs/ (plus config). */
export function writeGitDirectory(gitDir: string, config = gitConfig()): string {
  fs.mkdirSync(path.join(gitDir, 'objects', 'pack'), { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'refs', 'heads'), { recursive: true });
  writeText(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
  writeText(path.join(gitDir, 'config'), config);
  return gitDir;
}

export interface MainCheckout {
  readonly folder: string;
  readonly gitDir: string;
}

/** <folder>/.git as a directory (a normal clone). */
export function writeMainCheckout(folder: string, originUrl?: string): MainCheckout {
  fs.mkdirSync(folder, { recursive: true });
  writeText(path.join(folder, 'README.md'), '# project\n');
  return { folder, gitDir: writeGitDirectory(path.join(folder, '.git'), gitConfig(originUrl)) };
}

export interface WorktreeOptions {
  /** Write relative pointers (git >= 2.48 with worktree.useRelativePaths). */
  readonly relative?: boolean;
  /** Content of <admin>/commondir; null omits the file (default "../.."). */
  readonly commondir?: string | null;
  /** Content of <admin>/gitdir (default: the worktree's .git file). */
  readonly backPointer?: string;
  /** Content of <worktree>/.git (default: "gitdir: <admin>"). */
  readonly gitFile?: string;
  /** Omit <admin>/HEAD. */
  readonly withoutHead?: boolean;
}

export interface LinkedWorktree {
  readonly folder: string;
  readonly adminDir: string;
}

/** `git worktree add <folder>` as git lays it out: admin files in <gitDir>/worktrees/<id>/. */
export function writeLinkedWorktree(
  mainGitDir: string,
  folder: string,
  id: string,
  options: WorktreeOptions = {},
): LinkedWorktree {
  const adminDir = path.join(mainGitDir, 'worktrees', id);
  fs.mkdirSync(adminDir, { recursive: true });
  fs.mkdirSync(folder, { recursive: true });
  const dotGit = path.join(folder, '.git');
  if (options.withoutHead !== true)
    writeText(path.join(adminDir, 'HEAD'), 'ref: refs/heads/feature\n');
  if (options.commondir !== null)
    writeText(path.join(adminDir, 'commondir'), `${options.commondir ?? '../..'}\n`);
  const backPointer = options.relative === true ? path.relative(adminDir, dotGit) : dotGit;
  writeText(path.join(adminDir, 'gitdir'), `${options.backPointer ?? backPointer}\n`);
  const pointer = options.relative === true ? path.relative(folder, adminDir) : adminDir;
  writeText(dotGit, options.gitFile ?? `gitdir: ${pointer}\n`);
  return { folder, adminDir };
}

/**
 * A path as git writes it into a config file: with forward slashes on every platform. A backslash starts
 * an escape sequence in git's config syntax, so a raw Windows path ("..\\..\\lib") would make the whole
 * file malformed - for git as well as for the extension's reader.
 */
export function gitConfigPath(value: string): string {
  return value.split(path.sep).join('/');
}

/**
 * A repository whose git directory lives elsewhere (submodule in <super>/.git/modules/<name>, or
 * `git init --separate-git-dir`): <folder>/.git is a gitfile and core.worktree names the folder.
 */
export function writeSeparateGitDir(
  gitDir: string,
  folder: string,
  options: { readonly originUrl?: string; readonly worktree?: string | null } = {},
): string {
  fs.mkdirSync(folder, { recursive: true });
  const worktree =
    options.worktree === null
      ? ''
      : `[core]\n\tworktree = ${gitConfigPath(options.worktree ?? path.relative(gitDir, folder))}\n`;
  writeGitDirectory(gitDir, `${gitConfig(options.originUrl)}${worktree}`);
  writeText(path.join(folder, '.git'), `gitdir: ${path.relative(folder, gitDir)}\n`);
  return gitDir;
}

/** Directory link that needs no privilege on any platform (a junction on Windows). */
export function linkDirectory(target: string, link: string): void {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

/** True when the volume holding `dir` treats names case-insensitively (default macOS/Windows volumes). */
export function isCaseInsensitiveVolume(dir: string): boolean {
  const probe = path.join(dir, 'CaseProbe');
  fs.writeFileSync(probe, '');
  try {
    return fs.existsSync(path.join(dir, 'caseprobe'));
  } finally {
    fs.unlinkSync(probe);
  }
}

/** Every file and directory below `dir` (relative, sorted); links are listed, never followed. */
export function listTree(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      out.push(path.relative(dir, full));
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out.sort();
}
