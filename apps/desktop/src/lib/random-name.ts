/** Suggests a session name when the user hasn't typed one — `adjective-noun`,
 * Docker/Heroku-style. Deliberately English-only regardless of UI locale:
 * these are technical identifiers (passed to `claude -n`, shown in terminal
 * titles) rather than UI copy. */

const ADJECTIVES = [
  'brave', 'quiet', 'swift', 'calm', 'bold', 'lucky', 'bright', 'crisp',
  'eager', 'gentle', 'jolly', 'keen', 'lively', 'mellow', 'nimble', 'proud',
  'quick', 'rapid', 'sharp', 'sunny', 'tidy', 'vivid', 'witty', 'zesty',
  'amber', 'coral', 'dusty', 'faded', 'golden', 'silver',
];

const NOUNS = [
  'falcon', 'otter', 'badger', 'heron', 'lynx', 'raven', 'sparrow', 'fox',
  'wolf', 'hawk', 'panda', 'tiger', 'whale', 'eagle', 'rabbit', 'beetle',
  'canyon', 'harbor', 'meadow', 'summit', 'river', 'forest', 'glacier',
  'comet', 'ember', 'lagoon', 'prairie', 'reef', 'tundra', 'valley',
];

function pick<T>(items: T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

export function generateRandomName(): string {
  return `${pick(ADJECTIVES)}-${pick(NOUNS)}`;
}
