import { describe, expect, it } from 'vitest';
import { mapProviderFailure, validateEmbeddingResponse } from '../src/adapters/cloudflare-ai.js';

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
