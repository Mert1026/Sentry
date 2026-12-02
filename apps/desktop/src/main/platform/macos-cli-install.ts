import { constants, existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { access, chmod, mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface MacosCliInstallOptions {
  readonly resourcesPath?: string;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly systemBinDirs?: readonly string[];
}

export interface MacosCliInstallResult {
  readonly registered: boolean;
  readonly skippedReason?: string;
  readonly linkPaths: readonly string[];
  readonly profileUpdated: boolean;
}

const DEFAULT_SYSTEM_BIN_DIRS = ['/opt/homebrew/bin', '/usr/local/bin'] as const;
const PATH_EXPORT_MARKER = '# Added by Sentry';
const PATH_EXPORT_LINE = 'export PATH="$HOME/.local/bin:$PATH"';

async function ensureSymlink(linkPath: string, targetPath: string): Promise<boolean> {
  try {
    const st = lstatSync(linkPath);
    if (!st.isSymbolicLink()) {
      return false;
    }
    if (readlinkSync(linkPath) === targetPath) {
      return true;
    }
    await unlink(linkPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return false;
    }
  }

  await mkdir(dirname(linkPath), { recursive: true });
  await symlink(targetPath, linkPath);
  return true;
}

async function isWritableDir(dirPath: string): Promise<boolean> {
  try {
    await access(dirPath, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Registers the bundled macOS `sentry` CLI launcher on the user's PATH without
 * requesting admin privileges. Skips transient DMG mount volumes (`/Volumes/...`).
 */
export async function ensureMacosCliRegistered(
  options: MacosCliInstallOptions = {},
): Promise<MacosCliInstallResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'darwin') {
    return { registered: false, skippedReason: 'non-darwin', linkPaths: [], profileUpdated: false };
  }

  const resourcesPath = options.resourcesPath ?? process.resourcesPath;
  if (!resourcesPath || resourcesPath.startsWith('/Volumes/')) {
    return {
      registered: false,
      skippedReason: resourcesPath ? 'transient-volume' : 'missing-resources-path',
      linkPaths: [],
      profileUpdated: false,
    };
  }

  const bundledCli = join(resourcesPath, 'cli', 'sentry');
  if (!existsSync(bundledCli)) {
    return {
      registered: false,
      skippedReason: 'cli-not-bundled',
      linkPaths: [],
      profileUpdated: false,
    };
  }

  try {
    await chmod(bundledCli, 0o755);
  } catch {
    // Non-writable app bundle location (e.g. owned by admin); already 0755 from packaging.
  }

  const homeDir = options.homeDir ?? homedir();
  const linkPaths: string[] = [];

  const userLocalLink = join(homeDir, '.local', 'bin', 'sentry');
  if (await ensureSymlink(userLocalLink, bundledCli)) {
    linkPaths.push(userLocalLink);
  }

  const systemBinDirs = options.systemBinDirs ?? DEFAULT_SYSTEM_BIN_DIRS;
  for (const binDir of systemBinDirs) {
    if (await isWritableDir(binDir)) {
      const systemLink = join(binDir, 'sentry');
      if (await ensureSymlink(systemLink, bundledCli)) {
        linkPaths.push(systemLink);
      }
    }
  }

  let profileUpdated = false;
  if (linkPaths.includes(userLocalLink)) {
    profileUpdated = await ensureProfilePathAsync(homeDir);
  }

  return {
    registered: linkPaths.length > 0,
    linkPaths,
    profileUpdated,
  };
}

async function ensureProfilePathAsync(homeDir: string): Promise<boolean> {
  let updated = false;
  for (const rel of ['.zprofile', '.bash_profile'] as const) {
    const filePath = join(homeDir, rel);
    const exists = existsSync(filePath);
    if (!exists && rel !== '.zprofile') continue;
    try {
      const current = exists ? readFileSync(filePath, 'utf8') : '';
      if (current.includes('.local/bin')) continue;
      const prefix = current.length === 0 || current.endsWith('\n') ? '' : '\n';
      const next = `${current}${prefix}${PATH_EXPORT_MARKER}\n${PATH_EXPORT_LINE}\n`;
      await writeFile(filePath, next, 'utf8');
      updated = true;
    } catch {
      // Best-effort shell profile update; never block app startup.
    }
  }
  return updated;
}
