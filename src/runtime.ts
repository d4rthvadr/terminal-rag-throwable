import { Effect, Layer } from 'effect';
import type { CloudflareConfig } from './config.js';
import { CloudflareAILive } from './adapters/cloudflare-ai.js';
import { IndexLockLive } from './adapters/index-lock.js';
import { IndexStoreLive } from './adapters/lance-db.js';
import { TerminalOutputLive } from './adapters/terminal-output.js';
import { DocumentReader, DocumentReaderLive } from './rag/document-reader.js';
import { Ingest, rebuildIndex } from './rag/ingest.js';
import { Query, answerQuestion } from './rag/query.js';

function makeRuntimeLayer(
  config: CloudflareConfig,
  indexDirectory: string,
  output: NodeJS.WriteStream,
) {
  return Layer.mergeAll(
    Layer.succeed(DocumentReader, DocumentReaderLive),
    Layer.succeed(Ingest, { rebuildIndex }),
    Layer.succeed(Query, { answerQuestion }),
    CloudflareAILive(config),
    IndexStoreLive(indexDirectory),
    IndexLockLive(indexDirectory),
    TerminalOutputLive(output),
  );
}

export function runIngestCommand(
  directory: string,
  config: CloudflareConfig,
  indexDirectory: string,
  output: NodeJS.WriteStream = process.stdout,
) {
  const program = Effect.gen(function* () {
    const ingest = yield* Ingest;
    return yield* ingest.rebuildIndex(directory);
  });

  return program.pipe(Effect.provide(makeRuntimeLayer(config, indexDirectory, output)));
}

export function runAskCommand(
  question: string,
  config: CloudflareConfig,
  indexDirectory: string,
  output: NodeJS.WriteStream = process.stdout,
) {
  const program = Effect.gen(function* () {
    const query = yield* Query;
    return yield* query.answerQuestion(question);
  });

  return program.pipe(Effect.provide(makeRuntimeLayer(config, indexDirectory, output)));
}
