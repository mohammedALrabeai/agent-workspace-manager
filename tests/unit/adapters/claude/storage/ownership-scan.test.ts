import { describe, expect, it } from 'vitest';

import {
  MAX_SCANNED_LINE_BYTES,
  TranscriptOwnershipScanner,
  type TranscriptOwnership,
} from '../../../../../src/adapters/claude/storage/ownership-scan';
import {
  MAX_HYBRID_ORGANIZATIONS,
  MAX_RESTRICTION_MARKERS,
  UNRECOGNIZED_RESTRICTION_MARKER,
} from '../../../../../src/adapters/claude/storage/transcript-fields';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

function owner(fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'session-owner', organizationUuid: ORG_A, ...fields });
}

/** Scans `text` fed in pieces of `chunkBytes` (a multi-byte character may be cut in two). */
function scan(text: string, chunkBytes = 64 * 1024): TranscriptOwnership {
  const scanner = new TranscriptOwnershipScanner();
  const bytes = Buffer.from(text, 'utf8');
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    scanner.feed(bytes.subarray(offset, offset + chunkBytes));
  }
  return scanner.finish();
}

const message = (text: string): string =>
  JSON.stringify({ type: 'user', message: { content: text } });

describe('TranscriptOwnershipScanner', () => {
  it('reports nothing for a transcript without ownership records (also when it is empty)', () => {
    const none = { restricted: [], organizationUuids: [], hybridOrganizationUuids: [] };
    expect(scan('')).toEqual(none);
    expect(scan(`${message('hello')}\n${message('world')}\n`)).toEqual(none);
    expect(scan('\n\n  \n')).toEqual(none);
  });

  it('finds a restriction marker wherever the record sits, whatever the chunk size', () => {
    const padding = Array.from({ length: 400 }, (_, i) =>
      message(`padding ${i} ${'x'.repeat(900)}`),
    );
    const lines = [
      owner(),
      ...padding,
      owner({ restricted: ['ldr'] }),
      ...padding,
      owner({ organizationUuid: ORG_B }),
      message('the end'),
    ];
    const text = `${lines.join('\n')}\n`;
    for (const chunkBytes of [1, 7, 4096, 64 * 1024, text.length]) {
      if (chunkBytes === 1 && text.length > 200_000) continue; // byte-wise feeding is covered below
      expect(scan(text, chunkBytes)).toEqual({
        restricted: ['ldr'],
        organizationUuids: [ORG_A, ORG_B],
        hybridOrganizationUuids: [],
      });
    }
  });

  it('reassembles lines and multi-byte characters that are cut by chunk boundaries', () => {
    const text = `${message('مرحبا')}\r\n${owner({ restricted: ['ldr'], note: 'ملاحظة' })}\r\n`;
    expect(scan(text, 1).restricted).toEqual(['ldr']);
    expect(scan(text, 3).organizationUuids).toEqual([ORG_A]);
  });

  it('reads the last line without a terminating newline', () => {
    expect(scan(`${message('a')}\n${owner({ restricted: 'ldr' })}`).restricted).toEqual(['ldr']);
  });

  it('collects the organizations of hybrid-organization records', () => {
    const text = [
      JSON.stringify({ type: 'hybrid-organization', organizationUuid: ORG_B }),
      JSON.stringify({ type: 'hybrid-organization', organizationUuid: ORG_B }),
      JSON.stringify({ type: 'hybrid-organization' }),
      JSON.stringify({ type: 'hybrid-organization', organizationUuid: 'not an id' }),
    ].join('\n');
    expect(scan(text)).toEqual({
      restricted: [],
      organizationUuids: [],
      hybridOrganizationUuids: [ORG_B],
    });
  });

  it('fails closed on restriction values it does not understand', () => {
    expect(scan(owner({ restricted: { ldr: true } })).restricted).toEqual([
      UNRECOGNIZED_RESTRICTION_MARKER,
    ]);
    expect(scan(owner({ restricted: [] })).restricted).toEqual([]);
    expect(scan(owner({ restricted: false })).restricted).toEqual([]);
  });

  it('treats the record type names inside message text as text', () => {
    const text = [
      message('what is {"type":"session-owner","restricted":["ldr"]}?'),
      message('and "hybrid-organization"?'),
      JSON.stringify({ type: 'assistant', nested: { type: 'session-owner', restricted: ['ldr'] } }),
    ].join('\n');
    expect(scan(text).restricted).toEqual([]);
  });

  it('fails closed on a line that names an ownership record but is not a JSON object', () => {
    expect(scan('{"type":"session-owner","restricted":["ldr"]').restricted).toEqual([
      UNRECOGNIZED_RESTRICTION_MARKER,
    ]);
    expect(scan('["hybrid-organization"]').restricted).toEqual([UNRECOGNIZED_RESTRICTION_MARKER]);
    // Mentioned without quotes around it, or with escaped quotes: nothing structural.
    expect(scan('{"text": session-owner').restricted).toEqual([]);
    expect(scan('{"text":"\\"session-owner\\""').restricted).toEqual([]);
  });

  it('does not keep oversized lines but still fails closed when one names an ownership record', () => {
    const big = 'x'.repeat(MAX_SCANNED_LINE_BYTES + 10);
    const harmless = `${JSON.stringify({ type: 'assistant', text: big })}\n${message('"session-owner"')}\n`;
    expect(scan(harmless).restricted).toEqual([]);
    expect(scan(harmless, 1000).restricted).toEqual([]);

    const quotedInText = JSON.stringify({ type: 'assistant', text: `${big} "session-owner"` });
    expect(scan(quotedInText).restricted).toEqual([]);

    for (const record of [
      `{"type":"session-owner","restricted":["ldr"],"padding":"${big}"}`,
      `{"padding":"${big}","type":"session-owner","restricted":["ldr"]}`,
      `{"padding":"${big}","type":"hybrid-organization"}`,
    ]) {
      // Every chunk size, including ones that cut the type name in two.
      for (const chunkBytes of [5, 13, 4096, 64 * 1024, record.length + 1]) {
        expect(
          scan(`${message('a')}\n${record}\n${message('b')}\n`, chunkBytes).restricted,
        ).toEqual([UNRECOGNIZED_RESTRICTION_MARKER]);
      }
    }
    // The scanner recovers after an oversized line.
    expect(
      scan(`${JSON.stringify({ text: big })}\n${owner({ restricted: ['ldr'] })}\n`).restricted,
    ).toEqual(['ldr']);
  });

  it('bounds the number of markers and organizations it keeps', () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      [
        owner({ organizationUuid: `org-${i}`, restricted: [`marker-${i}`] }),
        JSON.stringify({ type: 'hybrid-organization', organizationUuid: `hybrid-${i}` }),
      ].join('\n'),
    ).join('\n');
    const facts = scan(many);
    expect(facts.restricted).toHaveLength(MAX_RESTRICTION_MARKERS);
    expect(facts.organizationUuids).toHaveLength(MAX_HYBRID_ORGANIZATIONS);
    expect(facts.hybridOrganizationUuids).toHaveLength(MAX_HYBRID_ORGANIZATIONS);
  });
});
