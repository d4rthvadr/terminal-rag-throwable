# Runtime Acceptance — Terminal RAG MVP

- **Issue:** [`issues/01-feat-terminal-rag-mvp.md`](../issues/01-feat-terminal-rag-mvp.md)
- **Branch:** `feat/01-terminal-rag-mvp`
- **Keep this file** for the full life of the issue / feature branch
- **Record Pass/Fail** only in the issue Completion Record (secret-free)

Do not commit or paste `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, full
prompts, document bodies, or raw provider payloads into git or the Completion
Record.

---

## Prerequisites

```sh
export PATH="/opt/homebrew/opt/node@24/bin:$PATH"
# Confirm: node -p "process.version+' '+process.arch"  → v24.x arm64

export CLOUDFLARE_ACCOUNT_ID="your-32-character-hex-account-id"
export CLOUDFLARE_API_TOKEN="your-workers-ai-read-token"

cd "/path/to/rag-throwable.worktrees/01-terminal-rag-mvp"
pnpm install
pnpm build

git rev-parse --short HEAD   # record this SHA in the Completion Record with results
```

CLI entrypoint after build:

```sh
CLI="$(pwd)/dist/cli.js"
```

Also run focused local tests (issue asks for failed-rebuild / empty-index coverage):

```sh
pnpm test
```

---

## Shared setup (temp fixture + temp index)

The CLI writes `.rag-data` under the **current working directory**. Use a temp
root so the repo stays clean.

```sh
RA_ROOT="$(mktemp -d /tmp/terminal-rag-ra-XXXX)"
mkdir -p "$RA_ROOT/docs/animals"

cat > "$RA_ROOT/docs/animals/foxes.md" <<'EOF'
# Foxes
The scarlet meadow fox nests only on the north ridge of Mount Caldera.
EOF

cat > "$RA_ROOT/docs/notes.txt" <<'EOF'
Station lanterns use blue oil, never green.
EOF

# Absent fact (for RA-2): nothing about "purple river otters"

cd "$RA_ROOT"
```

---

## RA-1 — Primary journey

**Goal:** Ingest → ask a question whose answer is in the fixture → streamed
answer + correct relative source path.

```sh
node "$CLI" ingest ./docs
# Expect: Indexed N document(s) into M chunk(s).

node "$CLI" ask "Where does the scarlet meadow fox nest?"
# Expect:
# - answer text appears incrementally (stream)
# - final block lists Sources including animals/foxes.md
```

**Pass when:** ingest succeeds; answer streams; Sources list the correct path.

---

## RA-2 — Persistence and abstention

**Goal:** New process still answers from the local index; absent fact abstains.

```sh
# Still in "$RA_ROOT" so .rag-data is reused; new process:
node "$CLI" ask "Where does the scarlet meadow fox nest?"
# Expect: still answerable without re-ingest

node "$CLI" ask "Do purple river otters live in this corpus?"
# Expect: insufficient evidence / abstention — not an invented habitat
```

**Pass when:** persistence works across processes; abstention holds for the absent fact.

---

## RA-3 — Provider failure

**Goal:** Invalid token → non-zero exit, sanitized stderr, no secret/request leak.

```sh
CLOUDFLARE_API_TOKEN="invalid-test-token-not-a-secret" \
  node "$CLI" ask "Where does the scarlet meadow fox nest?"
echo "exit=$?"
# Expect:
# - non-zero exit
# - stderr: sanitized auth/provider failure
# - no token, no question dump, no raw provider body on stderr/stdout
```

**Pass when:** failure is explicit and sanitized.

---

## Cleanup

```sh
rm -rf "$RA_ROOT"
```

Confirm in the Completion Record: cleanup complete. Only remove the temp fixture
and its `.rag-data` — not unrelated machine data.

---

## Optional manual feel test — interrupt during ingest (F1)

Automated coverage: `pnpm test test/lance-db.test.ts -t "preserves the active generation when publish is interrupted"`.

Manual feel test (timing can be flaky on tiny fixtures; trust the unit test for
certainty):

```sh
F1_ROOT="$(mktemp -d /tmp/terminal-rag-f1-XXXX)"
mkdir -p "$F1_ROOT/docs"
echo 'The scarlet meadow fox nests on Mount Caldera.' > "$F1_ROOT/docs/foxes.md"
cd "$F1_ROOT"

node "$CLI" ingest ./docs
node "$CLI" ask "Where does the scarlet meadow fox nest?"
# Confirm baseline answer + Sources

# Optionally enlarge docs so publish lasts long enough to interrupt, then:
node "$CLI" ingest ./docs
# Ctrl-C during the run (before the success line)

node "$CLI" ask "Where does the scarlet meadow fox nest?"
# Expect: prior index still usable (or clear cancel) — not a silent bad swap

rm -rf "$F1_ROOT"
```

---

## After a behavior-changing commit

1. Note the new `git rev-parse --short HEAD`
2. Mark prior RA Pass rows **Stale** in the Completion Record
3. Rerun **RA-1…RA-3** (and any invalidated optional feel tests you rely on)
4. Update Pass/Fail + cleanup in the Completion Record only
