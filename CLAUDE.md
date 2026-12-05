# Sentry

Local-first AI QA desktop app. Several AI agents each investigate the same immutable snapshot of a project on
their own; their findings are never merged or ranked. See [README.md](README.md) for the product and
[docs/architecture](docs/architecture/README.md) for the design.

## Layout

pnpm workspace with Turborepo, TypeScript, Node 22 and pnpm 9.12.3.

- `apps/desktop`: Electron app (main, preload, React renderer).
- `apps/runtime`: Linux runtime (runs inside WSL2 on Windows) that owns projects, runs and agents.
- `apps/cli`: `sentry cli`, drives the running Desktop and prints JSON.
- `packages/domain`, `packages/schemas`, `packages/shared`: core types, zod schemas and helpers.
- `packages/run-engine`, `packages/evidence-pipeline`: run orchestration and the QA pipeline every agent uses.
- `packages/harness-protocol`: the adapter contract. One harness package per way of running an agent:
  - `harness-opencode`: OpenCode and ChatGPT.
  - `harness-deepseek`: DeepSeek.
  - `harness-claude-code`: the Claude and GLM agents, both on the Claude Code CLI. What differs between
    them (error-code prefix, credentials, endpoint rules, settings) is in `src/profile.ts`; everything else is
    shared.
- `packages/persistence`, `project-manager`, `snapshot-engine`, `workspace-factory`: local storage and project
  copies.
- `docs/adr`: architecture decisions. Read the relevant one before changing a boundary.

## Working here

- Branch from `dev`; pull requests go into `dev` ([branching](docs/development/branching.md)).
- Checks: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm repository:check`
  ([testing](docs/development/testing.md)).
- Sandbox and systemd tests need Linux (WSL2 with systemd, bubblewrap and socat); on Windows they are skipped.
- Tests never call real AI providers: those runs cost money.
- Stored error codes (`CLAUDE_*`, `GLM_*`, `GLM_CLAUDE_*`, ...) and adapter ids are read by saved runs, the CLI
  contract and the Desktop. Don't rename them.
- `no-explicit-any` is an error; prefer `unknown` and narrow.

## Agent notes

`.superharness/` holds local working notes (handoff, ledger, task status). It is ignored by Git and
`pnpm repository:check` fails if it is tracked. Keep the notes up to date before stopping; never commit them.
