import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Connection as LanceConnection, Table as LanceTable } from '@lancedb/lancedb';
import { Context, Data, Effect, Layer, Schema } from 'effect';
import type { DocumentChunk } from '../rag/chunk.js';

const MANIFEST_VERSION = 1;
const MAX_RETRIEVED_CHUNKS = 5;
const ManifestSchema = Schema.Struct({
  version: Schema.Number,
  tableName: Schema.String,
  vectorDimensions: Schema.Number,
  chunkCount: Schema.Number,
});
const SearchRowSchema = Schema.Struct({
  text: Schema.String,
  sourcePath: Schema.String,
  chunkOrdinal: Schema.Number,
});

export interface EmbeddedChunk extends DocumentChunk {
  readonly vector: ReadonlyArray<number>;
}

export interface RetrievedChunk {
  readonly text: string;
  readonly sourcePath: string;
  readonly chunkOrdinal: number;
}

export interface PublishedGeneration {
  readonly chunkCount: number;
  readonly cleanupWarnings: number;
}

export class IndexUnavailable extends Data.TaggedError('IndexUnavailable')<{
  readonly reason: 'not_ingested' | 'empty';
}> {}

export class IndexPersistenceFailure extends Data.TaggedError('IndexPersistenceFailure')<{
  readonly reason:
    'database_error' | 'invalid_manifest' | 'invalid_embedding' | 'unsupported_platform';
}> {}

export interface IndexStoreApi {
  readonly checkAvailable: () => Effect.Effect<void, IndexPersistenceFailure>;
  readonly requireIndexed: () => Effect.Effect<void, IndexPersistenceFailure | IndexUnavailable>;
  readonly publishGeneration: (
    chunks: ReadonlyArray<EmbeddedChunk>,
  ) => Effect.Effect<PublishedGeneration, IndexPersistenceFailure>;
  readonly search: (
    vector: ReadonlyArray<number>,
  ) => Effect.Effect<ReadonlyArray<RetrievedChunk>, IndexPersistenceFailure | IndexUnavailable>;
}

export class IndexStore extends Context.Service<IndexStore, IndexStoreApi>()('IndexStore') {}

interface IndexManifest {
  readonly version: number;
  readonly tableName: string;
  readonly vectorDimensions: number;
  readonly chunkCount: number;
}

class LanceDbIssue extends Error {
  constructor(
    readonly reason: IndexPersistenceFailure['reason'],
    readonly unavailable?: IndexUnavailable['reason'],
  ) {
    super(reason);
  }
}

async function connectDatabase(directory: string): Promise<LanceConnection> {
  const { connect } = await import('@lancedb/lancedb');
  return connect(directory);
}

function isWithinIndexPath(sourcePath: string): boolean {
  return (
    sourcePath.length > 0 &&
    !sourcePath.startsWith('/') &&
    !sourcePath.includes('\\') &&
    !sourcePath
      .split('/')
      .some((segment) => segment === '..' || segment === '.' || segment.length === 0)
  );
}

function validateEmbeddedChunks(chunks: ReadonlyArray<EmbeddedChunk>): number {
  const firstVector = chunks[0]?.vector;
  if (chunks.length === 0 || firstVector === undefined || firstVector.length === 0) {
    throw new LanceDbIssue('invalid_embedding');
  }

  const dimensions = firstVector.length;
  if (
    chunks.some(
      (chunk) =>
        !isWithinIndexPath(chunk.relativePath) ||
        !Number.isInteger(chunk.chunkOrdinal) ||
        chunk.chunkOrdinal < 0 ||
        chunk.vector.length !== dimensions ||
        chunk.vector.some((value) => !Number.isFinite(value)),
    )
  ) {
    throw new LanceDbIssue('invalid_embedding');
  }

  return dimensions;
}

function parseManifest(contents: string): IndexManifest {
  let decodedManifest: IndexManifest;
  try {
    const parsed: unknown = JSON.parse(contents);
    decodedManifest = Schema.decodeUnknownSync(ManifestSchema)(parsed);
  } catch {
    throw new LanceDbIssue('invalid_manifest');
  }

  if (
    decodedManifest.version !== MANIFEST_VERSION ||
    !/^rag_generation_[\da-f]{32}$/.test(decodedManifest.tableName) ||
    !Number.isInteger(decodedManifest.vectorDimensions) ||
    decodedManifest.vectorDimensions <= 0 ||
    !Number.isInteger(decodedManifest.chunkCount) ||
    decodedManifest.chunkCount <= 0
  ) {
    throw new LanceDbIssue('invalid_manifest');
  }

  return decodedManifest;
}

async function readManifest(manifestPath: string): Promise<IndexManifest> {
  let contents: string;
  try {
    contents = await readFile(manifestPath, 'utf8');
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') {
      throw new LanceDbIssue('database_error', 'not_ingested');
    }
    throw new LanceDbIssue('database_error');
  }

  return parseManifest(contents);
}

async function writeManifestAtomically(
  directory: string,
  manifest: IndexManifest,
  signal?: AbortSignal,
): Promise<void> {
  const manifestPath = join(directory, 'index.json');
  const temporaryPath = join(directory, `.index-${randomUUID()}.tmp`);
  const handle = await open(temporaryPath, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(manifest), 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }

  if (signal?.aborted) {
    await rm(temporaryPath, { force: true });
    throwIfAborted(signal);
  }

  await rename(temporaryPath, manifestPath);
}

async function restorePreviousManifest(
  directory: string,
  previousManifestText: string | undefined,
): Promise<void> {
  const manifestPath = join(directory, 'index.json');
  if (previousManifestText === undefined) {
    await rm(manifestPath, { force: true });
    return;
  }

  const temporaryPath = join(directory, `.index-${randomUUID()}.tmp`);
  const handle = await open(temporaryPath, 'wx', 0o600);
  try {
    await handle.writeFile(previousManifestText, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporaryPath, manifestPath);
}

async function removeObsoleteGenerations(
  directory: string,
  activeTableName: string,
): Promise<number> {
  let database: LanceConnection | undefined;
  let warnings = 0;
  try {
    database = await connectDatabase(directory);
    for await (const tableName of database.listTables()) {
      if (tableName.startsWith('rag_generation_') && tableName !== activeTableName) {
        try {
          await database.dropTable(tableName);
        } catch {
          warnings += 1;
        }
      }
    }
  } catch {
    warnings += 1;
  } finally {
    try {
      database?.close();
    } catch {
      warnings += 1;
    }
  }
  return warnings;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException('Index publish cancelled.', 'AbortError');
  }
}

async function dropStagedGeneration(directory: string, tableName: string): Promise<void> {
  let database: LanceConnection | undefined;
  try {
    database = await connectDatabase(directory);
    await database.dropTable(tableName);
  } catch {
    // Best-effort cleanup of an unpublished staged generation.
  } finally {
    try {
      database?.close();
    } catch {
      // Ignore close failures during abort cleanup.
    }
  }
}

async function publishGeneration(
  directory: string,
  chunks: ReadonlyArray<EmbeddedChunk>,
  signal?: AbortSignal,
): Promise<PublishedGeneration> {
  throwIfAborted(signal);
  const vectorDimensions = validateEmbeddedChunks(chunks);
  await mkdir(directory, { recursive: true });
  throwIfAborted(signal);

  const manifestPath = join(directory, 'index.json');
  let previousManifestText: string | undefined;
  try {
    const contents = await readFile(manifestPath, 'utf8');
    parseManifest(contents);
    previousManifestText = contents;
  } catch (cause) {
    if (cause instanceof LanceDbIssue) {
      throw cause;
    }
    if (!(
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      cause.code === 'ENOENT'
    )) {
      throw new LanceDbIssue('database_error');
    }
  }

  const tableName = `rag_generation_${randomUUID().replaceAll('-', '')}`;
  const records = chunks.map((chunk) => ({
    vector: [...chunk.vector],
    text: chunk.text,
    sourcePath: chunk.relativePath,
    chunkOrdinal: chunk.chunkOrdinal,
  }));
  let stagedTableName: string | undefined = tableName;
  const database = await connectDatabase(directory);
  let table: LanceTable | undefined;

  try {
    throwIfAborted(signal);
    table = await database.createTable(tableName, records);
    const rowCount = await table.countRows();
    if (rowCount !== chunks.length) {
      throw new LanceDbIssue('database_error');
    }

    const firstChunk = chunks[0];
    if (firstChunk === undefined) {
      throw new LanceDbIssue('invalid_embedding');
    }
    throwIfAborted(signal);
    const verificationRows = await table
      .vectorSearch([...firstChunk.vector])
      .select(['text', 'sourcePath', 'chunkOrdinal', '_distance'])
      .limit(1)
      .toArray();
    if (verificationRows.length !== 1) {
      throw new LanceDbIssue('database_error');
    }
    Schema.decodeUnknownSync(SearchRowSchema)(verificationRows[0]);
  } catch (cause) {
    try {
      table?.close();
    } finally {
      database.close();
    }
    if (signal?.aborted && stagedTableName !== undefined) {
      await dropStagedGeneration(directory, stagedTableName);
    }
    throw cause;
  }

  try {
    table?.close();
  } finally {
    database.close();
  }

  try {
    throwIfAborted(signal);
    const manifest: IndexManifest = {
      version: MANIFEST_VERSION,
      tableName,
      vectorDimensions,
      chunkCount: chunks.length,
    };
    await writeManifestAtomically(directory, manifest, signal);
    if (signal?.aborted) {
      try {
        await restorePreviousManifest(directory, previousManifestText);
      } catch {
        stagedTableName = undefined;
        throw new LanceDbIssue('database_error');
      }
      throwIfAborted(signal);
    }
    stagedTableName = undefined;

    throwIfAborted(signal);
    const cleanupWarnings = await removeObsoleteGenerations(directory, tableName);
    return { chunkCount: chunks.length, cleanupWarnings };
  } catch (cause) {
    if (signal?.aborted && stagedTableName !== undefined) {
      await dropStagedGeneration(directory, stagedTableName);
    }
    throw cause;
  }
}

function publishGenerationEffect(
  directory: string,
  chunks: ReadonlyArray<EmbeddedChunk>,
): Effect.Effect<PublishedGeneration, IndexPersistenceFailure> {
  return Effect.callback((resume, signal) => {
    let interrupted = false;
    const pending = publishGeneration(directory, chunks, signal).then(
      (value) => {
        if (!interrupted) {
          resume(Effect.succeed(value));
        }
      },
      (cause) => {
        if (!interrupted) {
          const failure = mapIndexFailure(cause);
          resume(
            Effect.fail(
              failure instanceof IndexUnavailable
                ? new IndexPersistenceFailure({ reason: 'database_error' })
                : failure,
            ),
          );
        }
      },
    );

    return Effect.promise(async () => {
      interrupted = true;
      await pending.then(
        () => undefined,
        () => undefined,
      );
    });
  });
}

async function searchIndex(
  directory: string,
  vector: ReadonlyArray<number>,
): Promise<ReadonlyArray<RetrievedChunk>> {
  const manifest = await readManifest(join(directory, 'index.json'));
  if (
    vector.length !== manifest.vectorDimensions ||
    vector.some((value) => !Number.isFinite(value))
  ) {
    throw new LanceDbIssue('invalid_embedding');
  }

  const database = await connectDatabase(directory);
  let table: LanceTable | undefined;
  try {
    table = await database.openTable(manifest.tableName);
    const rowCount = await table.countRows();
    if (rowCount !== manifest.chunkCount) {
      throw new LanceDbIssue('database_error');
    }
    if (rowCount === 0) {
      throw new LanceDbIssue('database_error', 'empty');
    }

    const rows = await table
      .vectorSearch([...vector])
      .select(['text', 'sourcePath', 'chunkOrdinal', '_distance'])
      .limit(MAX_RETRIEVED_CHUNKS)
      .toArray();
    if (rows.length === 0) {
      throw new LanceDbIssue('database_error', 'empty');
    }

    return rows.map((row) => {
      const decoded = Schema.decodeUnknownSync(SearchRowSchema)(row);
      if (
        !isWithinIndexPath(decoded.sourcePath) ||
        !Number.isInteger(decoded.chunkOrdinal) ||
        decoded.chunkOrdinal < 0
      ) {
        throw new LanceDbIssue('invalid_manifest');
      }
      return decoded;
    });
  } finally {
    try {
      table?.close();
    } finally {
      database.close();
    }
  }
}

function mapIndexFailure(cause: unknown): IndexPersistenceFailure | IndexUnavailable {
  if (cause instanceof LanceDbIssue && cause.unavailable !== undefined) {
    return new IndexUnavailable({ reason: cause.unavailable });
  }
  if (cause instanceof LanceDbIssue) {
    return new IndexPersistenceFailure({ reason: cause.reason });
  }
  return new IndexPersistenceFailure({ reason: 'database_error' });
}

export function makeIndexStore(directory: string): IndexStoreApi {
  return {
    checkAvailable: () =>
      Effect.suspend(() => {
        if (process.platform === 'darwin' && process.arch === 'x64') {
          return Effect.fail(new IndexPersistenceFailure({ reason: 'unsupported_platform' }));
        }

        return Effect.tryPromise({
          try: async () => {
            const database = await connectDatabase(directory);
            database.close();
          },
          catch: () => new IndexPersistenceFailure({ reason: 'database_error' }),
        });
      }),
    requireIndexed: () =>
      Effect.tryPromise({
        try: async () => {
          const manifest = await readManifest(join(directory, 'index.json'));
          if (manifest.chunkCount <= 0) {
            throw new LanceDbIssue('database_error', 'empty');
          }
        },
        catch: mapIndexFailure,
      }),
    publishGeneration: (chunks) => publishGenerationEffect(directory, chunks),
    search: (vector) =>
      Effect.tryPromise({
        try: () => searchIndex(directory, vector),
        catch: mapIndexFailure,
      }),
  };
}

export function IndexStoreLive(directory: string) {
  return Layer.succeed(IndexStore, makeIndexStore(directory));
}
