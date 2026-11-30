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
            let settled = false;

            const absorbFollowUpStreamError = () => {
              // Node may emit 'error' after a failed write callback. Keep a listener
              // long enough to prevent an unhandled error from crashing the process.
              stream.once('error', () => undefined);
            };

            const finish = (outcome: () => void) => {
              if (settled) {
                return;
              }
              settled = true;
              signal.removeEventListener('abort', onAbort);
              stream.removeListener('error', onError);
              outcome();
            };

            const onAbort = () => {
              absorbFollowUpStreamError();
              finish(() => {
                reject(new Error('Output interrupted.'));
              });
            };

            const onError = (cause: Error) => {
              finish(() => {
                reject(cause);
              });
            };

            signal.addEventListener('abort', onAbort, { once: true });
            stream.on('error', onError);
            try {
              stream.write(text, (cause) => {
                if (cause !== null && cause !== undefined) {
                  stream.removeListener('error', onError);
                  absorbFollowUpStreamError();
                  finish(() => {
                    reject(cause);
                  });
                  return;
                }

                finish(() => {
                  resolve();
                });
              });
            } catch (cause) {
              stream.removeListener('error', onError);
              absorbFollowUpStreamError();
              finish(() => {
                reject(cause instanceof Error ? cause : new Error(String(cause)));
              });
            }
          }),
        catch: () => new TerminalWriteFailure({ stream: 'stdout' }),
      }),
  };
}

export function TerminalOutputLive(stream: NodeJS.WriteStream = process.stdout) {
  return Layer.succeed(TerminalOutput, makeTerminalOutput(stream));
}
