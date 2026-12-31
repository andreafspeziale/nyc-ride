import { lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { parseArgs } from 'node:util';
import pkg from '../package.json';
import { isRecord } from '../src/common/validation';

const project = join(import.meta.dir, '..');
const archiveTimestamp = Date.UTC(2000, 0, 1);

const runtimeEntries = [
  ['index.ts', 'ride.js'],
  ['badge-bridge.ts', 'badge-bridge.js'],
  ['background.ts', 'background.js'],
  ['options.ts', 'options.js'],
] as const;

export const runtimeFiles = runtimeEntries.map(([, file]) => file);

export async function compileRuntime(
  source: string,
): Promise<Map<string, Blob>> {
  const build = await Bun.build({
    entrypoints: runtimeEntries.map(([entry]) => join(source, entry)),
    target: 'browser',
    format: 'iife',
    splitting: false,
    naming: '[name].js',
    minify: { whitespace: true },
    throw: true,
  });
  const outputs = new Map(
    build.outputs.map((output) => [basename(output.path), output]),
  );
  if (outputs.size !== runtimeEntries.length)
    throw new Error(
      'Expected one standalone JavaScript file for each extension entry point.',
    );

  const files = new Map<string, Blob>();
  for (const [entry, file] of runtimeEntries) {
    const bundle = outputs.get(`${basename(entry, '.ts')}.js`);
    if (!bundle) throw new Error(`Missing Chrome runtime bundle for ${entry}`);
    files.set(file, bundle);
  }
  return files;
}

function requireOutsideSource(source: string, output: string): void {
  const path = relative(source, output);
  if (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
    throw new Error('Choose an output directory outside the extension source.');
  }
}

async function outputDirectory(
  source: string,
  requested: string,
): Promise<string> {
  const parent = await realpath(dirname(requested));
  const destination = join(parent, basename(requested));
  requireOutsideSource(source, destination);
  await mkdir(destination, { recursive: true });

  const output = await realpath(destination);
  requireOutsideSource(source, output);
  return output;
}

async function extensionFiles(
  source: string,
  runtime: ReadonlyMap<string, Blob>,
): Promise<Record<string, File>> {
  const assets = ['LICENSE', 'manifest.json', 'options.html', 'ride.css'];
  for (const pattern of ['data/**/*.json', 'icons/*.png']) {
    assets.push(
      ...(await Array.fromAsync(
        new Bun.Glob(pattern).scan({ cwd: source, onlyFiles: true }),
      )),
    );
  }
  const files = [...assets, ...runtime.keys()].sort();
  return Object.fromEntries(
    await Promise.all(
      files.map(async (name) => {
        const compiled = runtime.get(name);
        const path = join(name === 'LICENSE' ? project : source, name);
        if (!compiled && !(await lstat(path)).isFile())
          throw new Error(`Not a regular extension file: ${name}`);

        const contents = await (compiled ?? Bun.file(path)).arrayBuffer();
        // A fixed ZIP timestamp makes repeated builds independent of source file mtimes.
        return [
          name,
          new File([contents], name, { lastModified: archiveTimestamp }),
        ] as const;
      }),
    ),
  );
}

function isChromeVersion(version: unknown): boolean {
  if (
    typeof version !== 'string' ||
    !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(version)
  )
    return false;
  const parts = version.split('.').map(Number);
  return parts.some((part) => part > 0) && parts.every((part) => part <= 65535);
}

export function validateVersions(packageVersion: unknown, manifest: unknown) {
  if (
    typeof packageVersion !== 'string' ||
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
      packageVersion,
    )
  )
    throw new Error('The package needs a valid release or prerelease version.');
  if (!isRecord(manifest) || !isChromeVersion(manifest.version))
    throw new Error('The extension manifest needs a valid numeric version.');

  if (packageVersion.includes('-')) {
    if (manifest.version_name !== packageVersion)
      throw new Error(
        'Manifest version_name must match the package prerelease.',
      );
  } else if (
    manifest.version !== packageVersion ||
    'version_name' in manifest
  ) {
    throw new Error(
      'A stable package must match the manifest version without version_name.',
    );
  }
}

async function build(): Promise<string> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: { outdir: { type: 'string' }, unpacked: { type: 'boolean' } },
  });
  const source = await realpath(join(project, 'extension'));
  const runtime = await compileRuntime(join(project, 'src'));
  if (values.unpacked) {
    if (values.outdir)
      throw new Error('--unpacked cannot be combined with --outdir.');
    const stage = await mkdtemp(join(project, '.nyc-ride-runtime-'));
    try {
      for (const name of runtimeFiles) {
        const code = runtime.get(name);
        if (!code) throw new Error(`Missing ${name} from the runtime build`);
        await Bun.write(join(stage, name), code);
      }
      for (const name of runtimeFiles)
        await rename(join(stage, name), join(source, name));
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return source;
  }
  const output = await outputDirectory(
    source,
    resolve(values.outdir ?? join(project, 'dist')),
  );
  const files = await extensionFiles(source, runtime);
  const manifest = files['manifest.json'];
  if (!manifest)
    throw new Error('The extension archive needs a root manifest.json.');
  validateVersions(pkg.version, JSON.parse(await manifest.text()));
  const artifact = join(output, `nyc-ride-v${pkg.version}.zip`);
  const stage = await mkdtemp(join(output, '.nyc-ride-build-'));
  try {
    const temporaryZip = join(stage, 'extension.zip');
    await Bun.write(temporaryZip, new Bun.Archive(files, { format: 'zip' }));
    await rename(temporaryZip, artifact);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
  return artifact;
}

if (import.meta.main) console.log(await build());
