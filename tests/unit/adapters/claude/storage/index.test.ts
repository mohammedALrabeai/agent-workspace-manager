/**
 * The storage adapter's public surface (src/adapters/claude/storage/index.ts) wires the contracts of
 * src/adapters/claude/types.ts to their implementations.
 */
import { describe, expect, it } from 'vitest';

import * as storage from '../../../../../src/adapters/claude/storage';
import type { ClaudeLayout, TranscriptReader } from '../../../../../src/adapters/claude/types';
import { NodeFileSystem } from '../../../../../src/infrastructure/fs/node-file-system';
import { testPlatform } from '../../../../fixtures/transcripts/support';

describe('storage index', () => {
  it('exposes implementations of the ClaudeLayout and TranscriptReader contracts', () => {
    const fs = new NodeFileSystem();
    const layout: ClaudeLayout = new storage.ClaudeLayoutService({
      fs,
      platform: testPlatform('linux', '/home/tester'),
    });
    const reader: TranscriptReader = new storage.BoundedTranscriptReader({ fs });
    expect(layout.configDirPath({ kind: 'default' })).toBe('/home/tester/.claude');
    expect(typeof reader.read).toBe('function');
  });

  it('exposes the naming rule, file names and limits', () => {
    expect(storage.encodeProjectDirName('/Users/me/work/app')).toBe('-Users-me-work-app');
    expect(storage.projectDirNameCandidates('/a')).toEqual({ exact: '-a' });
    expect(storage.matchesProjectDirName('-a', { exact: '-a' })).toBe(true);
    expect(storage.claudePathHash('hello')).toBe(99162322);
    expect(storage.isTranscriptFileName('0f8fad5b-d9cb-469f-a165-70867728950e.jsonl')).toBe(true);
    expect(storage.sessionIdOfTranscriptFileName('x.jsonl')).toBeUndefined();
    expect(storage.cleanupPeriodDaysOf('{"cleanupPeriodDays":30}')).toBe(30);
    expect(storage.SESSION_SIDECAR_DIR_NAMES).toEqual(['subagents', 'tool-results']);
    expect({
      projects: storage.PROJECTS_DIR_NAME,
      fileHistory: storage.FILE_HISTORY_DIR_NAME,
      settings: storage.SETTINGS_FILE_NAME,
      sidecar: storage.CUSTOM_TITLE_SIDECAR_NAME,
      extension: storage.TRANSCRIPT_EXTENSION,
    }).toEqual({
      projects: 'projects',
      fileHistory: 'file-history',
      settings: 'settings.json',
      sidecar: 'custom-title.json',
      extension: '.jsonl',
    });
    expect({
      prefix: storage.PROJECT_DIR_NAME_MAX_PREFIX,
      window: storage.DEFAULT_TRANSCRIPT_WINDOW_BYTES,
      maxWindow: storage.MAX_TRANSCRIPT_WINDOW_BYTES,
      sidecarMax: storage.CUSTOM_TITLE_SIDECAR_MAX_BYTES,
      settingsMax: storage.SETTINGS_MAX_BYTES,
      cache: storage.DEFAULT_TRANSCRIPT_CACHE_ENTRIES,
      text: storage.MAX_TEXT_LENGTH,
      id: storage.MAX_IDENTIFIER_LENGTH,
      path: storage.MAX_PATH_LENGTH,
      markers: storage.MAX_RESTRICTION_MARKERS,
      hybridOrganizations: storage.MAX_HYBRID_ORGANIZATIONS,
    }).toEqual({
      prefix: 200,
      window: 64 * 1024,
      maxWindow: 1024 * 1024,
      sidecarMax: 16 * 1024,
      settingsMax: 256 * 1024,
      cache: 2000,
      text: 200,
      id: 100,
      path: 4096,
      markers: 16,
      hybridOrganizations: 16,
    });
    expect(storage.UNRECOGNIZED_RESTRICTION_MARKER).toBe('unrecognized');
    expect(storage.KNOWN_RECORD_TYPES.has('session-owner')).toBe(true);
  });
});
