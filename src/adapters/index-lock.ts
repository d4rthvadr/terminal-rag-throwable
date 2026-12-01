import { open, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Context, Data, Effect, Exit, Layer } from 'effect';
import type { FileHandle } from 'node:fs/promises';
import { absorbStreamWrite } from './terminal-output.js';

export class IndexLockFailure extends Data.TaggedError('IndexLockFailure')<{
  readonly reason: 'already_locked' | 'filesystem_error' | 'release_failed';
}> {}

export interface IndexLockApi {
  readonly withLock: <A, E, R>(
    operation: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | IndexLockFailure, R>;
}

export class IndexLock extends Context.Service<IndexLock, IndexLockApi>()('IndexLock') {}

function errorCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) {
    return undefined;
  }
  return typeof cause.code === 'string' ? cause.code : undefined;
}

export function makeIndexLock(directory: string): IndexLockApi {
  const lockPath = join(directory, 'index.lock');

  const acquire = Effect.tryPromise({
    try: async () => {
      await mkdir(directory, { recursive: true });
      return open(lockPath, 'wx', 0o600);
    },
    catch: (cause) =>
      new IndexLockFailure({
        reason: errorCode(cause) === 'EEXIST' ? 'already_locked' : 'filesystem_error',
      }),
  });

  const release = (handle: FileHandle): Effect.Effect<void, IndexLockFailure> =>
    Effect.tryPromise({
      try: async () => {
        let failed = false;
        try {
          await handle.close();
        } catch {
          failed = true;
        }
        try {
          await unlink(lockPath);
        } catch {
          failed = true;
        }
        if (failed) {
          throw new Error('Lock release failed.');
        }
      },
      catch: () => new IndexLockFailure({ reason: 'release_failed' }),
    });

  return {
    withLock: (operation) =>
      Effect.acquireUseRelease(
        acquire,
        () => operation,
        (handle, exit) =>
          release(handle).pipe(
            Effect.catch((error: IndexLockFailure) => {
              if (Exit.isSuccess(exit) && error.reason === 'release_failed') {
                return Effect.promise(() =>
                  absorbStreamWrite(
                    process.stderr,
                    'The local index lock could not be released; inspect `.rag-data/index.lock`.\n',
                  ).then(
                    () => undefined,
                    () => undefined,
                  ),
                );
              }
              return Effect.fail(error);
            }),
          ),
      ),
  };
}

export function IndexLockLive(directory: string) {
  return Layer.succeed(IndexLock, makeIndexLock(directory));
}
