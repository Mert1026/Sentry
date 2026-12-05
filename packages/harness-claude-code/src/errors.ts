/** What went wrong, without the agent prefix. The full code adds the agent's prefix (see profile.ts). */
export type ClaudeCodeErrorKind =
  | 'STACK_UNAVAILABLE'
  | 'BINARY_NOT_FOUND'
  | 'MODEL_NOT_CONFIGURED'
  | 'START_FAILED'
  | 'AUTH_FAILED'
  | 'SANDBOX_UNAVAILABLE'
  | 'INVALID_RESULT'
  | 'SUBAGENT_FORBIDDEN'
  | 'REPORT_TOOL_FORBIDDEN'
  | 'TOOL_LOOP'
  | 'TOOL_PERMISSION_UNAVAILABLE'
  | 'VERSION_UNVERIFIED'
  | 'VERSION_UNSUPPORTED'
  | 'RUNTIME_MISMATCH'
  | 'CANCEL_FAILED'
  | 'INIT_TIMEOUT'
  | 'TURN_TIMEOUT'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_TRANSIENT'
  | 'PROVIDER_BAD_REQUEST'
  | 'BINARY_START_FAILED';

/** Kinds that GLM reports as GLM_CLAUDE_*: they are about the Claude Code binary, not the GLM provider. */
export type ClaudeBinaryErrorKind =
  'VERSION_UNVERIFIED' | 'VERSION_UNSUPPORTED' | 'RUNTIME_MISMATCH';

/**
 * Error codes as runs, the CLI and the Desktop already store and show them. The Claude agent uses
 * CLAUDE_*, the GLM agent GLM_* (GLM_CLAUDE_* for problems with the Claude Code binary itself).
 */
export type ClaudeCodeHarnessErrorCode =
  | 'QA_REPORT_DEADLINE'
  | `CLAUDE_${ClaudeCodeErrorKind}`
  | `GLM_${Exclude<ClaudeCodeErrorKind, ClaudeBinaryErrorKind>}`
  | `GLM_CLAUDE_${ClaudeBinaryErrorKind}`;

const PREFIX = /^(GLM_CLAUDE_|GLM_|CLAUDE_)/;

export class ClaudeCodeHarnessError extends Error {
  constructor(
    readonly code: ClaudeCodeHarnessErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'ClaudeCodeHarnessError';
  }

  /** The code without its agent prefix, so checks read the same for every agent. */
  get kind(): ClaudeCodeErrorKind | 'QA_REPORT_DEADLINE' {
    return this.code.replace(PREFIX, '') as ClaudeCodeErrorKind | 'QA_REPORT_DEADLINE';
  }
}

/** True when `cause` is a harness error of one of these kinds, whichever agent raised it. */
export function isClaudeCodeError(
  cause: unknown,
  ...kinds: readonly ClaudeCodeErrorKind[]
): cause is ClaudeCodeHarnessError {
  return (
    cause instanceof ClaudeCodeHarnessError &&
    (kinds.length === 0 || (kinds as readonly string[]).includes(cause.kind))
  );
}
