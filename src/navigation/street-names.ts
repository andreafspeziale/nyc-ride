const abbreviations: Readonly<Record<string, string>> = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  STREET: 'ST',
  AVENUE: 'AVE',
  AV: 'AVE',
  BOULEVARD: 'BLVD',
  ROAD: 'RD',
  DRIVE: 'DR',
  PLACE: 'PL',
  COURT: 'CT',
  LANE: 'LN',
  PLAZA: 'PLZ',
  SQUARE: 'SQ',
  TERRACE: 'TER',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
};

export function normalizeNycStreet(input: string): string {
  return input
    .toUpperCase()
    .replace(/\./g, '')
    .trim()
    .split(/\s+/)
    .map((word) => {
      return abbreviations[word] ?? word.replace(/^(\d+)(ST|ND|RD|TH)$/, '$1');
    })
    .join(' ');
}

export function streetPrefixEndings(prefix: string): Set<string> {
  return new Set(
    Object.entries(abbreviations)
      .filter(([word]) => word.startsWith(prefix))
      .map(([, abbreviation]) => abbreviation),
  );
}
