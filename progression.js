export const RATING_K_FACTOR = 32;
export const MIN_ARENA_RATING = 100;

export const RATING_DIVISIONS = [
  { name: 'Beginner', minimum: 100, maximum: 999 },
  { name: 'Intermediate', minimum: 1000, maximum: 1199 },
  { name: 'Advanced', minimum: 1200, maximum: 1399 },
  { name: 'Expert', minimum: 1400, maximum: 1599 },
  { name: 'Master', minimum: 1600, maximum: 1799 },
  { name: 'Grandmaster League', minimum: 1800, maximum: 1999 },
  { name: 'Elite', minimum: 2000, maximum: Infinity }
];

export const KINGDOM_TITLES = [
  { name: 'Squire', xp: 0 },
  { name: 'Knight', xp: 500 },
  { name: 'Lord', xp: 1500 },
  { name: 'Baron', xp: 3500 },
  { name: 'Duke', xp: 7000 },
  { name: 'Prince', xp: 12000 },
  { name: 'King', xp: 20000 },
  { name: 'Emperor', xp: 35000 }
];

export const RANKED_XP_REWARDS = Object.freeze({ win: 80, draw: 60, loss: 50 });
export const AI_XP_REWARDS = Object.freeze({ win: 25, draw: 15, loss: 15 });
export const DAILY_RANKED_XP_GAME_LIMIT = 5;
export const DAILY_AI_XP_GAME_LIMIT = 3;
export const SEVEN_DAY_STREAK_XP = 50;

export function getRatingDivision(rating) {
  const value = Math.max(MIN_ARENA_RATING, Number(rating) || MIN_ARENA_RATING);
  return RATING_DIVISIONS.find(division => value >= division.minimum && value <= division.maximum) || RATING_DIVISIONS[0];
}

export function getKingdomTitle(xp) {
  const value = Math.max(0, Number(xp) || 0);
  return [...KINGDOM_TITLES].reverse().find(title => value >= title.xp) || KINGDOM_TITLES[0];
}

export function getKingdomProgress(xp) {
  const value = Math.max(0, Number(xp) || 0);
  const current = getKingdomTitle(value);
  const index = KINGDOM_TITLES.findIndex(title => title.name === current.name);
  const next = KINGDOM_TITLES[index + 1] || null;
  if (!next) return { current, next: null, currentXp: value, progressXp: 0, requiredXp: 0, percent: 100, remainingXp: 0 };
  const requiredXp = next.xp - current.xp;
  const progressXp = Math.max(0, value - current.xp);
  return {
    current, next, currentXp: value, progressXp, requiredXp,
    percent: Math.max(0, Math.min(100, (progressXp / requiredXp) * 100)),
    remainingXp: Math.max(0, next.xp - value)
  };
}

export function calculateEloChanges(whiteRating, blackRating, whiteOutcome, kFactor = RATING_K_FACTOR) {
  const white = Math.max(MIN_ARENA_RATING, Number(whiteRating) || MIN_ARENA_RATING);
  const black = Math.max(MIN_ARENA_RATING, Number(blackRating) || MIN_ARENA_RATING);
  const actualWhite = whiteOutcome === 'win' ? 1 : whiteOutcome === 'loss' ? 0 : 0.5;
  const expectedWhite = 1 / (1 + (10 ** ((black - white) / 400)));
  const rawChange = Math.round(kFactor * (actualWhite - expectedWhite));
  const whiteAfter = Math.max(MIN_ARENA_RATING, white + rawChange);
  const blackAfter = Math.max(MIN_ARENA_RATING, black - rawChange);
  return {
    whiteDelta: whiteAfter - white,
    blackDelta: blackAfter - black,
    whiteAfter,
    blackAfter
  };
}

export function getRankedXpReward(outcome) {
  return RANKED_XP_REWARDS[outcome] || 0;
}

export function getAiXpReward(outcome) {
  return AI_XP_REWARDS[outcome] || 0;
}

export function getPuzzleXpReward(difficulty) {
  const value = String(difficulty || '').trim().toLowerCase();
  if (value === 'expert') return 12;
  if (value === 'hard') return 10;
  if (value === 'medium') return 5;
  return 3;
}
