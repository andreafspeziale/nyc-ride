import assert from 'node:assert/strict';
import { join } from 'node:path';
import vm from 'node:vm';

type RuntimeFormat = 'iife' | 'cjs';
type RuntimeContext = Record<string, unknown>;

async function runtimeCode(
  name: string,
  format: RuntimeFormat,
): Promise<string> {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, `../../src/${name}.ts`)],
    target: 'browser',
    format,
  });
  assert.equal(build.outputs.length, 1);
  const output = build.outputs[0];
  assert.ok(output);
  return output.text();
}

export async function loadRuntime<T>(
  name: string,
  context: RuntimeContext,
  format: RuntimeFormat = 'iife',
): Promise<T> {
  const code = await runtimeCode(name, format);
  const module: { exports: unknown } = { exports: {} };
  const sandbox = vm.createContext({
    ...context,
    module,
    exports: module.exports,
  });
  vm.runInContext(code, sandbox);
  return module.exports as T;
}

export function onDetail<T>(
  target: EventTarget,
  type: string,
  listener: (detail: T) => void,
) {
  target.addEventListener(type, (event) =>
    listener((event as CustomEvent<T>).detail),
  );
}
