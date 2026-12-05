import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  createFindingId,
  createHarnessEventId,
  createInvestigationHypothesisId,
  createInvestigationPlanId,
  createOperationId,
  nowIsoTimestamp,
  dependencyCacheEnvironment,
  webAccessEnabled,
  CLAUDE_SANDBOX_PLACEHOLDER_NOTE,
  CLAUDE_SANDBOX_INSTALL_NOTE,
  allowedAgentHosts,
  toolDownloadsEnabled,
  withToolchains,
  type AgentRunId,
  type OperationId,
  type ToolchainSetup,
  describePlanRejection,
  describeSchemaIssues,
  parseAgentEffort,
} from '@qa/shared';
import {
  limitPhase,
  investigateChecks,
  listHazardCandidates,
  scanHazardFiles,
  stopExtraRoundsWhenIdle,
  reportAttemptDeadline,
  PhaseDeadlineReached,
  ObservedToolNotes,
  maxPlannedChecks,
  renderCheckConclusions,
  compactToolOutput,
  ContextBudget,
  estimatePromptTokens,
  isContextWindowExceeded,
  buildInvestigationCompactionContext,
  buildRecoveryReportContext,
  buildQaPlanningPrompt,
  applyBlockedChecks,
  applyUnprovenChecks,
  buildQaReportPrompt,
  boundedValidation,
  coverageErrors,
  groundCoverage,
  resolveReportChecks,
  reportableDepthPlan,
  applyRetestPlan,
  depthPolicy,
  boundCorrectionMessage,
  buildPlanningCorrectionIntro,
  buildBaselineIndex,
  commandIdentity,
  convertReportEvidence,
  isTestCommand,
  MAX_PLANNING_ATTEMPTS,
  MAX_REPORT_ATTEMPTS,
  parseWholeJson,
  summarizeSchemaIssues,
  validateLocation,
  validateProductionFindings,
  downgradeUngroundedFindings,
  buildGroundingRepairPrompt,
  isGroundingRepairableError,
  browserNetworkOption,
  type EvidencePipelineContext,
  type ObservedOperation,
  unreportedInvestigationMessages,
  type UnreportedInvestigation,
} from '@qa/evidence-pipeline';
import {
  FindingSchema,
  type Finding,
  HarnessEventSchema,
  SentryAgentReportV2Schema,
  SentryInvestigationPlanV1Schema,
  type AgentUsage,
  type Evidence,
  type HarnessEvent,
  type HarnessRunRequest,
  type SentryAgentReportV2,
} from '@qa/schemas';
import type {
  HarnessAdapter,
  HarnessDiagnostic,
  HarnessHealthResult,
  HarnessMetadata,
} from '@qa/harness-protocol';
import {
  doctorAgent,
  isWslEnvironment,
  markRuntimeVerified,
  probeClaudeExecutable,
  probeClaudeWslMountIsolation,
  probeWindowsProfileSandboxBlockers,
  resolveAgentRuntime,
  type ClaudeWslIsolationReport,
  type ClaudeCodeRuntimeConfiguration,
} from './discovery.js';
import { buildClaudeChildEnvironment } from './environment.js';
import { SystemdIsolatedClaudeProcessLauncher, type ClaudeProcessLauncher } from './launcher.js';
import { ClaudeCodeHarnessError, isClaudeCodeError, type ClaudeCodeErrorKind } from './errors.js';
import {
  CLAUDE_AGENT_PROFILE,
  GLM_AGENT_PROFILE,
  errorCode,
  eventCode,
  settingName,
  type ClaudeCodeAgentProfile,
} from './profile.js';
import { redactDiagnostic, redactStructured, secretValues } from './redaction.js';
import { claimEphemeralHome, releaseEphemeralHome } from './ephemeral-home.js';
import {
  buildClaudeSettings,
  CLAUDE_CODE_TESTED_VERSION,
  classifyClaudeCodeVersion,
  createProductionClaudeClient,
  type ClaudeClientFactory,
  type ClaudeClientView,
  type ClaudeSessionView,
  type ClaudeSpawnSpec,
  type ClaudeStreamEvent,
  type ClaudeTurnStream,
} from './sdk.js';

export interface ClaudeCodeHarnessAdapterOptions {
  readonly executable?: string;
  readonly modelId?: string;
  readonly provider?: string;
  readonly environment?: NodeJS.ProcessEnv;
  /** Installed language toolchains to put on the agent's PATH; read when each run starts. */
  readonly toolchains?: (workspace: string) => Promise<ToolchainSetup | undefined>;
  readonly clientFactory?: ClaudeClientFactory;
  readonly shutdownTimeoutMs?: number;
  readonly turnTimeoutMs?: number;
  readonly initializeTimeoutMs?: number;
  /**
   * Actual probed executable version (e.g. '2.1.276 (Claude Code)'),
   * wired from registration preflight when it ran. The adapter does NOT
   * depend on preflight having run: when this is absent, run() probes
   * the binary itself (bounded, cached per adapter) so the version
   * policy (fail-closed on live-proven incompatible versions) holds on
   * every construction path, including runtimes that call createAdapter
   * without preflight.
   */
  readonly executableVersion?: string;
  /**
   * Test seam for the Windows-profile sandbox preflight (fixture Users
   * root with controlled permissions). Production never sets this; the
   * real `/mnt/c/Users` is inspected. Mirrors the `spawnProcess` seam
   * precedent in `ClaudeSpawnSpec`.
   */
  readonly windowsUsersRoot?: string;
  /**
   * Test seam for the WSL mount-isolation preflight. When set, run()
   * treats the worker as a WSL worker and uses this report INSTEAD of
   * spawning real transient units — deterministic on any platform.
   * Production never sets this; the real preflight always runs.
   */
  readonly wslMountIsolationOverride?: ClaudeWslIsolationReport | undefined;
  /** Provider context window in tokens for the configured Claude model.
   *  Conservative 200k default (Claude Code session window); rotation
   *  happens at the shared safety ratio before it is full. */
  readonly contextWindowTokens?: number;
  readonly onRuntimeIdentity?: (identity: {
    readonly harnessVersion?: string;
    readonly executableVersion?: string;
  }) => void;
}

/** The agent's reasoning-effort setting as a spawn-spec fragment (nothing when unset). */
function effortOption(
  profile: ClaudeCodeAgentProfile,
  environment: NodeJS.ProcessEnv,
): { effort: string } | Record<string, never> {
  const effort = parseAgentEffort(profile.agent, environment[settingName(profile, 'REASONING')]);
  return effort === undefined ? {} : { effort };
}

export class ClaudeInitTimeoutError extends ClaudeCodeHarnessError {
  constructor(profile: ClaudeCodeAgentProfile, budgetMs: number) {
    super(
      errorCode(profile, 'INIT_TIMEOUT'),
      'Claude Code turn produced no initialization event within ' +
        String(budgetMs) +
        ' ms; aborting the owned turn instead of spending the turn budget on startup.',
      true,
    );
    this.name = 'ClaudeInitTimeoutError';
  }
}

export class ClaudeTurnTimeoutError extends ClaudeCodeHarnessError {
  constructor(profile: ClaudeCodeAgentProfile, phase: string, budgetMs: number) {
    super(
      errorCode(profile, 'TURN_TIMEOUT'),
      'Claude Code ' + phase + ' turn exceeded its ' + String(budgetMs) + ' ms budget.',
      true,
    );
    this.name = 'ClaudeTurnTimeoutError';
  }
}

interface CollectedTurn {
  readonly text: string;
  readonly events: readonly HarnessEvent[];
  readonly usage?: AgentUsage | undefined;
  readonly result?: ClaudeStreamEvent | undefined;
}

/**
 * Turn-abort errors that must carry their trigger events (the abort
 * throw site runs before the trigger is yielded, so without this the
 * very event that tripped the breaker would vaporize). Loop aborts and
 * the cold-start permission abort share this contract.
 */
function isEventCarryingAbort(cause: unknown): cause is ClaudeCodeHarnessError {
  return isClaudeCodeError(
    cause,
    'TOOL_LOOP',
    'TOOL_PERMISSION_UNAVAILABLE',
    'SANDBOX_UNAVAILABLE',
  );
}

const SPAWN_ERRNOS = /\b(E2BIG|EAGAIN|ENOMEM|EMFILE|ENFILE)\b/;

/**
 * True for a failure to launch the Claude child (argument list too long,
 * process/fd/memory exhaustion), raw or already classified as
 * START_FAILED. Binary-missing/permission errors are NOT included:
 * they are configuration faults a fresh report context cannot cure.
 */
function isSpawnFailure(cause: unknown): boolean {
  if (typeof cause === 'object' && cause !== null) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && SPAWN_ERRNOS.test(code)) return true;
  }
  if (cause instanceof ClaudeCodeHarnessError && cause.kind !== 'START_FAILED') return false;
  const text = cause instanceof Error ? cause.message : String(cause);
  return SPAWN_ERRNOS.test(text);
}

function isMidRunSandboxFailure(cause: unknown): boolean {
  return isClaudeCodeError(cause, 'SANDBOX_UNAVAILABLE');
}

/** True once any command in the ledger really ran (observed exit code). */
function hasExecutedCommand(operations: ReadonlyMap<string, ObservedOperation>): boolean {
  for (const op of operations.values()) if (typeof op.exitCode === 'number') return true;
  return false;
}

/** Events buffered before a loop-breaker abort: flush so the run record
 *  shows the thrash (and the model saw the correction) instead of 3
 *  events for 25 tool calls. */
function partialTurnEvents(cause: unknown): readonly HarnessEvent[] {
  if (typeof cause === 'object' && cause !== null && 'partialEvents' in cause) {
    const partial = (cause as { partialEvents?: unknown }).partialEvents;
    if (Array.isArray(partial)) return partial as HarnessEvent[];
  }
  return [];
}

function event(agentRunId: AgentRunId, value: Readonly<Record<string, unknown>>): HarnessEvent {
  return HarnessEventSchema.parse({
    schemaVersion: 1,
    eventId: createHarnessEventId(),
    agentRunId,
    timestamp: nowIsoTimestamp(),
    ...value,
  });
}

function pipelineContext(
  profile: ClaudeCodeAgentProfile,
  secrets: readonly string[],
): EvidencePipelineContext {
  return {
    errors: {
      invalidResult: (message: string) =>
        new ClaudeCodeHarnessError(errorCode(profile, 'INVALID_RESULT'), message),
    },
    authorLabel: 'Claude Code',
    secrets,
    redactDiagnostic: (value: string) => redactDiagnostic(value, secrets),
    redactStructured: (value: unknown) => redactStructured(value, secrets),
  };
}

type ReportAttempt = { ok: true; report: SentryAgentReportV2 } | { ok: false; errors: string[] };

function parseReportAttempt(text: string, pipeline: EvidencePipelineContext): ReportAttempt {
  let raw: unknown;
  try {
    raw = parseWholeJson(text, 'reporting', pipeline);
  } catch (cause) {
    return { ok: false, errors: [boundCorrectionMessage(messageOf(cause))] };
  }
  const parsed = SentryAgentReportV2Schema.safeParse(raw);
  if (parsed.success) return { ok: true, report: parsed.data };
  return { ok: false, errors: [boundCorrectionMessage(summarizeSchemaIssues(parsed.error))] };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

interface BuiltReportAttempt {
  readonly evidenceByKey: ReadonlyMap<string, Evidence>;
  readonly findings: readonly Finding[];
  readonly groundingRepairs: readonly string[];
}

function eventText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function eventNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Extract human-readable text from stream-json content blocks.
 *
 * Verified shape on 2.1.270: `{type:'text', text}` blocks. Production on
 * 2.1.276 persisted ZERO result texts across three runs (68 tool results
 * in run_01M324B2ZGD50VSA48ERJ7HM51 alone), so the wire shape drifted —
 * most likely to a plain-string `content`. This extractor therefore
 * accepts every structural text carrier (string content, `{text}` blocks
 * of any block type, nested arrays) while still ignoring non-text blocks
 * structurally. Callers bound the emitted length.
 */
function textFromContentBlocks(content: unknown): string {
  const parts: string[] = [];
  const visit = (node: unknown): void => {
    const text = eventText(node);
    if (text !== undefined) {
      parts.push(text);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const record = node as { type?: unknown; text?: unknown; content?: unknown };
    const inline = eventText(record.text);
    if (inline !== undefined) parts.push(inline);
    if (record.content !== undefined) visit(record.content);
  };
  visit(content);
  return parts.join('\n');
}

/**
 * True when Bash-like tool result text proves sandbox/bootstrap failure
 * before the actual shell command executed (bubblewrap could not
 * initialize). Conservative by design: anchored to bootstrap markers
 * (`bwrap:`, bind/mount/mkdir failures, sandbox-unavailable) at the start
 * of diagnostic lines. Source searches and documentation can quote these
 * same markers, so substring matches are not proof of a bootstrap failure.
 * Ordinary nonzero exits and missing-file errors are NOT infrastructure
 * failures.
 */
export function isSandboxBootstrapFailureText(text: string): boolean {
  // A genuine bootstrap failure IS the leading diagnostic of the result
  // (optionally after an `Exit code N` line). Markers buried deeper are
  // quoted content — e.g. a printed test file whose fixtures quote bwrap —
  // and must never abort a healthy investigation.
  const head = text.split(/\r?\n/).slice(0, 3).join('\n');
  if (/^[\t ]*bwrap:/im.test(head)) return true;
  if (/^[\t ]*can'?t\s+(mkdir|create\s+file|mount|bind|chdir|pivot|clone|unshare)\b/im.test(head))
    return true;
  if (/^[\t ]*sandbox[\t ]+unavailable\b/im.test(head)) return true;
  if (/^[\t ]*bubblewrap\b[^\r\n]*(permission denied|failed)/im.test(head)) return true;
  // The sandbox helper that applies the seccomp filter creates a nested user namespace; where the system
  // restricts that it fails before the command runs ("apply-seccomp: write /proc/self/setgroups ...").
  if (/^[\t ]*apply-seccomp:/im.test(head)) return true;
  return false;
}

/**
 * True for the bubblewrap failure that two overlapping shell commands can cause in the same workspace:
 * Claude Code puts placeholder files over the protected `.git` paths (`hooks`, `config.worktree.lock`, ...)
 * for the length of a command and removes them afterwards, so a second command that starts in that window
 * cannot create or bind the placeholder ("Can't create file at .../.git/hooks", "Can't get type of source
 * .../.git/config.worktree.lock"). The command never ran and a retry normally succeeds, so this must not
 * end an investigation the way a sandbox that cannot start at all does.
 */
export function isTransientGitPlaceholderFailure(text: string): boolean {
  const head = text.split(/\r?\n/).slice(0, 3).join('\n');
  return (
    /^[\t ]*(exit code \d+\s+)?bwrap:[^\r\n]*\/\.git(\/|\b)/im.test(head) &&
    /(can'?t create file at|can'?t get type of source|can'?t bind mount|can'?t mkdir|read-only file system|no such file)/i.test(
      head,
    )
  );
}

/** Overlapping-command placeholder failures in a row that still count as a race, not a broken sandbox. */
const TRANSIENT_SANDBOX_RACE_LIMIT = 3;

/** How often a status event goes out while the one long report reply is still being written. */
const REPORT_HEARTBEAT_MS = 60_000;

/**
 * A plain-language next step for a sandbox bootstrap failure, or nothing when the first diagnostic line
 * says no more than that the sandbox could not start. Most often it is a system setting that blocks the
 * nested user namespaces the sandbox needs.
 */
export function sandboxRepairHint(firstLine: string): string {
  if (/nested userns|userns|setgroups|uid_map|CAP_SYS_ADMIN/i.test(firstLine))
    return (
      ' This system most likely blocks the nested user namespaces the Claude Code sandbox needs ' +
      '(a security setting such as kernel.apparmor_restrict_unprivileged_userns on Ubuntu 24.04). ' +
      'Run "sentry doctor", and see "GLM sandbox starts but commands fail" in docs/beta/troubleshooting.md. ' +
      'The other agents are not affected.'
    );
  return '';
}

/** The first diagnostic line of a failed tool result, skipping a leading "Exit code N", redacted and bounded. */
function sandboxLine(
  rawResultText: string,
  secrets: Parameters<typeof redactDiagnostic>[1],
): string {
  const lines = redactDiagnostic(rawResultText, secrets)
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  // The result can arrive as "Exit code 1 <diagnostic>" on one line or on two: drop that prefix either way.
  const first = (
    lines.find((line) => !/^\s*exit code \d+\s*$/i.test(line)) ??
    lines[0] ??
    ''
  ).replace(/^\s*exit code \d+\s*[:-]?\s*/i, '');
  return first.slice(0, 200);
}

/** Extract a shell command from Bash tool input, if the tool is Bash-like. */
function commandFromBashInput(toolName: string, input: unknown): string | undefined {
  if (!/^(bash|powershell)$/i.test(toolName)) return undefined;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined;
  return eventText((input as { command?: unknown }).command);
}

/**
 * One QA agent driven through the Claude Code CLI. The profile says which (Claude or GLM); see
 * ClaudeAgentHarnessAdapter and GlmHarnessAdapter below.
 */
export class ClaudeCodeHarnessAdapter implements HarnessAdapter {
  private readonly hostEnvironment: NodeJS.ProcessEnv;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly childEnvironmentReport: {
    readonly allowedNames: readonly string[];
    readonly blockedNames: readonly string[];
  };
  private readonly runtime: ClaudeCodeRuntimeConfiguration;
  private readonly clientFactory: ClaudeClientFactory;
  private readonly shutdownTimeoutMs: number;
  private readonly turnTimeoutMs: number;
  private readonly initializeTimeoutMs: number;
  private activeTurn: ClaudeTurnStream | undefined;
  private readonly secrets: readonly string[];
  private client?: ClaudeClientView;
  private closePromise: Promise<void> | undefined;
  private cancelled = false;
  private readonly toolNotes = new ObservedToolNotes();
  /** What the agent concluded per check, kept in case the report that follows fails (see unreported.ts). */
  private unreportedInvestigation: UnreportedInvestigation | undefined;
  private readonly operationIds = new Map<string, OperationId>();
  private readonly pendingToolUses = new Map<
    string,
    { operationId: OperationId; toolName: string; commandText?: string; argsText?: string }
  >();
  private readonly completedTools = new Set<string>();
  /** Overlapping-command `.git` placeholder failures since the last shell command that ran. */
  private transientSandboxRaces = 0;
  private readonly observedCommands = new Set<string>();
  private readonly observedOperations = new Map<string, ObservedOperation>();
  private operationCounter = 0;
  private sandboxVerified = false;
  /** Futile-loop breaker: consecutive identical failing tool calls. */
  private lastFailureSignature: string | undefined;
  private consecutiveIdenticalFailures = 0;
  private loopCorrectionIssuedFor: string | undefined;
  /** Failure-rate breaker: consecutive failures regardless of identity
   *  (sweep loops hit distinct paths, so signature matching never trips). */
  private consecutiveFailures = 0;
  private rateCorrectionIssuedAt: number | undefined;
  /**
   * Trailing-window failure-rate breaker (per turn, reset at each phase
   * turn start): aborts when the last 40 completions contain >= 34
   * failures. Sparse successes (including provider-side false-success
   * result shapes) reset the consecutive streak but cannot mask a 85%+
   * failure rate — live runs show thrash with occasional accidental
   * successes (run_01M325QK0BR8H2SADF4YCJCDVA: 3 successes in ~50 calls).
   * A legitimate investigation never fails 85% of 40 tool calls.
   */
  private readonly loopWindowSize = 40;
  private readonly loopWindowAbortFailures = 34;
  private loopWindow: boolean[] = [];
  /**
   * Cold-start preflight counters (per turn): completions, successes,
   * and Bash failures since the turn started. If the first tools of a
   * turn all fail including Bash (even `pwd && true`), the tool layer is
   * broken (permissions/sandbox), not the model choice — abort with a
   * precise code in seconds instead of burning 25 calls discovering it.
   */
  private turnCompletions = 0;
  private turnSuccesses = 0;
  private turnBashFailures = 0;
  private readonly shutdownDiagnostics: HarnessDiagnostic[] = [];

  /** Reset per-turn loop state (identical streak, consecutive rate,
   *  trailing window, and cold-start counters) so one turn's thrash
   *  never leaks into the next. */
  private resetLoopBreakers(): void {
    this.turnCompletions = 0;
    this.turnSuccesses = 0;
    this.turnBashFailures = 0;
    this.lastFailureSignature = undefined;
    this.consecutiveIdenticalFailures = 0;
    this.loopCorrectionIssuedFor = undefined;
    this.consecutiveFailures = 0;
    this.rateCorrectionIssuedAt = undefined;
    this.loopWindow = [];
  }

  /**
   * Futile-loop breakers: identical-signature streak (10), consecutive
   * failures (25), and trailing-window rate (34/40). Called AFTER the
   * completion event lands, so a throw never vaporizes its trigger.
   * Returns diagnostic warnings (empty normally).
   *
   * Diagnostic (NOT model correction): Claude Code 2.1.270 exposes no
   * supported mid-turn prompt-injection channel, so these warnings are
   * coordinator-observable telemetry flushed into the live event stream —
   * the model never receives them as turn feedback. The hard thresholds
   * below abort the owned turn immediately (fail-fast); the soft
   * thresholds (5 identical / 15 consecutive) only record that the turn
   * is already thrashing so the run history shows it.
   */
  private trackToolResult(
    toolName: string,
    signatureArgs: string,
    failed: boolean,
    emit: (value: Readonly<Record<string, unknown>>) => HarnessEvent,
  ): HarnessEvent[] {
    const extra: HarnessEvent[] = [];
    // Cold-start preflight accounting (per turn, reset in
    // resetLoopBreakers): every completion counts; Bash failures are
    // tracked separately because a broken tool layer fails Bash first.
    this.turnCompletions += 1;
    if (!failed) this.turnSuccesses += 1;
    if (failed && /^(bash|powershell)$/i.test(toolName)) this.turnBashFailures += 1;
    // Cold-start abort: the first tools of a turn all fail and Bash is
    // among them (even trivial commands). The tool layer — permissions,
    // sandbox, cwd — is broken, not the model choice. Abort with a
    // precise code in seconds (verified live: `pwd && true` failing is
    // the signature) instead of burning 25 calls discovering it.
    if (this.turnCompletions >= 3 && this.turnSuccesses === 0 && this.turnBashFailures >= 1) {
      throw this.error(
        'TOOL_PERMISSION_UNAVAILABLE',
        'The first ' +
          this.turnCompletions +
          ' tool calls of the turn all failed, including Bash; ' +
          'the Claude tool layer (permissions/sandbox/workspace) is unavailable. ' +
          'Repair the tool configuration instead of retrying model turns.',
      );
    }
    const failureSignature = toolName + '\0' + signatureArgs;
    if (failed) {
      if (this.lastFailureSignature === failureSignature) {
        this.consecutiveIdenticalFailures += 1;
      } else {
        this.lastFailureSignature = failureSignature;
        this.consecutiveIdenticalFailures = 1;
      }
      if (
        this.consecutiveIdenticalFailures === 5 &&
        this.loopCorrectionIssuedFor !== failureSignature
      ) {
        this.loopCorrectionIssuedFor = failureSignature;
        extra.push(
          emit({
            type: 'warning',
            code: eventCode(this.profile, 'TOOL_LOOP_WARNING'),
            message: (
              "Tool '" +
              toolName +
              "' failed 5 times with identical arguments; the turn is thrashing " +
              '(run telemetry only — the model does not receive this warning mid-turn).'
            ).slice(0, 500),
          }),
        );
      }
      if (this.consecutiveIdenticalFailures >= 10) {
        throw this.error(
          'TOOL_LOOP',
          "Tool '" +
            toolName +
            "' failed 10 times with identical arguments (vary the approach: list the directory, or read a file inside it); aborting the phase instead of burning the run budget.",
        );
      }
    } else {
      this.lastFailureSignature = undefined;
      this.consecutiveIdenticalFailures = 0;
    }
    if (failed) {
      this.consecutiveFailures += 1;
    } else {
      this.consecutiveFailures = 0;
      this.rateCorrectionIssuedAt = undefined;
    }
    if (failed && this.consecutiveFailures === 15 && this.rateCorrectionIssuedAt === undefined) {
      this.rateCorrectionIssuedAt = this.consecutiveFailures;
      extra.push(
        emit({
          type: 'warning',
          code: eventCode(this.profile, 'TOOL_LOOP_WARNING'),
          message: (
            'Fifteen consecutive tool calls failed without a success; ' +
            'the turn is sweeping blindly ' +
            '(run telemetry only — the model does not receive this warning mid-turn).'
          ).slice(0, 500),
        }),
      );
    }
    if (failed && this.consecutiveFailures >= 25) {
      throw this.error(
        'TOOL_LOOP',
        'Twenty-five consecutive tool calls failed without a success; ' +
          'aborting the phase instead of burning the run budget.',
      );
    }
    this.loopWindow.push(failed);
    if (this.loopWindow.length > this.loopWindowSize) this.loopWindow.shift();
    if (this.loopWindow.length >= this.loopWindowSize) {
      const windowFailures = this.loopWindow.filter((outcome) => outcome).length;
      if (windowFailures >= this.loopWindowAbortFailures) {
        throw this.error(
          'TOOL_LOOP',
          windowFailures +
            ' of the last ' +
            this.loopWindowSize +
            ' tool calls failed; ' +
            'aborting the phase instead of burning the run budget.',
        );
      }
    }
    return extra;
  }

  private probedExecutableVersion: string | undefined;
  private executableVersionProbed = false;

  /** A harness error with this agent's prefixed code (CLAUDE_* or GLM_*). */
  private error(kind: ClaudeCodeErrorKind, message: string, retryable?: boolean) {
    return new ClaudeCodeHarnessError(errorCode(this.profile, kind), message, retryable);
  }

  constructor(
    readonly profile: ClaudeCodeAgentProfile,
    private readonly options: ClaudeCodeHarnessAdapterOptions = {},
  ) {
    this.hostEnvironment = options.environment ?? process.env;
    this.runtime = resolveAgentRuntime(profile, { ...options, environment: this.hostEnvironment });
    this.clientFactory = options.clientFactory ?? createProductionClaudeClient;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 10_000;
    this.turnTimeoutMs = options.turnTimeoutMs ?? 10_800_000;
    this.initializeTimeoutMs = options.initializeTimeoutMs ?? 30_000;
    const child = buildClaudeChildEnvironment(profile, { source: this.hostEnvironment });
    this.environment = child.environment;
    this.childEnvironmentReport = child;
    this.secrets = secretValues(this.hostEnvironment);
    if (options.executableVersion !== undefined) {
      this.probedExecutableVersion = options.executableVersion;
      this.executableVersionProbed = true;
    }
  }

  /**
   * Effective binary version: the preflight-wired value when present,
   * otherwise a single bounded self-probe (`claude --version`, 5 s cap).
   * Never throws: probe failure yields undefined and the run proceeds to
   * the normal spawn path, where absence surfaces with typed errors.
   * Never consults the network; never persists credentials.
   */
  private async effectiveExecutableVersion(): Promise<string | undefined> {
    if (this.executableVersionProbed) return this.probedExecutableVersion;
    this.executableVersionProbed = true;
    try {
      this.probedExecutableVersion = await probeClaudeExecutable(
        this.profile,
        this.runtime.executable,
        this.hostEnvironment,
      );
    } catch {
      this.probedExecutableVersion = undefined;
    }
    return this.probedExecutableVersion;
  }

  childEnvironmentNames(): {
    readonly allowed: readonly string[];
    readonly blocked: readonly string[];
  } {
    return {
      allowed: this.childEnvironmentReport.allowedNames,
      blocked: this.childEnvironmentReport.blockedNames,
    };
  }

  async getMetadata(): Promise<HarnessMetadata> {
    return {
      adapterId: this.profile.adapterId,
      adapterVersion: '0.1.0',
      protocolVersion: 1,
      displayName: this.profile.adapterDisplayName,
      capabilities: {
        streaming: true,
        cancellation: true,
        filesystemRead: true,
        filesystemWrite: true,
        shell: true,
        browser: false,
        sessionResume: true,
        structuredOutput: true,
        usageReporting: true,
      },
      supportedModelPatterns: [this.runtime.modelId],
      supportedOperatingSystems: ['windows', 'linux', 'macos'],
    };
  }

  async healthCheck(): Promise<HarnessHealthResult> {
    return doctorAgent(this.profile, {
      executable: this.runtime.executable,
      modelId: this.runtime.modelId,
      provider: this.runtime.provider,
      environment: this.hostEnvironment,
    });
  }

  /**
   * Interpret one stream-json event (verified vocabulary on 2.1.270):
   * - `system/init`: session identity, tool inventory, model echo
   * - `assistant` with `tool_use` blocks: tool.started
   * - `user` with `tool_result` blocks: tool.completed + observed op
   * - `assistant` text: accumulated model text
   * - `result`: terminal turn record (usage, subagent stats, errors)
   */
  /** Convert + trust-validate a parsed report WITHOUT emitting events, so
   *  a failed attempt leaves no partial durable history. Throws the
   *  correction-grade error (caught by the repair loop). */
  private async buildReportAttempt(
    request: HarnessRunRequest,
    result: SentryAgentReportV2,
    pipeline: EvidencePipelineContext,
  ): Promise<BuiltReportAttempt> {
    const evidenceByKey = new Map<string, Evidence>();
    const baselineIndex = await buildBaselineIndex(
      request.workspace.runtimePath,
      request.workspace.snapshotId,
    ).catch(() => undefined);
    for (const source of result.evidence) {
      const converted = await convertReportEvidence(request, source, pipeline, {
        observedCommands: this.observedCommands,
        operations: this.observedOperations,
        ...(baselineIndex === undefined ? {} : { baseline: baselineIndex }),
      });
      evidenceByKey.set(source.key, converted);
    }
    const repaired = downgradeUngroundedFindings(result.findings, evidenceByKey);
    validateProductionFindings(repaired.findings, evidenceByKey, (message: string) =>
      pipeline.errors.invalidResult(message),
    );
    const findings: Finding[] = [];
    for (const source of repaired.findings) {
      for (const location of source.locations)
        await validateLocation(
          request.workspace.runtimePath,
          location.relativePath,
          pipeline,
          location.lineStart,
          location.lineEnd,
        );
      const { evidenceKeys, locations, ...findingFields } = source;
      findings.push(
        FindingSchema.parse({
          schemaVersion: 1,
          id: createFindingId(),
          qaRunId: request.qaRunId,
          agentRunId: request.agentRunId,
          sourceAgentStackId: request.agentStackId,
          ...findingFields,
          locations: locations.map(({ lineStart, lineEnd, ...location }) => ({
            ...location,
            ...(lineStart === undefined ? {} : { startLine: lineStart }),
            ...(lineEnd === undefined ? {} : { endLine: lineEnd }),
          })),
          evidenceIds: evidenceKeys.map((key) => (evidenceByKey.get(key) as Evidence).id),
          createdAt: nowIsoTimestamp(),
        }),
      );
    }
    return { evidenceByKey, findings, groundingRepairs: repaired.repairs };
  }

  private observeStreamEvent(
    stream: ClaudeStreamEvent,
    agentRunId: AgentRunId,
    emit: (value: Readonly<Record<string, unknown>>) => HarnessEvent,
    text: { value: string },
    turnUsage: { usage?: AgentUsage },
    forbidTools = false,
  ): HarnessEvent[] {
    const out: HarnessEvent[] = [];
    const raw = stream.raw;
    if (stream.type === 'system' && raw['subtype'] === 'init') {
      const tools = Array.isArray(raw['tools']) ? raw['tools'] : [];
      // Forbidden tools must stay absent even with --disallowedTools: a
      // present Agent/Task tool means the composition failed open.
      // WebFetch/WebSearch are allowed investigative QA tools (§27-29)
      // and must NOT trip this check; report-turn tool use is still
      // failed by the reporting firewall. Artifact is denied: newer
      // Claude Code tool outside the Anthropic route's supported vocabulary
      // (provider 400 risk, no QA use) — present means composition
      // failed open. TaskOutput (background-task reader) is denied with
      // Task: it succeeded live without any visible Task launch, which
      // is either ledger-invisible subagent fanout or a blind spot.
      // TaskStop (background-task control) joins the fanout family: no QA
      // use, present in the 2.1.276 inventory.
      const forbiddenPresent = tools.filter(
        (tool): tool is string =>
          typeof tool === 'string' &&
          /^(agent|task|taskoutput|taskstop|skill|cron|schedulewakeup|artifact)$/i.test(tool),
      );
      if (forbiddenPresent.length > 0) {
        throw this.error(
          'SUBAGENT_FORBIDDEN',
          'Claude Code session exposes forbidden tools: ' + forbiddenPresent.join(', '),
        );
      }
      // Preflight (deterministic, no model turns burned): the init
      // inventory must expose the required QA tools. Failing here — before
      // planning spends provider budget discovering it — with a precise code.
      const present = new Set(
        tools
          .filter((tool): tool is string => typeof tool === 'string')
          .map((tool) => tool.toLowerCase()),
      );
      const missing = ['bash', 'read'].filter((tool) => !present.has(tool));
      if (missing.length > 0) {
        throw this.error(
          'TOOL_PERMISSION_UNAVAILABLE',
          'Claude Code session does not expose required QA tools: ' +
            missing.join(', ') +
            ' (failing fast before planning burns budget).',
        );
      }
      return out;
    }
    if (stream.type === 'assistant') {
      const message = raw['message'];
      const content =
        message !== null && typeof message === 'object' && !Array.isArray(message)
          ? (message as { content?: unknown }).content
          : undefined;
      if (!Array.isArray(content)) return out;
      for (const block of content) {
        if (block === null || typeof block !== 'object' || Array.isArray(block)) continue;
        const record = block as {
          type?: unknown;
          id?: unknown;
          name?: unknown;
          input?: unknown;
          text?: unknown;
        };
        if (record.type === 'text') {
          const chunk = eventText(record.text);
          if (chunk !== undefined) text.value += (text.value.length > 0 ? '\n' : '') + chunk;
        } else if (record.type === 'tool_use') {
          // Reporting firewall: the frozen ledger must not mutate. The
          // attempted tool is named (bounded, redacted) so correction
          // feedback and run history show what was refused.
          if (forbidTools) {
            const attempted = redactDiagnostic(
              eventText(record.name) ?? 'unknown',
              this.secrets,
            ).slice(0, 100);
            throw this.error(
              'REPORT_TOOL_FORBIDDEN',
              "Claude Code attempted tool '" + attempted + "' during the tool-free reporting turn.",
            );
          }
          const toolUseId = eventText(record.id) ?? 'tool-' + this.operationCounter;
          const toolName = eventText(record.name) ?? 'unknown';
          if (
            toolName === 'Agent' ||
            toolName === 'Task' ||
            toolName === 'TaskOutput' ||
            toolName === 'TaskStop'
          ) {
            throw this.error(
              'SUBAGENT_FORBIDDEN',
              'Claude Code attempted forbidden subagent fanout.',
            );
          }
          if (this.operationIds.has(toolUseId)) continue;
          const operationId = createOperationId();
          this.operationIds.set(toolUseId, operationId);
          const commandText = commandFromBashInput(toolName, record.input);
          // Every tool use gets a ledger entry (not just Bash): non-command
          // tools carry a bounded args summary as their observable target.
          const argsText =
            commandText === undefined
              ? redactDiagnostic(JSON.stringify(record.input ?? '').slice(0, 300), this.secrets)
              : undefined;
          this.pendingToolUses.set(toolUseId, {
            operationId,
            toolName,
            ...(commandText === undefined ? {} : { commandText }),
            ...(argsText === undefined ? {} : { argsText }),
          });
          out.push(
            emit({
              type: 'tool.started',
              operationId,
              tool: {
                name: toolName,
                inputSummary: redactDiagnostic(
                  commandText ?? JSON.stringify(record.input ?? '').slice(0, 500),
                  this.secrets,
                ),
              },
            }),
          );
        }
      }
      return out;
    }
    if (stream.type === 'user') {
      const message = raw['message'];
      const content =
        message !== null && typeof message === 'object' && !Array.isArray(message)
          ? (message as { content?: unknown }).content
          : undefined;
      if (!Array.isArray(content)) return out;
      for (const block of content) {
        if (block === null || typeof block !== 'object' || Array.isArray(block)) continue;
        const record = block as {
          type?: unknown;
          tool_use_id?: unknown;
          content?: unknown;
          is_error?: unknown;
        };
        if (record.type !== 'tool_result') continue;
        const toolUseId = eventText(record.tool_use_id) ?? '';
        if (toolUseId === '' || this.completedTools.has(toolUseId)) continue;
        this.completedTools.add(toolUseId);
        const operationId = this.operationIds.get(toolUseId) ?? createOperationId();
        const pending = this.pendingToolUses.get(toolUseId);
        if (pending !== undefined) this.pendingToolUses.delete(toolUseId);
        const toolName = pending?.toolName ?? 'unknown';
        const isBashLike = /^(bash|powershell)$/i.test(toolName);
        const rawResultForFailure = textFromContentBlocks(
          Array.isArray(record.content) ? record.content : [record.content],
        );
        // Sandbox/bootstrap failures (bubblewrap dies before the shell
        // starts) are failures even when Claude Code does not set
        // is_error: the command never executed, so exit 0 must never be
        // recorded. Ordinary model errors (missing files, bad paths) stay
        // ordinary — only proven bootstrap markers qualify.
        const sandboxFailure = isBashLike && isSandboxBootstrapFailureText(rawResultForFailure);
        const failed = record.is_error === true || sandboxFailure;
        // Observable result text (bounded later, redacted at emit).
        // Computed BEFORE the completion event so failures carry their
        // real diagnostic instead of only a bare exit code.
        const rawResultText = rawResultForFailure;
        // A tool_result with is_error:true is NOT a shell exit code.
        // Only a provider-reported `Exit code N` prefix (verified 2.1.276
        // Bash shape) yields a numeric code; everything else stays
        // unknown with the reason in errorPreview. A non-error Bash
        // result WITHOUT bootstrap markers proves execution (exit 0); a
        // sandbox/bootstrap failure never yields an exit code — the shell
        // never started. Other tools have no exit concept at all.
        const exitMatch = /^Exit code (\d+)/.exec(rawResultText);
        const reportedExitCode =
          exitMatch?.[1] === undefined ? undefined : Number.parseInt(exitMatch[1], 10);
        const exitCode = sandboxFailure
          ? undefined
          : failed
            ? isBashLike &&
              reportedExitCode !== undefined &&
              Number.isInteger(reportedExitCode) &&
              reportedExitCode >= 0 &&
              reportedExitCode <= 255
              ? reportedExitCode
              : undefined
            : isBashLike
              ? 0
              : undefined;
        const errorPreview =
          failed && rawResultText.length > 0
            ? redactDiagnostic(rawResultText, this.secrets).slice(0, 1000)
            : undefined;
        out.push(
          emit({
            type: 'tool.completed',
            operationId,
            tool: {
              name: toolName,
              ...(exitCode === undefined ? {} : { exitCode }),
              ...(errorPreview === undefined ? {} : { errorPreview }),
              ...(sandboxFailure ? { infrastructureFailure: true } : {}),
            },
          }),
        );
        // Proven sandbox/bootstrap failure aborts the turn immediately
        // with a precise infrastructure code: continuing to guess project
        // structure with Read while Bash cannot start wastes budget and
        // produces degraded evidence. The completion above stays in `out`
        // so run history shows the trigger.
        // A placeholder race between overlapping commands is not a broken sandbox: the model has the
        // failed result and reruns the command. Only a streak of them ends the turn.
        const transientRace =
          sandboxFailure &&
          isTransientGitPlaceholderFailure(rawResultForFailure) &&
          this.transientSandboxRaces < TRANSIENT_SANDBOX_RACE_LIMIT;
        if (transientRace) this.transientSandboxRaces += 1;
        else if (isBashLike && !sandboxFailure) this.transientSandboxRaces = 0;
        if (sandboxFailure && !transientRace) {
          throw Object.assign(
            this.error(
              'SANDBOX_UNAVAILABLE',
              'Claude Code sandbox failed to initialize (' +
                sandboxLine(rawResultText, this.secrets) +
                '); the shell command never executed. Repair the sandbox instead of retrying model turns.' +
                sandboxRepairHint(sandboxLine(rawResultText, this.secrets)),
            ),
            { partialEvents: [...out] },
          );
        }
        // Futile-loop breakers run AFTER the completion lands in `out`
        // (see trackToolResult below): a throw must never vaporize the
        // very event that triggered it. On abort, the whole buffered `out`
        // rides along for the phase boundary to flush.
        try {
          out.push(
            ...this.trackToolResult(
              toolName,
              pending?.commandText ?? pending?.argsText ?? '',
              failed,
              emit,
            ),
          );
        } catch (cause) {
          if (isEventCarryingAbort(cause)) {
            throw Object.assign(cause, { partialEvents: [...out] });
          }
          throw cause;
        }
        const commandText = pending?.commandText;
        const argsText = pending?.argsText;
        // Every completed tool use mints a session-global operation (monotonic
        // counter shared by planning and execution turns — never reset).
        // Bash-family commands additionally record exit codes and command
        // events; other tools record their observable target instead.
        this.operationCounter += 1;
        const operationKey = 'op_' + this.operationCounter;
        if (commandText !== undefined) {
          const command = redactDiagnostic(commandText, this.secrets);
          // `exitCode` is the outer honest value: real provider-reported
          // codes (including real nonzero Bash failures) ground the ledger;
          // unknown stays unknown and never fabricates a code.
          if (exitCode !== undefined) this.observedCommands.add(commandIdentity(command, exitCode));
          this.observedOperations.set(operationKey, {
            operationId,
            operationKey,
            toolName,
            commandText: command,
            ...(exitCode === undefined ? {} : { exitCode }),
            isTestOperation: isTestCommand(toolName + ' ' + command),
          });
          if (exitCode !== undefined) {
            out.push(
              emit({
                type: 'command.executed',
                operationId,
                command,
                exitCode,
              }),
            );
          }
        } else {
          this.observedOperations.set(operationKey, {
            operationId,
            operationKey,
            toolName,
            ...(argsText === undefined ? {} : { argsText }),
            isTestOperation: isTestCommand(toolName + ' ' + (argsText ?? '')),
          });
        }
        // rawResultText computed above (same extraction); agent.message
        // persists the bounded observable text for run-history diagnosis.
        if (rawResultText.length > 0) {
          out.push(
            emit({
              type: 'agent.message',
              message: ('tool ' + toolName + ' result: ' + compactToolOutput(rawResultText)).slice(
                0,
                2_000,
              ),
            }),
          );
        }
      }
      return out;
    }
    if (stream.type === 'result') {
      const usage = raw['usage'];
      if (usage !== null && typeof usage === 'object' && !Array.isArray(usage)) {
        const record = usage as Record<string, unknown>;
        const inputTokens = eventNumber(record['input_tokens']);
        const outputTokens = eventNumber(record['output_tokens']);
        const cacheRead = eventNumber(record['cache_read_input_tokens']);
        const cacheCreate = eventNumber(record['cache_creation_input_tokens']);
        if (
          inputTokens !== undefined ||
          outputTokens !== undefined ||
          cacheRead !== undefined ||
          cacheCreate !== undefined
        ) {
          turnUsage.usage = {
            // Anthropic's input_tokens leaves out cached tokens; the figure kept here is the whole prompt
            // (uncached + cache reads + cache writes) so it reads like every other agent's.
            ...(inputTokens === undefined && cacheRead === undefined && cacheCreate === undefined
              ? {}
              : { inputTokens: (inputTokens ?? 0) + (cacheRead ?? 0) + (cacheCreate ?? 0) }),
            ...(outputTokens === undefined ? {} : { outputTokens }),
            ...(cacheRead === undefined && cacheCreate === undefined
              ? {}
              : { cachedInputTokens: (cacheRead ?? 0) + (cacheCreate ?? 0) }),
          };
        }
      }
      // Subagent fanout proof: spawned must stay zero; the Task/Agent
      // tools are denied, so any spawn is a composition failure.
      const stats = raw['subagent_stats'];
      const spawned =
        stats !== null && typeof stats === 'object' && !Array.isArray(stats)
          ? eventNumber((stats as { spawned?: unknown }).spawned)
          : undefined;
      if (spawned !== undefined && spawned > 0) {
        throw this.error('SUBAGENT_FORBIDDEN', 'Claude Code spawned subagents during the turn.');
      }
      if (raw['is_error'] === true) {
        const resultText = eventText(raw['result']) ?? '';
        if (/not logged in|login|authentication_failed|unauthorized|api key/i.test(resultText)) {
          throw this.error('AUTH_FAILED', 'Claude Code could not authenticate to the provider.');
        }
        if (/sandbox/i.test(resultText)) {
          throw this.error(
            'SANDBOX_UNAVAILABLE',
            'Claude Code sandbox refused the turn; failing closed.',
          );
        }
      }
      return out;
    }
    return out;
  }

  /**
   * Classify a raw transport/process failure into the most precise typed
   * code available from STRUCTURED signals only (exit codes, error names,
   * result-event payloads, timeout kinds). Human stderr/result text is
   * used only as a last-resort hint and is always redacted; credentials
   * never persist (all messages flow through redactDiagnostic).
   */
  private classifyTurnFailure(cause: unknown, phase: string): ClaudeCodeHarnessError {
    if (cause instanceof ClaudeCodeHarnessError) return cause;
    if (cause instanceof ClaudeTurnTimeoutError || cause instanceof ClaudeInitTimeoutError)
      return cause;
    const message = redactDiagnostic(cause, this.secrets);
    const text = cause instanceof Error ? cause.message + ' ' + cause.name : String(cause);
    if (/Claude client is closed/i.test(text)) return this.error('CANCEL_FAILED', message, true);
    if (/no initialization event within/i.test(text))
      return new ClaudeInitTimeoutError(this.profile, this.initializeTimeoutMs);
    if (/exceeded its \d+ ms budget/i.test(text))
      return new ClaudeTurnTimeoutError(this.profile, phase, this.turnTimeoutMs);
    if (/exited with code/i.test(text)) {
      if (/ENOENT/i.test(text))
        return this.error(
          'BINARY_START_FAILED',
          'Claude Code binary could not be started: ' + message,
          false,
        );
      if (/EACCES|EPERM/i.test(text))
        return this.error(
          'BINARY_START_FAILED',
          'Claude Code binary could not be executed: ' + message,
          false,
        );
      if (/429|rate.?limit|too many requests/i.test(text))
        return this.error('PROVIDER_RATE_LIMITED', message, true);
      if (
        /50[023]|52[0-9]|gateway|overloaded|temporar|unavailable|timeout|ECONN|ENOTFOUND|socket/i.test(
          text,
        )
      )
        return this.error('PROVIDER_TRANSIENT', message, true);
      if (/40[01]|bad request|invalid|incompatib|unsupported|unrecognized/i.test(text))
        return this.error('PROVIDER_BAD_REQUEST', message, false);
      return this.error('START_FAILED', message, true);
    }
    if (cause instanceof Error && cause.name === 'ZodError')
      return this.error(
        'INVALID_RESULT',
        'Claude Code returned data that did not match the required schema' +
          (describeSchemaIssues(cause) === '' ? '.' : ': ' + describeSchemaIssues(cause) + '.'),
      );
    return this.error('START_FAILED', message, true);
  }

  /**
   * Live streaming turn: consumes the owned Claude child incrementally
   * and yields each harness event to the coordinator as it is observed.
   * Loop breakers abort the owned turn mid-flight (no waiting for Claude
   * to finish); init/turn timeouts terminate the owned child; cancel
   * closes the client. Yields NOTHING on entry — every yield below is a
   * real observed event, so RunCoordinator's activity-aware timeout is
   * refreshed by genuine Claude activity, not turn completion.
   */
  private async *streamTurn(
    session: ClaudeSessionView,
    text: string,
    agentRunId: AgentRunId,
    phase: string,
    options?: { forbidTools?: boolean; jsonSchema?: Record<string, unknown> },
  ): AsyncGenerator<HarnessEvent, CollectedTurn> {
    // Per-turn loop state: a new turn starts clean so one turn's thrash
    // never leaks into the next (single choke point for both the live
    // and legacy-buffered branches below).
    this.resetLoopBreakers();
    const forbidTools = options?.forbidTools === true;
    // tools:'none' is a SEMANTIC Sentry contract enforced by the adapter
    // firewall (observeStreamEvent throws REPORT_TOOL_FORBIDDEN).
    // Phase reaches the process boundary (the SDK maps it to explicit
    // per-phase --allowedTools). Reporting stays tool-free: Claude Code
    // 2.1.276 offers no trustworthy native empty-tools mechanism (an
    // empty --allowedTools value is ignored), so the adapter firewall
    // owns tools:none. Do not pretend otherwise.
    const turnOptions =
      options?.jsonSchema === undefined
        ? forbidTools
          ? { phase: 'reporting' as const, tools: 'none' as const }
          : { phase: phase as 'planning' | 'investigation', tools: 'normal' as const }
        : {
            phase: 'reporting' as const,
            tools: 'none' as const,
            outputSchema: options.jsonSchema,
          };
    const emit = (value: Readonly<Record<string, unknown>>): HarnessEvent =>
      event(agentRunId, value);
    const collected: HarnessEvent[] = [];
    const textAcc: { value: string } = { value: '' };
    const turnUsage: { usage?: AgentUsage } = {};
    let result: ClaudeStreamEvent | undefined;
    let stream: ClaudeTurnStream | undefined;
    let legacyBuffered: ClaudeStreamEvent[] | undefined;
    try {
      const started = session.runText(text, turnOptions) as
        ClaudeTurnStream | Promise<ClaudeStreamEvent[]> | Promise<ClaudeTurnStream>;
      if (started instanceof Promise) {
        const awaited = await started;
        if (Symbol.asyncIterator in Object(awaited)) {
          stream = awaited as ClaudeTurnStream;
        } else {
          legacyBuffered = awaited as ClaudeStreamEvent[];
        }
      } else {
        stream = started;
      }
    } catch (cause) {
      throw this.classifyTurnFailure(cause, phase);
    }
    // Legacy fake-array sessions (existing unit tests): process the
    // completed array through the same observer path. No live abort is
    // possible there (nothing is running), but thresholds still throw
    // TOOL_LOOP with identical semantics.
    if (legacyBuffered !== undefined) {
      for (const chunk of legacyBuffered) {
        if (chunk.type === 'result') result = chunk;
        let produced: HarnessEvent[];
        try {
          produced = this.observeStreamEvent(
            chunk,
            agentRunId,
            emit,
            textAcc,
            turnUsage,
            forbidTools,
          );
        } catch (cause) {
          if (isEventCarryingAbort(cause)) {
            throw Object.assign(cause, {
              partialEvents: [...collected, ...partialTurnEvents(cause)],
            });
          }
          throw cause instanceof ClaudeCodeHarnessError
            ? cause
            : this.error('INVALID_RESULT', 'Claude Code stream event could not be interpreted.');
        }
        for (const emitted of produced) {
          collected.push(emitted);
          this.toolNotes.add(emitted);
          yield emitted;
        }
      }
      return { text: textAcc.value, events: collected, usage: turnUsage.usage, result };
    }
    const live = stream as ClaudeTurnStream;
    // Track the live turn so cancel() can abort it mid-flight without
    // waiting for Claude to finish. Cleared in the finally below.
    this.activeTurn = live;
    try {
      for await (const chunk of live) {
        if (chunk.type === 'result') result = chunk;
        let produced: HarnessEvent[];
        try {
          produced = this.observeStreamEvent(
            chunk,
            agentRunId,
            emit,
            textAcc,
            turnUsage,
            forbidTools,
          );
        } catch (cause) {
          // Loop abort: flush the turn-so-far plus the trigger's buffer,
          // THEN terminate the owned child so no further provider tokens
          // burn. The model does not continue this turn after abort.
          if (isEventCarryingAbort(cause)) {
            const merged = [...collected, ...partialTurnEvents(cause)];
            for (const emitted of merged.slice(collected.length)) {
              collected.push(emitted);
              this.toolNotes.add(emitted);
              yield emitted;
            }
            await live.abort().catch(() => undefined);
            throw Object.assign(cause, { partialEvents: [...collected] });
          }
          await live.abort().catch(() => undefined);
          throw cause instanceof ClaudeCodeHarnessError
            ? cause
            : this.error('INVALID_RESULT', 'Claude Code stream event could not be interpreted.');
        }
        for (const emitted of produced) {
          collected.push(emitted);
          this.toolNotes.add(emitted);
          yield emitted;
        }
      }
    } catch (cause) {
      if (isEventCarryingAbort(cause)) {
        if (!('partialEvents' in (cause as object))) {
          throw Object.assign(cause, { partialEvents: [...collected] });
        }
        throw cause;
      }
      throw this.classifyTurnFailure(cause, phase);
    } finally {
      if (this.activeTurn === live) this.activeTurn = undefined;
    }
    return { text: textAcc.value, events: collected, usage: turnUsage.usage, result };
  }

  /**
   * Buffered compatibility turn: collects the live stream (legacy fake
   * sessions + non-streaming callers). Retained for compatibility;
   * production phases use streamPhaseTurn so the coordinator observes
   * every event mid-turn.
   */
  private async runTurn(
    session: ClaudeSessionView,
    text: string,
    agentRunId: AgentRunId,
    phase: string,
    options?: { forbidTools?: boolean; jsonSchema?: Record<string, unknown> },
  ): Promise<CollectedTurn> {
    const collected: HarnessEvent[] = [];
    const gen = this.streamTurn(session, text, agentRunId, phase, options);
    let step = await gen.next();
    while (step.done !== true) {
      collected.push(step.value);
      step = await gen.next();
    }
    const final = step.value as CollectedTurn;
    return { text: final.text, events: collected, usage: final.usage, result: final.result };
  }

  /**
   * Live phase turn: yields every observed harness event IMMEDIATELY so
   * the run() generator forwards it to the coordinator mid-turn (which
   * persists it and refreshes the activity-aware timeout), and resolves
   * the collected turn for phase parsing. On loop-abort the owned child
   * is already terminated inside streamTurn; the throw's partialEvents
   * carry only the unyielded tail (normally empty — streamTurn yields
   * each event before the abort throw), so phase catch blocks flush
   * without double-yielding.
   */
  private async *streamPhaseTurn(
    session: ClaudeSessionView,
    text: string,
    agentRunId: AgentRunId,
    phase: string,
    options?: { forbidTools?: boolean; jsonSchema?: Record<string, unknown> },
  ): AsyncGenerator<HarnessEvent, CollectedTurn> {
    const gen = this.streamTurn(session, text, agentRunId, phase, options);
    let step = await gen.next();
    let delivered = 0;
    const forwarded: HarnessEvent[] = [];
    let final: CollectedTurn | undefined;
    try {
      while (step.done !== true) {
        forwarded.push(step.value);
        delivered += 1;
        yield step.value;
        step = await gen.next();
      }
      final = step.value as CollectedTurn;
    } catch (cause) {
      // Already yielded `delivered` events: only the unyielded tail
      // (normally empty) may flush in the phase catch block.
      if (isEventCarryingAbort(cause)) {
        const all = [...partialTurnEvents(cause)];
        throw Object.assign(cause, { partialEvents: all.slice(delivered) });
      }
      throw cause;
    }
    if (final === undefined) {
      throw this.error('INVALID_RESULT', 'Claude Code phase turn ended without a result.');
    }
    return { text: final.text, events: forwarded, usage: final.usage, result: final.result };
  }

  async *run(request: HarnessRunRequest): AsyncIterable<HarnessEvent> {
    yield event(request.agentRunId, { type: 'run.started' });
    // The hazard sweep may only look at files that existed before the agent started working.
    const originalSource = await listHazardCandidates(request.workspace.runtimePath);
    if (depthPolicy(request.task.context) !== undefined) {
      yield event(request.agentRunId, {
        type: 'agent.message',
        message: 'QA_DEPTH_V1: independent validation enabled.',
      });
      const preparation = request.task.context?.['workspacePreparation'] as
        { status?: string; reason?: string } | undefined;
      if (preparation !== undefined)
        yield event(request.agentRunId, {
          type: 'agent.message',
          message: 'QA_PREPARATION_RECEIPT: ' + JSON.stringify(preparation),
        });
      if (preparation?.status === 'limited')
        yield event(request.agentRunId, {
          type: 'warning',
          code: 'QA_PREPARATION_LIMITED',
          message: preparation.reason ?? 'Workspace preparation is limited.',
        });
    }

    // Version policy (data-driven, TASK-0012): the tested version is
    // ready; live-proven incompatible versions fail closed BEFORE any
    // provider budget burns; unknown newer versions warn and continue
    // (never silent). The version is self-probed when preflight did not
    // wire one in (production runtimes call createAdapter directly), so
    // a blocked binary can never slip through on an unwired path.
    // Credential scrubbing and the fail-closed sandbox apply in every
    // branch — version handling never weakens them.
    const actualVersion = await this.effectiveExecutableVersion();
    const policy = classifyClaudeCodeVersion(actualVersion);
    if (policy === 'blocked') {
      yield event(request.agentRunId, {
        type: 'run.failed',
        failure: {
          code: errorCode(this.profile, 'VERSION_UNSUPPORTED'),
          message: (
            'Claude Code executable reports version ' +
            (actualVersion ?? 'unknown').slice(0, 100) +
            ', which Sentry live smoke proved incompatible with the WSL/bubblewrap Bash sandbox; ' +
            'Sentry validated adapter behavior against ' +
            CLAUDE_CODE_TESTED_VERSION +
            '. Set SENTRY_CLAUDE_BINARY to the validated binary.'
          ).slice(0, 500),
          retryable: false,
        },
      });
      return;
    }
    if (actualVersion !== undefined && policy === 'unverified') {
      yield event(request.agentRunId, {
        type: 'warning',
        code: errorCode(this.profile, 'VERSION_UNVERIFIED'),
        message: (
          'Claude Code executable reports version ' +
          actualVersion.slice(0, 100) +
          '; Sentry validated adapter behavior against ' +
          CLAUDE_CODE_TESTED_VERSION +
          '. Continuing: newer versions are used opportunistically, not failed.'
        ).slice(0, 500),
      });
    }
    // WSL mount-isolation preflight (no provider spend): when this worker
    // runs on WSL, Claude must start inside a mount namespace where
    // `/mnt/c` is shadowed — otherwise its unconditional Windows-profile
    // enumeration feeds inaccessible `/.claude/ide` paths to bubblewrap
    // and every Bash call dies before the shell starts. The launcher
    // selected here governs every turn spawned below via the spec.
    const isolationOverride = this.options.wslMountIsolationOverride;
    const wslWorker =
      isolationOverride !== undefined || isWslEnvironment(this.hostEnvironment, process.platform);
    let launcher: ClaudeProcessLauncher | undefined;
    if (wslWorker) {
      const isolation =
        isolationOverride !== undefined
          ? isolationOverride
          : await probeClaudeWslMountIsolation({
              executable: this.runtime.executable,
              workspaceDir: request.workspace.runtimePath,
              environment: this.hostEnvironment,
              unitPrefix: this.profile.unitPrefix,
            });
      if (isolation.status !== 'available') {
        yield event(request.agentRunId, {
          type: 'run.failed',
          failure: {
            code: errorCode(this.profile, 'SANDBOX_UNAVAILABLE'),
            message: (
              'Claude Code WSL mount isolation is unavailable (' +
              isolation.reason +
              '); the worker could not hide Windows host mounts before Claude startup. ' +
              'No provider turn was started.'
            ).slice(0, 500),
            retryable: false,
          },
        });
        return;
      }
      launcher = new SystemdIsolatedClaudeProcessLauncher({ unitPrefix: this.profile.unitPrefix });
    }
    // Windows-profile diagnostic (read-only, names only): with mount
    // isolation healthy the blockers below are IRRELEVANT to Claude (it
    // cannot see /mnt/c at all) and are reported informationally; they
    // stay fatal only when isolation itself is unavailable — which
    // already returned above. Never repair host ACLs for these.
    let profileBlockers: readonly string[] = [];
    try {
      const usersRoot = this.options.windowsUsersRoot;
      profileBlockers = await probeWindowsProfileSandboxBlockers(
        usersRoot === undefined ? {} : { usersRoot },
      );
    } catch {
      profileBlockers = [];
    }
    if (profileBlockers.length > 0) {
      yield event(request.agentRunId, {
        type: 'warning',
        code: eventCode(this.profile, 'WINDOWS_PROFILES_HIDDEN'),
        message: (
          profileBlockers.length +
          ' host Windows profile(s) detected but hidden from the Claude worker namespace by mount isolation; ' +
          'no host repair needed.'
        ).slice(0, 500),
      });
    }
    yield event(request.agentRunId, {
      type: 'agent.status',
      status: 'planning',
      message: 'Claude Code is creating a frozen investigation plan.',
    });
    // Ephemeral Sentry-owned home+config boundary: the Claude worker must
    // never depend on the host user's profile directory (a Windows-mounted
    // or corrupt HOME makes bwrap fail before any tool runs). Both HOME
    // and CLAUDE_CONFIG_DIR point beneath this disposable directory and
    // are destroyed after extraction. Never the user's ordinary environment.
    const claudeHome = join(dirname(request.workspace.runtimePath), '.sentry-claude-home');
    const ephemeralHome = join(claudeHome, 'home');
    const ephemeralClaudeDir = join(ephemeralHome, '.claude');
    const configDir = join(claudeHome, 'config');
    const settingsPath = join(configDir, 'sentry-settings.json');
    let session: ClaudeSessionView | undefined;
    try {
      await claimEphemeralHome(claudeHome);
      await mkdir(ephemeralClaudeDir, { recursive: true });
      await mkdir(configDir, { recursive: true });
      await writeFile(
        settingsPath,
        JSON.stringify(
          buildClaudeSettings({ allowedDomains: allowedAgentHosts(request.executionSafeguards) }),
        ),
        'utf8',
      );
      const toolchains = await this.options
        .toolchains?.(request.workspace.runtimePath)
        .catch(() => undefined);
      const spec: ClaudeSpawnSpec = {
        executable: this.runtime.executable,
        cwd: request.workspace.runtimePath,
        configDir,
        homeDir: ephemeralHome,
        environment: withToolchains(
          {
            ...this.environment,
            ...dependencyCacheEnvironment(request.workspace.runtimePath),
          },
          toolchains,
        ),
        defaultEnvironment: this.profile.spawnDefaults,
        webAccess: webAccessEnabled(request.executionSafeguards),
        modelId: this.runtime.modelId,
        ...effortOption(this.profile, this.hostEnvironment),
        settingsPath,
        initializeTimeoutMs: this.initializeTimeoutMs,
        turnTimeoutMs: this.turnTimeoutMs,
        shutdownTimeoutMs: this.shutdownTimeoutMs,
        // WSL workers launch isolated (mount namespace hides /mnt/c);
        // every other platform spawns direct. Test seams (spawnProcess)
        // take precedence inside the client regardless.
        ...(launcher === undefined ? {} : { launcher }),
      };
      this.client = await this.clientFactory(spec);
      session = await this.client.startSession();
      let recoveryContext = '';
      const contextBudget = new ContextBudget(this.options.contextWindowTokens ?? 200_000);
      const freshClient = async (effortOverride?: string) => {
        await this.dispose();
        if (this.cancelled)
          throw this.error('CANCEL_FAILED', 'Run cancelled before report recovery.');
        // The workspace can vanish mid-run (run 01M63HWV: bwrap "Can't find
        // source path"). Recreate the disposable cwd/home/settings so the
        // fresh, tool-free recovery session can still start; the report
        // reads the host ledger, never the workspace.
        if (!existsSync(spec.cwd) || !existsSync(settingsPath)) {
          mkdirSync(spec.cwd, { recursive: true });
          mkdirSync(ephemeralClaudeDir, { recursive: true });
          mkdirSync(configDir, { recursive: true });
          writeFileSync(
            settingsPath,
            JSON.stringify(
              buildClaudeSettings({
                allowedDomains: allowedAgentHosts(request.executionSafeguards),
              }),
            ),
            'utf8',
          );
        }
        const candidate = await this.clientFactory(
          effortOverride === undefined ? spec : { ...spec, effort: effortOverride },
        );
        if (this.cancelled) {
          await candidate.close();
          throw this.error('CANCEL_FAILED', 'Run cancelled before report recovery.');
        }
        this.client = candidate;
        this.closePromise = undefined;
        session = await candidate.startSession();
        if (this.cancelled)
          throw this.error('CANCEL_FAILED', 'Run cancelled before report recovery.');
      };
      /** The investigator's per-check closing statements, labelled unverified for fresh sessions. */
      let conclusionBlock = '';
      const startReportContext = async (conclusions?: string) => {
        if (conclusions !== undefined) conclusionBlock = conclusions;
        await freshClient();
        recoveryContext =
          buildRecoveryReportContext(request, this.toolNotes.render(), conclusionBlock) + '\n';
        contextBudget.reset();
      };
      markRuntimeVerified(this.profile);
      const pipeline = pipelineContext(this.profile, this.secrets);
      // STAGE 1 — planning with one bounded correction. A prose-first or
      // misshapen plan retries once in the same session with the parse
      // error fed back; planning ops stay valid (ledger not frozen yet).
      // Each planning turn spawns its own owned child (same session id
      // minted once; resume chain continues into investigation).
      let planResult: ReturnType<typeof SentryInvestigationPlanV1Schema.parse> | undefined;
      let planCorrection: string[] | undefined;
      let planRejection = '';
      let planningTurns = 0;
      let planningUsage: AgentUsage | undefined;
      for (let attempt = 1; attempt <= MAX_PLANNING_ATTEMPTS; attempt += 1) {
        let planning: CollectedTurn;
        {
          // Live: each observed event is yielded to the coordinator
          // mid-turn (activity-aware timeout refresh); the resolved
          // turn feeds plan parsing only (its events already yielded).
          const live = this.streamPhaseTurn(
            session,
            planCorrection === undefined
              ? buildQaPlanningPrompt(request)
              : buildPlanningCorrectionIntro(planCorrection),
            request.agentRunId,
            'planning',
          );
          try {
            let step = await live.next();
            while (step.done !== true) {
              yield step.value;
              step = await live.next();
            }
            planning = step.value;
          } catch (cause) {
            // Loop abort: unflushed tail only (live events already sent).
            for (const emitted of partialTurnEvents(cause)) yield emitted;
            throw cause;
          }
        }
        planningTurns += 1;
        contextBudget.observeTurn(planning.usage);
        planningUsage = sumUsage(planningUsage, planning.usage ?? {});
        if (planning.text.trim().length === 0) {
          planCorrection = ['Planning turn produced no response.'];
          planRejection = describePlanRejection(undefined, true);
        } else {
          try {
            planResult = applyRetestPlan(
              reportableDepthPlan(
                SentryInvestigationPlanV1Schema.parse(
                  parseWholeJson(planning.text, 'planning', pipeline),
                ),
                depthPolicy(request.task.context) !== undefined,
                maxPlannedChecks(request.task.context),
              ),
              request.task.context,
            );
            break;
          } catch (cause) {
            planCorrection = [boundCorrectionMessage(messageOf(cause))];
            planRejection = describePlanRejection(cause);
          }
        }
        if (attempt < MAX_PLANNING_ATTEMPTS) {
          yield event(request.agentRunId, {
            type: 'warning',
            code: eventCode(this.profile, 'PLANNING_RETRY'),
            message:
              'Claude Code planning attempt ' +
              attempt +
              ' rejected (' +
              planRejection +
              '); retrying planning only.',
          });
        } else {
          throw this.error(
            'INVALID_RESULT',
            'Claude Code planning failed after ' +
              MAX_PLANNING_ATTEMPTS +
              ' attempts: ' +
              (planCorrection ?? []).map(boundCorrectionMessage).join('; '),
          );
        }
      }
      if (planResult === undefined)
        throw this.error('INVALID_RESULT', 'Claude Code produced no plan.');
      const plan = {
        id: createInvestigationPlanId(),
        qaRunId: request.qaRunId,
        agentRunId: request.agentRunId,
        agentStackId: request.agentStackId,
        projectSnapshotId: request.workspace.snapshotId,
        projectContextSnapshotId: request.projectContextSnapshotId,
        ...planResult,
        createdAt: nowIsoTimestamp(),
      };
      yield event(request.agentRunId, { type: 'investigation.plan.created', plan });
      yield event(request.agentRunId, {
        type: 'agent.status',
        status: 'investigating',
        message: 'Claude Code is executing the frozen plan.',
      });
      // STAGE 2 — investigation only. Terminal prose is ignored (never
      // parsed as a result, never persisted as reasoning); tool events
      // carry the evidentiary facts. Live: yielded mid-turn so the
      // coordinator's activity window tracks real tool work.
      // Investigation: one host-driven turn per frozen check (see
      // DeepSeek adapter). A dead turn blocks only its remaining checks.
      const depth = depthPolicy(request.task.context);
      let reportingIssued = 0;
      const investigation = yield* investigateChecks<CollectedTurn>({
        agentLabel: 'Claude Code',
        agentRunId: request.agentRunId,
        plan: planResult,
        depth,
        operations: this.observedOperations,
        contextBudget,
        network: {
          webAccess: webAccessEnabled(request.executionSafeguards),
          toolDownloads: toolDownloadsEnabled(request.executionSafeguards),
          ...browserNetworkOption(),
          sandboxNotes: [CLAUDE_SANDBOX_PLACEHOLDER_NOTE, CLAUDE_SANDBOX_INSTALL_NOTE],
        },
        event: (body) => event(request.agentRunId, body),
        streamTurn: (turnText) =>
          this.streamPhaseTurn(session!, turnText, request.agentRunId, 'investigation'),
        stop: () => this.dispose(),
        freshSession: freshClient,
        compactionSeed: (completedChecks, conclusions) =>
          buildInvestigationCompactionContext(
            request,
            planResult!,
            this.observedOperations,
            this.toolNotes.render(),
            completedChecks,
            conclusions,
          ) + '\n',
        startReportContext,
        cancelled: () => this.cancelled,
        hazardFiles: () => scanHazardFiles(request.workspace.runtimePath, 40, originalSource),
        // Per-agent setting (Settings → Providers): end the extra rounds once they stop finding defects.
        stopExtraRoundsWhenIdle: stopExtraRoundsWhenIdle(
          this.hostEnvironment[settingName(this.profile, 'STOP_IDLE')],
        ),
        isTurnTimeout: (cause) => cause instanceof ClaudeTurnTimeoutError,
        // A spawn failure (E2BIG, EAGAIN, ...) after banked operations, or a
        // sandbox that died mid-run after commands already executed (a
        // cold-start sandbox failure has no executed command and still
        // fails fast), is infrastructure loss, not a verdict: block the
        // remaining checks and report the banked facts from a fresh context
        // instead of failing the run and discarding finished work.
        isSalvageable: (cause) =>
          (this.observedOperations.size > 0 && isSpawnFailure(cause)) ||
          (isMidRunSandboxFailure(cause) && hasExecutedCommand(this.observedOperations)),
        partialEvents: (cause) => partialTurnEvents(cause),
      });
      conclusionBlock = renderCheckConclusions(planResult, investigation.checkConclusions);
      const { blockedChecks, unprovenChecks, redRetryChecks } = investigation;
      // From here until the report is accepted, a failure would lose these conclusions: keep them.
      this.unreportedInvestigation = {
        plan: planResult,
        conclusions: investigation.checkConclusions,
      };
      const investigationUsage = investigation.usage;
      const investigationTurns = investigation.steps;

      // STAGE 3 — reporting against the frozen ledger. Strict whole-
      // document JSON only. Provider structured output (--json-schema)
      // is REMOVED from the report flow: measured live, the schema path
      // never produced a successful report and killed two runs (~20min
      // validator fights → run timeout), in both default and repair
      // positions. Parse failures recycle through the correction loop
      // (bounded report attempts); investigation never reruns.
      yield event(request.agentRunId, {
        type: 'agent.status',
        status: 'reporting',
        message: 'Claude Code is serializing the frozen investigation into a report.',
      });
      // Prevention: reporting is the context peak — rotate first when the
      // investigation session is near its window (see DeepSeek adapter).
      if (
        recoveryContext === '' &&
        contextBudget.shouldRotate(
          estimatePromptTokens(buildQaReportPrompt(planResult, this.observedOperations)),
        )
      ) {
        await startReportContext();
        yield event(request.agentRunId, {
          type: 'warning',
          code: 'QA_CONTEXT_COMPACTED',
          message:
            'Context budget reached before reporting; reporting from a fresh session seeded with host-observed facts only.',
        });
      }
      let contextReportRecovered = false;
      const reportTurns: Array<{ usage?: AgentUsage }> = [];
      let result: SentryAgentReportV2 | undefined;
      let built: BuiltReportAttempt | undefined;
      let correction: string[] | undefined;
      let groundingRepairUsed = false;
      let checkpoint: { result: SentryAgentReportV2; built: BuiltReportAttempt } | undefined;
      let validationCleanupFailed = false;
      const stopValidation = async (): Promise<void> => {
        await (this.client?.close() ?? Promise.resolve());
      };
      for (let reportPass = 0; reportPass < (depth === undefined ? 1 : 2); reportPass += 1) {
        try {
          for (let attempt = 1; attempt <= MAX_REPORT_ATTEMPTS; attempt += 1) {
            let reporting: CollectedTurn | undefined;
            let errors: string[] | undefined;
            try {
              const reportText =
                recoveryContext +
                buildQaReportPrompt(
                  planResult,
                  this.observedOperations,
                  recoveryContext ? undefined : correction,
                );
              recoveryContext = '';
              reportingIssued += 1;
              // Live: report-turn events stream mid-turn; the resolved turn
              // feeds report parsing only (its events already yielded).
              if (reportPass > 0) {
                reporting = await boundedValidation(
                  () =>
                    this.runTurn(session!, reportText, request.agentRunId, 'reporting', {
                      forbidTools: true,
                    }),
                  Math.max(1, depth!.deadlineAt - Date.now() - 30_000),
                  stopValidation,
                );
                for (const emitted of reporting.events) yield emitted;
              } else {
                const work = this.streamPhaseTurn(
                  session!,
                  reportText,
                  request.agentRunId,
                  'reporting',
                  { forbidTools: true },
                );
                const live =
                  depth === undefined
                    ? work
                    : limitPhase(
                        work,
                        reportAttemptDeadline(depth.deadlineAt, attempt),
                        () => this.dispose(),
                        'Reporting',
                      );
                // The report arrives as one long reply with nothing to stream while it is written. A run that
                // is only waiting for it must not look stalled (the run engine ends a silent agent), so a
                // status event goes out every minute the report is still coming.
                let pending = live.next();
                let step: IteratorResult<HarnessEvent, CollectedTurn> | undefined;
                while (step === undefined || step.done !== true) {
                  let timer: ReturnType<typeof setTimeout> | undefined;
                  const raced = await Promise.race([
                    pending.then((value) => ({ value })),
                    new Promise<undefined>((resolve) => {
                      timer = setTimeout(() => resolve(undefined), REPORT_HEARTBEAT_MS);
                    }),
                  ]);
                  clearTimeout(timer);
                  if (raced === undefined) {
                    yield event(request.agentRunId, {
                      type: 'agent.status',
                      status: 'reporting',
                      message: 'Claude Code is still writing the report.',
                    });
                    continue;
                  }
                  step = raced.value;
                  if (step.done === true) break;
                  yield step.value;
                  pending = live.next();
                }
                reporting = (step as IteratorReturnResult<CollectedTurn>).value;
              }
            } catch (cause) {
              for (const emitted of partialTurnEvents(cause)) yield emitted;
              // Firewall trip: the model attempted a tool call in the
              // tool-free turn. Per protocol this fails the REPORT ATTEMPT
              // (not the run): the correction loop tells the model to
              // serialize from the frozen ledger without tools.
              if (isContextWindowExceeded(cause) && !contextReportRecovered && !this.cancelled) {
                // Reactive compaction: rotate once to a fresh report-only
                // context and retry there (see DeepSeek adapter).
                contextReportRecovered = true;
                await startReportContext();
                if (attempt >= MAX_REPORT_ATTEMPTS) attempt -= 1;
                errors = [
                  'Context window exceeded. Return a shorter complete report from observed facts only.',
                ];
                yield event(request.agentRunId, {
                  type: 'warning',
                  code: 'QA_CONTEXT_COMPACTED',
                  message:
                    'Provider reported context overflow during reporting; retrying in a fresh session seeded with host-observed facts only.',
                });
              } else if (
                cause instanceof PhaseDeadlineReached &&
                reportPass === 0 &&
                depth !== undefined &&
                attempt < MAX_REPORT_ATTEMPTS &&
                !this.cancelled
              ) {
                await startReportContext();
                errors = [
                  'Reporting time budget reached. Return a shorter complete report from observed facts only.',
                ];
              } else if (isClaudeCodeError(cause, 'REPORT_TOOL_FORBIDDEN')) {
                errors = [
                  boundCorrectionMessage(messageOf(cause)) +
                    ' The reporting stage is tool-free: ' +
                    'serialize ONLY from the investigation already completed, using ONLY the frozen ledger below. ' +
                    'Do not run commands, read files, or use any tools.',
                ];
              } else {
                throw cause;
              }
            }
            // A completed report turn consumed a model turn: account it.
            // Live events already yielded above stay persisted either way;
            // the resolved turn feeds parsing only (never re-yielded).
            if (reporting !== undefined) {
              if (reporting.usage === undefined) reportTurns.push({});
              else reportTurns.push({ usage: reporting.usage });
              const candidate = parseReportAttempt(reporting.text, pipeline);
              if (!candidate.ok) {
                errors = candidate.errors;
              } else {
                try {
                  const grounded = applyUnprovenChecks(
                    applyBlockedChecks(
                      depth === undefined
                        ? resolveReportChecks(planResult, candidate.report)
                        : groundCoverage(
                            resolveReportChecks(planResult, candidate.report),
                            this.observedOperations,
                          ),
                      blockedChecks,
                    ),
                    unprovenChecks,
                    redRetryChecks,
                  );
                  const missing = depth === undefined ? [] : coverageErrors(planResult, grounded);
                  if (missing.length > 0) throw new Error(missing.join('\n'));
                  built = await this.buildReportAttempt(request, grounded, pipeline);
                  result = grounded;
                  if (built.groundingRepairs.length > 0)
                    yield event(request.agentRunId, {
                      type: 'warning',
                      code: 'QA_GROUNDING_DOWNGRADED',
                      message:
                        'Ungrounded confidence downgraded, findings preserved: ' +
                        built.groundingRepairs.join('; '),
                    });
                  break;
                } catch (cause) {
                  errors = [boundCorrectionMessage(messageOf(cause))];
                }
              }
            }
            // Firewall trips (reporting undefined) arrive here with errors
            // already set; parse/build failures arrive via the block above.
            if (errors === undefined) {
              throw this.error(
                'INVALID_RESULT',
                'Claude Code report attempt produced no result and no error.',
              );
            }
            correction = errors;
            if (
              attempt < MAX_REPORT_ATTEMPTS &&
              !groundingRepairUsed &&
              !this.cancelled &&
              isGroundingRepairableError(errors)
            ) {
              // One bounded tool-enabled repair in the live session (see
              // the DeepSeek adapter for the shared contract).
              groundingRepairUsed = true;
              yield event(request.agentRunId, {
                type: 'warning',
                code: 'QA_GROUNDING_REPAIR',
                message:
                  'Report lacks observed grounding; running the single missing operation before one report retry.',
              });
              try {
                const repair = await this.runTurn(
                  session!,
                  buildGroundingRepairPrompt(errors, this.observedOperations),
                  request.agentRunId,
                  'investigation',
                );
                for (const emitted of repair.events) yield emitted;
                reportTurns.push(repair.usage === undefined ? {} : { usage: repair.usage });
              } catch {
                // Fall through: the tool-free correction below still runs.
              }
            }
            if (attempt < MAX_REPORT_ATTEMPTS) {
              // Observability: persist the bounded rejection reasons (not just
              // the count) so a failed correction loop is diagnosable from run
              // history without the model's raw report text.
              const reasonPreview = errors
                .slice(0, 3)
                .map((issue) => boundCorrectionMessage(issue))
                .join('; ')
                .slice(0, 1_500);
              yield event(request.agentRunId, {
                type: 'warning',
                code: eventCode(this.profile, 'REPORT_RETRY'),
                message: (
                  'Claude Code report attempt ' +
                  attempt +
                  ' rejected; retrying report only (' +
                  errors.length +
                  ' issues): ' +
                  reasonPreview
                ).slice(0, 2_000),
              });
            } else {
              throw this.error(
                'INVALID_RESULT',
                'Claude Code report failed after ' +
                  MAX_REPORT_ATTEMPTS +
                  ' attempts: ' +
                  errors.map(boundCorrectionMessage).join('; '),
              );
            }
          }
        } catch (cause) {
          if (checkpoint === undefined) throw cause;
          try {
            await stopValidation();
          } catch {
            validationCleanupFailed = true;
          }
          if (cause instanceof Error && cause.message === 'QA_VALIDATION_CLEANUP_FAILED')
            validationCleanupFailed = true;
          result = checkpoint.result;
          built = checkpoint.built;
          yield event(request.agentRunId, {
            type: 'warning',
            code: 'QA_VALIDATION_INCOMPLETE',
            message:
              'Optional refinement did not complete; the validated checkpoint report is retained. Analysis is partial.',
          });
          break;
        }
        if (result === undefined || built === undefined) break;
        if (reportPass > 0 || depth === undefined) break;
        checkpoint = { result, built };
        yield event(request.agentRunId, {
          type: 'report.checkpoint',
          findings: built.findings,
          evidence: [...built.evidenceByKey.values()],
        });
        yield event(request.agentRunId, {
          type: 'agent.message',
          message: 'QA_REPORT_CHECKPOINT_READY: valid report prepared before optional validation.',
        });
        // The validated checkpoint IS the final report (see DeepSeek).
        yield event(request.agentRunId, {
          type: 'warning',
          code: 'QA_CHALLENGE_NOT_RUN',
          message: 'Checkpoint report is final; no self-challenge stage.',
        });
        break;
      }
      if (result === undefined || built === undefined)
        throw this.error('INVALID_RESULT', 'Claude Code produced no report.');
      const attempt = built;
      yield event(request.agentRunId, { type: 'agent.message', message: result.summary });
      for (const check of result.checks) {
        yield event(request.agentRunId, {
          type: 'agent.message',
          message:
            '[' +
            check.status +
            '] ' +
            check.name +
            (check.details === undefined ? '' : ' — ' + check.details),
        });
      }
      for (const hypothesis of result.hypotheses) {
        yield event(request.agentRunId, {
          type: 'investigation.hypothesis.discovered',
          hypothesis: {
            schemaVersion: 1,
            id: createInvestigationHypothesisId(),
            qaRunId: request.qaRunId,
            agentRunId: request.agentRunId,
            ...hypothesis,
            discoveredAt: nowIsoTimestamp(),
          },
        });
      }
      for (const evidence of attempt.evidenceByKey.values())
        yield event(request.agentRunId, { type: 'evidence.submitted', evidence });
      for (const finding of attempt.findings)
        yield event(request.agentRunId, { type: 'finding.submitted', finding });
      if (
        depth !== undefined &&
        result.checks.some((check) => ['not_run', 'inconclusive'].includes(check.status))
      )
        yield event(request.agentRunId, {
          type: 'warning',
          code: 'QA_COVERAGE_PARTIAL',
          message: 'Analysis is partial: applicable planned checks remain unverified.',
        });
      for (const limitation of result.limitations)
        yield event(request.agentRunId, {
          type: 'warning',
          code: eventCode(this.profile, 'LIMITATION'),
          message: limitation,
        });
      // Actual turn accounting: every planning attempt + investigation +
      // every report attempt (initial, schema-fallback retries,
      // corrections). Never hardcoded.
      let summed = sumUsage(planningUsage, investigationUsage ?? {});
      for (const turn of reportTurns) summed = sumUsage(summed, turn.usage ?? {});
      const usage: AgentUsage = {
        ...summed,
        turns: planningTurns + investigationTurns + reportingIssued,
      };
      yield event(request.agentRunId, { type: 'usage.updated', usage });
      if (validationCleanupFailed) {
        yield event(request.agentRunId, {
          type: 'run.failed',
          failure: {
            code: 'QA_VALIDATION_CLEANUP_FAILED',
            message:
              'Validation process cleanup could not be confirmed; checkpoint output was retained.',
            retryable: false,
          },
        });
      } else {
        yield event(request.agentRunId, {
          type: 'run.completed',
          usage,
        });
      }
    } catch (cause) {
      // Structured-first classification: typed harness errors (loop,
      // firewall, timeouts) pass through verbatim; transport/process
      // failures map via classifyTurnFailure. Auth/sandbox hints apply
      // only when no precise signal exists.
      const typed =
        cause instanceof PhaseDeadlineReached
          ? new ClaudeCodeHarnessError('QA_REPORT_DEADLINE', cause.message, false)
          : cause instanceof ClaudeCodeHarnessError
            ? cause
            : (() => {
                const text = String(cause);
                if (
                  /not logged in|login|authentication_failed|unauthorized|api key|credential|sign in|401/i.test(
                    text,
                  )
                )
                  return this.error('AUTH_FAILED', redactDiagnostic(cause, this.secrets));
                if (/sandbox/i.test(text))
                  return this.error('SANDBOX_UNAVAILABLE', redactDiagnostic(cause, this.secrets));
                return this.classifyTurnFailure(cause, 'run');
              })();
      // A failed report must not erase an investigation that finished: keep what each check concluded.
      for (const message of unreportedInvestigationMessages(
        this.unreportedInvestigation,
        typed.code,
      ))
        yield event(request.agentRunId, { type: 'agent.message', message });
      yield event(request.agentRunId, {
        type: 'run.failed',
        failure: {
          code: typed.code,
          message: redactDiagnostic(typed, this.secrets),
          retryable: typed.retryable,
        },
      });
    } finally {
      // Ephemeral state destroyed after extraction: home profile,
      // transcripts, plugins, skills, hooks, MCP config, memory, settings.
      // Only canonical observable data already persisted by the
      // coordinator survives.
      await releaseEphemeralHome(claudeHome);
    }
  }

  async cancel(_runId: AgentRunId): Promise<void> {
    this.cancelled = true;
    try {
      // Live cancel: abort the in-flight owned turn immediately so the
      // child dies while the turn is active (not at process exit), then
      // dispose the client. Owned handle only — never by process name.
      const turn = this.activeTurn;
      if (turn !== undefined) await turn.abort().catch(() => undefined);
      await this.dispose();
    } catch (cause) {
      throw this.error('CANCEL_FAILED', redactDiagnostic(cause, this.secrets), true);
    }
  }

  async dispose(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    const client = this.client;
    const turn = this.activeTurn;
    if (client === undefined && turn === undefined) {
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closePromise = (async () => {
      if (turn !== undefined) await turn.abort().catch(() => undefined);
      this.activeTurn = undefined;
      if (client !== undefined) await client.close();
    })();
    return this.closePromise;
  }

  getShutdownDiagnostics(): readonly HarnessDiagnostic[] {
    return this.shutdownDiagnostics;
  }
}

/** Sum per-step token usage; unknown stays unknown (never zero). */
function sumUsage(first: AgentUsage | undefined, second: AgentUsage): AgentUsage {
  if (first === undefined) return second;
  const add = (a?: number, b?: number): number | undefined =>
    a === undefined ? b : b === undefined ? a : a + b;
  return {
    inputTokens: add(first.inputTokens, second.inputTokens),
    outputTokens: add(first.outputTokens, second.outputTokens),
    cachedInputTokens: add(first.cachedInputTokens, second.cachedInputTokens),
    turns: add(first.turns, second.turns),
    durationMs: add(first.durationMs, second.durationMs),
  };
}

/** The Claude agent: Claude Code talking to Anthropic. */
export class ClaudeAgentHarnessAdapter extends ClaudeCodeHarnessAdapter {
  constructor(options: ClaudeCodeHarnessAdapterOptions = {}) {
    super(CLAUDE_AGENT_PROFILE, options);
  }
}

/** The GLM agent: Claude Code talking to Z.AI. */
export class GlmHarnessAdapter extends ClaudeCodeHarnessAdapter {
  constructor(options: ClaudeCodeHarnessAdapterOptions = {}) {
    super(GLM_AGENT_PROFILE, options);
  }
}
