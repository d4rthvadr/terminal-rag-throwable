import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Cause, Effect, Exit, Match, Schema } from 'effect';
import { loadConfig } from './config.js';
import type { ConfigurationFailure } from './config.js';
import type { ProviderFailure } from './adapters/cloudflare-ai.js';
import { absorbStreamWrite } from './adapters/terminal-output.js';
import type { DocumentReadFailure } from './rag/document-reader.js';
import type { RebuildIndexFailure } from './rag/ingest.js';
import type { AnswerQuestionFailure } from './rag/query.js';
import { runAskCommand, runIngestCommand } from './runtime.js';

const USAGE = 'Usage:\n  terminal-rag ingest <directory>\n  terminal-rag ask <question>';
const ArgumentsSchema = Schema.Array(Schema.String);

export type CliCommand =
  | { readonly _tag: 'Ingest'; readonly directory: string }
  | { readonly _tag: 'Ask'; readonly question: string };

export type CliFailure = ConfigurationFailure | RebuildIndexFailure | AnswerQuestionFailure;

export function parseArguments(rawArguments: ReadonlyArray<string>): CliCommand | undefined {
  let args: ReadonlyArray<string>;
  try {
    args = Schema.decodeUnknownSync(ArgumentsSchema)(rawArguments);
  } catch {
    return undefined;
  }

  const [command, ...values] = args;
  if (command === 'ingest' && values.length === 1 && values[0]?.trim().length !== 0) {
    return { _tag: 'Ingest', directory: values[0] ?? '' };
  }

  if (command === 'ask' && values.length > 0) {
    const question = values.join(' ').trim();
    if (question.length > 0) {
      return { _tag: 'Ask', question };
    }
  }

  return undefined;
}

function formatConfigurationFailure(failure: ConfigurationFailure): string {
  return Match.value(failure.reason).pipe(
    Match.when('missing_account_id', () => 'Set CLOUDFLARE_ACCOUNT_ID before running the CLI.'),
    Match.when('invalid_account_id', () => 'CLOUDFLARE_ACCOUNT_ID must be a 32-character hex ID.'),
    Match.when('missing_api_token', () => 'Set CLOUDFLARE_API_TOKEN before running the CLI.'),
    Match.when('invalid_configuration', () => 'Cloudflare configuration is invalid.'),
    Match.exhaustive,
  );
}

function formatProviderFailure(failure: ProviderFailure): string {
  return Match.value(failure.reason).pipe(
    Match.when('timeout', () => 'The Cloudflare request timed out.'),
    Match.when('cancelled', () => 'The Cloudflare request was cancelled.'),
    Match.when('rate_limit', () => 'Cloudflare rate-limited the request; try again later.'),
    Match.when(
      'upstream',
      () => 'The Cloudflare request failed. Check account access and model availability.',
    ),
    Match.when('invalid_response', () => 'Cloudflare returned an invalid embedding response.'),
    Match.exhaustive,
  );
}

function formatDocumentFailure(failure: DocumentReadFailure): string {
  const path = failure.relativePath === '.' ? '' : ` '${failure.relativePath}'`;
  return Match.value(failure.reason).pipe(
    Match.when(
      'invalid_root',
      () => 'The source directory is missing, linked, or not a directory.',
    ),
    Match.when('filesystem_error', () => `Could not read${path}; the index was not changed.`),
    Match.when('invalid_utf8', () => `File${path} is not valid UTF-8; the index was not changed.`),
    Match.when('path_outside_root', () => `Path${path} resolves outside the source directory.`),
    Match.exhaustive,
  );
}

export function formatFailure(failure: CliFailure): string {
  return Match.value(failure).pipe(
    Match.tagsExhaustive({
      ConfigurationFailure: formatConfigurationFailure,
      DocumentReadFailure: formatDocumentFailure,
      NoDocumentsFailure: () =>
        'No non-empty Markdown or text documents were found; the active index was not changed.',
      ProviderFailure: formatProviderFailure,
      IndexPersistenceFailure: (error) =>
        Match.value(error.reason).pipe(
          Match.when('database_error', () => 'The local index operation failed.'),
          Match.when('invalid_manifest', () => 'The local index metadata is invalid.'),
          Match.when(
            'invalid_embedding',
            () => 'The vector data is invalid; the active index was not changed.',
          ),
          Match.when(
            'unsupported_platform',
            () => 'LanceDB does not support x64 Node.js on macOS; use an arm64 Node.js runtime.',
          ),
          Match.exhaustive,
        ),
      IndexUnavailable: (error) =>
        Match.value(error.reason).pipe(
          Match.when(
            'not_ingested',
            () => 'No index exists yet; run `terminal-rag ingest <directory>` first.',
          ),
          Match.when(
            'empty',
            () => 'The local index contains no searchable chunks; ingest documents first.',
          ),
          Match.exhaustive,
        ),
      IndexLockFailure: (error) =>
        Match.value(error.reason).pipe(
          Match.when(
            'already_locked',
            () => 'Another CLI operation holds the index lock; wait and retry.',
          ),
          Match.when('filesystem_error', () => 'Could not acquire the local index lock.'),
          Match.when(
            'release_failed',
            () => 'The local index lock could not be released; inspect `.rag-data/index.lock`.',
          ),
          Match.exhaustive,
        ),
      TerminalWriteFailure: () => 'Could not write the answer to standard output.',
    }),
  );
}

function reportCause<E extends CliFailure>(cause: Cause.Cause<E>): void {
  if (Cause.hasInterruptsOnly(cause)) {
    process.stderr.write('Operation cancelled.\n');
    process.exitCode = 130;
    return;
  }

  const [reason] = cause.reasons;
  if (cause.reasons.length === 1 && reason !== undefined && Cause.isFailReason(reason)) {
    process.stderr.write(`${formatFailure(reason.error)}\n`);
    process.exitCode = 1;
    return;
  }

  process.stderr.write('An unexpected internal error occurred.\n');
  process.exitCode = 1;
}

function reportExit<A, E extends CliFailure>(
  exit: Exit.Exit<A, E>,
  onSuccess: (value: A) => void,
): void {
  if (Exit.isSuccess(exit)) {
    onSuccess(exit.value);
    return;
  }
  reportCause(exit.cause);
}

export async function main(
  rawArguments: ReadonlyArray<string> = process.argv.slice(2),
  environment: NodeJS.ProcessEnv = process.env,
  indexDirectory = resolve(process.cwd(), '.rag-data'),
): Promise<void> {
  const command = parseArguments(rawArguments);
  if (command === undefined) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return;
  }

  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);

  try {
    const configExit = await Effect.runPromiseExit(loadConfig(environment), {
      signal: controller.signal,
    });
    if (Exit.isFailure(configExit)) {
      reportCause(configExit.cause);
      return;
    }

    if (command._tag === 'Ingest') {
      const exit = await Effect.runPromiseExit(
        runIngestCommand(command.directory, configExit.value, indexDirectory),
        { signal: controller.signal },
      );
      if (Exit.isFailure(exit)) {
        reportCause(exit.cause);
        return;
      }

      const { documentCount, chunkCount, cleanupWarnings } = exit.value;
      try {
        await absorbStreamWrite(
          process.stdout,
          `Indexed ${documentCount} document${documentCount === 1 ? '' : 's'} into ${chunkCount} chunk${chunkCount === 1 ? '' : 's'}.\n`,
        );
      } catch {
        process.exitCode = 1;
        await absorbStreamWrite(
          process.stderr,
          'Could not write the ingest summary to standard output.\n',
        ).catch(() => undefined);
        return;
      }
      if (cleanupWarnings > 0) {
        await absorbStreamWrite(
          process.stderr,
          'The new index is active, but some obsolete generation data could not be cleaned up.\n',
        ).catch(() => undefined);
      }
      return;
    }

    const exit = await Effect.runPromiseExit(
      runAskCommand(command.question, configExit.value, indexDirectory),
      { signal: controller.signal },
    );
    reportExit(exit, () => undefined);
  } catch {
    process.stderr.write('An unexpected internal error occurred.\n');
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', interrupt);
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  void main();
}
