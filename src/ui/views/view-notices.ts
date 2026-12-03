/**
 * Limitations announced on top of the views through TreeView.message (UX_GUIDELINES.md §2): Restricted
 * Mode and unsupported environments (VS Code for the Web, remote windows; VSCODE_API_CAPABILITIES.md
 * §6-§7).
 *
 * A non-empty TreeView.message hides a view's welcome content, so a notice is shown only while the view
 * has items; an empty view keeps the manifest's viewsWelcome, which already explains the empty state.
 */
import type { EnvironmentInfo } from '../../adapters/vscode/ports';
import * as msg from '../messages/views';

export type EnvironmentSupport =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: 'web' }
  | { readonly supported: false; readonly reason: 'remote'; readonly remoteName: string };

/** Local desktop windows only; forks (Cursor, …) are supported (never gated on fork detection). */
export function environmentSupport(environment: EnvironmentInfo): EnvironmentSupport {
  if (environment.uiKind === 'web') return { supported: false, reason: 'web' };
  const remoteName = environment.remoteName?.trim();
  if (remoteName !== undefined && remoteName !== '') {
    return { supported: false, reason: 'remote', remoteName };
  }
  return { supported: true };
}

/** The notice of one view, or undefined when nothing is limited. Unsupported environments win. */
export function viewNotice(
  view: msg.NoticeView,
  trusted: boolean,
  support: EnvironmentSupport,
): string | undefined {
  if (!support.supported) {
    return support.reason === 'web'
      ? msg.unsupportedWebNotice()
      : msg.unsupportedRemoteNotice(support.remoteName);
  }
  return trusted ? undefined : msg.restrictedModeNotice(view);
}
