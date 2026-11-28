# Sentry CLI (`sentry cli`)

Windows v1.0.2 includes the production CLI frontend and its execution runtime.
Desktop must be open first. No separate Windows Node/pnpm/Git installation or
source checkout is required. Published v1.0.0/v1.0.1 ZIPs lack this frontend;
upgrade using the [installation guide](../setup/distribution.md). Native Desktop
remains deferred. This documentation path is retained for compatibility.

`sentry cli` controls the same running Sentry instance as the Electron Desktop.
It is a frontend only: every command travels a local named pipe to the Desktop
broker (named pipe on Windows, Unix socket on CachyOS), which dispatches through
the shared router to the canonical WSL2 or native CachyOS runtime
(`~/.local/share/sentry`). The CLI never opens the database, never
owns leases and never instantiates harnesses. It can read and change everything the app can (see
[Full access](#full-access-providers-keys-accounts-runtime-and-system)); a stored provider key can be set and
cleared but never read back.

```text
Automation clients / humans
  sentry cli  -->  Electron broker  -->  WSL SentryRuntimeHost
```

## Prerequisites

```powershell
sentry open
```

Desktop must be running first. While it runs, the Environment page shows
`CLI started`, plus the names of connected external clients (for example
`Automation client connected`), or `No external clients`. If Desktop is not running,
`sentry cli` fails deterministically with `SENTRY_DESKTOP_NOT_RUNNING`
(human text points at `sentry open`; `--json` mode returns the code).

Provider keys can be set from the CLI (`provider set`), but only from standard input or a named
environment variable, never from a command argument. The CLI never prints a stored key.

## Machine contract

Always pass `--json`. Then stdout is exactly one JSON document and stderr
carries human diagnostics only. Parse stdout with `JSON.parse`; depend on
`error.code`, never on message text.

Success envelope:

```json
{
  "schemaVersion": 1,
  "command": "run.start",
  "ok": true,
  "data": { "runId": "run_...", "operationId": "dop_...", "status": "running" }
}
```

Error envelope:

```json
{
  "schemaVersion": 1,
  "command": "run.start",
  "ok": false,
  "error": { "code": "PROVIDER_NOT_READY", "message": "..." }
}
```

Exit codes: `0` success; `2` invalid argument; `3` not found; `4` conflict or
retryable; `5` findings present; `6` execution failed; `7` partial; `8`
cancelled; other failures `1`. `SENTRY_DESKTOP_NOT_RUNNING` exits `1`.

## Project and run lifecycle

```powershell
sentry cli capabilities --json
sentry cli project list --json
sentry cli run start proj_... --mode full --agents opencode,deepseek,glm --json
```

Async start returns `runId` + `operationId` plus the persisted initial run
status immediately; the CLI performs no follow-up request, so a later pipe
cut, restart, or timeout can never hide an already-created (possibly paid)
run or invite a duplicate retry. The CLI process may exit and the WSL
runtime keeps owning the run. Poll, then fetch the result:

```powershell
sentry cli run status run_... --json
sentry cli run result run_... --json
```

`run result --json` emits the canonical structured JSON for exactly that run
(decoded from the runtime `runs.exportContent` bytes; no second format).
Pass `--wait` to `run start` to observe the canonical run until it
terminalizes instead of returning early. Targeted runs:

```powershell
sentry cli run start proj_... --mode targeted --paths src/auth,src/api --json
```

CLI-started runs are the same canonical runs as UI-started runs: they appear
in the Desktop run workspace through the existing live updates. A dropped CLI
connection never cancels a run; cancel explicitly with `run cancel`.

## Command reference

```text
capabilities [--json]
project list/add/show/update/delete/revisions/doctor
project findings | export-findings | profile | profile-build
settings show | effort | run-limit | note-limit
models list | update
provider status | set | clear | forget-all | forget-file | persist | detect-binaries
account status | login | logout | cancel | code
runtime status | distros | select | reclaim-space
system info | runs | environment | broker
app language
agent list | agent doctor opencode|deepseek|glm|chatgpt|claude
run start/list/show/status/cancel/result/export
toolchain status | install | remove | custom status|install|remove
```

### Settings: reasoning effort, the run time limit and the note limit

```text
sentry cli settings show
sentry cli settings effort <opencode|deepseek|glm|chatgpt|claude> <level|default>
sentry cli settings run-limit <default|3h|6h|none|90m|12h>
sentry cli settings note-limit <default|5k|20k|none|12000>
```

These read and change the same settings as Desktop (Settings → Providers → Reasoning effort and
Settings → Application → Run time limit and Note length limit); a change made here shows up in Desktop at once and the other way
round. `settings show` lists each agent's reasoning effort (`default` when none is saved) and the
default run time limit with `isDefault`, and the note limit (`noteLimit`: `chars`, `isDefault`, `unlimited`).

- `settings effort` takes the levels that agent's tool accepts: OpenCode and ChatGPT `low`, `medium`,
  `high`; GLM `low`, `medium`, `high`, `xhigh`, `max`; DeepSeek `off`, `low`, `high`, `max`.
  `default` removes the setting. Any other level is refused with `INVALID_ARGUMENT`.
- `settings run-limit` takes `3h` (the default, same as `default`), `6h`, `none` (the longest window,
  7 days) or a custom window from `10m` to `168h`, such as `90m` or `12h`.
- `settings note-limit` sets how long a note for the agents may be (`run start --instructions` and
  `--agent-note`, and the notes fields in Desktop): `default` or `5k` (5,000 characters, the default), `20k`,
  `none` (no limit, up to one million characters) or a number from 500 to 200,000 such as `12000` or `12k`. A
  note longer than the saved limit is refused when the run starts, with `INVALID_ARGUMENT`.
- `settings` changes only these three settings. Models, provider modes, endpoints and keys are changed with
  `provider set` (below).
- `run list` and `run status` report each run's `depth` (`fast` or `full`) and `timeLimitMs`, and
  `run list` and `project findings` mark fast runs with `FAST`.
- `capabilities` reports `features.settings: true`, `features.models: true` and `features.runDepth: true`.

### Full access: providers, keys, accounts, runtime and system

The CLI can read and change everything Desktop can. These commands mirror Settings → Providers, the account
sign-ins, Settings → Environment and the runtime.

```text
sentry cli provider status
sentry cli provider set <NAME> (--value <text> | --stdin | --env <VARIABLE>)
sentry cli provider clear <NAME>
sentry cli provider forget-all | forget-file | persist | detect-binaries
sentry cli account status|login|logout|cancel <openai|claude>
sentry cli account code claude <code>
sentry cli runtime status | distros | select <distro> | reclaim-space
sentry cli system info | runs | environment | broker
sentry cli app language <en|bg>
sentry cli toolchain custom install <name> --command "<command>" [--path-entries a,b]
```

- **`provider status`** lists every setting Desktop manages and whether it is set. A plain preference (a model id,
  a provider mode, an endpoint) shows its value; a key or token shows only that it is set.
- **`provider set <NAME>`** saves a setting. `<NAME>` is a managed setting such as `SENTRY_GLM_MODEL`,
  `SENTRY_OPENCODE_PROVIDER`, `SENTRY_ANTHROPIC_AUTH`, `ANTHROPIC_BASE_URL` or `DEEPSEEK_API_KEY`; Desktop refuses
  any other name. A plain preference may be given with `--value`. **A key or token never goes on the command line**
  (it would stay in shell history and process lists): pass it with `--stdin`
  (`echo "<key>" | sentry cli provider set DEEPSEEK_API_KEY --stdin`) or `--env <VARIABLE>`
  (`sentry cli provider set OPENAI_API_KEY --env MY_OPENAI_KEY`). The parser refuses `--value` for a secret.
- **Write-only keys.** A key can be set, replaced and cleared, and `provider status` says only whether one is set.
  No command returns a stored key, and Desktop never shows one either.
- **`provider clear <NAME>`** removes one setting. `forget-all` removes every stored credential, `forget-file`
  removes the credential file, `persist` saves the current session's credentials, and `detect-binaries` finds the
  agent programs.
- **`account`** drives the ChatGPT and Claude account sign-ins: `login` prints the sign-in link, and
  `account code claude <code>` finishes the Claude sign-in with the code the page shows.
- **`runtime`** shows the runtime, lists and selects the WSL distro, and starts disk reclamation (it asks Windows
  for permission and refuses while runs are active). **`system`** shows application info, active runs, the
  environment check and the CLI broker status. **`app language`** sets the interface language.
- There is no extra confirmation: the commands run as typed, including `provider forget-all`. `project delete` and
  `toolchain custom remove` keep their `--yes`.
- Not available over the CLI: native Save As dialogs and folder pickers (use `--out` and `export-content`), and
  switching the CLI broker itself off (it would cut the connection that asked).

**Trust.** The named pipe has no password: any process running as your Windows user can connect. With full
access, such a process can set, replace or clear your provider keys, install custom add-ons and start runs. The
**Local CLI Broker** switch in Settings → Application is the control: leave it off when you are not scripting.

### Models: the list the model picker uses

```text
sentry cli models list [--agent opencode|deepseek|glm|chatgpt|claude] [--json]
sentry cli models update [--json]
```

`models list` prints the model list Desktop's model picker shows (Settings → Providers): for each provider the
exact model ids, names, context size and release date. `--agent` keeps only that agent's provider. `models
update` fetches the public model catalog (models.dev) now, stores it and reports the model ids that were not in
the list before (`added`). The list is only a help for choosing: an id that is in no list can still be saved in
Desktop as a custom model id, and a model is still chosen in Desktop, not from the command line.

### Secrets check

`run start ... --instructions "text"` sends one note to every agent, as the **Notes for the agents** box
does in the app; `--agent-note opencode="text"` (repeatable, one per agent that is in `--agents`) gives a
single agent a note of its own on top of it, and an agent never sees another agent's note. Up to 5000
characters each. The notes are saved with the run and appear in findings exports as "User description /
note". A re-test run takes none.

`run start ... --no-secrets` turns off each agent's "Secrets in code" check for that run: no search
is made, no secrets light is shown, and the run records `secretsCheck: false` in its safeguards.
Left out, every ordinary production run includes the check (it adds about a minute or two per
agent). It does not apply to `--retest` runs, which never have it. `--depth fast --no-secrets` is the
shortest run.

### Exporting findings

```text
sentry cli project export-findings proj_ID --format markdown --revision rev_ID --out report.md
sentry cli project export-findings proj_ID --format json --run run_ID --out findings.json
sentry cli project export-findings proj_ID --format text --findings run_ID:find_ID,... --out findings.txt
```

- Choose exactly one of `--findings <run-id>:<finding-id>,...` (up to 500), `--run <run-id>` or
  `--revision <rev-id>,...` (up to 50; simulation runs are left out).
- Every format writes one file to `--out`: `markdown` (.md, a readable report), `json` (.json,
  structured data with every finding's severity, location, steps and evidence) or `text` (.txt,
  plain text with no markup).
- The files are built from what the agents reported, with no AI. The output is deterministic: the
  same findings give the same files, ordered by severity. Review each one before acting on it.
- `capabilities` reports `features.findingsExport: true`.

### Target suggestions, toolchain needs and custom add-ons

```text
sentry cli project suggest-targets proj_ID
sentry cli project toolchain-needs proj_ID
sentry cli project toolchain-selection proj_ID
sentry cli project toolchain-assess proj_ID [--agents opencode,deepseek,glm,chatgpt,claude]
sentry cli toolchain custom status
sentry cli toolchain custom remove NAME --yes
```

- `suggest-targets` lists the paths Sentry suggests for a targeted run (`run start --mode targeted --paths ...`).
- `toolchain-needs` shows what the toolchain-needs analysis found, and `toolchain-selection` which toolchains a
  run on the project would be given. Both only read.
- `toolchain-assess` asks the agents which toolchains the project needs, like the **Setup** tab's button. It uses
  provider budget, so it takes `--agents` like `profile-build`.
- `toolchain custom status` lists the custom add-ons, and `toolchain custom remove` deletes one (`--yes` is
  required). Installing a custom add-on is only possible in the app: it runs a shell command the caller
  supplies, so Desktop does not accept it from the CLI.
- `capabilities` reports `features.suggestTargets`, `toolchainNeeds`, `customAddons` and `runNotes`.

### Re-testing earlier findings, profiles, toolchains

```text
sentry cli project findings proj_ID
sentry cli run start proj_ID --retest run_ID:find_ID[,run_ID:find_ID...] [--retest-with reporter|all] [--agents ...] --wait
sentry cli run start proj_ID --mode full --agents chatgpt --profile --tools
sentry cli project profile proj_ID
sentry cli project profile-build proj_ID [--agents opencode,glm]
sentry cli toolchain status
sentry cli toolchain install <pack-id> <version>
```

- `--retest` re-tests up to 12 findings from earlier runs on the **current**
  revision. By default each finding goes to the agent that reported it
  (`--retest-with all` gives every finding to every chosen agent). A retest
  stores no findings of its own; `project findings` lists, per retest run, each
  earlier finding as `PASSED (resolved)`, `NOT PASSED (still there)` or `COULD
NOT COMPLETE`, with the agent's reason (`--json` carries `verdict`:
  `no_longer_reproduces`, `still_reproduces`, `cannot_tell`).
- Omitting `--agents` means all five agents: OpenCode, DeepSeek, GLM, ChatGPT
  and Claude. ChatGPT works with an API key or a signed-in ChatGPT account,
  Claude with an Anthropic API key or a signed-in Claude account.
- `--profile` hands each agent its own project notes, `--tools` allows
  toolchain downloads, `--revision <rev-id>` runs on a chosen revision.
- A custom add-on is installed with `toolchain custom install <name> --command "<command>"`. It runs that
  command in the Linux runtime, so treat it like running the command yourself.

`project add` accepts normal Windows paths (`C:\Projects\SampleApp`); the
Desktop service translates them to WSL paths. `project delete` keeps the
`--yes` confirmation. `run export` materializes broker bytes at `--out
<path>`; use `run result --json` for stdout JSON.

## Command examples

These are individual examples, not a script to run from top to bottom. Replace
`proj_ID` and `run_ID` with actual IDs from JSON responses and choose an existing
source folder. Run-start commands execute real agents and may incur provider
charges. Configure providers in Desktop first. Stop active work before project
updates or deletion; deletion removes managed history and needs `--yes`.

### Readiness and project management

```powershell
sentry cli capabilities --json
sentry cli agent list --json
sentry cli agent doctor opencode --json
sentry cli agent doctor deepseek --json
sentry cli agent doctor glm --json
sentry cli project add "C:\Projects\SampleApp" --json
sentry cli project list --json
sentry cli project show proj_ID --json
sentry cli project revisions proj_ID --json
sentry cli project doctor proj_ID --json
sentry cli project update proj_ID "C:\Projects\SampleApp" --json
```

### Full and Targeted QA

Choose one start example. Async start returns `data.runId`; save it before polling
and do not retry a start blindly after an uncertain response.

```powershell
sentry cli run start proj_ID --mode full --agents opencode,deepseek,glm --json
sentry cli run start proj_ID --mode targeted --agents deepseek --paths src/auth,src/api --json
sentry cli run start proj_ID --mode full --agents opencode --wait --timeout-ms 1800000 --json
sentry cli run start proj_ID --mode full --agents opencode,glm --web --json
sentry cli run list proj_ID --json
sentry cli run show run_ID --json
sentry cli run status run_ID --json
```

### Dependency installs and web access

Agents install the project's dependencies (with its own package manager and
lockfile) before running build, lint, typecheck and tests. Installs always work
and reach package registries only (npm, PyPI, crates.io, Go, RubyGems, Maven,
NuGet, Packagist, GitHub release archives); every other host stays blocked.

General web access (agent web fetch/search for docs and advisories) is off by
default. Pass `--web` to `run start` to enable it for that run only; the Desktop
start dialog has the same "Allow web access" checkbox. DeepSeek has no web
tools, so the flag does not change it.

### Results and exports

Wait for a terminal run before retrieving its result or exports. The example
creates an output directory under the current user's Documents folder.

```powershell
$reportDirectory = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Sentry Reports'
New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
sentry cli run result run_ID --json
sentry cli run export run_ID --format json --out (Join-Path $reportDirectory 'run-result.json') --json
sentry cli run export run_ID --format log --out (Join-Path $reportDirectory 'run-result.log') --json
```

### Explicit cancellation or project removal

Choose cancellation only for a run you intend to stop. Project deletion is a
separate operation; it preserves the original source folder but deletes Sentry's
managed project data and history.

```powershell
sentry cli run cancel run_ID --json
sentry cli project delete proj_ID --yes --json
```

## Command parity

A. Canonical through the broker: capabilities, agent list/doctor, project
add/list/show/update/delete/revisions/doctor, run
start/list/show/status/cancel/result/export, plus system/runtime status reads.

B. Added to the canonical runtime for this interface: `projects.delete`
(with `--yes` preserved), the `runs:export-content` channel, and the
`cli:status` channel behind the Environment indicator.

C. Development-only or retired (production CLI rejects them with
`INVALID_ARGUMENT`; rerun with `SENTRY_CLI_TRANSPORT=direct` only for
deterministic local development):

```text
run simulate ......... FAKE harness runs (development only).
doctor storage/cleanup/config .. Windows-local inspection; the data root now
   lives in WSL, so use the Desktop Environment page instead.
```

Nothing silently falls back to the old Windows database.

## Protocol (for integrators)

Windows uses the named pipe `\\.\pipe\sentry-cli-v1-<scope>`, where
`<scope>` is a stable hash of the local launcher home (no usernames, no
network listeners). Framed NDJSON, protocol version 1, bounded messages.

Handshake:

```json
{
  "type": "hello",
  "protocolVersion": 1,
  "client": { "type": "cli", "name": "Automation client", "version": "0.1.0" }
}
```

The broker replies with a `welcome` carrying the product version. Requests
are `{ "type": "request", "id", "command", "payload" }`; responses
carry `ok` plus `result` or a coded `error`. Provider-secret and admin
channels (`providers:save/clear/*`, `runtime:select-distro`) are rejected
with `CLI_COMMAND_FORBIDDEN`; external clients only reach the operational
allowlist.

## Capabilities: production truth

`features.fakeRunSimulation` stays `true` for contract history: it describes
the development/direct transport, not production. Automation clients must consult
`productionCommands` to decide what production `sentry cli` supports:

```json
{
  "cliContractVersion": 1,
  "productionCommands": {
    "runSimulation": false,
    "realRunExecution": true,
    "runResult": true,
    "runExport": true
  }
}
```

The CLI contract version stays 1; all new fields are additive and optional.

## Run timeouts

`run start --timeout-ms <ms>` (integer, 1000–604800000) sets the run's time
window for that run and propagates canonically:
CLI parser → frontend → Desktop `runs:start` → WSL `runs.start` →
RunCoordinator execution safeguards. Omitted uses the default chosen in
Settings → Application (3 hours, 6 hours, No limit or a custom value); with nothing
chosen that is **3 hours**. The window is a ceiling, not a target: a run ends
when its work is done. It also decides which extra passes still have time (a
second pass needs 40% of the window left, deepening 50% and the hazard sweep
30%), so a window shorter than about an hour quietly drops some of them.
"No limit" is the longest window, 7 days. Out-of-range values fail with
`INVALID_ARGUMENT` at the parser; nothing is silently ignored.

## Run depth

`run start --depth fast|full` chooses how many checks the agents plan. **Full**
(the default, and what runs did before) plans about one check per 25 minutes of the
time window, up to 8 (6 in the default 3-hour window); **fast** plans at most 2.
Full also makes extra passes after its checks (second pass on undecided checks,
deepening and hazard sweep). Fast skips the deepening round and the hazard sweep
(its second pass still runs), so it is much shorter: in one measured fast run
those two extras were about 55% of a 36-minute run. Every run also adds a
"Secrets in code" check for each agent.
The depth is recorded on the run and shown next to it in Desktop. `--depth`
does not apply to `--retest` runs, which have their own fixed checks.
`capabilities` reports `features.runDepth: true` when the broker supports it.

## Client identity

An automation client should identify itself so Desktop shows `Automation client connected` while a
command is active. Supported mechanism (documented, tested, no secrets):

```powershell
$env:SENTRY_CLI_CLIENT_NAME = 'Automation client'
$env:SENTRY_CLI_CLIENT_VERSION = '0.1.0'
sentry cli run status run_... --json
```

Names are informational identity only, never authentication: they are
truncated to 100/50 characters, extra handshake fields are ignored, and
nameless handshakes are rejected. Never put secrets in client metadata.

## Named-pipe security model

Sentry itself creates no TCP listener. The CLI broker uses a Windows
named pipe. Windows may provide remote named-pipe semantics depending
on system services and ACL configuration; this implementation does not install a
custom DACL that explicitly denies remote identities.

The current trust boundary assumes the client and Sentry run under the
same Windows user. Security additionally relies on the explicit command
allowlist, strict payload validation, the Local CLI Broker switch, and the fact
that no command returns a stored provider secret (keys are write-only through
the CLI and are read from standard input or an environment variable, never from
an argument). Because the CLI has full access, a same-user process that can reach
the pipe can set, replace or clear provider keys; keep the broker off when you
do not need it.

Preserved facts: client names are informational identity, never
authentication; the pipe scope hash is not authentication; same-user
processes are inside the Beta trust boundary. No current-user-only ACL,
session-only access, LAN-impossible, or remote-impossible behavior is
claimed, because the implementation does not explicitly enforce it. No
handshake secret is added: a same-user-readable secret would not
meaningfully improve this threat model, and no native ACL dependency is
introduced for this cleanup.
See [Named Pipe Security and Access Rights](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights).

## Size limits

All IPC bounds are UTF-8 bytes (never JS character counts). The external
CLI broker allows 256 KiB per request and 32 MiB per response/line, but the
effective bound for run exports is set by the lower WSL runtime transport,
whose NDJSON lines are capped at 8 MiB:

```text
RunExporter artifact
  -> base64 (4/3 expansion, JSON-safe alphabet)
  -> runtime RPC response line (max 8 MiB)
  -> WslRuntimeClient -> Desktop service -> CLI broker (max 32 MiB)
  -> SentryDesktopClient -> client JSON
```

Canonical exports up to 6,000,000 raw bytes are proven to fit (exactly
8,000,000 base64 chars plus framing stays below the 8 MiB line cap); the
runtime refuses anything larger with `EXPORT_TOO_LARGE` (exit 4) before
bytes are materialized. Desktop Export with Save As uses the same
`runs.exportContent` bytes and therefore shares the same deterministic
bound — it does not bypass it. `RESPONSE_TOO_LARGE` remains the outer
broker-level guard. An oversized frame on the runtime transport fails
exactly the affected request instead of hanging until timeout; oversize
notifications are dropped as hints and reconciled by polling. JSON is never
silently truncated.

## Public error codes

Automation branches on `error.code` only. Stable across
WSL runtime → Desktop service → router → broker → CLI:
`PROJECT_NOT_FOUND`, `RUN_NOT_FOUND`, `RUN_NOT_COMPLETE`, `ISSUE_NOT_FOUND`,
`PROVIDER_NOT_READY`, `ACTIVE_RUN_EXISTS`, `PROJECT_LOCKED`,
`CLI_COMMAND_FORBIDDEN`, `SENTRY_DESKTOP_NOT_RUNNING`, `RESPONSE_TOO_LARGE`,
`EXPORT_TOO_LARGE`, `RUNTIME_MESSAGE_TOO_LARGE`,
`PROTOCOL_VERSION_MISMATCH`, `RUN_MAY_HAVE_STARTED`, plus the historical
harness codes. Unknown future codes collapse to `INTERNAL_ERROR`; messages
are human diagnostics and must not be parsed.

## Development transport warning

`SENTRY_CLI_TRANSPORT=direct` executes against Windows-local state with its
own database and harness construction. It does not represent Desktop state,
may use Windows-local data, is not supported for external automation, and must not be used
as production automation.
