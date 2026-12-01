import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatFailure, parseArguments } from '../src/cli.js';
import { ProviderFailure } from '../src/adapters/cloudflare-ai.js';

describe('parseArguments', () => {
  it('accepts ingestion directories and multi-word questions', () => {
    expect(parseArguments(['ingest', './docs'])).toEqual({
      _tag: 'Ingest',
      directory: './docs',
    });
    expect(parseArguments(['ask', 'What', 'does', 'the', 'guide', 'say?'])).toEqual({
      _tag: 'Ask',
      question: 'What does the guide say?',
    });
  });

  it('rejects missing and malformed arguments', () => {
    expect(parseArguments([])).toBeUndefined();
    expect(parseArguments(['ingest'])).toBeUndefined();
    expect(parseArguments(['ingest', 'docs', 'extra'])).toBeUndefined();
    expect(parseArguments(['ask', '   '])).toBeUndefined();
    expect(parseArguments(['unknown', 'value'])).toBeUndefined();
  });
});

describe('CLI process boundary', () => {
  it('returns a non-zero status and usage text for invalid arguments', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'ingest'], {
      cwd: resolve(process.cwd()),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
      },
      encoding: 'utf8',
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Usage:');
  });

  it('reports missing credentials without starting a provider request', () => {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/cli.ts', 'ask', 'a synthetic question'],
      {
        cwd: resolve(process.cwd()),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
        },
        encoding: 'utf8',
      },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Set CLOUDFLARE_ACCOUNT_ID');
    expect(result.stdout).toBe('');
  });
});

describe('formatFailure', () => {
  it('prints only a sanitized provider message', () => {
    const message = formatFailure(
      new ProviderFailure({ operation: 'generation', reason: 'upstream' }),
    );

    expect(message).toContain('Cloudflare request failed');
    expect(message).not.toContain('generation prompt');
  });
});
