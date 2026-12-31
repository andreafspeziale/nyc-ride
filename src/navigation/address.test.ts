import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'bun:test';
import streets from '../../extension/data/streets.json';
import {
  findNycAddress,
  readAddressShard,
  suggestNycAddresses,
} from './address';
import { normalizeNycStreet } from './street-names';

const shardDirectory = join(import.meta.dir, '../../extension/data/addresses');

function readShard(letter: string): ReturnType<typeof readAddressShard> {
  const value: unknown = JSON.parse(
    readFileSync(join(shardDirectory, `${letter}.json`), 'utf8'),
  );
  return readAddressShard(value);
}

test('resolves an exact Manhattan address from the bundled index, not an invented civic number', async () => {
  const loaded: string[] = [];
  const load = async (letter: string) => {
    loaded.push(letter);
    return readShard(letter);
  };

  const result = await findNycAddress(
    '90 Bedford Street, New York, NY 10014',
    load,
  );

  assert.ok('address' in result);
  assert.equal(result.address, '90 Bedford Street');
  assert.ok(Math.abs(result.x + 432) < 15, JSON.stringify(result));
  assert.ok(Math.abs(result.z + 994) < 15, JSON.stringify(result));
  assert.deepEqual(loaded, ['B']);
  assert.deepEqual(await findNycAddress('999999 Bedford St', load), {
    error: 'not-found',
  });
  assert.deepEqual(
    await findNycAddress('90 Bedford St, New York, NY 10001', load),
    { error: 'not-found' },
  );

  const rockefeller = await findNycAddress('30 Rockefeller Plaza', load);
  assert.ok('street' in rockefeller);
  assert.equal(rockefeller.street, 'ROCKEFELLER PLZ');
  const wallStreet = await findNycAddress('200 West Street', load);
  assert.ok('street' in wallStreet);
  assert.equal(wallStreet.street, 'W ST');
});

test('the street directory describes every bundled street under its searchable key', () => {
  const keys: string[] = [];
  for (const file of readdirSync(shardDirectory)) {
    const letter = basename(file, '.json');
    for (const street of Object.keys(readShard(letter))) {
      assert.equal(street, normalizeNycStreet(street));
      assert.equal(street[0], letter);
      keys.push(street);
    }
  }
  assert.deepEqual(streets, keys.sort());
});

test('a partial street or civic number suggests only real addresses and reads matching shards', async () => {
  const loaded: string[] = [];
  const loadStreets = async () => streets;
  const load = async (letter: string) => {
    loaded.push(letter);
    return readShard(letter);
  };

  const precise = await suggestNycAddresses('90 Bedf', loadStreets, load);
  const preferred = precise[0];

  assert.equal(preferred, '90 Bedford St');
  assert.deepEqual(loaded, ['B']);
  assert.ok(preferred);
  const exact = await findNycAddress(preferred, load);
  assert.ok('street' in exact);
  assert.equal(exact.street, 'BEDFORD ST');

  const streetOnly = await suggestNycAddresses('bedf', loadStreets, load);
  const expanded = await suggestNycAddresses(
    '250 West 14th Stre',
    loadStreets,
    load,
  );

  assert.ok(streetOnly.length > 1 && streetOnly.length <= 6);
  assert.ok(streetOnly.every((address) => /^\d+ Bedford St/.test(address)));
  assert.equal(expanded[0], '250 W 14 St');
  assert.deepEqual(await suggestNycAddresses('90', loadStreets, load), []);
});

test('accepts common street abbreviations, but refuses other boroughs and ambiguous locations', async () => {
  const shard = readAddressShard({
    'W 14 ST': {
      250: [
        [1, 3, 10014],
        [200, 5, 10011],
      ],
    },
  });
  const load = async () => shard;

  assert.deepEqual(await findNycAddress('250 West 14th Street', load), {
    error: 'ambiguous',
  });
  assert.deepEqual(
    await findNycAddress('250 W. 14th St., Manhattan, NY 10014', load),
    {
      address: '250 W. 14th St.',
      x: 1,
      z: 3,
      street: 'W 14 ST',
    },
  );
  assert.deepEqual(await findNycAddress('90 Bedford St, Brooklyn', load), {
    error: 'format',
  });
  assert.deepEqual(await findNycAddress('Bedford Street', load), {
    error: 'format',
  });
});
