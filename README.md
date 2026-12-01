# Terminal RAG

A one-shot local CLI that indexes Markdown and plain-text files in LanceDB and
streams answers grounded in retrieved passages from Cloudflare Workers AI.

## Requirements

- Node.js 24
- pnpm 9
- A Cloudflare account with a token that has Workers AI Read permission

On macOS, use an arm64 Node.js runtime. LanceDB 0.41.0 does not publish an
x64 macOS native binding; the CLI detects x64 Node on macOS and fails before
making an inference request.

## Configure

Set the two credentials in the process environment. The CLI does not load or
write a `.env` file:

```sh
export CLOUDFLARE_ACCOUNT_ID="your-32-character-account-id"
export CLOUDFLARE_API_TOKEN="your-workers-ai-read-token"
```

Install dependencies:

```sh
pnpm install
```

## Use

Ingest a directory recursively. Only non-empty UTF-8 `.md` and `.txt` files
are included; extension matching is case-insensitive. Hidden paths and
symbolic links are skipped.

```sh
pnpm dev -- ingest ./documents
pnpm dev -- ask "What does the guide say about deployment?"
```

For a built CLI:

```sh
pnpm build
pnpm start -- ingest ./documents
pnpm start -- ask "What does the guide say about deployment?"
```

The index is stored locally in `.rag-data`. Each ingest fully rebuilds the one
active index; it does not append or watch for changes. A new generation is
published only after it has been written and queried successfully. Failed
rebuilds leave the previous active generation in place. Old generations are
cleaned up after a successful publish; cleanup problems are reported as
warnings.

Each ingest sends document chunks to Cloudflare for embedding and may incur
Workers AI usage. Each question is embedded, and the question plus up to five
retrieved passages are sent to Cloudflare for generation. Documents and the
LanceDB index stay on the local machine. The prompt treats passages as
untrusted reference data and asks the model to say when evidence is
insufficient. Answers are not guaranteed to be correct; check the printed
source paths.

The selected models are `@cf/baai/bge-m3` for embeddings and
`@cf/zai-org/glm-4.7-flash` for generation. Calls have explicit timeouts and
automatic retries are disabled.

## Reset and recovery

To reset the local index, stop all CLI processes and delete `.rag-data`.
Ingesting an empty or unreadable directory does not replace an existing index.

The CLI serializes index and query operations with `.rag-data/index.lock`.
If a process is terminated before releasing the lock, first confirm that no
Terminal RAG process is still running, then remove that lock file and retry.
Never remove the active index while a CLI operation is running.

## Development checks

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
