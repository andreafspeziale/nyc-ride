import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAddresses } from '../scripts/build-addresses';
import { readAddressShard } from '../src/navigation/address';

const bedford = {
  attributes: {
    FULL_STREET_NAME: 'Bedford Street',
    HOUSE_NUMBER: '90',
    HOUSE_NUMBER_SUFFIX: '',
    ZIPCODE: '10014',
  },
  geometry: { x: 583995.568972, y: 4509516.031839 },
};

function atBedford(fields: Record<string, string | null>) {
  return { ...bedford, attributes: { ...bedford.attributes, ...fields } };
}

function source(features: unknown[], count = features.length) {
  return async (params: Record<string, string>) =>
    params.returnCountOnly ? { count } : { features };
}

async function withOutput(check: (output: string) => Promise<void>) {
  const directory = mkdtempSync(join(tmpdir(), 'nyc-ride-addresses-'));
  try {
    await check(join(directory, 'snapshot'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('writes the complete index once, normalizing streets and deduplicating identical points', () =>
  withOutput(async (output) => {
    const entries = [
      bedford,
      atBedford({ FULL_STREET_NAME: '  Bedford St. ' }),
      atBedford({ HOUSE_NUMBER_SUFFIX: 'a' }),
      atBedford({ HOUSE_NUMBER: '90A', HOUSE_NUMBER_SUFFIX: 'A' }),
      atBedford({ HOUSE_NUMBER: '1/2' }),
      { ...bedford, geometry: null },
      { ...bedford, geometry: { x: 584429.068972, y: 4508524.531839 } },
      atBedford({ HOUSE_NUMBER: '101', ZIPCODE: null }),
    ];
    const counts = await buildAddresses(output, source(entries));
    assert.deepEqual(counts, { streets: 1, addresses: 3, points: 4 });
    const addresses = join(output, 'addresses');
    assert.equal(readdirSync(addresses).length, 36);
    const file = Bun.file(join(addresses, 'B.json'));
    const stored = await file.text();
    assert.ok(stored.indexOf('"101"') < stored.indexOf('"90"'));
    assert.deepEqual(readAddressShard(JSON.parse(stored)), {
      'BEDFORD ST': {
        '90': [
          [-432, -994, 10014],
          [2, -2, 10014],
        ],
        '90A': [[-432, -994, 10014]],
        '101': [[-432, -994, 0]],
      },
    });
    assert.deepEqual(await Bun.file(join(output, 'streets.json')).json(), [
      'BEDFORD ST',
    ]);
    const meta: unknown = await Bun.file(
      join(output, 'provenance.json'),
    ).json();
    assert.ok(typeof meta === 'object' && meta && 'counts' in meta);
    assert.deepEqual(meta.counts, counts);
    await assert.rejects(
      buildAddresses(output, source([bedford])),
      /new output directory/,
    );
    assert.equal(await file.text(), stored);
  }));

test('requests pages in order and keeps distinct locations for one house', () =>
  withOutput(async (output) => {
    const offsets: string[] = [];
    const counts = await buildAddresses(output, async (params) => {
      if (params.returnCountOnly) return { count: 2001 };
      assert.equal(params.orderByFields, 'OBJECTID ASC');
      assert.equal(params.outSR, '32618');
      assert.ok(params.resultOffset);
      offsets.push(params.resultOffset);
      if (params.resultOffset === '0')
        return { features: Array.from({ length: 2000 }, () => bedford) };
      return {
        features: [
          { ...bedford, geometry: { ...bedford.geometry, x: 584000 } },
        ],
      };
    });
    assert.deepEqual(offsets, ['0', '2000']);
    assert.deepEqual(counts, { streets: 1, addresses: 1, points: 2 });
  }));

test('incomplete pages and invalid snapshots never become the published index', () =>
  withOutput(async (output) => {
    await assert.rejects(
      buildAddresses(output, source([bedford], 2)),
      /Expected 2/,
    );
    await assert.rejects(
      buildAddresses(output, source([{}])),
      /Invalid address point/,
    );
    await assert.rejects(
      buildAddresses(output, source([{ ...bedford, geometry: null }])),
      /90 Bedford Street/,
    );
    await assert.rejects(buildAddresses(output, source([])), /count/);
    assert.deepEqual(readdirSync(join(output, '..')), []);
  }));

test('rejects symlinks and output inside the installed snapshot before requesting data', () =>
  withOutput(async (output) => {
    const installed = join(import.meta.dir, '../extension/data');
    const never = async () => assert.fail('unexpected network request');
    symlinkSync(installed, output, 'dir');
    await assert.rejects(buildAddresses(output, never), /new output directory/);
    await assert.rejects(
      buildAddresses(join(output, 'new'), never),
      /outside extension/,
    );
  }));
