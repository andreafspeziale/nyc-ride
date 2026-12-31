import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'bun:test';
import { Bumper } from 'conventional-recommended-bump';
import { increment, isStable } from 'verkit';
import config from '../.release-it.json';
import pkg from '../package.json';

const { preset } = config.plugins['@release-it/conventional-changelog'];

async function expectedVersion(previous: string, cwd?: string) {
  const bump = await new Bumper(cwd)
    .loadPreset(preset)
    // The first parent is main before the merge, even on a rerun after tagging.
    .tag({ prefix: 'v', skipUnstable: true, to: 'HEAD^' })
    .bump();
  return 'releaseType' in bump
    ? increment(previous, bump.releaseType)
    : previous;
}

const previous = process.env.MAIN_VERSION;
if (previous) {
  test('the proposed stable version matches the commits since the last release', async () => {
    assert.ok(isStable(pkg.version));
    assert.equal(pkg.version, await expectedVersion(previous));
  });
}

test('release notes alone do not bump the version; the largest pending change wins', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nyc-ride-version-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd },
    );
  const commit = (subject: string) =>
    git('commit', '--allow-empty', '-qm', subject);
  try {
    git('init', '-q');
    commit('feat: initial');
    commit('ci: automate releases');
    assert.equal(await expectedVersion('2.0.0-rc.0', cwd), '2.0.0');
    git('tag', 'v2.0.0');
    commit('docs: clarify installation');
    assert.equal(await expectedVersion('2.0.0', cwd), '2.0.0');
    commit('fix: restore progress');
    assert.equal(await expectedVersion('2.0.0', cwd), '2.0.1');
    commit('feat: show the next turn');
    assert.equal(await expectedVersion('2.0.0', cwd), '2.1.0');
    commit('refactor(api)!: replace the tool schema');
    assert.equal(await expectedVersion('2.0.0', cwd), '3.0.0');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
