import { Context, Data, Effect, Layer } from 'effect';

export class TerminalWriteFailure extends Data.TaggedError('TerminalWriteFailure')<{
  readonly stream: 'stdout';
}> {}

export interface TerminalOutputApi {
  readonly writeStdout: (text: string) => Effect.Effect<void, TerminalWriteFailure>;
}

export class TerminalOutput extends Context.Service<TerminalOutput, TerminalOutputApi>()(
  'TerminalOutput',
) {}

export function makeTerminalOutput(stream: NodeJS.WriteStream): TerminalOutputApi {
  return {
    writeStdout: (text) =>
      Effect.tryPromise({
        try: (signal) =>
          new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              signal.removeEventListener('abort', onAbort);
              stream.removeListener('error', onError);
            };
            const onAbort = () => {
              cleanup();
              reject(new Error('Output interrupted.'));
            };
            const onError = () => {
              cleanup();
              reject(new Error('Output stream failed.'));
            };

            signal.addEventListener('abort', onAbort, { once: true });
            stream.once('error', onError);
            try {
              stream.write(text, (cause) => {
                cleanup();
                if (cause !== null && cause !== undefined) {
                  reject(cause);
                } else {
                  resolve();
                }
              });
            } catch (cause) {
              cleanup();
              reject(cause);
            }
          }),
        catch: () => new TerminalWriteFailure({ stream: 'stdout' }),
      }),
  };
}

export function TerminalOutputLive(stream: NodeJS.WriteStream = process.stdout) {
  return Layer.succeed(TerminalOutput, makeTerminalOutput(stream));
}
