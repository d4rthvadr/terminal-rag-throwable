export const DEFAULT_CHUNK_SIZE = 1_000;
export const DEFAULT_CHUNK_OVERLAP = 200;

export interface Document {
  readonly relativePath: string;
  readonly text: string;
}

export interface DocumentChunk extends Document {
  readonly chunkOrdinal: number;
}

export function chunkText(
  text: string,
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_CHUNK_OVERLAP,
): ReadonlyArray<string> {
  if (!Number.isInteger(chunkSize) || !Number.isInteger(overlap) || chunkSize <= overlap) {
    throw new RangeError('Chunk size must be an integer greater than the non-negative overlap.');
  }
  if (overlap < 0) {
    throw new RangeError('Chunk overlap cannot be negative.');
  }

  const characters = Array.from(text.trim());
  if (characters.length === 0) {
    return [];
  }

  const chunks: string[] = [];
  let start = 0;
  while (start < characters.length) {
    const end = Math.min(start + chunkSize, characters.length);
    chunks.push(characters.slice(start, end).join(''));
    if (end === characters.length) {
      break;
    }
    start = end - overlap;
  }

  return chunks;
}

export function chunkDocument(
  document: Document,
  chunkSize = DEFAULT_CHUNK_SIZE,
  overlap = DEFAULT_CHUNK_OVERLAP,
): ReadonlyArray<DocumentChunk> {
  return chunkText(document.text, chunkSize, overlap).map((text, chunkOrdinal) => ({
    relativePath: document.relativePath,
    text,
    chunkOrdinal,
  }));
}
