import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TextDecoder } from 'node:util';
import { Context, Data, Effect, Schema } from 'effect';
import type { Document } from './chunk.js';

const DocumentSchema = Schema.Struct({
  relativePath: Schema.String,
  text: Schema.String,
});

export type DocumentReadReason =
  'invalid_root' | 'filesystem_error' | 'invalid_utf8' | 'path_outside_root';

export class DocumentReadFailure extends Data.TaggedError('DocumentReadFailure')<{
  readonly reason: DocumentReadReason;
  readonly relativePath: string;
}> {}

export interface DocumentReaderApi {
  readonly readDocuments: (
    directory: string,
  ) => Effect.Effect<ReadonlyArray<Document>, DocumentReadFailure>;
}

export class DocumentReader extends Context.Service<DocumentReader, DocumentReaderApi>()(
  'DocumentReader',
) {}

class DocumentReadIssue extends Error {
  constructor(
    readonly reason: DocumentReadReason,
    readonly relativePath: string,
  ) {
    super(reason);
  }
}

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const pathFromRoot = relative(rootPath, candidatePath);
  return (
    pathFromRoot === '' ||
    (pathFromRoot !== '..' && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
  );
}

function relativeDocumentPath(rootPath: string, filePath: string): string {
  return relative(rootPath, filePath).split(sep).join('/');
}

async function readSupportedDocuments(directory: string): Promise<ReadonlyArray<Document>> {
  const rootPath = resolve(directory);
  const rootStats = await lstat(rootPath).catch(() => {
    throw new DocumentReadIssue('invalid_root', '.');
  });
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new DocumentReadIssue('invalid_root', '.');
  }

  const realRootPath = await realpath(rootPath).catch(() => {
    throw new DocumentReadIssue('filesystem_error', '.');
  });
  const documents: Document[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });

  const visitDirectory = async (directoryPath: string): Promise<void> => {
    const directoryRelativePath = relativeDocumentPath(realRootPath, directoryPath) || '.';
    const entries = await readdir(directoryPath, { withFileTypes: true }).catch(() => {
      throw new DocumentReadIssue('filesystem_error', directoryRelativePath);
    });

    entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));

    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
        continue;
      }

      const entryPath = join(directoryPath, entry.name);
      const entryRelativePath = relativeDocumentPath(realRootPath, entryPath);
      const entryStats = await lstat(entryPath).catch(() => {
        throw new DocumentReadIssue('filesystem_error', entryRelativePath);
      });
      if (entryStats.isSymbolicLink()) {
        continue;
      }

      const resolvedEntryPath = await realpath(entryPath).catch(() => {
        throw new DocumentReadIssue('filesystem_error', entryRelativePath);
      });
      if (!isWithinRoot(realRootPath, resolvedEntryPath)) {
        throw new DocumentReadIssue('path_outside_root', entryRelativePath);
      }

      if (entryStats.isDirectory()) {
        await visitDirectory(entryPath);
        continue;
      }
      if (!entryStats.isFile() || !['.md', '.txt'].includes(extname(entry.name).toLowerCase())) {
        continue;
      }

      const fileHandle = await open(entryPath, constants.O_RDONLY | constants.O_NOFOLLOW).catch(
        () => {
          throw new DocumentReadIssue('filesystem_error', entryRelativePath);
        },
      );

      try {
        const fileStats = await fileHandle.stat().catch(() => {
          throw new DocumentReadIssue('filesystem_error', entryRelativePath);
        });
        if (!fileStats.isFile()) {
          continue;
        }

        const bytes = await fileHandle.readFile().catch(() => {
          throw new DocumentReadIssue('filesystem_error', entryRelativePath);
        });
        let text: string;
        try {
          text = decoder.decode(bytes);
        } catch {
          throw new DocumentReadIssue('invalid_utf8', entryRelativePath);
        }

        if (text.trim().length > 0) {
          documents.push(
            Schema.decodeUnknownSync(DocumentSchema)({
              relativePath: entryRelativePath,
              text,
            }),
          );
        }
      } finally {
        await fileHandle.close().catch(() => {
          throw new DocumentReadIssue('filesystem_error', entryRelativePath);
        });
      }
    }
  };

  await visitDirectory(realRootPath);
  return documents;
}

export function readDocuments(
  directory: string,
): Effect.Effect<ReadonlyArray<Document>, DocumentReadFailure> {
  return Effect.tryPromise({
    try: () => readSupportedDocuments(directory),
    catch: (cause) =>
      cause instanceof DocumentReadIssue
        ? new DocumentReadFailure({
            reason: cause.reason,
            relativePath: cause.relativePath,
          })
        : new DocumentReadFailure({
            reason: 'filesystem_error',
            relativePath: '.',
          }),
  });
}

export const DocumentReaderLive: DocumentReaderApi = {
  readDocuments,
};
