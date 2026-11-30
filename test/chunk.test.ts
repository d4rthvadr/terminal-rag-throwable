import { describe, expect, it } from 'vitest';
import { chunkDocument, chunkText } from '../src/rag/chunk.js';

describe('chunkText', () => {
  it('creates deterministic chunks with the requested overlap', () => {
    const text = 'abcdefghijklmnop';

    expect(chunkText(text, 8, 3)).toEqual(['abcdefgh', 'fghijklm', 'klmnop']);
    expect(chunkText(text, 8, 3)).toEqual(chunkText(text, 8, 3));
  });

  it('handles Unicode code points and returns no chunks for whitespace', () => {
    expect(chunkText('🙂🙂🙂🙂🙂', 3, 1)).toEqual(['🙂🙂🙂', '🙂🙂🙂']);
    expect(chunkText(' \n\t ')).toEqual([]);
  });

  it('rejects invalid chunk geometry', () => {
    expect(() => chunkText('content', 2, 2)).toThrow(RangeError);
    expect(() => chunkText('content', 2, -1)).toThrow(RangeError);
  });
});

describe('chunkDocument', () => {
  it('preserves the source path and assigns zero-based ordinals', () => {
    expect(chunkDocument({ relativePath: 'notes/guide.md', text: 'abcdef' }, 4, 1)).toEqual([
      { relativePath: 'notes/guide.md', text: 'abcd', chunkOrdinal: 0 },
      { relativePath: 'notes/guide.md', text: 'def', chunkOrdinal: 1 },
    ]);
  });
});
