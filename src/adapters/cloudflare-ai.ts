import { createAI } from 'agents/models/ai-sdk';
import { embedMany, streamText } from 'ai';
import { Context, Data, Effect, Layer, Schema, Stream } from 'effect';
import type { CloudflareConfig } from '../config.js';
import { EMBEDDING_MODEL_ID, GENERATION_MODEL_ID } from '../rag/models.js';

const EmbeddingVectorsSchema = Schema.Array(Schema.Array(Schema.Number));
const EMBEDDING_TIMEOUT_MS = 60_000;
const GENERATION_TIMEOUT_MS = 120_000;

export class ProviderFailure extends Data.TaggedError('ProviderFailure')<{
  readonly operation: 'embedding' | 'generation';
  readonly reason: 'timeout' | 'cancelled' | 'rate_limit' | 'upstream' | 'invalid_response';
}> {}

export interface StreamedAnswer {
  readonly stream: Stream.Stream<string, ProviderFailure>;
  readonly cancel: () => void;
}

export interface CloudflareAIApi {
  readonly embedTexts: (
    texts: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<ReadonlyArray<number>>, ProviderFailure>;
  readonly streamAnswer: (
    system: string,
    prompt: string,
  ) => Effect.Effect<StreamedAnswer, ProviderFailure>;
}

export class CloudflareAI extends Context.Service<CloudflareAI, CloudflareAIApi>()(
  'CloudflareAI',
) {}

function errorName(cause: unknown): string | undefined {
  if (cause instanceof Error) {
    return cause.name;
  }
  if (typeof cause === 'object' && cause !== null && 'name' in cause) {
    return typeof cause.name === 'string' ? cause.name : undefined;
  }
  return undefined;
}

function errorStatus(cause: unknown): number | undefined {
  if (typeof cause !== 'object' || cause === null) {
    return undefined;
  }
  if ('statusCode' in cause && typeof cause.statusCode === 'number') {
    return cause.statusCode;
  }
  if ('status' in cause && typeof cause.status === 'number') {
    return cause.status;
  }
  return undefined;
}

export function mapProviderFailure(
  cause: unknown,
  operation: ProviderFailure['operation'],
  timeoutSignal?: AbortSignal,
): ProviderFailure {
  if (cause instanceof InvalidEmbeddingResponse) {
    return new ProviderFailure({ operation, reason: 'invalid_response' });
  }
  if (timeoutSignal?.aborted || errorName(cause)?.toLowerCase().includes('timeout')) {
    return new ProviderFailure({ operation, reason: 'timeout' });
  }
  if (errorName(cause) === 'AbortError') {
    return new ProviderFailure({ operation, reason: 'cancelled' });
  }
  if (errorStatus(cause) === 429) {
    return new ProviderFailure({ operation, reason: 'rate_limit' });
  }
  return new ProviderFailure({ operation, reason: 'upstream' });
}

class InvalidEmbeddingResponse extends Error {}

export function validateEmbeddingResponse(
  value: unknown,
  expectedCount: number,
): ReadonlyArray<ReadonlyArray<number>> {
  let embeddings: ReadonlyArray<ReadonlyArray<number>>;
  try {
    embeddings = Schema.decodeUnknownSync(EmbeddingVectorsSchema)(value);
  } catch {
    throw new InvalidEmbeddingResponse();
  }
  if (
    embeddings.length !== expectedCount ||
    embeddings.some(
      (embedding) =>
        embedding.length === 0 || embedding.some((dimension) => !Number.isFinite(dimension)),
    )
  ) {
    throw new InvalidEmbeddingResponse();
  }

  const dimensions = embeddings[0]?.length;
  if (dimensions === undefined || embeddings.some((embedding) => embedding.length !== dimensions)) {
    throw new InvalidEmbeddingResponse();
  }

  return embeddings;
}

export function makeCloudflareAI(config: CloudflareConfig): CloudflareAIApi {
  const ai = createAI({
    accountId: config.accountId,
    apiToken: config.apiToken,
  });

  return {
    embedTexts: (texts) =>
      Effect.suspend(() => {
        const timeoutSignal = AbortSignal.timeout(EMBEDDING_TIMEOUT_MS);
        return Effect.tryPromise({
          try: (signal) =>
            embedMany({
              model: ai.embedding(EMBEDDING_MODEL_ID),
              values: [...texts],
              maxRetries: 0,
              maxParallelCalls: 4,
              abortSignal: AbortSignal.any([signal, timeoutSignal]),
            }).then(({ embeddings }) => validateEmbeddingResponse(embeddings, texts.length)),
          catch: (cause) => mapProviderFailure(cause, 'embedding', timeoutSignal),
        });
      }),
    streamAnswer: (system, prompt) =>
      Effect.suspend(() => {
        const controller = new AbortController();
        const timeoutSignal = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
        const abortSignal = AbortSignal.any([controller.signal, timeoutSignal]);

        return Effect.try({
          try: () => {
            const result = streamText({
              model: ai.languageModel(GENERATION_MODEL_ID),
              system,
              prompt,
              maxRetries: 0,
              timeout: GENERATION_TIMEOUT_MS,
              abortSignal,
              // The SDK otherwise logs the full provider error, including the prompt and account URL.
              onError: () => undefined,
            });

            return {
              stream: Stream.fromAsyncIterable(result.textStream, (cause) =>
                mapProviderFailure(cause, 'generation', timeoutSignal),
              ),
              cancel: () => controller.abort(),
            };
          },
          catch: (cause) => mapProviderFailure(cause, 'generation', timeoutSignal),
        });
      }),
  };
}

export function CloudflareAILive(config: CloudflareConfig) {
  return Layer.succeed(CloudflareAI, makeCloudflareAI(config));
}
