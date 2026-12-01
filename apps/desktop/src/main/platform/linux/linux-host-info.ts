/**
 * Read-only native Linux host detection (Electron main).
 *
 * Native Desktop startup is supported on Ubuntu LTS only: ID=ubuntu with a
 * VERSION_ID in SUPPORTED_UBUNTU_VERSIONS (/etc/os-release). Every other
 * host fails closed with LINUX_DISTRO_UNSUPPORTED, including Ubuntu
 * derivatives (ID_LIKE=ubuntu is never sufficient) and non-LTS releases.
 * The same rule lives in scripts/launcher/linux/lib/host-gate.sh and
 * scripts/launcher/launcher-logic.mjs.
 */

export interface LinuxDistributionInfo {
  /** Lower-cased ID field (e.g. 'ubuntu'). */
  readonly id: string;
  /** Lower-cased ID_LIKE field, when present. */
  readonly idLike?: string | undefined;
  /** VERSION_ID field (e.g. '24.04'), when present. */
  readonly versionId?: string | undefined;
  /** Human-readable PRETTY_NAME (or NAME) for diagnostics. */
  readonly prettyName: string;
}

/** The only native Linux distribution Sentry Desktop supports. */
export const SUPPORTED_DISTRIBUTION_ID = 'ubuntu';

/** Ubuntu LTS releases Sentry Desktop supports natively. */
export const SUPPORTED_UBUNTU_VERSIONS: readonly string[] = ['24.04', '26.04'];

/** Human-readable support statement shared by errors and the fatal screen. */
export const SUPPORTED_HOST_LABEL = 'Ubuntu 24.04 LTS and 26.04 LTS';

/** Parse /etc/os-release content (KEY=value, optionally quoted). */
export function parseOsRelease(content: string): LinuxDistributionInfo {
  const fields = new Map<string, string>();
  for (const line of content.split('\n')) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const raw = match[2].trim();
    const unquoted =
      raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    fields.set(match[1], unquoted);
  }
  const id = (fields.get('ID') ?? '').toLowerCase();
  const idLike = fields.get('ID_LIKE')?.toLowerCase();
  const versionId = fields.get('VERSION_ID');
  const prettyName = fields.get('PRETTY_NAME') ?? fields.get('NAME') ?? id;
  return {
    id,
    ...(idLike === undefined ? {} : { idLike }),
    ...(versionId === undefined ? {} : { versionId }),
    prettyName,
  };
}

/** Read /etc/os-release; undefined when unreadable (not a Linux host). */
export async function readOsReleaseFile(): Promise<string | undefined> {
  try {
    const { readFile } = await import('node:fs/promises');
    return await readFile('/etc/os-release', 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Detect the native Linux distribution. Returns undefined when the host
 * facts cannot be read; callers fail closed (never assume support).
 */
export async function detectLinuxDistribution(
  readOsRelease: () => Promise<string | undefined> = readOsReleaseFile,
): Promise<LinuxDistributionInfo | undefined> {
  const content = await readOsRelease().catch(() => undefined);
  if (content === undefined || content.trim().length === 0) return undefined;
  const info = parseOsRelease(content);
  if (info.id.length === 0) return undefined;
  return info;
}

/** True only for a supported Ubuntu LTS release. */
export function isSupportedLinuxHost(info: LinuxDistributionInfo | undefined): boolean {
  return (
    info?.id === SUPPORTED_DISTRIBUTION_ID &&
    info.versionId !== undefined &&
    SUPPORTED_UBUNTU_VERSIONS.includes(info.versionId)
  );
}

export function unsupportedDistroError(prettyName: string): Error {
  return Object.assign(
    new Error(
      'Native Linux support currently targets ' +
        SUPPORTED_HOST_LABEL +
        ' only. Detected: ' +
        prettyName +
        '.',
    ),
    { code: 'LINUX_DISTRO_UNSUPPORTED' },
  );
}
