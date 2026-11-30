# Agent instructions — terminal-rag-throwable

This file guides coding agents working in this repository. Prefer the
canonical issue under `issues/` as the product contract. Use this file for
workflow conventions that every issue should follow.

## Branch and worktree

- Implement issue `NN` on branch `feat/NN-<short-kebab>` (or the branch named
  in the issue) in a dedicated linked worktree when the issue requires it.
- Do not publish, merge, or auto-correct when the issue Review Loop Contract
  disables those actions, unless the user explicitly authorizes them.

## Runtime Acceptance runbooks (`runtime-acceptance/`)

Every issue that defines Runtime Acceptance (RA) **must** have a living
step-by-step runbook for the full life of that issue / feature branch.

### Folder name

Use the repository root folder:

```text
runtime-acceptance/
```

### File naming

One Markdown file per issue, matching the issue id and slug:

```text
runtime-acceptance/<NN>-<short-kebab>.md
```

Example for `issues/01-feat-terminal-rag-mvp.md`:

```text
runtime-acceptance/01-feat-terminal-rag-mvp.md
```

### When to create or update

| When                                        | Action                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Issue becomes Ready / implementation starts | Create the runbook if missing; copy RA scenarios from the issue into concrete commands            |
| RA plan in the issue changes                | Update the runbook in the same change                                                             |
| Operator runs or reruns an RA scenario      | Keep steps accurate; record Pass/Fail only in the issue Completion Record (not secrets)           |
| Behavior-changing commit after a Pass       | Mark prior RA evidence stale in the Completion Record; keep the runbook so the suite can be rerun |
| Issue Done and branch merged                | Runbook may remain as historical how-to; do not delete during the feature-branch lifecycle        |

### What belongs in a runbook

- Prerequisites (Node arch/version, build command, env vars **by name only**)
- Temp fixture / temp index setup and cleanup
- **RA-1…RA-N** as copy-pasteable steps with expected observations
- Optional **manual feel tests** for review findings or failure modes that are
  covered by unit tests but useful to exercise by hand (e.g. Ctrl-C mid-ingest)
- Links back to the canonical issue and Completion Record
- Explicit “do not record” rules: tokens, account secrets, full prompts, document bodies

### What does not belong

- Real `CLOUDFLARE_API_TOKEN` / account secrets
- Unredacted provider payloads or full fixture document dumps in committed files
- Claiming RA Pass inside the runbook — Pass/Fail lives in the issue Completion Record

## Completion Record vs runbook

- **`runtime-acceptance/*.md`** — how to run the scenarios (procedure).
- **Issue Completion Record** — whether they passed, on which revision, cleanup,
  review dispositions, and Done / Needs Verification.

## Local validation (this project)

Preferred Node: arm64 Node 24 (LanceDB has no darwin-x64 binding in the pinned
version). From the worktree:

```sh
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
pnpm install
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## Review findings

Findings (F1, F2, …) are defects against existing acceptance criteria or
doctrine. Prefer fix + regression test over inventing a new AC. Only add a new
RA scenario when the issue’s Runtime Acceptance Plan is deliberately revised.
Deferred findings: note residual risk in the Completion Record and capture a
follow-up inbox / follow-up issue — do not treat deferral as Pass.
