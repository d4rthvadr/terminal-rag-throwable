import { EventEmitter } from 'node:events';
import { Effect, Exit } from 'effect';
import { describe, expect, it } from 'vitest';
import { TerminalWriteFailure, makeTerminalOutput } from '../src/adapters/terminal-output.js';

class FakeStdout extends EventEmitter {
  write(
    _chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    maybeCallback?: (error?: Error | null) => void,
  ): boolean {
    const callback = typeof encodingOrCallback === 'function' ? encodingOrCallback : maybeCallback;

    queueMicrotask(() => {
      const error = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      callback?.(error);
      this.emit('error', error);
    });

    return true;
  }
}

class SuccessfulStdout extends EventEmitter {
  write(
    _chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    maybeCallback?: (error?: Error | null) => void,
  ): boolean {
    const callback = typeof encodingOrCallback === 'function' ? encodingOrCallback : maybeCallback;
    queueMicrotask(() => {
      callback?.(null);
    });
    return true;
  }
}

describe('TerminalOutput', () => {
  it('maps a write failure to TerminalWriteFailure without an unhandled stream error', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => {
      unhandled.push(error);
    };
    process.on('uncaughtException', onUnhandled);

    try {
      const stream = new FakeStdout() as unknown as NodeJS.WriteStream;
      const output = makeTerminalOutput(stream);
      const result = await Effect.runPromiseExit(output.writeStdout('token'));

      expect(Exit.isFailure(result)).toBe(true);
      if (Exit.isFailure(result)) {
        const [reason] = result.cause.reasons;
        expect(reason !== undefined && reason._tag === 'Fail').toBe(true);
        if (reason !== undefined && reason._tag === 'Fail') {
          expect(reason.error).toBeInstanceOf(TerminalWriteFailure);
        }
      }

      // Allow the follow-up 'error' emission to be absorbed.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('uncaughtException', onUnhandled);
    }
  });

  it('resolves when the write callback succeeds', async () => {
    const stream = new SuccessfulStdout() as unknown as NodeJS.WriteStream;
    const output = makeTerminalOutput(stream);
    await expect(Effect.runPromise(output.writeStdout('ok'))).resolves.toBeUndefined();
  });
});
