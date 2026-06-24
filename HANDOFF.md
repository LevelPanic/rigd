# rigd — review handoff / second-opinion context

A self-contained brief so another agent can review rigd cold. Pair it with `README.md` (user-facing) and the git history (one commit per slice). **Be adversarial — poke the risk areas in §5.**

---

## 1. What it is (30s)

A standalone CLI (`~/Desktop/Projects/rigd`) that gives an AI agent a **detached sandbox** per repo:

- **box** — a detached git worktree with the source repo's `node_modules`/env **symlinked in** (instant; tests/typecheck/hooks work). Run processes in it.
- **commit/push** — commit on the box's detached HEAD; push HEAD straight to a remote branch (no local branch).
- **touch** — patch *any* origin branch via pure git plumbing, **no checkout**.

Goal: let an agent test/verify/deliver changes to branches **without touching the user's working tree or current branch**.

**Stack:** TypeScript run **directly by Node ≥22.6** (native type-stripping) — **zero runtime deps, zero build step**. Arg parsing is `node:util` `parseArgs`. State in `~/.rigd/` (`registry.json` + `boxes/<id>/` worktrees + `logs/`).

**Status:** all 4 slices implemented + each reviewed/hardened. Typecheck clean. Not yet used against a real remote at scale (smoke-tested with bare-repo fixtures).

---

## 2. Architecture map

```
src/cli.ts                 # command router (parseArgs per command)
src/types.ts               # RigBox, RigProcess, LooseCommit, Registry
src/lib/
  git.ts                   # safe git exec (arg arrays); fetch refspec helper; default-branch detect
  paths.ts                 # ~/.rigd layout (RIGD_HOME override)
  sleep.ts                 # sleepSync (stop grace + registry lock backoff)
  registry.ts              # boxes JSON: atomic writes + file lock around mutations
  symlinks.ts              # link node_modules (+ apps/*, packages/*) + env into a box
  box.ts                   # box lifecycle: create(detached)/list/checkout/sync/remove + guards
  recovery.ts              # append-only recovery refs (refs/rigd/<box>/*) — the anti-data-loss layer
  process.ts               # run/spawn/ps/stop/logs internals (pid + start-time identity)
  vcs.ts                   # commit / push / commits view / touch (plumbing)
src/commands/*.ts          # thin CLI wrappers, one per command
```

Dependency direction: `commands → lib`; within lib, `box`/`vcs` → `recovery`/`git`/`registry` (no cycles; `recovery` imports only `git`+types).

---

## 3. Core model & invariants (verify these hold)

1. **Boxes are always detached.** `up` and `sync`/`checkout` all use `--detach`. This is what lets many boxes sit on `origin/main` at once (a branch can only be checked out in one worktree). `base` is the box's current tracking ref; `checkout` retargets it.
2. **Never strand work.** `sync`/`checkout` refuse if the box has uncommitted **or unpushed** commits; `--force` overrides but first **snapshots** the lineage to a recovery ref. `down` protects the current lineage before removing the worktree.
3. **Loose commits are never lost.** Recovery refs are **append-only and per-lineage** (`refs/rigd/<box>/head` for current, `refs/rigd/<box>/abandoned-<sha>` stamped before HEAD leaves committed work). A single mutable ref was the original bug (commit→reset→commit orphaned the first lineage). `commits` surfaces both ahead-of-base and recovered lineages.
4. **Delivery guards (push & touch).** Refuse the default/protected branch (`main`/`master`/origin's default via `ls-remote` fallback); refuse empty/no-op. `push --force` leases **only** against what this box itself pushed (`--force-with-lease=<branch>:<own-last-push>`, no pre-fetch) — fails closed on any branch the box doesn't own, and rejects if a concurrent writer moved it (never a bare force). Detail in §5.2.
5. **touch = no checkout.** Builds the new tree in a throwaway `GIT_INDEX_FILE` over the branch tip, `commit-tree`, push `<commit>:refs/heads/<branch>`. The box HEAD must not move (verified).
6. **Process identity.** A tracked pid is "ours" only if alive AND its OS start time (`ps -o lstart`) matches the recorded `startedAt` — guards pid reuse. `stop` signals the **process group** (`-pid`) and escalates SIGTERM→SIGKILL, marking exited only when actually gone.

---

## 4. What's tested (and how)

No unit-test suite yet — verified via **bare-repo fixture smoke tests** (create bare origin + source repo under a temp `RIGD_HOME`, drive the CLI, assert with raw git). Confirmed live:

- box: up(detached)/ls/down + node_modules symlink; `sync` refuses unpushed (+ `--force` resets); `checkout` roams; `down` warns.
- processes: run (output + exit code + `--json`); spawn (detached, logged); ps/logs/stop; **group-kill of a grandchild**; SIGKILL escalation on a SIGTERM-ignorer; failed-launch detection.
- vcs: commit `--all`/`--add-all` + untracked warning; **abandon→recommit survives `git gc --prune=now`** (the data-loss fix); `commits` shows recovered lineage; push guards (default/empty) + force-with-lease; touch patches a branch with HEAD unmoved + guards.
- **second-opinion pass** (smoke, all green): invalid `--name` rejected + spaced repo dir sanitized; recovery ref provably written after commit; SIGTERM `run` → exit 143 (clean → 0); `touch` finds a branch in a **single-branch clone**; `touch` refuses a symlink + a path resolving outside the box; offline `sync` fails loud; offline `down` **keeps** an unpushed recovery ref while online `down` prunes a pushed one.
- **features pass** (smoke, all green): `up` with no `--base` on a `master`-default repo → `origin/master`; `commit --amend` rewrites HEAD, keeps it 1-ahead, and stamps the pre-amend commit to a recovery ref; `touch --rm` deletes a branch file (and refuses a non-existent one); `run --timeout 1` on `sleep 5` → exit 124 (fast command → 0; `--timeout 0` rejected); **6 parallel `spawn`s keep all 6 box entries** (registry lock holds).

Re-run any check: see §6.

---

## 5. Risk areas — scrutinize these

> **Second-opinion pass (resolved).** A prior review surfaced five issues, all now fixed + smoke-covered:
> 1. **Box ids weren't validated** → a name with a space/`:`/`~` made `refs/rigd/<id>/…` an invalid ref and the (swallowed) write silently no-op'd, leaving loose commits unprotected. Now: ids validated (`--name`) / sanitized (auto-derived), and the recovery-ref writes **hard-fail** instead of `tryGit`.
> 2. **`sync`/`touch`/`checkout` fetched a bare branch** → stale on a swallowed failure, and broken in single-branch clones (the tracking ref never updated). Now: **explicit refspec** (`+refs/heads/<b>:refs/remotes/origin/<b>`) so the tracking ref always lands, and `sync`'s fetch is **required** (fails loud offline).
> 3. **`run` mapped a signal death (`status:null`) to exit 0** → killed/OOM tests looked green. Now: `128 + signum` (+ `signal` in `--json`).
> 4. **`touch` followed symlinks** → `hash-object` deref'd a link and wrote the target's bytes as a normal file. Now: refuses a symlink leaf and any path whose realpath escapes the box.
> 5. **`down` prune trusted local `origin/*` refs** → a stale ref could delete the last durable copy. Now: re-fetch (all branches) + prune first, and **fail closed** (keep all) if the remote is unreachable.


1. **Recovery completeness (accepted limitation).** rigd snapshots on its *own* destructive ops (`sync --force`/`checkout --force`/`down`/`commit --amend`). An agent running **raw history-rewrite inside the box** (`rigd run box -- git reset --hard`) is outside rigd's loop → that work can be lost. Deliberately not solved (it'd mean intercepting every `run` git call); documented as a known edge. The reflog still holds it for ~90 days.
2. **`push --force` — strict, with a leased escape hatch (resolved).** `--force` leases against what *this box* pushed (`box.pushed[branch]`); it fails closed on any branch the box doesn't own and refuses (`stale info`) if a concurrent writer moved the branch. The "too strict for a rebased *checked-out* branch?" question is answered by **`--expect <sha>`**: the caller names the tip it has seen, used as the lease baseline — so it can force-push an unowned branch (e.g. a later box rebasing a PR branch) but a stale `--expect` is still refused (never a bare force; the sha must resolve locally). Tested: clobber-prevention, own-amend re-push, concurrent-writer rejection, and all four `--expect` paths (refuse-without, succeed-with-seen-tip, refuse-stale, reject `--expect` sans `--force`).
3. **Process start-time identity.** `ps -o lstart=` parsed via `Date.parse`, compared to ISO `startedAt` within a 5s tolerance. Confirm this is robust across timezones/DST/locale and on Linux (developed on macOS). Tolerance too loose/tight?
4. **touch edge cases.** Reviewed + hardened: rejects path escapes (`..`/absolute) and symlinks, preserves blob mode (guards against tree/symlink/submodule modes), warns on overwriting differing branch content, checks committer identity, distinguishes offline-fetch from not-found. **Deletions now supported** (`--rm`, must exist on the branch). Still open: a **brand-new executable loses `+x`** (defaults `100644`); **binary** content unverified.
5. **Registry concurrency — resolved.** Writes are atomic (temp + rename) and mutations hold a file lock (load happens inside it), so parallel boxes can't clobber entries or leave a half-written file; a stale lock (crashed holder) is reclaimed after 15s. Residual: two commands on the **same** box at once still race on the box object read far from the write — acceptable for agent use, flag if not.
6. **Protected-branch policy.** push *and* touch refuse the default branch by design (now the *detected* default, not hardcoded `main`). The user's stated intent for `touch` was "any branch on origin" — is refusing the default too strict? Should there be `--allow-protected`?
7. **Deferred by the user:** no shell in `run`/`spawn` (no `&&`/pipes/globs — use `sh -c`). `run` now has an opt-in `--timeout`; without it a command can still block (by design — most runs shouldn't be capped).
8. **Recovery refs** under `refs/rigd/<box>/*`: `down` re-fetches + prunes the ones whose work is already on a remote (fail-closed when offline) and keeps (warns about) unpushed ones, so a removed/reused id is clean. Live boxes still accumulate `abandoned-*` refs across forced resets / amends (by design — safety); no `commits --prune` for a live box yet.

---

## 6. Run & test

```bash
cd ~/Desktop/Projects/rigd
node src/cli.ts --help          # zero-build; needs Node >= 22.6
npm run typecheck               # tsc --noEmit (only dev dep)
```

Smoke pattern (isolated, touches nothing real):
```bash
export RIGD_HOME=/tmp/rigd-test           # sandbox all state
git init --bare /tmp/o.git                 # fake origin
# … create a source repo with a remote, then drive: up → run → commit → push → touch
node src/cli.ts up /path/to/src --base origin/main --name t
```
The git history has one commit per slice; the two `fix(...)` commits are the post-review hardening passes (worth reading the messages).

---

## 7. The ask

Second opinion on: the **recovery-ref design** (§3.3, §5.1) and the **delivery guards** (§3.4, §5.2) above all — that's the part that moves real code to real branches, so correctness there matters most. Everything else is recoverable; a silent lost-commit or a wrong force-push is not.
