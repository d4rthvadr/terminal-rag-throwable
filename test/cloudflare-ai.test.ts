import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';
import {
  makeCloudflareAI,
  mapProviderFailure,
  validateEmbeddingResponse,
} from '../src/adapters/cloudflare-ai.js';

const streamTextMock = vi.hoisted(() =>
  vi.fn(() => ({
    textStream: (async function* () {
      yield 'ok';
    })(),
  })),
);

vi.mock('ai', () => ({
  embedMany: vi.fn(),
  streamText: streamTextMock,
}));

vi.mock('agents/models/ai-sdk', () => ({
  createAI: () => ({
    languageModel: () => ({}),
    embedding: () => ({}),
  }),
}));

describe('validateEmbeddingResponse', () => {
  it('accepts finite, non-empty vectors with consistent dimensions and count', () => {
    expect(
      validateEmbeddingResponse(
        [
          [0.1, 0.2],
          [0.3, 0.4],
        ],
        2,
      ),
    ).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
  });

  describe('mapProviderFailure', () => {
    it('maps timeout, cancellation, rate limits, and upstream errors without retaining raw details', () => {
      expect(
        mapProviderFailure(new Error('private response body'), 'embedding', AbortSignal.abort())
          .reason,
      ).toBe('timeout');
      expect(
        mapProviderFailure(
          new DOMException('private cancellation detail', 'AbortError'),
          'generation',
        ).reason,
      ).toBe('cancelled');
      expect(mapProviderFailure({ statusCode: 429 }, 'generation').reason).toBe('rate_limit');
      expect(mapProviderFailure(new Error('private response body'), 'generation').reason).toBe(
        'upstream',
      );
      expect(
        JSON.stringify(mapProviderFailure(new Error('private response body'), 'generation')),
      ).not.toContain('private response body');
    });
  });

  it('passes a silent streamText error handler so provider payloads are not logged', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const ai = makeCloudflareAI({ accountId: 'account-id', apiToken: 'token' });
      await Effect.runPromise(ai.streamAnswer('system', 'secret question'));
      const call = streamTextMock.mock.calls[0] as unknown as
        [options: { onError?: (event: { error: unknown }) => void }] | undefined;
      const options = call?.[0];
      expect(options?.onError).toEqual(expect.any(Function));

      options?.onError?.({
        error: Object.assign(new Error('secret question'), {
          responseBody: 'raw provider body',
          url: 'https://api.cloudflare.com/client/v4/accounts/account-id/ai',
        }),
      });

      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([
    [[], 1],
    [[[0.1]], 2],
    [[[0.1], [0.2, 0.3]], 2],
    [[[Number.NaN]], 1],
    [[[Number.POSITIVE_INFINITY]], 1],
    [[['not a number']], 1],
  ])('rejects malformed or mismatched vectors', (embeddings, expectedCount) => {
    expect(() => validateEmbeddingResponse(embeddings, expectedCount)).toThrow();
  });
});
