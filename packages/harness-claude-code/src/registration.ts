import { AgentStackDefinitionSchema, type AgentRuntimeIdentity } from '@qa/schemas';
import type { HarnessAdapterRegistration } from '@qa/harness-protocol';
import { ClaudeCodeHarnessError } from './errors.js';
import { ClaudeCodeHarnessAdapter, type ClaudeCodeHarnessAdapterOptions } from './adapter.js';
import {
  assertAuthConfigured,
  assertEndpointConfigured,
  probeClaudeExecutable,
  resolveAgentRuntime,
  resolveClaudeExecutableIdentity,
} from './discovery.js';
import { CLAUDE_AGENT_PROFILE, GLM_AGENT_PROFILE, type ClaudeCodeAgentProfile } from './profile.js';
import { CLAUDE_CODE_TESTED_VERSION } from './sdk.js';

/** The Claude agent: Claude Code talking to Anthropic. */
export function createClaudeRegistration(
  options: ClaudeCodeHarnessAdapterOptions = {},
): HarnessAdapterRegistration {
  return createClaudeCodeRegistration(CLAUDE_AGENT_PROFILE, options);
}

/** The GLM agent: Claude Code talking to Z.AI. */
export function createGlmRegistration(
  options: ClaudeCodeHarnessAdapterOptions = {},
): HarnessAdapterRegistration {
  return createClaudeCodeRegistration(GLM_AGENT_PROFILE, options);
}

export function createClaudeCodeRegistration(
  profile: ClaudeCodeAgentProfile,
  options: ClaudeCodeHarnessAdapterOptions = {},
): HarnessAdapterRegistration {
  // Runtime config resolves lazily so registering an unselected stack
  // never throws: only the selected stacks' preflight/adapter paths report
  // MODEL_NOT_CONFIGURED.
  let runtime: { modelId: string; executable: string } | undefined;
  const resolveRuntime = () => (runtime ??= resolveAgentRuntime(profile, options));
  const stack = AgentStackDefinitionSchema.parse({
    schemaVersion: 1,
    id: profile.stackId,
    displayName: profile.stackDisplayName,
    enabled: true,
    // Placeholder until preflight resolves the real model: the stack
    // definition requires a non-empty modelId, and the authoritative
    // configured value is reported by preflight/runtimeIdentity.
    model: {
      provider: profile.provider,
      modelId: 'unconfigured',
      displayName: profile.modelDisplayName,
    },
    harness: { adapterId: profile.adapterId, expectedProtocolVersion: 1 },
    execution: { supportsLocalExecution: true },
    policy: { id: 'qa-standard', version: 1 },
  });
  const runtimeIdentity: Partial<AgentRuntimeIdentity> = {
    adapterId: profile.adapterId,
    adapterVersion: '0.1.0',
    // sdkVersion names the TESTED Claude version (honest label: this is
    // what Sentry validated, not necessarily what runs). The actual
    // binary version rides in executableVersion (probed) and in the
    // VERSION_UNVERIFIED run warning on drift.
    sdkVersion: CLAUDE_CODE_TESTED_VERSION,
  };
  return {
    stack,
    preflight: async () => {
      const resolved = resolveRuntime();
      assertEndpointConfigured(profile, options.environment ?? process.env);
      assertAuthConfigured(profile, options.environment ?? process.env);
      runtimeIdentity.modelId = resolved.modelId;
      runtimeIdentity.executable = resolved.executable;
      try {
        const identity = await resolveClaudeExecutableIdentity(
          profile,
          resolved.executable,
          options.environment ?? process.env,
        );
        runtimeIdentity.executable = identity.resolved;
        if (identity.version !== undefined) runtimeIdentity.executableVersion = identity.version;
      } catch (identityError) {
        if (identityError instanceof ClaudeCodeHarnessError) throw identityError;
        runtimeIdentity.executableVersion = await probeClaudeExecutable(
          profile,
          resolved.executable,
          options.environment ?? process.env,
        );
      }
    },
    createAdapter: () =>
      new ClaudeCodeHarnessAdapter(profile, {
        ...options,
        // Probed at preflight (runs before createAdapter): lets the run
        // emit VERSION_UNVERIFIED on tested/actual drift.
        ...(runtimeIdentity.executableVersion === undefined
          ? {}
          : { executableVersion: runtimeIdentity.executableVersion }),
        onRuntimeIdentity: (identity) => {
          if (identity.harnessVersion !== undefined)
            runtimeIdentity.harnessVersion = identity.harnessVersion;
          if (identity.executableVersion !== undefined)
            runtimeIdentity.executableVersion = identity.executableVersion;
          options.onRuntimeIdentity?.(identity);
        },
      }),
    runtimeIdentity,
  };
}
