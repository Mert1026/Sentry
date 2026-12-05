import type {
  ClaudeBinaryErrorKind,
  ClaudeCodeErrorKind,
  ClaudeCodeHarnessErrorCode,
} from './errors.js';

/**
 * Two Sentry agents run on Claude Code: "Claude" talks to Anthropic, "GLM" talks to Z.AI through
 * Claude Code's Anthropic-compatible route. Everything they share (sandbox, launch, streaming, the
 * QA pipeline) lives once in this package; a profile holds only what differs between them.
 */
export interface ClaudeCodeAgentProfile {
  readonly agent: 'claude' | 'glm';
  /** Short name in messages: "Claude", "GLM". */
  readonly label: string;
  /** Harness adapter id stored with every run. */
  readonly adapterId: 'claude' | 'claude-code';
  readonly adapterDisplayName: string;
  readonly stackId: string;
  readonly stackDisplayName: string;
  readonly modelDisplayName: string;
  readonly provider: string;
  /** Prefix of the agent's Sentry settings: <prefix>_MODEL, _PROVIDER, _REASONING, _STOP_IDLE. */
  readonly settingPrefix: 'SENTRY_ANTHROPIC' | 'SENTRY_GLM';
  /** Prefix of the systemd units (and probes) this agent starts. */
  readonly unitPrefix: string;
  /** Non-prefixed Claude Code / provider variable names the worker may receive. */
  readonly explicitConfigNames: readonly string[];
  /**
   * Exact secret-bearing names allowed into the Claude Code PARENT process. The subprocess scrub
   * keeps them out of model-controlled commands.
   */
  readonly allowedSecretEnvNames: readonly string[];
  /** Spawn variables set by default; an explicit value in the spawn spec still wins. */
  readonly spawnDefaults: Readonly<Record<string, string>>;
}

/** The agent's prefixed error code for a kind, exactly as earlier releases stored it. */
export function errorCode(
  profile: ClaudeCodeAgentProfile,
  kind: ClaudeCodeErrorKind,
): ClaudeCodeHarnessErrorCode {
  if (profile.agent === 'claude') return `CLAUDE_${kind}`;
  const binaryKinds: readonly string[] = [
    'VERSION_UNVERIFIED',
    'VERSION_UNSUPPORTED',
    'RUNTIME_MISMATCH',
  ] satisfies readonly ClaudeBinaryErrorKind[];
  return (
    binaryKinds.includes(kind) ? `GLM_CLAUDE_${kind}` : `GLM_${kind}`
  ) as ClaudeCodeHarnessErrorCode;
}

/** A run-event or warning code with the agent's prefix, for example CLAUDE_REPORT_RETRY. */
export function eventCode(profile: ClaudeCodeAgentProfile, name: string): string {
  return (profile.agent === 'claude' ? 'CLAUDE_' : 'GLM_') + name;
}

/** Name of one of the agent's own Sentry settings, for example SENTRY_GLM_MODEL. */
export function settingName(
  profile: ClaudeCodeAgentProfile,
  name: 'MODEL' | 'PROVIDER' | 'REASONING' | 'STOP_IDLE' | 'AUTH',
): string {
  return profile.settingPrefix + '_' + name;
}

/** Claude Code caps one reply at 32000 output tokens and fails the whole turn above it. */
export const DEFAULT_CLAUDE_MAX_OUTPUT_TOKENS = '64000' as const;

const SHARED_CONFIG_NAMES = [
  'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
  'CLAUDE_CODE_DISABLE_BUILTIN_AGENTS',
  'CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS',
] as const;

export const CLAUDE_AGENT_PROFILE: ClaudeCodeAgentProfile = {
  agent: 'claude',
  label: 'Claude',
  adapterId: 'claude',
  adapterDisplayName: 'Claude Adapter',
  stackId: 'stack_claude_main',
  stackDisplayName: 'Claude QA Agent',
  modelDisplayName: 'Claude',
  provider: 'anthropic',
  settingPrefix: 'SENTRY_ANTHROPIC',
  unitPrefix: 'sentry-claude-',
  // ANTHROPIC_BASE_URL, ANTHROPIC_MODEL and ANTHROPIC_AUTH_TOKEN are deliberately absent: they are
  // the GLM agent's Z.AI route and credential. The Claude agent must never inherit them, so it
  // always reaches Anthropic itself and never sends a request (or a token) to another provider.
  explicitConfigNames: ['ANTHROPIC_API_KEY', ...SHARED_CONFIG_NAMES],
  allowedSecretEnvNames: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  // Observed: a full-depth run died after ~70 minutes with CLAUDE_START_FAILED at the 32000 cap.
  spawnDefaults: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: DEFAULT_CLAUDE_MAX_OUTPUT_TOKENS },
};

export const GLM_AGENT_PROFILE: ClaudeCodeAgentProfile = {
  agent: 'glm',
  label: 'GLM',
  adapterId: 'claude-code',
  adapterDisplayName: 'Claude Code GLM Adapter',
  stackId: 'stack_glm_main',
  stackDisplayName: 'GLM QA Agent',
  modelDisplayName: 'GLM-5.3-Flash',
  provider: 'zai-anthropic',
  settingPrefix: 'SENTRY_GLM',
  unitPrefix: 'sentry-glm-',
  explicitConfigNames: [
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_MODEL',
    'ANTHROPIC_AUTH_TOKEN',
    ...SHARED_CONFIG_NAMES,
  ],
  allowedSecretEnvNames: ['ANTHROPIC_AUTH_TOKEN'],
  // The Z.AI route keeps Claude Code's own output cap.
  spawnDefaults: {},
};
