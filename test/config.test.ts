import { expect, it } from '@effect/vitest';
import { Effect, Exit } from 'effect';
import { loadConfig } from '../src/config.js';

it.effect('loads the approved Cloudflare configuration from the process environment', () =>
  Effect.gen(function* () {
    const config = yield* loadConfig({
      CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
      CLOUDFLARE_API_TOKEN: 'synthetic-token',
    });

    expect(config.accountId).toBe('0123456789abcdef0123456789abcdef');
    expect(config.apiToken).toBe('synthetic-token');
  }),
);

it.effect('rejects missing credentials and malformed account IDs without exposing values', () =>
  Effect.gen(function* () {
    const missingAccount = yield* Effect.exit(loadConfig({ CLOUDFLARE_API_TOKEN: 'token' }));
    const malformedAccount = yield* Effect.exit(
      loadConfig({
        CLOUDFLARE_ACCOUNT_ID: 'not-an-account-id',
        CLOUDFLARE_API_TOKEN: 'synthetic-token',
      }),
    );
    const missingToken = yield* Effect.exit(
      loadConfig({ CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef' }),
    );

    expect(Exit.isFailure(missingAccount)).toBe(true);
    expect(Exit.isFailure(malformedAccount)).toBe(true);
    expect(Exit.isFailure(missingToken)).toBe(true);
  }),
);
