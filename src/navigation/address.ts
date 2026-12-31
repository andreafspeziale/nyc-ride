import { isInteger, isList, isRecord } from '../common/validation';
import { normalizeNycStreet, streetPrefixEndings } from './street-names';

export interface Address {
  address: string;
  x: number;
  z: number;
  street: string;
}

type Point = readonly [x: number, z: number, zip: number];
type Shard = Readonly<
  Record<string, Readonly<Record<string, readonly Point[]>>>
>;
type LoadShard = (letter: string) => Promise<Shard>;

type LookupResult = Address | { error: 'format' | 'not-found' | 'ambiguous' };

export function readAddressShard(value: unknown): Shard {
  if (!isRecord(value)) throw new Error('Invalid address shard');
  const streets = Object.entries(value).map(([name, street]) => {
    if (!isRecord(street)) throw new Error('Invalid address street');
    const houses = Object.entries(street).map(([civic, points]) => {
      if (!isList(points)) throw new Error('Invalid address locations');
      return [civic, points.map(readPoint)] as const;
    });
    return [name, Object.fromEntries(houses)] as const;
  });
  return Object.fromEntries(streets);
}

function readPoint(value: unknown): Point {
  if (!isList(value) || value.length !== 3)
    throw new Error('Invalid address coordinates');
  const [x, z, zip] = value;
  if (!isInteger(x) || !isInteger(z) || !isInteger(zip))
    throw new Error('Invalid address coordinates');
  return [x, z, zip];
}

function hasDistinctNycLocations(points: readonly Point[]): boolean {
  const first = points[0];
  if (!first) return false;
  const [x, z] = first;
  return points.some(([east, south]) => Math.hypot(x - east, z - south) > 30);
}

export async function findNycAddress(
  input: string,
  loadShard: LoadShard,
): Promise<LookupResult> {
  if (typeof input !== 'string' || input.length > 120)
    return { error: 'format' };

  const match = input
    .trim()
    .match(
      /^(\d{1,6}[A-Z]?(?:-\d{1,6}[A-Z]?)?)\s+([A-Z0-9][A-Z0-9 .'’-]*)(?:,\s*(?:MANHATTAN|NEW YORK)(?:,\s*NY(?:\s+(\d{5}))?)?)?$/i,
    );
  if (!match) return { error: 'format' };

  const [, house, name, zip] = match;
  if (!house || !name) return { error: 'format' };
  const street = normalizeNycStreet(name);
  const shard = await loadShard(street.charAt(0));
  const locations = shard[street]?.[house.toUpperCase()] ?? [];
  const candidates = zip
    ? locations.filter((point) => point[2] === Number(zip))
    : locations;
  const first = candidates[0];
  if (!first) return { error: 'not-found' };
  if (hasDistinctNycLocations(candidates)) return { error: 'ambiguous' };
  const [x, z] = first;
  return { address: `${house} ${name.trim()}`, x, z, street };
}

function rankNycStreets(streets: readonly string[], prefix: string): string[] {
  const terms = prefix.split(' ');
  const endings = streetPrefixEndings(terms.at(-1) ?? '');

  return streets
    .flatMap((street) => {
      const words = street.split(' ');
      const start = words.findIndex((word, offset) =>
        terms.every((term, index) => {
          const candidate = words[offset + index];
          if (!candidate) return false;
          return index < terms.length - 1
            ? candidate === term
            : candidate.startsWith(term) || endings.has(candidate);
        }),
      );
      return start < 0
        ? []
        : [{ street, rank: street === prefix ? -1 : start }];
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8)
    .map(({ street }) => street);
}

export async function suggestNycAddresses(
  input: string,
  loadStreets: () => Promise<readonly string[]>,
  loadShard: LoadShard,
): Promise<string[]> {
  if (typeof input !== 'string' || input.length > 120) return [];

  const match = input
    .trim()
    .match(
      /^(?:(\d{1,6}[A-Z]?(?:-\d{1,6}[A-Z]?)?)\s+)?([A-Z0-9][A-Z0-9 .'’-]*)$/i,
    );
  if (!match) return [];
  const [, house = '', name] = match;
  if (!name) return [];
  const number = house.toUpperCase();
  const prefix = normalizeNycStreet(name);
  if (prefix.length < 2 || (!/[A-Z]/.test(prefix) && !prefix.includes(' ')))
    return [];

  const limit = 6;
  const streets = rankNycStreets(await loadStreets(), prefix);
  const letters = [...new Set(streets.map((street) => street.charAt(0)))];
  const shards = new Map(
    await Promise.all(
      letters.map(async (letter) => [letter, await loadShard(letter)] as const),
    ),
  );
  const groups = streets.map((street) => {
    const houses = shards.get(street.charAt(0))?.[street] ?? {};
    const label = street.replace(
      /[A-Z][A-Z]*/g,
      (word) => word[0] + word.slice(1).toLowerCase(),
    );
    return Object.entries(houses)
      .filter(
        ([civic, locations]) =>
          civic.startsWith(number) && !hasDistinctNycLocations(locations),
      )
      .sort(([a], [b]) => Number(b === number) - Number(a === number))
      .slice(0, limit)
      .map(([civic]) => `${civic} ${label}`);
  });

  const suggestions = new Set<string>();
  for (const [first] of groups)
    if (first?.startsWith(`${number} `)) suggestions.add(first);
  for (let row = 0; row < limit && suggestions.size < limit; row++) {
    for (const group of groups) {
      const address = group[row];
      if (address) suggestions.add(address);
    }
  }
  return [...suggestions].slice(0, limit);
}
