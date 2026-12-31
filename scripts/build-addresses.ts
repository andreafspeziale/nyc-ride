import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import {
  isFiniteNumber,
  isInteger,
  isList,
  isRecord,
} from '../src/common/validation';
import { normalizeNycStreet } from '../src/navigation/street-names';

const queryUrl =
  'https://services6.arcgis.com/yG5s3afENB5iO9fj/arcgis/rest/services/AddressPoint_view/FeatureServer/0/query';
const pageSize = 2000;
const concurrency = 4;
// Game origin (40.7233, -74.0003) in UTM zone 18N, EPSG:32618.
const east = 584427.568972;
const north = 4508522.031839;
type Point = [x: number, z: number, zip: number];
type Shard = Record<string, Record<string, Point[]>>;

async function querySource(
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const url = new URL(queryUrl);
  url.search = new URLSearchParams({
    f: 'json',
    where:
      "BOROUGHCODE = '1' AND FULL_STREET_NAME IS NOT NULL AND HOUSE_NUMBER IS NOT NULL",
    ...params,
  }).toString();
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) throw new Error(`AddressPoint HTTP ${response.status}`);
      const data: unknown = await response.json();
      if (!isRecord(data) || 'error' in data)
        throw new Error('Invalid AddressPoint response');
      return data;
    } catch (error) {
      if (attempt >= 3) throw error;
      await Bun.sleep(attempt * 1000);
    }
  }
}

// Round half metres to even to preserve the coordinates of existing snapshots.
function metres(value: number) {
  const rounded = Math.round(value);
  return rounded - value === 0.5 && rounded % 2 !== 0
    ? rounded - 1
    : rounded || 0;
}

function addPoint(shards: Record<string, Shard>, feature: unknown) {
  if (!isRecord(feature) || !isRecord(feature.attributes))
    throw new Error('Invalid address point');
  const {
    FULL_STREET_NAME: name,
    HOUSE_NUMBER: number,
    HOUSE_NUMBER_SUFFIX: suffix,
    ZIPCODE: zip,
  } = feature.attributes;
  const point = feature.geometry;
  if (point == null) return;
  if (
    !isRecord(point) ||
    !isFiniteNumber(point.x) ||
    !isFiniteNumber(point.y) ||
    typeof name !== 'string' ||
    typeof number !== 'string' ||
    (suffix != null && typeof suffix !== 'string') ||
    (zip != null && typeof zip !== 'string')
  ) {
    throw new Error('Invalid AddressPoint fields');
  }
  const street = normalizeNycStreet(name);
  const shard = shards[street.charAt(0)];
  let house = number.trim().toUpperCase();
  const ending = suffix?.trim().toUpperCase();
  if (ending && !house.endsWith(ending)) house += ending;
  if (!shard || !/^\d{1,6}[A-Z]?(?:-\d{1,6}[A-Z]?)?$/.test(house)) return;
  const location: Point = [
    metres(point.x - east),
    metres(north - point.y),
    zip && /^\d+$/.test(zip) ? Number(zip) : 0,
  ];
  const houses = (shard[street] ??= {});
  const locations = (houses[house] ??= []);
  if (!locations.some((p) => p.every((v, i) => v === location[i])))
    locations.push(location);
}

function newDirectory(path: string) {
  const output = resolve(path);
  if (lstatSync(output, { throwIfNoEntry: false }))
    throw new Error(`Choose a new output directory: ${output}`);
  let parent = dirname(output);
  while (!existsSync(parent)) parent = dirname(parent);
  const canonical = resolve(realpathSync(parent), relative(parent, output));
  const installed = realpathSync(join(import.meta.dir, '../extension/data'));
  if (canonical === installed || canonical.startsWith(installed + sep))
    throw new Error('Choose a directory outside extension/data');
  return canonical;
}

function writeSnapshot(output: string, shards: Record<string, Shard>) {
  if (!shards.B?.['BEDFORD ST']?.['90']?.length)
    throw new Error('Missing reference address: 90 Bedford Street');
  const streets = Object.values(shards).flatMap(Object.keys).sort();
  const counts = { streets: streets.length, addresses: 0, points: 0 };
  for (const street of Object.values(shards).flatMap((shard) =>
    Object.values(shard),
  )) {
    for (const locations of Object.values(street)) {
      counts.addresses++;
      counts.points += locations.length;
    }
  }
  const provenance = {
    source: 'NYC Open Data — AddressPoint',
    sourceUrl:
      'https://data.cityofnewyork.us/City-Government/AddressPoint/uf93-f8nk',
    queryUrl,
    generatedOn: new Date().toLocaleDateString('en-CA'),
    borough: 'Manhattan',
    counts,
  };
  mkdirSync(dirname(output), { recursive: true });
  const stage = mkdtempSync(join(dirname(output), '.nyc-addresses-'));
  try {
    mkdirSync(join(stage, 'addresses'));
    for (const [letter, shard] of Object.entries(shards)) {
      // Numeric keys otherwise sort as numbers instead of address strings.
      const entries = Object.entries(shard)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, numbers]) => {
          const houses = JSON.stringify(numbers, Object.keys(numbers).sort());
          return `${JSON.stringify(name)}:${houses}`;
        });
      writeFileSync(
        join(stage, 'addresses', letter + '.json'),
        '{' + entries.join(',') + '}\n',
      );
    }
    writeFileSync(join(stage, 'streets.json'), JSON.stringify(streets) + '\n');
    writeFileSync(
      join(stage, 'provenance.json'),
      JSON.stringify(provenance, null, 2) + '\n',
    );
    newDirectory(output);
    renameSync(stage, output);
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  return counts;
}

export async function buildAddresses(path: string, query = querySource) {
  const output = newDirectory(path);
  const { count } = await query({ returnCountOnly: 'true' });
  if (!isInteger(count) || count <= 0)
    throw new Error('Invalid address point count');
  const shards: Record<string, Shard> = Object.fromEntries(
    [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((key) => [key, {}]),
  );
  let received = 0;
  for (let offset = 0; offset < count;) {
    const pages = [];
    while (pages.length < concurrency && offset < count) {
      pages.push(
        query({
          outFields:
            'FULL_STREET_NAME,HOUSE_NUMBER,HOUSE_NUMBER_SUFFIX,ZIPCODE',
          outSR: '32618',
          orderByFields: 'OBJECTID ASC',
          resultOffset: String(offset),
          resultRecordCount: String(pageSize),
        }),
      );
      offset += pageSize;
    }
    for (const { features } of await Promise.all(pages)) {
      if (!isList(features)) throw new Error('Invalid address point page');
      received += features.length;
      for (const feature of features) addPoint(shards, feature);
    }
  }
  if (received !== count)
    throw new Error(`Expected ${count} address points, received ${received}`);
  return writeSnapshot(output, shards);
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      output: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (!values.output || values.help) {
    console.log('Usage: bun run build:addresses --output <new-directory>');
    if (!values.help) process.exitCode = 1;
  } else {
    const counts = await buildAddresses(values.output);
    console.log(
      `${counts.addresses} addresses on ${counts.streets} streets in ${values.output}`,
    );
  }
}
