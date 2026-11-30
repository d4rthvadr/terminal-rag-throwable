import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeIndexLock } from '../src/adapters/index-lock.js';

describe('IndexLock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects a concurrent writer and releases the lock after a failed operation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lock-'));
    const lock = makeIndexLock(directory);
    try {
      await writeFile(join(directory, 'index.lock'), '');
      const concurrent = await Effect.runPromise(
        lock.withLock(Effect.succeed('unexpected')).pipe(Effect.flip),
      );
      expect(concurrent.reason).toBe('already_locked');

      await rm(join(directory, 'index.lock'));
      const failedOperation = await Effect.runPromiseExit(
        lock.withLock(Effect.fail('expected failure')),
      );
      expect(failedOperation._tag).toBe('Failure');

      await expect(Effect.runPromise(lock.withLock(Effect.succeed('lock released')))).resolves.toBe(
        'lock released',
      );

      const interruptedOperation = await Effect.runPromiseExit(lock.withLock(Effect.interrupt));
      expect(interruptedOperation._tag).toBe('Failure');
      await expect(
        Effect.runPromise(lock.withLock(Effect.succeed('lock released after interruption'))),
      ).resolves.toBe('lock released after interruption');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('preserves a successful result when lock release fails after the critical section', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'terminal-rag-lock-'));
    const lock = makeIndexLock(directory);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    try {
      const result = await Effect.runPromise(
        lock.withLock(
          Effect.gen(function* () {
            // Remove the lock file before release so unlink fails and release reports failure.
            yield* Effect.tryPromise(() => rm(join(directory, 'index.lock')));
            return 'published';
          }),
        ),
      );

      expect(result).toBe('published');
      expect(stderr.mock.calls.map((call) => String(call[0])).join('')).toContain('index.lock');
    } finally {
      stderr.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
