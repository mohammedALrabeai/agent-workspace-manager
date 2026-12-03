/**
 * Account commands: add, import, discover, refresh, verify, sign in, rename, colour, default, details,
 * reveal, remove and archive (FR-ACC-*, UX_GUIDELINES.md §2). Accounts named by arguments are always
 * re-resolved through the AccountService; folders are never taken from arguments except the folder an
 * import was explicitly asked for, which is validated and confirmed by the user first.
 */
import * as vscode from 'vscode';
import { isAwmError } from '../../core/errors';
import { MAX_LABEL_LENGTH, type ConfigDirRef } from '../../domain/account';
import type { AccountView, DiscoveredFolder, DiscoverySource } from '../../modules/accounts/types';
import { STEP_QUARANTINE_LABEL } from '../../modules/recovery/step-handlers';
import { STEP_ACTIONS } from '../../modules/recovery/types';
import { validateAbsolutePath, validateLabel } from '../../modules/security/validators';
import { fileStamp } from '../../shared/clock';
import { COMMANDS } from '../../shared/ids';
import { accountMessages as m, common } from '../messages/commands';
import { commandAction, notifyInfo, notifyWarning } from '../notifications/notifier';
import { signInFlow, verifyAllFlow, verifyFlow } from './account-auth';
import {
  addAccountArgs,
  importAccountArgs,
  signInArgs,
  type AddAccountArgs,
  type ImportAccountArgs,
  type ImportSource,
} from './args';
import {
  accountFolder,
  displayPath,
  documentEnvironment,
  platformPath,
  revealInOS,
  windowAccountId,
  type CommandContext,
  type CommandTable,
} from './context';
import { confirmModal } from './dialogs';
import { accountDetailsMarkdown, openMarkdownDocument } from './documents';
import { plain } from './format';
import { accountFromArgOrPick, pickAccount, pickColor, pickValue, type ValueItem } from './pickers';
import { openAccountShell } from './switching';

// ------------------------------------------------------------------------------------------------
// Labels and identity consent
// ------------------------------------------------------------------------------------------------

function labelKey(label: string): string {
  return label.normalize('NFC').toLocaleLowerCase();
}

/** Labels in use (comparison keys), optionally ignoring one account (rename). */
async function takenLabels(ctx: CommandContext, exceptId?: string): Promise<ReadonlySet<string>> {
  const views = await ctx.services.accounts.list();
  return new Set(
    views.filter((view) => view.record.id !== exceptId).map((view) => labelKey(view.record.label)),
  );
}

/** Validation message for an account name, or undefined when the name can be used. */
export function labelProblem(value: string, taken: ReadonlySet<string>): string | undefined {
  try {
    const label = validateLabel(value);
    return taken.has(labelKey(label)) ? m.labelTaken() : undefined;
  } catch (error) {
    const reason = isAwmError(error) ? error.details.reason : undefined;
    if (reason === 'empty') return m.labelEmpty();
    if (reason === 'too-long') return m.labelTooLong(MAX_LABEL_LENGTH);
    return m.labelUnsafe();
  }
}

interface LabelRequest {
  readonly title: string;
  readonly prompt: string;
  readonly value?: string;
  readonly taken: ReadonlySet<string>;
}

/** Asks for an account name; undefined when cancelled or when the value is still invalid. */
async function askLabel(request: LabelRequest): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: request.title,
    prompt: request.prompt,
    placeHolder: m.labelPlaceholder(),
    value: request.value ?? '',
    ignoreFocusOut: true,
    validateInput: (text) => labelProblem(text, request.taken),
  });
  if (value === undefined) return undefined;
  const problem = labelProblem(value, request.taken);
  if (problem !== undefined) {
    await notifyWarning(problem);
    return undefined;
  }
  return validateLabel(value);
}

/**
 * The preset name (automation argument) when it is free; otherwise the name the user enters, starting
 * from the preset or the request's suggestion.
 */
async function labelFor(
  preset: string | undefined,
  request: LabelRequest,
): Promise<string | undefined> {
  if (preset !== undefined && !request.taken.has(labelKey(preset))) return preset;
  const value = preset ?? request.value;
  return askLabel({ ...request, ...(value === undefined ? {} : { value }) });
}

/** Consent to persist the identity; `false` presets need no question (nothing is stored). */
async function askRememberIdentity(preset: boolean | undefined): Promise<boolean | undefined> {
  if (preset === false) return false;
  const items: Array<ValueItem<boolean>> = [
    { label: m.rememberYes(), detail: m.rememberYesDetail(), value: true },
    { label: m.rememberNo(), detail: m.rememberNoDetail(), value: false },
  ];
  const choice = await pickValue(items, {
    title: m.rememberTitle(),
    placeHolder: m.rememberPlaceholder(),
    ignoreFocusOut: true,
  });
  return choice?.value;
}

async function showAdded(ctx: CommandContext, accountId: string): Promise<void> {
  ctx.views.refreshAccounts();
  try {
    await ctx.views.revealAccount(accountId);
  } catch (error) {
    ctx.services.logger.warn('The new account could not be revealed in the Accounts view', {
      code: isAwmError(error) ? error.code : 'unknown',
    });
  }
}

// ------------------------------------------------------------------------------------------------
// Add
// ------------------------------------------------------------------------------------------------

async function offerSignIn(
  ctx: CommandContext,
  accountId: string,
  args: AddAccountArgs | undefined,
): Promise<void> {
  const view = await ctx.services.accounts.get(accountId);
  const label = plain(view.record.label);
  if (args?.signIn === false) return notifyInfo(m.added(label));
  if (args?.signIn === true) return signInFlow(ctx, view, 'add', args.method);
  return notifyInfo(m.addedSignInOffer(label), {
    title: m.signInNow(),
    run: () => signInFlow(ctx, view, 'add', args?.method),
  });
}

async function addAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const args = addAccountArgs(arg);
  const label = await labelFor(args?.label, {
    title: m.addTitle(),
    prompt: m.labelPrompt(),
    taken: await takenLabels(ctx),
  });
  if (label === undefined) return;
  const color = args === undefined ? await pickColor(label, undefined) : { color: args.color };
  if (color === undefined) return;
  const rememberIdentity = await askRememberIdentity(args?.rememberIdentity);
  if (rememberIdentity === undefined) return;
  const record = await ctx.services.accounts.add({
    label,
    rememberIdentity,
    ...(color.color === undefined ? {} : { color: color.color }),
  });
  await showAdded(ctx, record.id);
  await offerSignIn(ctx, record.id, args);
}

// ------------------------------------------------------------------------------------------------
// Import and discovery
// ------------------------------------------------------------------------------------------------

function configDirOf(source: ImportSource): ConfigDirRef {
  return source.kind === 'default' ? { kind: 'default' } : { kind: 'custom', path: source.path };
}

function folderDisplay(ctx: CommandContext, configDir: ConfigDirRef): string {
  const path =
    configDir.kind === 'default' ? ctx.services.platform.defaultClaudeConfigDir() : configDir.path;
  return plain(displayPath(ctx, path));
}

/** Folders named by automation arguments are imported only after the user confirmed them. */
async function confirmImportSource(
  ctx: CommandContext,
  source: ImportSource,
): Promise<ConfigDirRef | undefined> {
  const configDir = configDirOf(source);
  const confirmed = await confirmModal(
    m.importConfirm(),
    [m.importConfirmDetail(folderDisplay(ctx, configDir))],
    m.importConfirmButton(),
  );
  return confirmed ? configDir : undefined;
}

function sourceText(source: DiscoverySource): string {
  switch (source) {
    case 'default-account':
      return m.sourceDefault();
    case 'accounts-root':
      return m.sourceAccountsRoot();
    case 'other-tool-profiles':
      return m.sourceOtherTool();
    case 'claude-panel-setting':
      return m.sourcePanelSetting();
    case 'terminal-setting':
      return m.sourceTerminalSetting();
    case 'inherited-environment':
      return m.sourceInherited();
  }
}

function discoveredItem(
  ctx: CommandContext,
  folder: DiscoveredFolder,
): ValueItem<DiscoveredFolder> {
  const isDefault = folder.configDir.kind === 'default';
  const facts = [
    ...folder.sources.map(sourceText),
    folder.alreadyManaged
      ? m.alreadyManaged()
      : folder.looksLikeClaudeConfig
        ? m.looksLikeClaude()
        : m.noClaudeFiles(),
  ];
  return {
    label: isDefault ? m.importDefault() : plain(platformPath(ctx).basename(folder.displayPath)),
    description: facts.join(' · '),
    detail: isDefault ? m.importDefaultDetail() : plain(folder.displayPath),
    iconPath: new vscode.ThemeIcon(isDefault ? 'home' : 'folder'),
    value: folder,
  };
}

type SourceChoice =
  { readonly kind: 'folder'; readonly configDir: ConfigDirRef } | { readonly kind: 'browse' };

async function chooseFolder(ctx: CommandContext): Promise<ConfigDirRef | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    title: m.importDialogTitle(),
    openLabel: m.importDialogButton(),
  });
  const uri = picked?.[0];
  return uri === undefined
    ? undefined
    : { kind: 'custom', path: validateAbsolutePath(uri.fsPath, ctx.services.platform.info.id) };
}

async function pickImportSource(ctx: CommandContext): Promise<ConfigDirRef | undefined> {
  const found = (await ctx.services.accounts.discover()).filter((folder) => !folder.alreadyManaged);
  const items: Array<ValueItem<SourceChoice>> = [
    ...found.map((folder) => {
      const item = discoveredItem(ctx, folder);
      return { ...item, value: { kind: 'folder', configDir: folder.configDir } as const };
    }),
    {
      label: m.importChooseFolder(),
      detail: m.importChooseFolderDetail(),
      iconPath: new vscode.ThemeIcon('folder-opened'),
      value: { kind: 'browse' },
    },
  ];
  const choice = await pickValue(items, {
    title: m.importTitle(),
    placeHolder: m.importPlaceholder(),
    matchOnDetail: true,
    ignoreFocusOut: true,
  });
  if (choice === undefined) return undefined;
  return choice.value.kind === 'browse' ? chooseFolder(ctx) : choice.value.configDir;
}

function suggestedLabel(ctx: CommandContext, configDir: ConfigDirRef): string | undefined {
  const suggestion =
    configDir.kind === 'default' ? m.defaultLabel() : platformPath(ctx).basename(configDir.path);
  try {
    return validateLabel(suggestion);
  } catch {
    return undefined;
  }
}

async function importFrom(
  ctx: CommandContext,
  configDir: ConfigDirRef,
  args: Omit<ImportAccountArgs, 'source'> | undefined,
): Promise<void> {
  const suggestion = suggestedLabel(ctx, configDir);
  const label = await labelFor(args?.label, {
    title: m.importTitle(),
    prompt: m.importLabelPrompt(),
    taken: await takenLabels(ctx),
    ...(suggestion === undefined ? {} : { value: suggestion }),
  });
  if (label === undefined) return;
  const rememberIdentity = await askRememberIdentity(args?.rememberIdentity);
  if (rememberIdentity === undefined) return;
  const record = await ctx.services.accounts.import({
    label,
    configDir,
    rememberIdentity,
    ...(args?.color === undefined ? {} : { color: args.color }),
  });
  await showAdded(ctx, record.id);
  const view = await ctx.services.accounts.get(record.id);
  await notifyInfo(m.imported(plain(view.record.label)), {
    title: m.verifyNow(),
    run: () => verifyFlow(ctx, view),
  });
}

async function importAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const args = importAccountArgs(arg, ctx.services.platform.info.id);
  const configDir =
    args === undefined ? await pickImportSource(ctx) : await confirmImportSource(ctx, args.source);
  if (configDir === undefined) return;
  await importFrom(ctx, configDir, args);
}

/** Read-only list of candidate folders; choosing one continues with the (trust-checked) import. */
async function discoverAccounts(ctx: CommandContext): Promise<void> {
  const found = await ctx.services.accounts.discover();
  if (found.length === 0) return notifyInfo(m.discoverNone());
  if (found.every((folder) => folder.alreadyManaged)) return notifyInfo(m.discoverAllManaged());
  const choice = await pickValue(
    found.map((folder) => discoveredItem(ctx, folder)),
    { title: m.discoverTitle(), placeHolder: m.discoverPlaceholder(), matchOnDetail: true },
  );
  if (choice === undefined) return;
  if (choice.value.alreadyManaged) return notifyInfo(m.folderAlreadyManaged());
  ctx.services.trust.assert('manage-accounts');
  await importFrom(ctx, choice.value.configDir, undefined);
}

// ------------------------------------------------------------------------------------------------
// Edits
// ------------------------------------------------------------------------------------------------

async function renameAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.renameTitle() });
  if (view === undefined) return;
  const label = await askLabel({
    title: m.renameTitle(),
    prompt: m.renamePrompt(plain(view.record.label)),
    value: view.record.label,
    taken: await takenLabels(ctx, view.record.id),
  });
  if (label === undefined || label === view.record.label) return;
  await ctx.services.accounts.rename(view.record.id, label);
  ctx.views.refreshAccounts();
}

async function setAccountColor(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.colorTitle() });
  if (view === undefined) return;
  const choice = await pickColor(view.record.label, view.record.color);
  if (choice === undefined || choice.color === view.record.color) return;
  await ctx.services.accounts.setColor(view.record.id, choice.color);
  ctx.views.refreshAccounts();
}

async function setDefaultAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.defaultTitle() });
  if (view === undefined) return;
  const label = plain(view.record.label);
  if (view.isDefault) {
    return notifyInfo(m.alreadyDefault(label), {
      title: m.stopDefault(),
      run: async () => {
        await ctx.services.accounts.setDefault(undefined);
        ctx.views.refreshAccounts();
      },
    });
  }
  await ctx.services.accounts.setDefault(view.record.id);
  ctx.views.refreshAccounts();
  await notifyInfo(m.defaultSet(label));
}

// ------------------------------------------------------------------------------------------------
// Read-only: details and folder
// ------------------------------------------------------------------------------------------------

async function showAccountDetails(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.detailsTitle() });
  if (view === undefined) return;
  await openMarkdownDocument(accountDetailsMarkdown(view, documentEnvironment(ctx)));
}

async function revealAccountFolder(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.revealTitle() });
  if (view === undefined) return;
  if (!view.directoryExists) return notifyWarning(m.folderMissing(plain(view.record.label)));
  await revealInOS(view.configDirPath);
}

// ------------------------------------------------------------------------------------------------
// Removal and archive
// ------------------------------------------------------------------------------------------------

async function removeAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.removeTitle() });
  if (view === undefined) return;
  const label = plain(view.record.label);
  const usedHere = windowAccountId(ctx) === view.record.id;
  const detail = [
    m.removeDetail(plain(accountFolder(ctx, view))),
    ...(view.boundWorkspaceCount > 0 ? [m.removeOrphans(view.boundWorkspaceCount)] : []),
    ...(usedHere ? [m.removeWindowAccount()] : []),
  ];
  if (!(await confirmModal(m.removeConfirm(label), detail, m.removeButton()))) return;
  const { orphanedBindings } = await ctx.services.accounts.remove(view.record.id);
  ctx.views.refreshAccounts();
  ctx.views.refreshWorkspaces();
  if (usedHere) await ctx.services.windowAccount.refresh();
  if (orphanedBindings === 0) return notifyInfo(m.removed(label));
  return notifyInfo(
    m.removedWithOrphans(label, orphanedBindings),
    commandAction(m.showAssignments(), COMMANDS.workspacesShowAll),
  );
}

/** Portable, unique quarantine name (recovery SAFE_NAME rules). */
function archiveName(ctx: CommandContext, accountId: string): string {
  return `account-${fileStamp(ctx.services.clock.now())}-${accountId.slice(0, 8)}`;
}

async function archiveAccountFolder(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, {
    title: m.archiveTitle(),
    filter: (candidate) => candidate.record.managedDirectory,
  });
  if (view === undefined) return;
  const label = plain(view.record.label);
  const configDir = view.record.configDir;
  if (!view.record.managedDirectory || configDir.kind !== 'custom')
    return notifyWarning(m.archiveNotManaged(label));
  if (!view.directoryExists) return notifyWarning(m.folderMissing(label));
  const folder = plain(displayPath(ctx, configDir.path));
  // The fs.quarantine step moves the folder to <quarantine>/<STEP_QUARANTINE_LABEL>/<name>.
  const archiveFolder = platformPath(ctx).join(ctx.services.quarantineRoot, STEP_QUARANTINE_LABEL);
  const choice = await vscode.window.showWarningMessage(
    m.archiveConfirm(label),
    {
      modal: true,
      detail: [
        m.archiveStepSignOut(),
        m.archiveStepMove(folder, plain(displayPath(ctx, archiveFolder))),
        m.archiveCloseTerminals(),
      ].join('\n\n'),
    },
    m.archiveOpenTerminal(),
    m.archiveButton(),
  );
  if (choice === m.archiveOpenTerminal()) {
    const terminalName = await openAccountShell(ctx, view);
    return notifyInfo(m.archiveSignOutHint(plain(terminalName)));
  }
  if (choice !== m.archiveButton()) return;
  await removeAndArchive(ctx, view, configDir.path, archiveFolder);
}

async function removeAndArchive(
  ctx: CommandContext,
  view: AccountView,
  path: string,
  archiveFolder: string,
): Promise<void> {
  const label = plain(view.record.label);
  const name = archiveName(ctx, view.record.id);
  await ctx.services.accounts.remove(view.record.id);
  ctx.views.refreshAccounts();
  ctx.views.refreshWorkspaces();
  if (windowAccountId(ctx) === view.record.id) await ctx.services.windowAccount.clear();
  try {
    await ctx.services.transactions.run({
      operation: 'account.archive',
      steps: [
        {
          action: STEP_ACTIONS.quarantine,
          description: `Archive the folder of an account removed from the manager (${displayPath(ctx, path)})`,
          params: { path, quarantineName: name },
        },
      ],
    });
  } catch (error) {
    ctx.services.logger.error(
      'The account folder could not be archived; it was left in place',
      error,
    );
    return notifyWarning(
      m.archiveFailed(label, plain(displayPath(ctx, path))),
      commandAction(common.showLogs(), COMMANDS.showLogs),
    );
  } finally {
    // A journal the transaction could not finish is offered for recovery (badge, Settings & Tools).
    ctx.views.refreshTools();
  }
  return notifyInfo(m.archived(label), {
    title: m.revealArchived(),
    run: () => revealInOS(platformPath(ctx).join(archiveFolder, name)),
  });
}

// ------------------------------------------------------------------------------------------------
// Table
// ------------------------------------------------------------------------------------------------

async function verifyAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const view = await accountFromArgOrPick(ctx, arg, { title: m.verifyTitle() });
  if (view !== undefined) await verifyFlow(ctx, view);
}

async function signInAccount(ctx: CommandContext, arg: unknown): Promise<void> {
  const args = signInArgs(arg);
  const view =
    args === undefined
      ? await pickAccount(ctx, { title: m.signInTitle() })
      : await ctx.services.accounts.get(args.accountId);
  if (view !== undefined) await signInFlow(ctx, view, 'reconnect', args?.method);
}

export function accountCommands(ctx: CommandContext) {
  return {
    [COMMANDS.accountsAdd]: (arg?: unknown) => addAccount(ctx, arg),
    [COMMANDS.accountsImport]: (arg?: unknown) => importAccount(ctx, arg),
    [COMMANDS.accountsDiscover]: () => discoverAccounts(ctx),
    [COMMANDS.accountsRefresh]: () => {
      ctx.views.refreshAccounts();
      return Promise.resolve();
    },
    [COMMANDS.accountsVerify]: (arg?: unknown) => verifyAccount(ctx, arg),
    [COMMANDS.accountsVerifyAll]: () => verifyAllFlow(ctx),
    [COMMANDS.accountsSignIn]: (arg?: unknown) => signInAccount(ctx, arg),
    [COMMANDS.accountsRename]: (arg?: unknown) => renameAccount(ctx, arg),
    [COMMANDS.accountsSetColor]: (arg?: unknown) => setAccountColor(ctx, arg),
    [COMMANDS.accountsSetDefault]: (arg?: unknown) => setDefaultAccount(ctx, arg),
    [COMMANDS.accountsShowDetails]: (arg?: unknown) => showAccountDetails(ctx, arg),
    [COMMANDS.accountsRevealFolder]: (arg?: unknown) => revealAccountFolder(ctx, arg),
    [COMMANDS.accountsRemove]: (arg?: unknown) => removeAccount(ctx, arg),
    [COMMANDS.accountsArchiveFolder]: (arg?: unknown) => archiveAccountFolder(ctx, arg),
  } satisfies CommandTable;
}
