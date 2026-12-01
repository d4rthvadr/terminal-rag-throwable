import { Context, Data, Effect } from 'effect';
import { CloudflareAI, ProviderFailure } from '../adapters/cloudflare-ai.js';
import { IndexLock } from '../adapters/index-lock.js';
import type { IndexLockFailure } from '../adapters/index-lock.js';
import { IndexStore } from '../adapters/lance-db.js';
import type { EmbeddedChunk, IndexPersistenceFailure } from '../adapters/lance-db.js';
import { DocumentReader } from './document-reader.js';
import type { DocumentReadFailure } from './document-reader.js';
import { chunkDocument } from './chunk.js';

export class NoDocumentsFailure extends Data.TaggedError('NoDocumentsFailure')<{
  readonly reason: 'no_supported_documents';
}> {}

export interface RebuildIndexResult {
  readonly documentCount: number;
  readonly chunkCount: number;
  readonly cleanupWarnings: number;
}

export type RebuildIndexFailure =
  | DocumentReadFailure
  | NoDocumentsFailure
  | ProviderFailure
  | IndexPersistenceFailure
  | IndexLockFailure;

export interface IngestApi {
  readonly rebuildIndex: (
    directory: string,
  ) => Effect.Effect<
    RebuildIndexResult,
    RebuildIndexFailure,
    DocumentReader | CloudflareAI | IndexStore | IndexLock
  >;
}

export class Ingest extends Context.Service<Ingest, IngestApi>()('Ingest') {}

export function rebuildIndex(
  directory: string,
): Effect.Effect<
  RebuildIndexResult,
  RebuildIndexFailure,
  DocumentReader | CloudflareAI | IndexStore | IndexLock
> {
  return Effect.gen(function* () {
    const reader = yield* DocumentReader;
    const cloudflare = yield* CloudflareAI;
    const indexStore = yield* IndexStore;
    const indexLock = yield* IndexLock;

    return yield* indexLock.withLock(
      Effect.gen(function* () {
        yield* indexStore.checkAvailable();
        const documents = yield* reader.readDocuments(directory);
        if (documents.length === 0) {
          return yield* Effect.fail(new NoDocumentsFailure({ reason: 'no_supported_documents' }));
        }

        const chunks = documents.flatMap((document) => chunkDocument(document));
        if (chunks.length === 0) {
          return yield* Effect.fail(new NoDocumentsFailure({ reason: 'no_supported_documents' }));
        }

        const vectors = yield* cloudflare.embedTexts(chunks.map((chunk) => chunk.text));
        if (vectors.length !== chunks.length) {
          return yield* Effect.fail(
            new ProviderFailure({ operation: 'embedding', reason: 'invalid_response' }),
          );
        }

        const embeddedChunks: EmbeddedChunk[] = [];
        for (const [index, chunk] of chunks.entries()) {
          const vector = vectors[index];
          if (vector === undefined) {
            return yield* Effect.fail(
              new ProviderFailure({ operation: 'embedding', reason: 'invalid_response' }),
            );
          }
          embeddedChunks.push({ ...chunk, vector });
        }

        const published = yield* indexStore.publishGeneration(embeddedChunks);
        return {
          documentCount: documents.length,
          chunkCount: published.chunkCount,
          cleanupWarnings: published.cleanupWarnings,
        };
      }),
    );
  });
}
