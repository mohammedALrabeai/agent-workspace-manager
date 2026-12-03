/**
 * Modal dialogs (UX_GUIDELINES.md §2 "Dialogs"): explicit verbs on buttons, Cancel (Escape) is the safe
 * default and is added by VS Code. Consent dialogs for cross-account use follow
 * HISTORY_SHARING_SPECIFICATION.md §6 and LEGAL_COMPLIANCE.md §4.4: they name both accounts and their
 * organizations, say that the conversation becomes the target account's data and is sent to Anthropic
 * under that account, and that transcripts can contain secrets from tool output. No argument, setting or
 * "do not ask again" ever skips them.
 */
import * as vscode from 'vscode';
import type { AccountView } from '../../modules/accounts/types';
import type { ImportWarning, SessionImportPlan } from '../../modules/sessions/types';
import { common, historyMessages, importMessages, importWarningText } from '../messages/commands';
import type { NotificationAction } from '../notifications/notifier';
import { formatList, plain } from './format';

/** Shows a modal warning; resolves to the chosen button label (undefined for Cancel/Escape). */
export async function askModal(
  message: string,
  detail: readonly string[],
  ...buttons: readonly string[]
): Promise<string | undefined> {
  return vscode.window.showWarningMessage(
    message,
    { modal: true, detail: detail.join('\n\n') },
    ...buttons,
  );
}

/** True only when the user chose `button`. */
export async function confirmModal(
  message: string,
  detail: readonly string[],
  button: string,
): Promise<boolean> {
  return (await askModal(message, detail, button)) === button;
}

/** Modal error that explains why an action cannot run, with optional follow-up actions. */
export async function showBlockingProblem(
  message: string,
  reasons: readonly string[],
  ...actions: readonly NotificationAction[]
): Promise<void> {
  const choice = await vscode.window.showErrorMessage(
    message,
    { modal: true, detail: reasons.join('\n') },
    ...actions.map((action) => action.title),
  );
  const chosen = actions.find((action) => action.title === choice);
  if (chosen !== undefined) await chosen.run();
}

/** An account as named in consent dialogs: its label and (last known) organization. */
export interface Party {
  readonly label: string;
  readonly organization: string;
}

export function partyOf(view: AccountView): Party {
  const organization =
    view.identity?.orgName ??
    view.lastVerification?.identity?.orgName ??
    view.record.expectedIdentity?.orgName ??
    view.identity?.orgId ??
    view.record.expectedIdentity?.orgId;
  return {
    label: plain(view.record.label),
    organization:
      organization === undefined || organization === ''
        ? common.unknownOrganization()
        : plain(organization),
  };
}

export interface ConsentDialog {
  readonly message: string;
  readonly detail: readonly string[];
  readonly confirm: string;
  /** Second choice of the fork consent: resume under the source account instead. */
  readonly alternative?: string;
}

function warningLines(warnings: readonly ImportWarning[]): readonly string[] {
  const listed = warnings.filter(
    (warning): warning is Exclude<ImportWarning, 'organization-mismatch'> =>
      warning !== 'organization-mismatch',
  );
  return listed.length === 0
    ? []
    : [importMessages.consentWarnings(), ...listed.map((w) => `- ${importWarningText(w)}`)];
}

/** Consent for continuing (fork) or importing (copy) a conversation into another account. */
export function crossAccountConsent(
  plan: SessionImportPlan,
  source: Party,
  target: Party,
): ConsentDialog {
  const detail = [
    importMessages.consentParties(
      source.label,
      source.organization,
      target.label,
      target.organization,
    ),
    plan.method === 'fork'
      ? importMessages.consentForkMethod(target.label, source.label)
      : importMessages.consentCopyMethod(target.label, source.label),
    importMessages.consentSecrets(),
    ...(plan.warnings.includes('organization-mismatch')
      ? [importMessages.consentOrganizations()]
      : []),
    ...warningLines(plan.warnings),
  ];
  return plan.method === 'fork'
    ? {
        message: importMessages.consentFork(target.label),
        detail,
        confirm: importMessages.continueButton(target.label),
        alternative: importMessages.openInSourceButton(source.label),
      }
    : {
        message: importMessages.consentCopy(target.label),
        detail,
        confirm: importMessages.copyButton(target.label),
      };
}

export type ConsentAnswer = 'confirm' | 'alternative' | undefined;

export async function askConsent(dialog: ConsentDialog): Promise<ConsentAnswer> {
  const buttons =
    dialog.alternative === undefined ? [dialog.confirm] : [dialog.confirm, dialog.alternative];
  const choice = await askModal(dialog.message, dialog.detail, ...buttons);
  if (choice === dialog.confirm) return 'confirm';
  return choice !== undefined && choice === dialog.alternative ? 'alternative' : undefined;
}

export type SharingScope = 'project' | 'global';

/** Consent for history sharing (LEGAL_COMPLIANCE.md §4.4 A, adapted to ADR-0011: no shared folders). */
export function sharingConsent(
  scope: SharingScope,
  projectPath: string,
  parties: readonly Party[],
  language: string,
): ConsentDialog {
  const accounts = formatList(
    parties.map((party) => common.accountWithOrganization(party.label, party.organization)),
    language,
  );
  return {
    message:
      scope === 'project' ? historyMessages.consentProject() : historyMessages.consentGlobal(),
    detail: [
      scope === 'project'
        ? historyMessages.consentProjectScope(plain(projectPath), accounts)
        : historyMessages.consentGlobalScope(accounts),
      historyMessages.consentWhatIsShared(),
      historyMessages.consentAnthropic(),
      historyMessages.consentRules(),
      historyMessages.consentAuthorization(),
      historyMessages.consentRevoke(),
    ],
    confirm:
      scope === 'project'
        ? historyMessages.enableProjectButton()
        : historyMessages.enableGlobalButton(),
  };
}
