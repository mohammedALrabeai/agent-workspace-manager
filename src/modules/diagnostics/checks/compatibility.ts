/**
 * Compatibility with the official Claude Code extension (ADR-0010; COMPATIBILITY_LIMITATIONS.md §8 V15):
 * whether it is installed and tested, whether its version allows the explicit "panel account" switch,
 * and whether `claudeCode.claudeProcessWrapper` is set (often left behind by other tools; it intercepts
 * every launch of the official extension). Read-only: the extension and its settings are never changed.
 */
import type { SettingInspection } from '../../../adapters/vscode/ports';
import { OFFICIAL_SETTINGS } from '../../../shared/ids';
import {
  evaluateOfficialExtension,
  OFFICIAL_EXTENSION_MAX_TESTED,
  OFFICIAL_PANEL_SWITCH_MINIMUM,
} from '../../compatibility';
import { outcome, type CheckDefinition } from '../context';

const officialInstalled: CheckDefinition = {
  id: 'official.installed',
  category: 'compatibility',
  run(context) {
    const support = evaluateOfficialExtension(context.official());
    if (!support.installed) {
      return [outcome('info', { installed: false }, { errorCode: 'AWM-CMP-003' })];
    }
    const params = {
      installed: true,
      version: support.version,
      versionStatus: support.versionStatus,
      maxTested: OFFICIAL_EXTENSION_MAX_TESTED,
    };
    // Unknown and newer-than-tested versions are allowed, but flagged (AWM-CMP-004).
    const tested =
      support.versionStatus !== 'unknown' && support.versionStatus !== 'untested-newer';
    return [tested ? outcome('ok', params) : outcome('info', params, { errorCode: 'AWM-CMP-004' })];
  },
};

/** The panel account switch is offered only from OFFICIAL_PANEL_SWITCH_MINIMUM (ADR-0010). */
const officialPanelSwitchSupported: CheckDefinition = {
  id: 'official.panel-switch-supported',
  category: 'compatibility',
  run(context) {
    const support = evaluateOfficialExtension(context.official());
    if (!support.installed) return [];
    const params = { version: support.version, minimum: OFFICIAL_PANEL_SWITCH_MINIMUM };
    if (support.panelSwitchSupported) return [outcome('ok', params)];
    const errorCode = support.versionStatus === 'unknown' ? 'AWM-CMP-004' : 'AWM-CMP-006';
    return [outcome('warning', params, { errorCode })];
  },
};

function isSet(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return typeof value !== 'string' || value.trim() !== '';
}

/** Setting layers in which a value is present. */
function scopesWithValue(inspection: SettingInspection<unknown>): string[] {
  const scopes: string[] = [];
  if (isSet(inspection.globalValue)) scopes.push('global');
  if (isSet(inspection.workspaceValue)) scopes.push('workspace');
  if (inspection.workspaceFolderValues.some((entry) => isSet(entry.value))) {
    scopes.push('workspaceFolder');
  }
  return scopes;
}

/**
 * The wrapper is a machine-scoped setting: a User/Profile value is in effect (warning); a value found
 * only in workspace or folder settings is not applied by VS Code but is shown so it can be cleaned up.
 * Only the scopes are reported, never the configured command.
 */
const officialProcessWrapperSet: CheckDefinition = {
  id: 'official.process-wrapper-set',
  category: 'compatibility',
  run(context) {
    const scopes = scopesWithValue(
      context.deps.settingsPort.inspect<unknown>(OFFICIAL_SETTINGS.claudeProcessWrapper),
    );
    const params = { setting: OFFICIAL_SETTINGS.claudeProcessWrapper };
    if (scopes.length === 0) return [outcome('ok', params)];
    const severity = scopes.includes('global') ? 'warning' : 'info';
    return [
      outcome(severity, { ...params, scopes: scopes.join(',') }, { recovery: 'openSettings' }),
    ];
  },
};

export const COMPATIBILITY_CHECKS: readonly CheckDefinition[] = [
  officialInstalled,
  officialPanelSwitchSupported,
  officialProcessWrapperSet,
];
