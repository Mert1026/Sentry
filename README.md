# Sentry

Sentry is a local-first AI QA desktop application. Several AI agents each
investigate the same immutable snapshot of your project on their own and report
findings, evidence, token usage and a persistent run history. Findings are never
merged or ranked across agents, so you can compare what each one found.

**Stable release:** [Sentry v2.0.5 — Windows](https://github.com/Mert1026/Sentry/releases/tag/v2.0.5)
for **Windows 11 x64 with WSL2** (Ubuntu preferred). The ZIP is unsigned and uses an
online Linux runtime bootstrap. Native Linux Desktop is deferred.
Version 2.0 removes the 1.x merge, verification and issue features and keeps your
Full and Targeted runs. Already on 2.0.1? See [Updating from 2.0.1](#updating-from-201).
What changed: [What's new](#whats-new).

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Install and start](#install-and-start)
- [Configuration](#configuration)
- [Run QA](#run-qa)
- [Re-test earlier findings](#re-test-earlier-findings)
- [Toolchains](#toolchains)
- [CLI automation](#cli-automation)
- [Security and recovery](#security-and-recovery)
- [What's new](#whats-new)
- [Updating from 2.0.1](#updating-from-201)
- [Documentation and development](#documentation-and-development)

## Features

| Area                 | What it does                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Independent agents   | OpenCode, DeepSeek, GLM (through Claude Code), ChatGPT and Claude, all by default. Each agent works alone on the same snapshot.         |
| Run modes            | Full QA for the whole project, or Targeted QA for chosen paths.                                                                         |
| Evidence             | Findings with evidence, token usage and exports as JSON or log files.                                                                   |
| Findings by revision | Browse what every agent reported in every run, per project revision. Nothing is merged or matched between runs.                         |
| Export findings      | Save picked findings (or a whole revision) as one Markdown (.md), JSON (.json) or plain text (.txt) file. No AI, nothing sent anywhere. |
| Re-test              | Pick findings from an older revision and check, on the current one, whether each is resolved and why not if it is not.                  |
| Project profile      | Optional per-agent orientation notes for a project, labelled unverified and never containing past findings.                             |
| Toolchains           | A library of 59 host-side installable packs in six groups, plus custom add-ons.                                                         |
| CLI                  | A packaged `sentry cli` that drives the running Desktop with machine-readable JSON.                                                     |
| Languages            | The interface is available in English and Bulgarian (Settings → Application).                                                           |
| Local-first          | Projects and history stay on your machine; the original source folder is never changed.                                                 |

## Requirements

- Windows 11 x64 with WSL2 (Ubuntu preferred).
- Windows Node, pnpm and Git are **not** required for the packaged Desktop.
- Inside WSL: standalone Linux Node >=22, pnpm **9.12.3**, systemd user services,
  bubblewrap and socat. Prerequisites can need manual administrator actions and a reboot.
- Provider accounts for the agents you want to use. Third-party accounts and
  provider charges may apply.

There is no automatic updater, and the setup wizard and ZIP are unsigned. To move to a newer release, download
its ZIP and `.sha256` file and run `sentry update <archive.zip>`.

## Install and start

The [Release page](https://github.com/Mert1026/Sentry/releases/latest) has one download per computer, each with a
`.sha256` checksum:

| Your computer                        | Download                                                      |
| ------------------------------------ | ------------------------------------------------------------- |
| Windows 11, Sentry not installed yet | `Sentry-<version>-windows-x64.zip` (setup wizard and guide)   |
| Windows 11, Sentry already installed | `sentry-<version>-<id>-windows-x64.zip` (the update file)     |
| Mac with Apple Silicon (beta)        | `Sentry-<version>-macos-arm64-beta.zip` (app and setup guide) |

**Easiest on a new Windows computer:** unzip `Sentry-<version>-windows-x64.zip` and double-click the
`SentrySetup-…-windows-x64.exe` inside. It installs WSL2, Ubuntu, the Linux tools, the Sentry runtime and the
agents' tools, in English or Bulgarian, continues by itself after a restart, and comes with a full uninstaller. We
recommend preparing WSL and Ubuntu by hand first; see chapter 2 of the user guide in the same download's `Guide`
folder ([English](docs/guide/Sentry-guide-windows-x64-en.pdf) ·
[Български](docs/guide/Sentry-guide-windows-x64-bg.pdf)).

**On a Mac (beta):** unzip `Sentry-<version>-macos-arm64-beta.zip` and follow the setup guide in its `Guide` folder
([English](docs/guide/Sentry-guide-macos-arm64-en.pdf) · [Български](docs/guide/Sentry-guide-macos-arm64-bg.pdf)).

**Or install the Windows ZIP by hand.** Download the update file `sentry-<version>-<id>-windows-x64.zip` and its
`.sha256` file from the Release page.
[Verify the checksum and extract into a new directory](docs/setup/distribution.md),
then run from the extracted archive:

```powershell
.\sentry.ps1 version
.\sentry.ps1 setup -Distro Ubuntu
.\sentry.ps1 tools -Distro Ubuntu
.\sentry.ps1 open
```

Successful setup registers the per-user command. In a new PowerShell or Command
Prompt window use `sentry open`, `sentry stop`, `sentry status`, `sentry doctor` or
`sentry version` from any folder. Keep the extracted archive in place; after moving
it, run `.\sentry.ps1 register-command` there.

More detail: [getting started](docs/getting-started.md) and the
[installation and maintenance guide](docs/setup/distribution.md).

## Updating from 2.0.4

There is no automatic updater. Finish or cancel active runs, then download the update file
`sentry-2.0.5-0c6403a65b49-windows-x64.zip` and its `.sha256` file from the
[v2.0.5 Release page](https://github.com/Mert1026/Sentry/releases/tag/v2.0.5) into one folder and run
`sentry update <path-to-the-zip>`: it verifies the ZIP, backs up your data and sets up the new version. Your
projects, runs, history and provider settings are kept (no database migration). Afterwards check `sentry version`
shows 2.0.5. Updating from 2.0.3 or earlier: first reach 2.0.4 with the [v2.0.4 notes](docs/releases/v2.0.4.md).
Full steps: [release notes](docs/releases/v2.0.5.md#updating-from-v204).

## Configuration

1. **Settings → Providers**: add the credentials for the agents you will use.
   Credentials use OS-backed encryption; there is no plaintext fallback.
   Each agent card also has a **Reasoning effort** choice (how hard the model thinks; higher
   usually finds more but takes longer and costs more). The levels offered are the ones that
   agent's tool accepts, and **Default** leaves it to the provider.
   **Settings → Runtime** sets the default **run time limit** for every run: 3 hours (default),
   6 hours, No limit or a custom value.
2. **Environment**: check readiness. Diagnostics never make paid calls, and a
   ready state does not guarantee account credit or provider acceptance.
3. **Settings → Application**: theme, interface language (English or Bulgarian),
   local CLI and developer diagnostics. Agent messages stay in their original language.
4. **Settings → Toolchains** (optional): install language runtimes and tools, see
   [Toolchains](#toolchains).

| Agent    | Harness     | Default in runs | Credentials                                     |
| -------- | ----------- | --------------- | ----------------------------------------------- |
| OpenCode | OpenCode    | yes             | OpenCode / OpenRouter provider settings         |
| DeepSeek | DeepSeek    | yes             | DeepSeek API key                                |
| GLM      | Claude Code | yes             | Z.AI GLM token                                  |
| ChatGPT  | OpenCode    | yes             | API key or a signed-in ChatGPT account          |
| Claude   | Claude Code | yes             | Anthropic API key or a signed-in Claude account |

Optional per-run settings: **Allow web access** and **Allow tool and SDK downloads**.
Package registries (npm, PyPI, crates.io, Go, RubyGems, Maven, NuGet, Packagist) are
always reachable for dependency installs; every other host stays blocked unless you
allow it for that run.

## Run QA

1. Add a project. Sentry creates a managed copy and an immutable revision and leaves
   the original folder untouched. New imports skip common generated caches and
   environments; see [project imports](docs/setup/distribution.md#project-imports).
2. Choose the agents and the **run depth** (**Fast** plans fewer checks, **Full** is the usual
   depth), then start **Full QA**, or **Targeted QA** with project-relative paths.
   Optionally use the project profile and choose the revision to run.
3. Watch the run, open an agent to see its stages, findings and evidence, and export
   JSON or logs when it ends.
4. Cancel active work and wait for it to settle before shutdown or maintenance.

Project removal confirms deletion of the managed data and history and keeps the
imported original. Optional WSL disk reclamation needs confirmation and administrator
consent; the space returned to Windows varies.

## Secrets light

Each QA run also makes every agent search the project for hard-coded secrets. The agent's box on the
run page shows a light: red when secrets were found, green when it searched and found none, amber
when it could not check fully. Open the agent's **Overview** for its explanation: it names places and
kinds only, never the values, and Sentry removes known secret formats from agent text before storing
it. A secret an agent found should be treated as exposed and rotated. To skip the search (a shorter run by
a minute or two per agent), turn off **Check for secrets** in the run options, or use
`run start --no-secrets`; the run then shows no secrets light. The light is the agent's
report, not a guarantee: no light means that agent did not report on the check.

## Re-test earlier findings

In **Findings by revision** on the project page, choose an older revision, tick its
findings (up to 12) and re-test them on the **current** revision. Each finding becomes
one check for the agent that reported it, or for all chosen agents.

The run's **Re-test** tab lists every finding with one of three answers:

- **Passed**: the agent re-ran it and it no longer reproduces (resolved).
- **Not passed**: it still reproduces, with the reason.
- **Could not complete**: the agent could not tell; this should be rare.

A re-test adds no findings of its own and never changes the original finding.
It uses provider budget.

## Toolchains

**Settings → Toolchains** installs tools on the host, into a Sentry-managed folder with
one folder per version. Agents never install them. The library has 59 packs in six
groups: languages, package managers, build tools, QA and security tools,
infrastructure, and databases and services. The page has search and an
"installed only" filter, and **custom add-ons** let you install a program with your
own shell command.

Each run uses the version the project asks for (for example `global.json`, `go.mod`,
`.nvmrc`, `.python-version`, `rust-toolchain`) and falls back to the newest installed
version. The project page shows what its files ask for, what is installed and what a
run would use, and lets agents suggest which toolchains a project needs. Nothing
installs until you press Install.

## CLI automation

Keep Desktop open. The packaged CLI uses the same projects, runs and results and
needs no Windows Node installation. Always pass `--json` for automation:

```powershell
sentry cli capabilities --json
sentry cli project list --json
sentry cli run start proj_ID --mode full --agents opencode,deepseek,glm --json
sentry cli run status run_ID --json
sentry cli run result run_ID --json
```

Newer commands:

```powershell
sentry cli project findings proj_ID --json
sentry cli run start proj_ID --retest run_ID:finding_ID --wait --json
sentry cli run start proj_ID --mode full --agents chatgpt --profile --tools --json
sentry cli project profile proj_ID --json
sentry cli toolchain status --json
sentry cli run start proj_ID --mode full --depth fast --json
sentry cli settings show --json
sentry cli settings run-limit 6h --json
sentry cli settings effort glm high --json
```

Replace `proj_ID`, `run_ID` and `finding_ID` with real IDs. See the
[complete CLI reference](docs/beta/cli.md) for exit codes, the error contract,
exports, cancellation and the protocol. Published v1.0.0 and v1.0.1 archives lack the
CLI frontend; use the
[update instructions](docs/setup/distribution.md#explicit-release-upgrade-repair-and-source-beta-migration).

## Security and recovery

Projects and history stay local, but the agents you select send relevant source and
evidence to their providers. Assess provider policies before importing confidential
code. Model output is untrusted and QA cannot guarantee every defect is found.
Never share provider keys, profile databases, credential stores or unreviewed logs.

Read the [threat model](docs/security/V1_THREAT_MODEL.md), the
[maintenance boundary](docs/security/wsl-maintenance.md) and the
[recovery policy](docs/releases/v1-recovery-policy-decision.md).
The original beta executable is not an approved credential downgrade target.

## What's new

### 2.0.5

- **Setup wizard (`SentrySetup.exe`):** a click-through installer in English or Bulgarian that installs everything,
  including WSL2 and Ubuntu, continues after a restart, and has a full uninstaller that never removes an Ubuntu or
  WSL you installed yourself.
- **Show more** opens the agent's whole current step in a dialog, with a Copy button.
- **All five agents are the default**, also for `sentry cli run start` without `--agents`.
- A **user guide** with annotated screenshots, in [English](docs/guide/Sentry-guide-windows-x64-en.pdf) and
  [Bulgarian](docs/guide/Sentry-guide-windows-x64-bg.pdf), and a macOS setup guide (beta) in
  [English](docs/guide/Sentry-guide-macos-arm64-en.pdf) and [Bulgarian](docs/guide/Sentry-guide-macos-arm64-bg.pdf).

### 2.0.4

- **Sharper investigations:** risk-ordered, narrow checks built from the source, critical flows explored end to
  end, and a traced root cause on every reproduced defect.
- **Stop extra rounds when idle** (Settings → Providers, per agent): the extra rounds end once two turns in a row
  find nothing new, saving time and provider usage.
- **Claude and GLM** install dependencies outside the sandbox-protected project folder, and long Claude runs hold
  up better.
- A **dashboard** with workspace statistics and a 14-day run chart; clearer run stages, live line and Start QA
  dialog; **Stopping run…** after a cancel; more Bulgarian.

### 2.0.3

- **The CLI has full access to the app:** `provider`, `account`, `runtime`, `system`, `app language` and
  `toolchain custom install` commands read and change what Desktop can. Keys are write-only and never go on the
  command line. The CLI broker has no password, so keep the **Local CLI Broker** switch off when you are not
  scripting. See the [CLI reference](docs/beta/cli.md).

### 2.0.2

- **Claude** as a fifth, opt-in agent (Anthropic API key or Claude account), with its own model and effort.
- **Notes for the agents** before a run, with a note length limit in Settings → Application.
- **Secrets check** on every run (on by default), and a managed **headless browser** for web checks.
- **Model picker** with an Update list button and your own model id; agent cards show the model you chose.
- **`sentry update <archive.zip>`** installs a ZIP you downloaded, after checking it, with a backup first.
- **Settings → Application** holds the run time limit and the note length limit, and a button that saves the
  CLI command reference as a Markdown file. New CLI commands: `settings note-limit`, `models list`,
  `models update`.
- A redesigned **Providers** page, a sidebar that opens and closes from an edge tab, and a more structured run
  page. Fixes from QA runs on Sentry's own code; see the [changelog](CHANGELOG.md).

### 2.0.1

- **Run depth:** choose Fast (at most 3 planned checks) or Full when starting a run, in the app or
  with `run start --depth fast|full`.
- **Run time limit:** Settings → Runtime sets the window every run gets: 3 hours (default),
  6 hours, No limit (7 days) or a custom value.
- **Reasoning effort per agent** in Settings → Providers, shown on the Environment page and on
  the project page's agent cards.
- **CLI:** `settings show`, `settings effort` and `settings run-limit`; run output reports depth and
  time limit; `capabilities` reports `settings` and `runDepth`; the help lists every command.
- **Fixes:** symlink targets with a backslash are copied exactly on Linux and macOS; finding
  titles can no longer forge lines in the log export; a malformed artifact path is refused
  before its database row is deleted.
- More Bulgarian translations and small run-page tweaks.

### 2.0.0

- Re-test of earlier findings with Passed / Not passed / Could not complete answers.
- Findings by revision, a project profile with per-agent notes, and export of findings as Markdown, JSON or plain text.
- Toolchain library of 59 packs, version detection per project, and custom add-ons.
- ChatGPT as an opt-in agent.
- CLI parity for re-test, findings, profile, toolchains and ChatGPT.
- Bulgarian interface translations covering statuses and generated text.
- Containment and path-safety fixes for project copies and recovery.

The full list is in the [changelog](CHANGELOG.md).

## Documentation and development

- [Documentation index](docs/README.md)
- [Troubleshooting](docs/beta/troubleshooting.md)
- [CLI reference and automation](docs/beta/cli.md)
- [Contributing and development](CONTRIBUTING.md)
- [Architecture](docs/architecture/README.md) and [decision records](docs/adr/0001-monorepo.md)
- [Stable notes](docs/releases/v2.0.3.md) and [changelog](CHANGELOG.md)
- [Testing](docs/development/testing.md), [release procedure](docs/releases/RELEASE_CHECKLIST.md)
  and [branching policy](docs/development/branching.md)
- [Historical reports and failed-test evidence](docs/history.md)

Development uses `dev` as the integration branch and `main` for releases.
See [LICENSE](LICENSE).
