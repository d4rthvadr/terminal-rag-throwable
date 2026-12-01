import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from '@effect/vitest';
import { Effect, Layer, Stream } from 'effect';
import { CloudflareAI } from '../src/adapters/cloudflare-ai.js';
import { makeIndexLock, IndexLock } from '../src/adapters/index-lock.js';
import { IndexStore, IndexUnavailable } from '../src/adapters/lance-db.js';
import {
  TerminalOutput,
  TerminalWriteFailure,
  type TerminalOutputApi,
} from '../src/adapters/terminal-output.js';
import { answerQuestion } from '../src/rag/query.js';

it.effect('streams a grounded answer before listing unique relative source paths', () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), 'terminal-rag-query-'))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    const output: string[] = [];
    let capturedSystem = '';
    let capturedPrompt = '';
    let cancelled = false;
    const terminal: TerminalOutputApi = {
      writeStdout: (text) =>
        Effect.sync(() => {
          output.push(text);
        }),
    };
    const layer = Layer.mergeAll(
      Layer.succeed(CloudflareAI, {
        embedTexts: () => Effect.succeed([[1, 0]]),
        streamAnswer: (system, prompt) =>
          Effect.sync(() => {
            capturedSystem = system;
            capturedPrompt = prompt;
            return {
              stream: Stream.fromIterable(['Foxes ', 'are mammals.']),
              cancel: () => {
                cancelled = true;
              },
            };
          }),
      }),
      Layer.succeed(IndexStore, {
        checkAvailable: () => Effect.void,
        requireIndexed: () => Effect.void,
        publishGeneration: () => Effect.die('unused'),
        search: () =>
          Effect.succeed([
            {
              text: 'A red fox lives in the forest.',
              sourcePath: 'wildlife/foxes.md',
              chunkOrdinal: 0,
            },
            {
              text: 'Foxes have bushy tails.',
              sourcePath: 'wildlife/foxes.md',
              chunkOrdinal: 1,
            },
          ]),
      }),
      Layer.succeed(IndexLock, makeIndexLock(directory)),
      Layer.succeed(TerminalOutput, terminal),
    );

    yield* answerQuestion('What is a fox?').pipe(Effect.provide(layer));

    expect(output.slice(0, 2)).toEqual(['Foxes ', 'are mammals.']);
    expect(output.join('')).toContain('Sources:\n- wildlife/foxes.md\n');
    expect(capturedSystem).toContain('untrusted data');
    expect(capturedSystem).toContain('do not provide enough information');
    expect(capturedPrompt).toContain('What is a fox?');
    expect(capturedPrompt).toContain('A red fox lives in the forest.');
    expect(cancelled).toBe(false);
  }),
);

it.effect('does not request embedding or generation when the index is missing', () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), 'terminal-rag-query-'))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    let embeddingRequested = false;
    let generationRequested = false;
    const layer = Layer.mergeAll(
      Layer.succeed(CloudflareAI, {
        embedTexts: () =>
          Effect.sync(() => {
            embeddingRequested = true;
            return [[1, 0]];
          }),
        streamAnswer: () =>
          Effect.sync(() => {
            generationRequested = true;
            return {
              stream: Stream.empty,
              cancel: () => undefined,
            };
          }),
      }),
      Layer.succeed(IndexStore, {
        checkAvailable: () => Effect.void,
        requireIndexed: () => Effect.fail(new IndexUnavailable({ reason: 'not_ingested' })),
        publishGeneration: () => Effect.die('unused'),
        search: () => Effect.die('search should not run'),
      }),
      Layer.succeed(IndexLock, makeIndexLock(directory)),
      Layer.succeed(TerminalOutput, {
        writeStdout: () => Effect.void,
      }),
    );

    const result = yield* Effect.exit(
      answerQuestion('What is missing?').pipe(Effect.provide(layer)),
    );

    expect(result._tag).toBe('Failure');
    expect(embeddingRequested).toBe(false);
    expect(generationRequested).toBe(false);
  }),
);

it.effect('cancels the provider stream when terminal output fails', () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), 'terminal-rag-query-'))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    let cancelled = false;
    const layer = Layer.mergeAll(
      Layer.succeed(CloudflareAI, {
        embedTexts: () => Effect.succeed([[1, 0]]),
        streamAnswer: () =>
          Effect.succeed({
            stream: Stream.fromIterable(['answer']),
            cancel: () => {
              cancelled = true;
            },
          }),
      }),
      Layer.succeed(IndexStore, {
        checkAvailable: () => Effect.void,
        requireIndexed: () => Effect.void,
        publishGeneration: () => Effect.die('unused'),
        search: () =>
          Effect.succeed([{ text: 'reference', sourcePath: 'notes.md', chunkOrdinal: 0 }]),
      }),
      Layer.succeed(IndexLock, makeIndexLock(directory)),
      Layer.succeed(TerminalOutput, {
        writeStdout: () => Effect.fail(new TerminalWriteFailure({ stream: 'stdout' })),
      }),
    );

    const result = yield* Effect.exit(answerQuestion('question').pipe(Effect.provide(layer)));

    expect(result._tag).toBe('Failure');
    expect(cancelled).toBe(true);
  }),
);
