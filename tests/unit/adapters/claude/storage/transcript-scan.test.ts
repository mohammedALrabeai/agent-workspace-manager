/**
 * Metadata derivation from parsed windows (pure; the windows are built from synthetic transcripts).
 */
import { describe, expect, it } from 'vitest';

import {
  KNOWN_RECORD_TYPES,
  collectFacts,
  scanTranscript,
  toTranscriptMetadata,
} from '../../../../../src/adapters/claude/storage/transcript-scan';
import { MAX_HYBRID_ORGANIZATIONS } from '../../../../../src/adapters/claude/storage/transcript-fields';
import type { TranscriptWindow } from '../../../../../src/adapters/claude/storage/transcript-lines';
import { TranscriptBuilder, testUuid } from '../../../../fixtures/transcripts/builder';

const ID = testUuid(1);

function whole(builder: TranscriptBuilder | string): TranscriptWindow {
  return {
    text: typeof builder === 'string' ? builder : builder.text(),
    atStart: true,
    atEnd: true,
  };
}

function head(text: string): TranscriptWindow {
  return { text: `${text}{"cut":`, atStart: true, atEnd: false };
}

function tail(text: string): TranscriptWindow {
  return { text: `"cut"}\n${text}`, atStart: false, atEnd: true };
}

function metadataOf(window: TranscriptWindow, previews = true, sidecarTitle?: string) {
  return toTranscriptMetadata(ID, scanTranscript(window, undefined, previews), sidecarTitle);
}

describe('KNOWN_RECORD_TYPES', () => {
  it('contains the conversation and metadata record types', () => {
    for (const type of [
      'user',
      'assistant',
      'custom-title',
      'ai-title',
      'last-prompt',
      'session-owner',
      'file-history-snapshot',
    ]) {
      expect(KNOWN_RECORD_TYPES.has(type)).toBe(true);
    }
    expect(KNOWN_RECORD_TYPES.has('made-up-type')).toBe(false);
  });
});

describe('collectFacts', () => {
  it('records first and last values of repeated fields', () => {
    const records = [
      {
        type: 'user',
        cwd: '/a',
        gitBranch: 'one',
        version: '2.1.300',
        entrypoint: 'cli',
        timestamp: '2026-11-30T10:00:00.000Z',
      },
      {
        type: 'assistant',
        cwd: '/b',
        gitBranch: 'two',
        version: '2.1.334',
        entrypoint: 'claude-vscode',
        timestamp: '2026-11-30T11:00:00.000Z',
      },
    ];
    const facts = collectFacts(records, { firstPrompt: false, lastPrompt: false });
    expect(facts).toMatchObject({
      firstCwd: '/a',
      firstGitBranch: 'one',
      lastGitBranch: 'two',
      firstVersion: '2.1.300',
      lastVersion: '2.1.334',
      firstEntrypoint: 'cli',
      lastEntrypoint: 'claude-vscode',
      firstTimestamp: '2026-11-30T10:00:00.000Z',
      hasConversation: true,
      knownRecordCount: 2,
      firstRecordIsSidechain: false,
    });
  });

  it('counts records of unknown types without using their type-specific fields', () => {
    const facts = collectFacts(
      [{ type: 'future-record', customTitle: 'ignored', cwd: '/still/used' }, { noType: true }],
      { firstPrompt: true, lastPrompt: true },
    );
    expect(facts.knownRecordCount).toBe(0);
    expect(facts.customTitle).toBeUndefined();
    expect(facts.firstCwd).toBe('/still/used');
  });

  it('collects prompts only when asked', () => {
    const records = [
      { type: 'user', message: { content: 'hello there' } },
      { type: 'last-prompt', lastPrompt: 'latest' },
    ];
    expect(collectFacts(records, { firstPrompt: false, lastPrompt: false })).not.toHaveProperty(
      'firstPrompt',
    );
    expect(collectFacts(records, { firstPrompt: false, lastPrompt: false })).not.toHaveProperty(
      'lastPrompt',
    );
    expect(collectFacts(records, { firstPrompt: true, lastPrompt: true })).toMatchObject({
      firstPrompt: 'hello there',
      lastPrompt: 'latest',
    });
  });
});

describe('title resolution', () => {
  it('prefers the custom title, last one wins', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .aiTitle('AI title')
      .customTitle('Old name')
      .customTitle('New name');
    expect(metadataOf(whole(builder))).toMatchObject({ title: 'New name', titleSource: 'custom' });
  });

  it('falls back to the AI title', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .aiTitle('First AI')
      .aiTitle('Second AI');
    expect(metadataOf(whole(builder))).toMatchObject({ title: 'Second AI', titleSource: 'ai' });
  });

  it('uses the sidecar title when the transcript has no custom title', () => {
    const builder = new TranscriptBuilder({ sessionId: ID }).user('p').aiTitle('AI title');
    expect(metadataOf(whole(builder), true, 'Sidecar name')).toMatchObject({
      title: 'Sidecar name',
      titleSource: 'custom',
    });
  });

  it('orders tail custom > sidecar > head custom > tail AI > head AI', () => {
    const headText = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .customTitle('Head custom')
      .aiTitle('Head AI')
      .text();
    const tailWithCustom = new TranscriptBuilder({ sessionId: ID })
      .aiTitle('Tail AI')
      .customTitle('Tail custom')
      .text();
    const tailWithAi = new TranscriptBuilder({ sessionId: ID }).aiTitle('Tail AI').text();
    const tailEmpty = new TranscriptBuilder({ sessionId: ID }).assistant('x').text();
    const headAiOnly = new TranscriptBuilder({ sessionId: ID }).user('p').aiTitle('Head AI').text();
    const meta = (h: string, t: string, sidecar?: string) =>
      toTranscriptMetadata(ID, scanTranscript(head(h), tail(t), false), sidecar);
    expect(meta(headText, tailWithCustom, 'Sidecar').title).toBe('Tail custom');
    expect(meta(headText, tailWithAi, 'Sidecar').title).toBe('Sidecar');
    expect(meta(headText, tailWithAi).title).toBe('Head custom');
    expect(meta(headAiOnly, tailWithAi)).toMatchObject({ title: 'Tail AI', titleSource: 'ai' });
    expect(meta(headAiOnly, tailEmpty)).toMatchObject({ title: 'Head AI', titleSource: 'ai' });
    const none = meta(new TranscriptBuilder({ sessionId: ID }).user('p').text(), tailEmpty);
    expect(none).not.toHaveProperty('title');
    expect(none).not.toHaveProperty('titleSource');
  });
});

describe('fields from head and tail windows', () => {
  const headText = new TranscriptBuilder({
    sessionId: ID,
    cwd: '/work/original',
    gitBranch: 'feature/start',
    version: '2.1.300',
    entrypoint: 'claude-vscode',
    startedAt: '2026-11-01T08:00:00.000Z',
  })
    .user('Initial synthetic prompt')
    .assistant('reply')
    .lastPrompt('head prompt (ignored)')
    .summary('head summary (ignored)')
    .tag('head-tag')
    .text();
  const tailText = new TranscriptBuilder({
    sessionId: ID,
    cwd: '/work/later',
    gitBranch: 'feature/end',
    version: '2.1.334',
    entrypoint: 'cli',
    startedAt: '2026-11-02T08:00:00.000Z',
  })
    .user('Later prompt')
    .assistant('reply')
    .lastPrompt('Most recent prompt')
    .summary('Tail summary')
    .tag('tail-tag')
    .relocated('/work/relocated')
    .text();

  it('takes current values from the tail and creation values from the head', () => {
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(tailText), true),
      undefined,
    );
    expect(metadata).toMatchObject({
      sessionId: ID,
      cwd: '/work/relocated',
      gitBranch: 'feature/end',
      createdAt: '2026-11-01T08:00:01.000Z',
      creatorVersion: '2.1.300',
      lastWriterVersion: '2.1.334',
      entrypoint: 'claude-vscode',
      tag: 'tail-tag',
      summary: 'Tail summary',
      lastPrompt: 'Most recent prompt',
      firstPrompt: 'Initial synthetic prompt',
      hasConversation: true,
      health: 'ok',
      isSidechain: false,
    });
  });

  it('falls back to the first recorded cwd and branch of the head', () => {
    const plainTail = new TranscriptBuilder({ sessionId: ID })
      .record({ type: 'ai-title', aiTitle: 'x' })
      .text();
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(plainTail), false),
      undefined,
    );
    expect(metadata.cwd).toBe('/work/original');
    expect(metadata.gitBranch).toBe('feature/start');
    expect(metadata.lastWriterVersion).toBeUndefined();
    expect(metadata.entrypoint).toBe('claude-vscode');
  });

  it('uses the tail entry point when the head has none', () => {
    const headWithout = '{"type":"summary","summary":"s"}\n';
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headWithout), tail(tailText), false),
      undefined,
    );
    expect(metadata.entrypoint).toBe('cli');
    expect(metadata.createdAt).toBeUndefined();
  });

  it('lets the last tag record decide, so a cleared tag stays cleared', () => {
    const cleared = new TranscriptBuilder({ sessionId: ID }).user('p').tag('v1').tag(null);
    expect(metadataOf(whole(cleared))).not.toHaveProperty('tag');
    const retagged = new TranscriptBuilder({ sessionId: ID }).user('p').tag('').tag('v2');
    expect(metadataOf(whole(retagged)).tag).toBe('v2');
    const headOnly = new TranscriptBuilder({ sessionId: ID }).user('p').tag('head-only').text();
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headOnly), tail('{"type":"assistant"}\n'), false),
      undefined,
    );
    expect(metadata).not.toHaveProperty('tag');
  });

  it('omits prompt previews when previews are disabled', () => {
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(tailText), false),
      undefined,
    );
    expect(metadata).not.toHaveProperty('firstPrompt');
    expect(metadata).not.toHaveProperty('lastPrompt');
    expect(metadata.summary).toBe('Tail summary');
  });
});

describe('first prompt', () => {
  it('skips tool results, meta messages, compaction summaries and command output', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .meta('<local-command-caveat>caveat</local-command-caveat>')
      .toolResult('tool output')
      .compactSummary('This session is being continued')
      .commandOutput('Cost: 0')
      .user([{ type: 'text', text: '  Refactor\n\nthe   parser ' }]);
    expect(metadataOf(whole(builder)).firstPrompt).toBe('Refactor the parser');
  });

  it('falls back to the first slash-command name when there is no typed prompt', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .command('/init')
      .command('/review')
      .commandOutput('done');
    expect(metadataOf(whole(builder)).firstPrompt).toBe('/init');
  });

  it('prefers a typed prompt that follows a command', () => {
    const builder = new TranscriptBuilder({ sessionId: ID }).command('/init').user('Real prompt');
    expect(metadataOf(whole(builder)).firstPrompt).toBe('Real prompt');
  });

  it('is limited to 200 characters', () => {
    const builder = new TranscriptBuilder({ sessionId: ID }).user('z'.repeat(1000));
    expect(metadataOf(whole(builder)).firstPrompt).toHaveLength(200);
  });

  it('comes from the head window only', () => {
    const headText = new TranscriptBuilder({ sessionId: ID }).assistant('no prompt in head').text();
    const tailText = new TranscriptBuilder({ sessionId: ID }).user('tail prompt').text();
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(tailText), true),
      undefined,
    );
    expect(metadata.firstPrompt).toBeUndefined();
  });
});

describe('owner and restriction markers', () => {
  it('uses the last session-owner record', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .sessionOwner({
        accountUuid: testUuid(1, '11111111'),
        organizationUuid: testUuid(1, '22222222'),
      })
      .sessionOwner({
        accountUuid: testUuid(2, '11111111'),
        organizationUuid: testUuid(2, '22222222'),
      });
    expect(metadataOf(whole(builder)).owner).toEqual({
      accountUuid: testUuid(2, '11111111'),
      organizationUuid: testUuid(2, '22222222'),
      restricted: [],
    });
  });

  it('keeps a restriction seen in ANY owner record (a later record never lifts it)', () => {
    const headText = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .sessionOwner({ accountUuid: 'a', organizationUuid: 'o', restricted: ['ldr'] })
      .text();
    const tailText = new TranscriptBuilder({ sessionId: ID })
      .sessionOwner({ accountUuid: 'b', organizationUuid: 'o2' })
      .text();
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(tailText), false),
      undefined,
    );
    expect(metadata.owner).toEqual({
      accountUuid: 'b',
      organizationUuid: 'o2',
      restricted: ['ldr'],
    });
  });

  it('uses the head owner when the tail has none, and omits invalid identifiers', () => {
    const headText = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .sessionOwner({ accountUuid: 'has space', organizationUuid: 42 })
      .text();
    const tailText = new TranscriptBuilder({ sessionId: ID }).assistant('x').text();
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(tailText), false),
      undefined,
    );
    expect(metadata.owner).toEqual({ restricted: [] });
  });

  it('caps the restriction markers collected across many owner records', () => {
    const builder = new TranscriptBuilder({ sessionId: ID }).user('p');
    for (let record = 0; record < 3; record++) {
      const restricted = Array.from({ length: 10 }, (_, index) => `marker-${record}-${index}`);
      builder.sessionOwner({ accountUuid: 'a', organizationUuid: 'o', restricted });
    }
    const restricted = metadataOf(whole(builder)).owner?.restricted ?? [];
    expect(restricted).toHaveLength(16);
    expect(restricted[0]).toBe('marker-0-0');
  });

  it('has no owner for sessions written before session-owner records existed (2.1.221)', () => {
    const builder = new TranscriptBuilder({ sessionId: ID, version: '2.1.221' })
      .user('p')
      .assistant('a');
    expect(metadataOf(whole(builder))).not.toHaveProperty('owner');
  });
});

describe('hybrid organizations', () => {
  const ORG_1 = testUuid(1, '33333333');
  const ORG_2 = testUuid(2, '33333333');
  const ORG_3 = testUuid(3, '33333333');

  it('collects the organization of every hybrid-organization record of a window', () => {
    const facts = collectFacts(
      [
        { type: 'hybrid-organization', organizationUuid: ORG_1, accountUuid: 'a' },
        { type: 'hybrid-organization', organizationUuid: ORG_2, vetoedAgainstAccountUuid: 'b' },
        { type: 'hybrid-organization', organizationUuid: ORG_1 },
      ],
      { firstPrompt: false, lastPrompt: false },
    );
    expect(facts.hybridOrganizationUuids).toEqual([ORG_1, ORG_2]);
    expect(facts.knownRecordCount).toBe(3);
    expect(facts.owner).toBeUndefined();
  });

  it('unites the organizations of the head and tail windows (head first, each once)', () => {
    const headText = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .hybridOrganization({ organizationUuid: ORG_2 })
      .text();
    const tailText = new TranscriptBuilder({ sessionId: ID })
      .hybridOrganization({ organizationUuid: ORG_3, accountUuid: testUuid(9, '11111111') })
      .hybridOrganization({ organizationUuid: ORG_2 })
      .text();
    const metadata = toTranscriptMetadata(
      ID,
      scanTranscript(head(headText), tail(tailText), false),
      undefined,
    );
    expect(metadata.hybridOrganizationUuids).toEqual([ORG_2, ORG_3]);
    expect(metadata).not.toHaveProperty('owner');
  });

  it('reads a single window once (head and tail are the same window)', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .sessionOwner({ accountUuid: 'a', organizationUuid: ORG_1 })
      .hybridOrganization({ organizationUuid: ORG_1 });
    const metadata = metadataOf(whole(builder));
    expect(metadata.hybridOrganizationUuids).toEqual([ORG_1]);
    expect(metadata.owner).toEqual({ accountUuid: 'a', organizationUuid: ORG_1, restricted: [] });
  });

  it('ignores records without a usable organization id and omits the field without records', () => {
    const builder = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .hybridOrganization({ organizationUuid: 42 })
      .hybridOrganization({ organizationUuid: 'has space' })
      .hybridOrganization({ organizationUuid: '' })
      .hybridOrganization({})
      .record({ type: 'hybrid-organization', organizationUuid: 'x'.repeat(101) });
    expect(metadataOf(whole(builder))).not.toHaveProperty('hybridOrganizationUuids');
    expect(
      metadataOf(whole(new TranscriptBuilder({ sessionId: ID }).user('p'))),
    ).not.toHaveProperty('hybridOrganizationUuids');
  });

  it('caps the organizations of each window and of the union', () => {
    const headText = new TranscriptBuilder({ sessionId: ID }).user('p');
    const tailText = new TranscriptBuilder({ sessionId: ID });
    for (let index = 0; index < 20; index++) {
      headText.hybridOrganization({ organizationUuid: `head-${index}` });
      tailText.hybridOrganization({ organizationUuid: `tail-${index}` });
    }
    const scan = scanTranscript(head(headText.text()), tail(tailText.text()), false);
    expect(scan.head.hybridOrganizationUuids).toHaveLength(MAX_HYBRID_ORGANIZATIONS);
    expect(scan.tail.hybridOrganizationUuids).toHaveLength(MAX_HYBRID_ORGANIZATIONS);
    const organizations = toTranscriptMetadata(ID, scan, undefined).hybridOrganizationUuids ?? [];
    expect(organizations).toHaveLength(MAX_HYBRID_ORGANIZATIONS);
    expect(organizations[0]).toBe('head-0');
    expect(organizations.at(-1)).toBe(`head-${MAX_HYBRID_ORGANIZATIONS - 1}`);
  });
});

describe('sidechain detection', () => {
  it('uses isSidechain of the first parsed record', () => {
    const sidechain = new TranscriptBuilder({ sessionId: ID, isSidechain: true })
      .user('task')
      .assistant('done');
    expect(metadataOf(whole(sidechain)).isSidechain).toBe(true);
    const main = new TranscriptBuilder({ sessionId: ID })
      .user('p')
      .record({ type: 'user', isSidechain: true });
    expect(metadataOf(whole(main)).isSidechain).toBe(false);
  });

  it('falls back to the first tail record when the head holds no complete record', () => {
    const tailText = new TranscriptBuilder({ sessionId: ID, isSidechain: true })
      .assistant('x')
      .text();
    const scan = scanTranscript(
      { text: '{"cut', atStart: true, atEnd: false },
      tail(tailText),
      false,
    );
    expect(scan.isSidechain).toBe(true);
  });

  it('is false when nothing could be parsed', () => {
    expect(scanTranscript(whole(''), undefined, false).isSidechain).toBe(false);
  });
});

describe('health', () => {
  it.each([
    ['an empty file', '', 'empty'],
    ['a whitespace-only file', '\n \n\t\n', 'empty'],
    [
      'checkpoint records only',
      '{"type":"file-history-snapshot","messageId":"m","snapshot":{}}\n',
      'empty',
    ],
    [
      'metadata records only',
      '{"type":"ai-title","aiTitle":"t"}\n{"type":"custom-title","customTitle":"c"}\n',
      'empty',
    ],
    ['only invalid lines', 'garbage\n{not json\n', 'corrupted'],
    ['an invalid first line', '{broken\n{"type":"user","message":{"content":"p"}}\n', 'corrupted'],
    [
      'unknown record types only',
      '{"type":"from-the-future"}\n{"kind":"no-type"}\n',
      'unsupported-format',
    ],
    [
      'a conversation',
      '{"type":"user","message":{"content":"p"}}\n{"type":"assistant","message":{"content":[]}}\n',
      'ok',
    ],
    ['an assistant record only', '{"type":"assistant","message":{"content":[]}}\n', 'ok'],
    [
      'a torn last line after a conversation',
      '{"type":"user","message":{"content":"p"}}\n{"type":"assis',
      'ok',
    ],
  ])('%s -> %s', (_label, text, health) => {
    expect(scanTranscript(whole(text), undefined, false).health).toBe(health);
  });

  it('reports corrupted when no complete line exists in either window', () => {
    const scan = scanTranscript(
      { text: '{"type":"user","message":{"content":"', atStart: true, atEnd: false },
      { text: 'yyyyyyyy"}}\n', atStart: false, atEnd: true },
      false,
    );
    expect(scan.health).toBe('corrupted');
    expect(scan.hasConversation).toBe(false);
  });

  it('is ok when the first line is longer than the head window but the tail is valid', () => {
    const scan = scanTranscript(
      { text: '{"type":"user","message":{"content":"huge', atStart: true, atEnd: false },
      tail('{"type":"assistant","message":{"content":[]}}\n'),
      false,
    );
    expect(scan.health).toBe('ok');
  });

  it('counts invalid lines of both windows', () => {
    const scan = scanTranscript(head('bad one\n{"type":"user"}\n'), tail('bad two\n'), false);
    expect(scan.invalidLines).toBe(2);
    expect(scan.health).toBe('corrupted');
  });
});
