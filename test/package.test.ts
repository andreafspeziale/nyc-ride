import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'bun:test';
import provenance from '../extension/data/provenance.json';
import streets from '../extension/data/streets.json';
import manifest from '../extension/manifest.json';
import pkg from '../package.json';
import { validateVersions } from '../scripts/build';
import { readAddressShard } from '../src/navigation/address';

const extension = join(import.meta.dir, '../extension');
const hosts = ['https://bikearoundnyc.com/*', 'https://bikenyc.netlify.app/*'];

test('the package version matches the extension manifest', () => {
  validateVersions(pkg.version, manifest);
});

test('stable versions omit the display name and prereleases match it', () => {
  validateVersions('2.3.4', { version: '2.3.4' });
  validateVersions('2.3.4-beta.1', {
    version: '2.3.3.1',
    version_name: '2.3.4-beta.1',
  });
  assert.throws(
    () =>
      validateVersions('2.3.4', { version: '2.3.4', version_name: '2.3.4' }),
    /without version_name/,
  );
  assert.throws(
    () => validateVersions('2.3.4', { version: '2.3.3' }),
    /must match/,
  );
  assert.throws(
    () => validateVersions('2.3.4-beta.1', { version: '2.3.3.1' }),
    /must match the package prerelease/,
  );
});

test('rejects unsafe package versions and invalid Chrome version numbers', () => {
  assert.throws(
    () => validateVersions('2.3.4-../beta', { version: '2.3.4' }),
    /package needs/,
  );
  for (const version of [
    '0.0.0',
    '2.03.4',
    '65536.0.0',
    '2.3.4.5.6',
    '2.3.4-beta.1',
  ]) {
    assert.throws(
      () =>
        validateVersions('2.3.4-beta.1', {
          version,
          version_name: '2.3.4-beta.1',
        }),
      /valid numeric version/,
    );
  }
});

test('the unpacked package only requests local storage and runs on the two game sites', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['storage']);
  for (const field of [
    'host_permissions',
    'optional_host_permissions',
    'web_accessible_resources',
    'externally_connectable',
  ]) {
    assert.equal(field in manifest, false, field);
  }

  const main = manifest.content_scripts.find(
    (script) => script.world === 'MAIN',
  );
  const isolated = manifest.content_scripts.find(
    (script) => script.world !== 'MAIN',
  );
  assert.deepEqual(main?.js, ['ride.js']);
  assert.deepEqual(isolated?.js, ['badge-bridge.js']);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.options_ui?.page, 'options.html');
  assert.equal('default_popup' in manifest.action, false);

  const assets = [
    manifest.options_ui.page,
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ];
  for (const script of manifest.content_scripts) {
    assert.deepEqual([...script.matches].sort(), hosts);
    const rule: Record<string, unknown> = script;
    assert.ok(
      !rule.all_frames &&
        !rule.match_about_blank &&
        !rule.match_origin_as_fallback,
    );
    assets.push(...script.js, ...(script.css ?? []));
  }
  for (const asset of assets) {
    if (!asset.endsWith('.js'))
      assert.ok(statSync(join(extension, asset)).isFile(), asset);
  }
});

test('the bundled address snapshot records its source and actually matches the packaged index', () => {
  const shards = join(extension, 'data/addresses');
  let addresses = 0;
  let points = 0;
  for (const file of readdirSync(shards)) {
    const value: unknown = JSON.parse(readFileSync(join(shards, file), 'utf8'));
    for (const houses of Object.values(readAddressShard(value))) {
      addresses += Object.keys(houses).length;
      for (const locations of Object.values(houses)) {
        assert.ok(locations.length);
        points += locations.length;
      }
    }
  }

  assert.equal(provenance.borough, 'Manhattan');
  assert.match(provenance.generatedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(
    new URL(provenance.sourceUrl).origin,
    'https://data.cityofnewyork.us',
  );
  assert.deepEqual(provenance.counts, {
    streets: streets.length,
    addresses,
    points,
  });
});
