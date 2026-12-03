/**
 * The window collection's description is shown by VS Code as Markdown (terminal hover). Account labels in
 * it are data: escaped, untrusted, no HTML, no theme icons, no control or bidi-override characters.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { VscodeTerminalPort } from '../../../src/adapters/vscode/terminal-port';
import { FakeExtensionHostEnvironment } from '../../support/fakes';
import { fake, MarkdownString } from '../../support/vscode-fake';
import { windowCollection } from '../../unit/adapters/vscode/support';

function describeWindow(description: string): MarkdownString {
  const port = new VscodeTerminalPort(
    windowCollection(),
    new FakeExtensionHostEnvironment(),
    'linux',
  );
  port.setWindowTerminalEnvironment({ CLAUDE_CONFIG_DIR: '/accounts/work' }, description);
  const value = fake.state.envCollection.description;
  if (!(value instanceof MarkdownString)) throw new Error('expected a MarkdownString description');
  return value;
}

beforeEach(() => {
  fake.reset();
});

describe('window collection description', () => {
  it('escapes links, command links and images in labels', () => {
    const markdown = describeWindow(
      'Account [Click](command:workbench.action.terminal.kill) ![x](https://example.invalid/p.png)',
    );
    expect(markdown.value).not.toMatch(/(^|[^\\])\[Click\]\(/);
    expect(markdown.value).not.toMatch(/(^|[^\\])!\[x\]/);
    expect(markdown.value).toContain(
      '\\[Click\\]\\(command:workbench\\.action\\.terminal\\.kill\\)',
    );
  });

  it('is never trusted and renders neither HTML nor theme icons', () => {
    const markdown = describeWindow('Account $(zap) <img src=x onerror=alert(1)>');
    expect(markdown.isTrusted).toBeFalsy();
    expect(markdown.supportHtml).toBeFalsy();
    expect(markdown.supportThemeIcons).toBeFalsy();
  });

  it('neutralizes control and bidi-override characters (spoofing)', () => {
    const markdown = describeWindow('Work\u202e\u2066tnuocca lanosrep\u2069\n# heading');
    // eslint-disable-next-line no-control-regex -- asserting that no control character is left is the point
    expect(markdown.value).not.toMatch(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/);
    expect(markdown.value).toContain('Work tnuocca lanosrep \\# heading');
  });
});
