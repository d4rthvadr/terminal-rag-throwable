import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cause, Effect, Exit } from 'effect';
import { describe, expect, it, vi } from 'vitest';

const manifestCommit = vi.hoisted(() => ({
  abortAfterIndexRename: undefined as AbortController | undefined,
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual('node:fs/promises');
  const renameFile = actual.rename as (from: string, to: string) => Promise<void>;
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      const renamed = await renameFile(from, to);
      const controller = manifestCommit.abortAfterIndexRename;
      if (controller && to.endsWith('index.json')) {
        manifestCommit.abortAfterIndexRename = undefined;
        controller.abort();
      }
      return renamed;
    },
  };
});
import {
  IndexPersistenceFailure,
  IndexUnavailable,
  makeIndexStore,
} from '../src/adapters/lance-db.js';
import type { EmbeddedChunk } from '../src/adapters/lance-db.js';

function expectTaggedFailure(
  exit: Exit.Exit<unknown, unknown>,
  tag: string,
  reason?: string,
): void {
  expect(Exit.isFailure(exit)).toBe(true);
  if (!Exit.isFailure(exit)) {
    return;
  }

  const [causeReason] = exit.cause.reasons;
  if (causeReason === undefined) {
    expect(causeReason).toBeDefined();
    return;
  }

  expect(Cause.isFailReason(causeReason)).toBe(true);
  if (!Cause.isFailReason(causeReason)) {
    return;
  }

  expect(causeReason.error).toMatchObject(
    reason === undefined ? { _tag: tag } : { _tag: tag, reason },
  );
}

const firstGeneration: ReadonlyArray<EmbeddedChunk> = [
  {
    relativePath: 'notes/guide.md',
    text: 'a known fact',
    chunkOrdinal: 0,
    vector: [1, 0],
  },
  {
    relativePath: 'notes/other.txt',
    text: 'another fact',
    chunkOrdinal: 0,
    vector: [0, 1],
  },
];

describe('LanceDB index generations', () => {
  it('reopens the published generation and preserves it when staging validation fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const firstStore = makeIndexStore(directory);
      await Effect.runPromise(firstStore.publishGeneration(firstGeneration));

      const malformedGeneration: ReadonlyArray<EmbeddedChunk> = [
        {
          relativePath: 'new.md',
          text: 'new generation',
          chunkOrdinal: 0,
          vector: [Number.NaN, 0],
        },
      ];
      const failedPublish = await Effect.runPromiseExit(
        firstStore.publishGeneration(malformedGeneration),
      );
      expectTaggedFailure(failedPublish, IndexPersistenceFailure.name, 'invalid_embedding');

      const freshStore = makeIndexStore(directory);
      await expect(Effect.runPromise(freshStore.search([1, 0]))).resolves.toEqual([
        {
          text: 'a known fact',
          sourcePath: 'notes/guide.md',
          chunkOrdinal: 0,
        },
        {
          text: 'another fact',
          sourcePath: 'notes/other.txt',
          chunkOrdinal: 0,
        },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('replaces the active generation instead of appending to it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const store = makeIndexStore(directory);
      await Effect.runPromise(store.publishGeneration(firstGeneration));
      await Effect.runPromise(
        store.publishGeneration([
          {
            relativePath: 'new.md',
            text: 'only the replacement remains',
            chunkOrdinal: 0,
            vector: [1, 0],
          },
        ]),
      );

      await expect(Effect.runPromise(makeIndexStore(directory).search([1, 0]))).resolves.toEqual([
        {
          text: 'only the replacement remains',
          sourcePath: 'new.md',
          chunkOrdinal: 0,
        },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps the active generation when LanceDB cannot write a staged generation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const store = makeIndexStore(directory);
      await Effect.runPromise(store.publishGeneration(firstGeneration));

      await chmod(directory, 0o500);
      const failedPublish = await Effect.runPromiseExit(
        store.publishGeneration([
          {
            relativePath: 'new.md',
            text: 'staged but never published',
            chunkOrdinal: 0,
            vector: [1, 0],
          },
        ]),
      );
      await chmod(directory, 0o700);

      expect(failedPublish._tag).toBe('Failure');
      await expect(Effect.runPromise(makeIndexStore(directory).search([1, 0]))).resolves.toEqual([
        {
          text: 'a known fact',
          sourcePath: 'notes/guide.md',
          chunkOrdinal: 0,
        },
        {
          text: 'another fact',
          sourcePath: 'notes/other.txt',
          chunkOrdinal: 0,
        },
      ]);
    } finally {
      await chmod(directory, 0o700);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns at most five nearest chunks', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const chunks = Array.from({ length: 7 }, (_, chunkOrdinal) => ({
        relativePath: 'many.md',
        text: `passage ${chunkOrdinal}`,
        chunkOrdinal,
        vector: [1, chunkOrdinal / 10],
      }));
      await Effect.runPromise(makeIndexStore(directory).publishGeneration(chunks));

      const matches = await Effect.runPromise(makeIndexStore(directory).search([1, 0]));
      expect(matches).toHaveLength(5);
      expect(matches.every((match) => match.sourcePath === 'many.md')).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reports the no-index state instead of attempting a database search', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const failure = await Effect.runPromiseExit(makeIndexStore(directory).search([1, 0]));
      expectTaggedFailure(failure, IndexUnavailable.name, 'not_ingested');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('requireIndexed fails before search when no generation has been published', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const failure = await Effect.runPromiseExit(makeIndexStore(directory).requireIndexed());
      expectTaggedFailure(failure, IndexUnavailable.name, 'not_ingested');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects invalid vectors without replacing the active generation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const store = makeIndexStore(directory);
      await Effect.runPromise(store.publishGeneration(firstGeneration));

      const failure = await Effect.runPromiseExit(store.search([Number.POSITIVE_INFINITY, 0]));
      expectTaggedFailure(failure, IndexPersistenceFailure.name, 'invalid_embedding');

      await expect(Effect.runPromise(store.search([1, 0]))).resolves.toHaveLength(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('preserves the active generation when publish is interrupted before completion', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const store = makeIndexStore(directory);
      await Effect.runPromise(store.publishGeneration(firstGeneration));

      const controller = new AbortController();
      controller.abort();
      const interrupted = await Effect.runPromiseExit(
        store.publishGeneration([
          {
            relativePath: 'replacement.md',
            text: 'should not become active',
            chunkOrdinal: 0,
            vector: [1, 0],
          },
        ]),
        { signal: controller.signal },
      );

      expect(Exit.isFailure(interrupted)).toBe(true);
      if (Exit.isFailure(interrupted)) {
        expect(Cause.hasInterruptsOnly(interrupted.cause)).toBe(true);
      }

      await expect(Effect.runPromise(makeIndexStore(directory).search([1, 0]))).resolves.toEqual([
        {
          text: 'a known fact',
          sourcePath: 'notes/guide.md',
          chunkOrdinal: 0,
        },
        {
          text: 'another fact',
          sourcePath: 'notes/other.txt',
          chunkOrdinal: 0,
        },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('restores the active generation when publish is aborted after the manifest rename', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lance-'));
    try {
      const store = makeIndexStore(directory);
      await Effect.runPromise(store.publishGeneration(firstGeneration));

      const controller = new AbortController();
      manifestCommit.abortAfterIndexRename = controller;
      const interrupted = await Effect.runPromiseExit(
        store.publishGeneration([
          {
            relativePath: 'replacement.md',
            text: 'should not become active',
            chunkOrdinal: 0,
            vector: [1, 0],
          },
        ]),
        { signal: controller.signal },
      );

      expect(Exit.isFailure(interrupted)).toBe(true);
      if (Exit.isFailure(interrupted)) {
        expect(Cause.hasInterruptsOnly(interrupted.cause)).toBe(true);
      }

      await expect(Effect.runPromise(makeIndexStore(directory).search([1, 0]))).resolves.toEqual([
        {
          text: 'a known fact',
          sourcePath: 'notes/guide.md',
          chunkOrdinal: 0,
        },
        {
          text: 'another fact',
          sourcePath: 'notes/other.txt',
          chunkOrdinal: 0,
        },
      ]);
    } finally {
      manifestCommit.abortAfterIndexRename = undefined;
      await rm(directory, { recursive: true, force: true });
    }
  });
});
