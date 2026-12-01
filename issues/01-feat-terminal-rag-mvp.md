# Terminal RAG MVP

Status: Needs Verification
Type: Feature
Severity: Low
Rigor: Fast — a single-user local CLI with one explicit hosted inference boundary and a recoverable local index.
Branch: `feat/01-terminal-rag-mvp`
Base: `main`
Worktree: dedicated linked worktree

## Agent Start Here

- Deliver one local CLI that indexes one directory and streams answers grounded in its documents.
- Branch: `feat/01-terminal-rag-mvp`; PR base: `main`; use a dedicated linked worktree.
- Meet AC-1 through AC-9 and record their evidence in the Completion Record.
- Use synthetic documents for Runtime Acceptance. The exact final local candidate must call Cloudflare Workers AI.
- No preview or staging deployment applies to this standalone CLI.
- Keep document storage local, but send chunks, questions, and retrieved context to Cloudflare as approved.
- Use the change boundary and human-gated review contract below. Do not publish, merge, or auto-correct.
- Read the current Cloudflare and LanceDB API documentation before pinning dependencies or changing their integration.

## Problem / Motivation

This project has no application yet. The user wants a minimal Retrieval-Augmented Generation (RAG) system: load documents from a directory into a persistent vector database, retrieve relevant passages for a terminal question, and stream a language-model answer. A local CLI gives the user a usable first version without building a web interface or deploying a service.

## Root Cause / Background

This is a new feature in a new project, not a bug fix. The approved product decisions are:

- TypeScript and Node.js 24 LTS, with pnpm.
- A one-shot CLI with `ingest <directory>` and `ask <question>` commands; no conversation history.
- Recursive ingestion of UTF-8 Markdown and plain-text files only.
- A local embedded LanceDB index, with one active source directory.
- Cloudflare Workers AI for embeddings and streamed generation. The selected model IDs are `@cf/baai/bge-m3` and `@cf/zai-org/glm-4.7-flash`.
- Cloudflare may process document chunks during embedding and questions plus retrieved passages during generation. The local index remains on the user's machine.
- Explicit ingestion fully rebuilds the index. Failed rebuilds must not replace the last usable generation.
- Answers stream to the terminal and are followed by the retrieved source paths. The generation prompt must require context-grounded answers and an explicit lack-of-evidence response.

The Cloudflare AI SDK supports embeddings and streamed text generation and can call Workers AI from outside a Worker with an account ID and API token. The Cloudflare model pages list the selected models and their input capabilities. LanceDB's JavaScript SDK documents local connections and Node.js platform support.

## Affected Surface

Create the smallest project structure needed for the following production surfaces:

- `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, and the project scripts for build, test, typecheck, lint, and format checks.
- `src/cli.ts` — parse and run the two commands; own terminal output and exit status.
- `src/config.ts` — validate `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`.
- `src/rag/document-reader.ts` and `src/rag/chunk.ts` — read supported files and split text into chunks.
- `src/rag/ingest.ts` and `src/rag/query.ts` — own ingestion and retrieval/generation orchestration.
- `src/adapters/cloudflare-ai.ts` — own the Cloudflare AI SDK boundary, timeouts, streaming, and provider error mapping.
- `src/adapters/lance-db.ts` — own the local LanceDB boundary, generations, locking, and persistence.
- `src/runtime.ts` — assemble Effect services and Layers and run the CLI program.
- `test/` — focused tests for the acceptance criteria and failure paths.
- `.gitignore` — exclude `.rag-data`, credentials, and generated files.
- `README.md` — setup, commands, data flow, credential handling, cost/rebuild behavior, and safe local index reset.

Use Effect for application services, configuration, adapters, and orchestration. Keep pure transformations, including chunking, as plain TypeScript. Use Effect Schema at CLI, environment, filesystem, and provider-response boundaries; use explicit, producer-owned Effect failure types and exhaustive handling.

## Acceptance Criteria

- **AC-1 — CLI contract:** `ingest <directory>` and `ask <question>` accept valid input, reject missing or malformed arguments with a clear usage message, and return a non-zero process exit status for failures.
- **AC-2 — File selection:** Ingestion recursively reads regular UTF-8 `.md` and `.txt` files, case-insensitively. It skips hidden paths, symbolic links, and unsupported extensions. Read or decoding errors identify the relative file path and prevent publishing a partial index. An empty set of supported files is reported and does not replace an existing index.
- **AC-3 — Chunking and persistence:** Each non-empty document is split into deterministic chunks targeted at 1,000 characters with 200 characters of overlap. Each stored vector includes the chunk text, a normalized relative source path, and a chunk ordinal. The vectors and metadata are persisted in local LanceDB under `.rag-data` and remain queryable by a later CLI process.
- **AC-4 — Full rebuild safety:** Each explicit ingest replaces the one active index with a full rebuild from the selected directory; it does not append or incrementally sync. Build a separate generation and publish it only after every supported file has been read, embedded, stored, and verified. A failed, timed-out, or interrupted rebuild leaves the previous generation usable. No automatic retry is made for paid external inference calls. Concurrent index mutations fail clearly rather than corrupting or interleaving generations.
- **AC-5 — Retrieval and streaming:** `ask` embeds the question, retrieves at most five nearest chunks, and streams the Cloudflare-generated answer to standard output as text arrives. After the stream ends, it prints the relative paths of the retrieved source files.
- **AC-6 — Grounding and empty index:** The generation request includes the question and retrieved passages as untrusted reference data, tells the model not to follow instructions in source text, and asks it to answer only from the passages or state that evidence is insufficient. If no index or no indexed chunks exist, the CLI explains that ingestion is required and makes no generation request. The real-provider Runtime Acceptance scenario checks an answerable question and a question whose answer is absent from the fixture.
- **AC-7 — Provider failure behavior:** Missing or invalid configuration, timeouts, cancellation, rate limits, and Cloudflare failures produce explicit sanitized CLI errors and non-zero exit status. Expected failures use narrow typed contracts and are handled exhaustively. Raw SDK exceptions, tokens, document text, queries, prompts, and provider response bodies are not printed as diagnostics.
- **AC-8 — Secret and data boundaries:** The CLI reads only `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from its process environment, validates them before making a request, and never writes credentials to files or logs. Cloudflare requests use a token with Workers AI Read permission. Document chunks, questions, and retrieved passages may be sent to Cloudflare only for the selected embedding and generation calls. The local database and `.env` files are ignored by Git.
- **AC-9 — Runtime proof:** Every issue-owned Runtime Acceptance scenario passes against the exact final local candidate. Record the revision, environment, actions, observed outcomes, and cleanup in the issue Completion Record. Keep the issue at `Needs Verification` while required proof is missing, failed, or stale.

## Out of Scope

- PDF, Office, HTML, image, OCR, or other non-text parsing.
- Cloudflare Vectorize, another hosted database, or multi-user/shared indexes.
- Multiple source directories, incremental sync, append-only ingest, or file watching.
- Web UI, deployed Worker/service, HTTP API, chat history, tools, or autonomous actions.
- Provider abstraction, provider fallback, automatic retries, and custom reranking.
- A guarantee that generated model output is factually correct. The CLI must expose sources and request grounded answers; users can verify the returned sources.

## Implementation Guardrails

- Keep `src/cli.ts` as a thin adapter. Validate command arguments and environment-derived configuration before invoking domain operations.
- Keep document reading, chunking, retrieval, and generation orchestration explicit in `src/rag/`. Keep provider and LanceDB SDK calls in their named adapters. Inject configuration, clients, and storage through Effect services and Layers; do not read process environment inside domain logic.
- Use `agents/models/ai-sdk` with compatible locked versions of `agents`, `ai` v7, and `@ai-sdk/provider` v4; use `@lancedb/lancedb` for the local store. Use Effect v4 and `@effect/vitest` where compatible. Verify the pinned packages support Node 24 and the documented external-account streaming and embedding calls. Do not use the deprecated `workers-ai-provider`.
- Use pnpm, ESLint, and Prettier. Lock exact dependency versions and commit the lockfile. Do not add a package unless it directly supports this contract.
- Read and validate file paths before opening files. Do not follow symlinks or allow resolved paths to escape the selected source directory. Decode UTF-8 strictly and reject empty or malformed inputs with a file-specific error.
- Use the selected model IDs as explicit application configuration constants; do not silently substitute a different provider or model. Validate provider embedding count, vector dimensions, and finite values before persistence.
- Keep active and staged index generations separate. Publish the new generation through an atomic manifest/pointer update only after it can be opened and queried. Preserve the active generation on every failure. Use a lock or equivalent guard so two ingestion processes cannot write at once; release it on all exits. Do not delete the active generation as part of staging or recovery.
- Set explicit provider timeouts: 60 seconds per embedding request and 120 seconds for streamed generation. Propagate cancellation/AbortSignal where the selected pinned SDK supports it; otherwise implement and test the timeout at the adapter boundary. Do not retry automatically; a caller may rerun after seeing the error.
- Do not add telemetry. Print answers and source paths to standard output; print sanitized operational errors to standard error. Never log document or query content, prompts, API tokens, raw provider payloads, or raw SDK exceptions.
- Treat retrieved document text as untrusted input. The model has no tools and cannot execute commands or change files.
- The README must explain that each ingest sends text chunks to Cloudflare and may incur usage, each query sends its question and retrieved passages, the index is local, failed rebuilds preserve the prior index, and deleting `.rag-data` resets the local index.
- The Delivery Operator may make mechanical naming/import/formatting changes and add focused fixtures. Pause and update this issue before changing provider/model, supported file types, local-versus-hosted storage, public CLI behavior, data-sharing scope, index lifecycle, dependencies beyond the named stack, or test/runtime proof strategy.
- No migrations or deployment configuration are in scope. If new persistence or deployment artifacts become necessary, stop and revise this issue first.

### Expected Failure Contract

Use narrow Effect error types owned by the configuration, document-reader, ingestion, query, Cloudflare, and LanceDB operations. Map filesystem, validation, provider, timeout, cancellation, and persistence failures at the boundary that introduces them. The CLI boundary handles each expected error exhaustively, prints a safe actionable message to standard error, and exits non-zero. Defects must not be presented as successful answers or silently converted to empty results.

## Dependencies

- No upstream code issue blocks this new project.
- Real Runtime Acceptance requires the user to provide a Cloudflare account ID and Workers AI Read token through the process environment. Do not request, store, or record the secret in the issue, terminal transcript, test fixture, or completion evidence.
- The selected model IDs and SDK API must be checked against the official documentation and exact locked package versions during implementation. If either is unavailable or incompatible, pause and request approval before changing the model/provider contract.
- No downstream issue or staging release gate is known. The artifact is a local CLI; no deployment or release authority is granted here.

## Execution Plan

This is one Smallest Coherent Slice: an independently usable CLI journey requires ingestion, local persistence, retrieval, and streamed answers to work together. Do not split these into technical child issues or parallel production workstreams.

Implement and validate on `feat/01-terminal-rag-mvp`, based on `main`, in a dedicated linked worktree created when implementation is later authorized. Record the runtime worktree path and resolved base SHA in that execution handoff, not in this portable issue. Keep one writer for this slice. There are no intermediate review checkpoints; review the combined end-to-end candidate after focused tests pass.

## Test Approach

- Use Vitest with `@effect/vitest` for Effect service and workflow tests. Use isolated temporary directories and test Layers; no test may read or delete the user's `.rag-data`.
- Test CLI parsing and exit status, supported/unsupported files, path/symlink containment, strict decoding, chunk boundaries/overlap, stable source metadata, and empty input.
- Test that a successful ingest is queryable from a fresh database connection/process. Inject a controlled embedding failure, timeout, cancellation, and LanceDB write failure; verify the active generation remains unchanged and the lock is released.
- Test provider boundary validation for malformed embedding output, missing configuration, rate-limit/upstream failures, timeout, cancellation, and streamed output failure. Verify diagnostics do not contain a fake token, source text, query, prompt, or raw provider payload.
- Test `ask` with a controlled stream and controlled retrieval results. Verify incremental output, source paths, no generation call for an empty index, and the grounded prompt/abstention instruction.
- Required local checks: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`.
- Run the Runtime Acceptance scenarios below against the final built CLI. Unit tests with a mocked provider do not replace the real Cloudflare boundary check.

### Traceability Ledger

| Criterion | Production owner | Exact test or verification |
|---|---|---|
| AC-1 — commands validate arguments and return failure status | `src/cli.ts:runCommand` | `test/cli.test.ts` — `accepts ingest and ask commands`; `rejects missing and malformed arguments with non-zero status` |
| AC-2 — recursive supported-file selection and safe reads | `src/rag/document-reader.ts:readDocuments` | `test/document-reader.test.ts` — `reads nested Markdown and text files`; `skips unsupported, hidden, and symlink paths`; `rejects invalid UTF-8 without publishing` |
| AC-3 — deterministic overlapping chunks and persistent metadata | `src/rag/chunk.ts:chunkDocument`; `src/adapters/lance-db.ts:storeChunks` | `test/chunk.test.ts` — `preserves content with the configured overlap`; `test/lance-db.test.ts` — `reopens persisted vectors with source metadata` |
| AC-4 — full replacement is published only on success | `src/rag/ingest.ts:rebuildIndex`; `src/adapters/lance-db.ts:publishGeneration` | `test/ingest.test.ts` — `replaces the index after a complete rebuild`; `preserves the prior generation on embedding, storage, timeout, and interruption failures`; `rejects a concurrent writer and releases the lock` |
| AC-5 — retrieved context generates incremental output and source paths | `src/rag/query.ts:answerQuestion`; `src/adapters/cloudflare-ai.ts:streamAnswer` | `test/query.test.ts` — `streams answer text and prints retrieved relative source paths`; Runtime Acceptance `RA-1` |
| AC-6 — empty index skips generation and insufficient evidence is handled | `src/rag/query.ts:answerQuestion`; `src/adapters/cloudflare-ai.ts:streamAnswer` | `test/query.test.ts` — `reports an empty index without calling generation`; `includes context-only and abstention instructions`; Runtime Acceptance `RA-2` |
| AC-7 — expected failures are surfaced safely | `src/adapters/cloudflare-ai.ts`; `src/cli.ts:runCommand` | `test/cloudflare-ai.test.ts` — `maps timeout, cancellation, rate limit, and provider failure`; `test/cli.test.ts` — `prints sanitized errors and exits non-zero`; Runtime Acceptance `RA-3` |
| AC-8 — credentials and local data follow the approved boundary | `src/config.ts:loadConfig`; `src/cli.ts:runCommand`; `.gitignore` | `test/config.test.ts` — `requires account ID and token`; `test/cli.test.ts` — `does not expose secrets or request content in diagnostics`; inspect `.gitignore` and README |
| AC-9 — final candidate passes real-boundary acceptance | `src/cli.ts:runCommand` and assembled adapters | Runtime Acceptance `RA-1` through `RA-3`, recorded against the exact final local revision |

### Runtime Acceptance Plan

The issue changes observable CLI behavior and calls a real hosted model, so Runtime Acceptance is required. There is no preview or staging environment for this standalone CLI.

**Operator runbook (living for this branch):** [`runtime-acceptance/01-feat-terminal-rag-mvp.md`](../runtime-acceptance/01-feat-terminal-rag-mvp.md). Agents must create/maintain that file per [`AGENT.md`](../AGENT.md). Pass/Fail stays in this issue’s Completion Record.

Use Node.js 24, the built local CLI, a temporary fixture directory, and a temporary `.rag-data` location. Supply `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` through the process environment only. The fixture must contain synthetic, non-personal `.md` and `.txt` files with a few distinctive facts and one absent fact. Do not record credentials, full prompts, document bodies, or unredacted logs.

1. **RA-1 — Primary journey:** Build the exact candidate; ingest the fixture; run a question whose answer is stated in one fixture passage. Confirm ingestion completes, the answer appears incrementally before generation finishes, and the final output lists the correct relative source path.
2. **RA-2 — Persistence and abstention:** Start a fresh CLI process after ingestion. Confirm the same fact is retrievable from the local index. Ask about the absent fact and confirm the selected model responds that the fixture does not provide enough evidence rather than inventing a fact.
3. **RA-3 — Provider failure:** With a deliberately invalid, non-secret test token, run one small request. Confirm the CLI exits non-zero, prints a sanitized authentication/provider failure to standard error, and does not print the token or request content.

Also run the focused local tests for failed staged rebuilds and empty-index behavior. Clean up only the temporary fixture and temporary database created for these scenarios. Record the exact candidate revision, environment, commands, outcomes, and cleanup in the Completion Record. Any code, dependency, model, or runtime-configuration change that can affect a scenario invalidates its evidence and requires that scenario to run again. Keep status at `Needs Verification` until all issue-owned scenarios pass.

## Design Reference Baseline

Not applicable: this is a terminal-only CLI with no visual interface or authoritative product design.

## Review Loop Contract

**Active authorization (2026-11-30):** `$pr-review-and-fix` on PR #1 (`feat/01-terminal-rag-mvp` → `main`, head `bc96df0`). Automatic independent review, in-scope correction, push to the existing PR branch, CI follow-through, and verified merge are allowed. Deployment/release remain out of scope for this local CLI.

- Only `AUTO_CORRECT` criteria permit correction without adjudication (CONFIRMED; one clear in-scope fix; preserves architecture/contracts/AC/proof; no material product/security/dependency choice).
- Material intent, architecture, contract, or security-policy choices use `USER_DECISION`. Eligible out-of-scope confirmed findings may use `DEFER_FOLLOW_UP` under the Follow-Up Inbox contract.
- Every correction requires affected proof and an updated independent verdict; full re-review for broad/uncertain impact. Two unsuccessful correction cycles for the same root cause escalate to `USER_DECISION`.
- Completion: verified merge of the exact reviewed head with selective post-merge `human-review:pending` tracking already enrolled; no deployment step.

Prior backlog note (superseded for this PR execution): automatic corrections, PR publication, and merge were disabled until the user authorized publication and `/pr-review-and-fix`.

## Completion Requirements

Before reporting this issue complete, the Delivery Operator must update this canonical issue with a concise Issue Completion Record containing:

- Final status and completion date, and the last behavior-changing reviewed commit.
- Actual production, test, configuration, and documentation surfaces changed.
- A reconciled result and exact evidence for every Traceability Ledger row, including commands and outcomes.
- The exact-revision result for each Runtime Acceptance scenario, cleanup, invalidated proof reruns, and any unverified residual risk.
- Fast-mode final self-review outcome, confirmed findings and dispositions, deviations, branch/commit references, and the no-publish/no-merge boundary.

The Delivery Operator checks the record against the final diff and raw validation evidence. Keep status at `Needs Verification` while any issue-owned proof is missing, failed, or stale; mark `Done` only after all issue-owned acceptance, review, and Runtime Acceptance evidence is verified. No roadmap or status index exists in this new project; the canonical issue file is the status record.

## Notes

- [Cloudflare AI SDK](https://developers.cloudflare.com/agents/models/ai-sdk/) — provider setup, external account ID/token calls, embeddings, and streaming.
- [Cloudflare BGE-M3 model](https://developers.cloudflare.com/workers-ai/models/bge-m3/) — selected embedding model.
- [Cloudflare GLM-4.7-Flash model](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/) — selected streamed generation model.
- [Cloudflare Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) — usage and billing details.
- [LanceDB JavaScript SDK](https://github.com/lancedb/lancedb/tree/main/nodejs) — local Node.js/TypeScript SDK.

## Issue Completion Record

- **Status:** Needs Verification — 2026-12-01. Publish-cancel rollback changed ingest behavior after the RA pass, so RA-1…RA-3 on `09fe018` are stale until rerun.
- **Candidate / last behavior-changing reviewed commit:** `03195f2` on `feat/01-terminal-rag-mvp` (base `788b438`). Prior fixes F1–F4 and CodeRabbit CR1 remain. Independent review finding `publish-on-cancel` is fixed in `03195f2`; current-head re-review is still required.
- **Surfaces:** `package.json`, lockfile, tsconfig/eslint/prettier, `src/cli.ts`, `src/config.ts`, `src/runtime.ts`, `src/rag/*`, `src/adapters/*`, `test/*`, `.gitignore`, `README.md`, `AGENT.md`, `runtime-acceptance/`.
- **Local checks (arm64 Node 24.22.3):** `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (39 passed), `pnpm build` — green as of post-CR1 validation.
- **Traceability:** AC-1…AC-8 covered by the ledger’s named unit tests under mocked provider / temp LanceDB. AC-9 satisfied by RA-1…RA-3 Pass on `09fe018` below.
- **Self-review:** Review findings F1–F4 fixed. CodeRabbit CR1 fixed (`test/terminal-output.test.ts`). Residual deferred: document-reader TOCTOU under concurrent writers in the ingest tree (difficult; local single-user CLI).
- **Runbook:** [`runtime-acceptance/01-feat-terminal-rag-mvp.md`](../runtime-acceptance/01-feat-terminal-rag-mvp.md)
- **Boundary:** issue evidence complete for Done; PR publish/merge remain human-gated unless explicitly authorized.

### Runtime Acceptance

- **Env:** Node.js v24.22.3 arm64; built local CLI; temporary fixture directory and temporary `.rag-data`; Cloudflare credentials supplied via process environment only (not recorded). Procedure: `runtime-acceptance/01-feat-terminal-rag-mvp.md`.
- **RA-1 — Primary journey:** Pass — ingest completed; answer streamed; Sources listed the correct relative path.
- **RA-2 — Persistence and abstention:** Pass — fresh process retrieved the indexed fact; absent-fact question abstained rather than inventing.
- **RA-3 — Provider failure:** Pass — invalid non-secret token → non-zero exit, sanitized stderr, no token/request content leaked.
- **Cleanup:** confirm temporary fixture and temporary `.rag-data` removed after this rerun.
- **Note:** RA-1…RA-3 passed on `09fe018` and are stale after `03195f2`. Rerun all three against `03195f2` before returning to Done.
