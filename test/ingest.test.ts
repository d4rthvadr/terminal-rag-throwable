import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { CloudflareAI, makeCloudflareAI, ProviderFailure } from '../src/adapters/cloudflare-ai.js';
import { makeIndexLock, IndexLock } from '../src/adapters/index-lock.js';
import { makeIndexStore, IndexStore } from '../src/adapters/lance-db.js';
import { DocumentReader, DocumentReaderLive } from '../src/rag/document-reader.js';
import { rebuildIndex } from '../src/rag/ingest.js';

it.effect('publishes a complete generation and reports empty input without replacing it', () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), 'terminal-rag-ingest-'))),
      (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
    );
    const source = join(root, 'source');
    const emptySource = join(root, 'empty');
    const databasePath = join(root, 'database');
    yield* Effect.tryPromise(() => mkdir(source));
    yield* Effect.tryPromise(() => mkdir(emptySource));
    yield* Effect.tryPromise(() => writeFile(join(source, 'facts.txt'), 'A red fox lives here.'));

    const cloudflare = makeCloudflareAI({
      accountId: '0123456789abcdef0123456789abcdef',
      apiToken: 'unused-synthetic-token',
    });
    const controlledCloudflare = {
      ...cloudflare,
      embedTexts: (texts: ReadonlyArray<string>) => Effect.succeed(texts.map(() => [1, 0])),
    };
    const layer = Layer.mergeAll(
      Layer.succeed(DocumentReader, DocumentReaderLive),
      Layer.succeed(CloudflareAI, controlledCloudflare),
      Layer.succeed(IndexStore, makeIndexStore(databasePath)),
      Layer.succeed(IndexLock, makeIndexLock(databasePath)),
    );

    const first = yield* rebuildIndex(source).pipe(Effect.provide(layer));
    const emptyResult = yield* Effect.exit(rebuildIndex(emptySource).pipe(Effect.provide(layer)));
    const matches = yield* makeIndexStore(databasePath).search([1, 0]);

    expect(first.documentCount).toBe(1);
    expect(first.chunkCount).toBe(1);
    expect(emptyResult._tag).toBe('Failure');
    expect(matches[0]?.text).toBe('A red fox lives here.');
  }),
);

it.effect('preserves the prior generation when embedding fails', () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), 'terminal-rag-ingest-'))),
      (directory) => Effect.promise(() => rm(directory, { recursive: true, force: true })),
    );
    const source = join(root, 'source');
    const databasePath = join(root, 'database');
    yield* Effect.tryPromise(() => mkdir(source));
    yield* Effect.tryPromise(() => writeFile(join(source, 'facts.txt'), 'A green owl is quiet.'));
    yield* makeIndexStore(databasePath).publishGeneration([
      {
        relativePath: 'old.txt',
        text: 'previous active generation',
        chunkOrdinal: 0,
        vector: [1, 0],
      },
    ]);

    const layer = Layer.mergeAll(
      Layer.succeed(DocumentReader, DocumentReaderLive),
      Layer.succeed(CloudflareAI, {
        embedTexts: () =>
          Effect.fail(new ProviderFailure({ operation: 'embedding', reason: 'upstream' })),
        streamAnswer: () => Effect.die('unused'),
      }),
      Layer.succeed(IndexStore, makeIndexStore(databasePath)),
      Layer.succeed(IndexLock, makeIndexLock(databasePath)),
    );

    const result = yield* Effect.exit(rebuildIndex(source).pipe(Effect.provide(layer)));
    const matches = yield* makeIndexStore(databasePath).search([1, 0]);

    expect(result._tag).toBe('Failure');
    expect(matches[0]?.text).toBe('previous active generation');
  }),
);
