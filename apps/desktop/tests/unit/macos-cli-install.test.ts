import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureMacosCliRegistered } from '../../src/main/platform/macos-cli-install.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempBundle(): Promise<{
  root: string;
  homeDir: string;
  resourcesPath: string;
  cliPath: string;
}> {
  const root = await mkdtemp(join(tmpdir(), 'sentry-macos-cli-test-'));
  roots.push(root);
  const homeDir = join(root, 'home');
  const resourcesPath = join(root, 'Applications', 'Sentry.app', 'Contents', 'Resources');
  const cliDir = join(resourcesPath, 'cli');
  await mkdir(homeDir, { recursive: true });
  await mkdir(cliDir, { recursive: true });
  const cliPath = join(cliDir, 'sentry');
  await writeFile(cliPath, '#!/usr/bin/env bash\necho ok\n', 'utf8');
  await chmod(cliPath, 0o644);
  return { root, homeDir, resourcesPath, cliPath };
}

describe('ensureMacosCliRegistered', () => {
  it('registers symlinks in ~/.local/bin and writable system bin dirs and updates .zprofile idempotently', async () => {
    const { root, homeDir, resourcesPath, cliPath } = await makeTempBundle();
    const homebrewBin = join(root, 'opt', 'homebrew', 'bin');
    const missingBin = join(root, 'nonexistent', 'bin');
    await mkdir(homebrewBin, { recursive: true });

    const first = await ensureMacosCliRegistered({
      platform: 'darwin',
      homeDir,
      resourcesPath,
      systemBinDirs: [homebrewBin, missingBin],
    });
    expect(first.registered).toBe(true);
    expect(first.profileUpdated).toBe(true);
    expect(first.linkPaths).toEqual([
      join(homeDir, '.local', 'bin', 'sentry'),
      join(homebrewBin, 'sentry'),
    ]);
    expect(await readlink(join(homeDir, '.local', 'bin', 'sentry'))).toBe(cliPath);
    expect(await readlink(join(homebrewBin, 'sentry'))).toBe(cliPath);
    const zprofile = await readFile(join(homeDir, '.zprofile'), 'utf8');
    expect(zprofile).toContain('export PATH="$HOME/.local/bin:$PATH"');

    const second = await ensureMacosCliRegistered({
      platform: 'darwin',
      homeDir,
      resourcesPath,
      systemBinDirs: [homebrewBin, missingBin],
    });
    expect(second.registered).toBe(true);
    expect(second.profileUpdated).toBe(false);
    expect(await readFile(join(homeDir, '.zprofile'), 'utf8')).toBe(zprofile);
  });

  it('skips transient DMG mounts under /Volumes and non-darwin hosts', async () => {
    const { homeDir, resourcesPath } = await makeTempBundle();
    const dmg = await ensureMacosCliRegistered({
      platform: 'darwin',
      homeDir,
      resourcesPath: '/Volumes/Sentry Setup Wizard/Sentry.app/Contents/Resources',
      systemBinDirs: [],
    });
    expect(dmg.registered).toBe(false);
    expect(dmg.skippedReason).toBe('transient-volume');

    const linux = await ensureMacosCliRegistered({
      platform: 'linux',
      homeDir,
      resourcesPath,
      systemBinDirs: [],
    });
    expect(linux.registered).toBe(false);
    expect(linux.skippedReason).toBe('non-darwin');
  });

  it('never overwrites an existing regular binary at a symlink target', async () => {
    const { root, homeDir, resourcesPath } = await makeTempBundle();
    const customBin = join(root, 'custom', 'bin');
    await mkdir(customBin, { recursive: true });
    const existingFile = join(customBin, 'sentry');
    await writeFile(existingFile, '#!/bin/sh\necho custom\n', 'utf8');

    const result = await ensureMacosCliRegistered({
      platform: 'darwin',
      homeDir,
      resourcesPath,
      systemBinDirs: [customBin],
    });
    expect(result.linkPaths).toEqual([join(homeDir, '.local', 'bin', 'sentry')]);
    expect((await lstat(existingFile)).isSymbolicLink()).toBe(false);
  });
});
