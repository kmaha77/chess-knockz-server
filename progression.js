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

export const KINGDOM_LEGACY_STAGES = [
  { xp: 0, male: 'Squire', female: 'Squire' },
  { xp: 500, male: 'Knight', female: 'Knight' },
  { xp: 1500, male: 'Lord', female: 'Lady' },
  { xp: 3500, male: 'Baron', female: 'Baroness' },
  { xp: 7000, male: 'Duke', female: 'Duchess' },
  { xp: 12000, male: 'Prince', female: 'Princess' },
  { xp: 20000, male: 'King', female: 'Queen' },
  { xp: 35000, male: 'Emperor', female: 'Empress' }
];

export const KINGDOM_TITLES = KINGDOM_LEGACY_STAGES.map(stage => ({
  name: stage.male,
  male: stage.male,
  female: stage.female,
  xp: stage.xp
}));

export const RANKED_XP_REWARDS = Object.freeze({ win: 80, draw: 60, loss: 0 });
export const AI_XP_REWARDS = Object.freeze({ win: 25, draw: 15, loss: 0 });
export const DAILY_RANKED_XP_GAME_LIMIT = 5;
export const DAILY_AI_XP_GAME_LIMIT = 3;
export const DAILY_LOGIN_XP = 50;
export const PUZZLE_SOLVE_XP = 25;
export const SEVEN_DAY_STREAK_XP = 50;

export function normalizeLegacyGender(gender) {
  return String(gender || '').trim().toLowerCase() === 'female' ? 'female' : 'male';
}

export function getLegacyStageTitle(stageOrTitle, gender = 'male') {
  const track = normalizeLegacyGender(gender);
  if (!stageOrTitle) return KINGDOM_LEGACY_STAGES[0][track];
  if (typeof stageOrTitle === 'object') {
    return stageOrTitle[track] || stageOrTitle.male || stageOrTitle.name || KINGDOM_LEGACY_STAGES[0][track];
  }
  const found = KINGDOM_LEGACY_STAGES.find(item => item.male === stageOrTitle || item.female === stageOrTitle);
  return found ? found[track] : String(stageOrTitle);
}

export function getRatingDivision(rating) {
  const value = Math.max(MIN_ARENA_RATING, Number(rating) || MIN_ARENA_RATING);
  return RATING_DIVISIONS.find(division => value >= division.minimum && value <= division.maximum) || RATING_DIVISIONS[0];
}

export function getKingdomTitle(xp, gender = 'male') {
  const value = Math.max(0, Number(xp) || 0);
  const stage = [...KINGDOM_LEGACY_STAGES].reverse().find(item => value >= item.xp) || KINGDOM_LEGACY_STAGES[0];
  return {
    ...stage,
    name: getLegacyStageTitle(stage, gender)
  };
}

export function getKingdomProgress(xp, gender = 'male') {
  const value = Math.max(0, Number(xp) || 0);
  const track = normalizeLegacyGender(gender);
  const currentStage = getKingdomTitle(value, track);
  const index = KINGDOM_LEGACY_STAGES.findIndex(item => item.xp === currentStage.xp);
  const nextStage = KINGDOM_LEGACY_STAGES[index + 1] || null;
  const current = { ...currentStage, name: currentStage[track] };
  const next = nextStage ? { ...nextStage, name: nextStage[track] } : null;
  if (!next) {
    return { current, next: null, currentXp: value, progressXp: 0, requiredXp: 0, percent: 100, remainingXp: 0 };
  }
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

export function getPuzzleXpReward() {
  return PUZZLE_SOLVE_XP;
}
