import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import pkg from '../package.json';
import { compileRuntime, runtimeFiles } from '../scripts/build';

const project = join(import.meta.dir, '..');
const script = join(project, 'scripts/build.ts');

test('build emits a repeatable ZIP with extension files at the root', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'nyc-ride-build-'));
  try {
    const build = () =>
      Bun.spawnSync([process.execPath, script, '--outdir', temp]);
    const result = build();
    assert.equal(result.exitCode, 0, result.stderr.toString());
    const artifact = result.stdout.toString().trim();
    assert.equal(basename(artifact), `nyc-ride-v${pkg.version}.zip`);
    const first = await Bun.file(artifact).bytes();

    const files = await new Bun.Archive(Bun.file(artifact), {
      format: 'zip',
    }).files();
    for (const path of [
      'manifest.json',
      'options.html',
      'data/addresses/B.json',
      'icons/wheel-128.png',
    ]) {
      const archived = files.get(path);
      assert.ok(archived, path);
      assert.deepEqual(
        new Uint8Array(await archived.arrayBuffer()),
        await Bun.file(join(project, 'extension', path)).bytes(),
        path,
      );
    }
    assert.deepEqual(
      [...files.keys()].filter((path) => path.endsWith('.js')).sort(),
      [...runtimeFiles].sort(),
    );
    assert.equal(
      [...files.keys()].some((path) => path.endsWith('.ts')),
      false,
    );
    assert.equal(
      await files.get('LICENSE')?.text(),
      await Bun.file(join(project, 'LICENSE')).text(),
    );
    assert.equal(files.has('probe.html'), false);
    assert.equal(files.has('package.json'), false);

    const repeat = build();
    assert.equal(repeat.exitCode, 0, repeat.stderr.toString());
    assert.deepEqual(await Bun.file(artifact).bytes(), first);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('build refuses to write artifacts inside the installed extension directory', () => {
  const result = Bun.spawnSync([
    process.execPath,
    script,
    '--outdir',
    join(project, 'extension'),
  ]);

  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr.toString(), /outside the extension source/);
});

test('the Chrome runtime builds from TypeScript into separate classic scripts', async () => {
  const files = await compileRuntime(join(project, 'src'));

  assert.deepEqual([...files.keys()].sort(), [...runtimeFiles].sort());
  for (const script of files.values()) {
    const code = await script.text();
    assert.match(code.trimStart(), /^\(\(\)\s*=>\s*\{/);
    assert.doesNotMatch(
      code,
      /\bimportScripts\(|\bimport\s*\(|^\s*(import|export)\s/m,
    );
  }
});
