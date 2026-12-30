/** 一次判定后的成绩快照。前缀保留整数分，跳转时再按整张谱面的总分计算达成率。 */
export type ReplayScore = Readonly<{
  combo: number;
  maxCombo: number;
  /** GameResult.ComboState as stored by mmfcapi: None, FC, FC+, AP or AP+. */
  comboState: 0 | 1 | 2 | 3 | 4;
  dxScore: number;
  base: number;
  classicBonus: number;
  deluxeBonus: number;
}>;

// 对应 scoreTimeline 的 Tap、Hold、Slide、Touch、Break。TouchHold 计作 Hold。
const WEIGHTS = [1, 2, 3, 1, 5];
const BREAK = 4;

// Game 的 JudgeGrade 以 7 (Critical Perfect) 为中心，Fast 和 Late 同档同分。
// 每行依次为普通音符每单位分、绝赞基础分、绝赞 FiNALE 加分、绝赞 DX 加分、DX 分数。
const POINTS = [
  [500, 2500, 100, 100, 3], // Critical Perfect
  [500, 2500,  50,  75, 2], // Perfect 2
  [500, 2500,   0,  50, 2], // Perfect 3
  [400, 2000,   0,  40, 1], // Great
  [400, 1500,   0,  40, 1], // Great 2
  [400, 1250,   0,  40, 1], // Great 3
  [250, 1000,   0,  30, 0], // Good
  [  0,    0,   0,   0, 0], // Miss / TooFast
];

export const scoreCategories = ['tap', 'hold', 'slide', 'touch', 'break'] as const;
// JudgeGrade order, using the field names returned by the single-play API.
export const gradeNames = [
  'miss', 'lateGood', 'lateGreat3rd', 'lateGreat2nd', 'lateGreat', 'latePerfect3rd', 'latePerfect2nd',
  'perfect', 'fastPerfect2nd', 'fastPerfect3rd', 'fastGreat', 'fastGreat2nd', 'fastGreat3rd', 'fastGood', 'tooFast',
] as const;
export type JudgeInfo = Record<typeof gradeNames[number], number>;
export type JudgeDetail = Record<typeof scoreCategories[number], JudgeInfo>;
type Note = { kind: string; brk?: boolean };
const bandsByRank = ['critical', 'perfect', 'perfect', 'great', 'great', 'great', 'good', 'miss'] as const;
type GradeCounts = Record<typeof bandsByRank[number] | 'dxScore', number>;
export type ReplayBreakdown = Record<typeof scoreCategories[number], GradeCounts>;

/** Fast and Late share a result column. Miss and TooFast share the last one. */
export function gradeBand(grade: number) {
  return bandsByRank[Math.abs(grade - 7)];
}

// ObjectCounter classifies Break before the note kind. TouchHold belongs to Hold.
export function scoreCategory(n: Note) {
  if (n.brk) return BREAK;
  if (n.kind === 'hold' || n.kind === 'touchHold') return 1;
  if (n.kind === 'slide') return 2;
  if (n.kind === 'touch') return 3;
  return 0;
}

/** Group the fifteen grades into the five result columns. TooFast scores as a miss. */
export function summarizeGrades(row: JudgeInfo): GradeCounts {
  const counts = { critical: 0, perfect: 0, great: 0, good: 0, miss: 0, dxScore: 0 };
  for (const [grade, name] of gradeNames.entries()) counts[gradeBand(grade)] += row[name];
  counts.dxScore = 3 * counts.critical + 2 * counts.perfect + counts.great;
  return counts;
}

/** Explain the DX score from the final simulated grades, independent of the uploaded play. */
export function replayBreakdown(notes: readonly (Note & { judgement: { grade: number } })[]) {
  const counts = scoreCategories.map(() => Array<number>(gradeNames.length).fill(0));
  const grades = Array<number>(gradeNames.length).fill(0);
  for (const n of notes) {
    const { grade } = n.judgement;
    counts[scoreCategory(n)][grade]++;
    grades[grade]++;
  }
  const byType = {} as ReplayBreakdown;
  const detail = {} as JudgeDetail;
  for (const [i, category] of scoreCategories.entries()) {
    detail[category] = Object.fromEntries(gradeNames.map((name, j) => [name, counts[i][j]])) as JudgeInfo;
    byType[category] = summarizeGrades(detail[category]);
  }
  return { counts, grades, byType, detail };
}

/** 按结算顺序每个音符调用一次。地雷躲开或踩中也按最终等级计分。 */
export function createScoreAccumulator() {
  let combo = 0, dxScore = 0, base = 0, classicBonus = 0, deluxeBonus = 0;
  let maxCombo = 0, worstBand = 0, breaks = 0;
  return (category: number, grade: number): ReplayScore => {
    const band = Math.abs(grade - 7);
    const [normal, brk, classic, deluxe, dx] = POINTS[band];
    combo = band === 7 ? 0 : combo + 1;
    maxCombo = Math.max(combo, maxCombo);
    worstBand = Math.max(band, worstBand);
    dxScore += dx;
    if (category === BREAK) {
      breaks++;
      base += brk;
      classicBonus += classic;
      deluxeBonus += deluxe;
    } else {
      base += normal * WEIGHTS[category];
    }
    // ObjectCounter.GetPlayRecord tests IsTheoretical on the Break subset.
    // This requires at least one Break. Ordinary Perfect 2/3 still allow AP+.
    const comboState = worstBand === 7 ? 0 : worstBand === 6 ? 1 : worstBand >= 3 ? 2
      : breaks > 0 && classicBonus === 100 * breaks ? 4 : 3;
    return { combo, maxCombo, comboState, dxScore, base, classicBonus, deluxeBonus };
  };
}

const maxBaseScore = (totals: readonly number[]) =>
  totals.reduce((sum, count, i) => sum + count * WEIGHTS[i] * 500, 0);

/** Game ObjectCounter 的两种累加达成率。绝赞额外分在 DX 制下共占一个百分点。 */
export function replayAccuracy(score: ReplayScore | undefined, totals: readonly number[]) {
  const maxBase = maxBaseScore(totals);
  if (!score || !maxBase) return { classic: 0, deluxe: 0 };
  const maxBonus = totals[BREAK] * 100 || 1;
  return {
    classic: (100 * (score.base + score.classicBonus)) / maxBase,
    // 先通分再除，保留对外的数值精度。显示时再按 Game 的规则截断。
    deluxe: (100 * score.base * maxBonus + score.deluxeBonus * maxBase) / (maxBase * maxBonus),
  };
}

const DECIMAL_SCALE = 10n ** 28n;

// All ObjectCounter ratios fit Decimal's 96-bit coefficient at scale 28.
// Each division rounds independently, with a midpoint going to the even digit.
function decimalRatio(points: number, total: number) {
  if (!points) return 0n;
  const numerator = BigInt(points) * DECIMAL_SCALE, denominator = BigInt(total);
  const quotient = numerator / denominator, twiceRemainder = 2n * (numerator % denominator);
  return twiceRemainder > denominator || (twiceRemainder === denominator && quotient % 2n === 1n)
    ? quotient + 1n : quotient;
}

function gamePercent(base: bigint, bonus = 0n) {
  if (!base && !bonus) return 0;
  // Decimal division strips trailing zeros. Addition preserves the larger
  // scale, even when the sum itself has more trailing zeros.
  let scale = DECIMAL_SCALE;
  while (scale > 1n && base % 10n === 0n && bonus % 10n === 0n) {
    base /= 10n;
    bonus /= 10n;
    scale /= 10n;
  }
  // Multiplying by 100 can require dropping one or both of the added zeros.
  let percent = (base + bonus) * 100n;
  while (percent >= (1n << 96n)) {
    percent /= 10n;
    scale /= 10n;
  }
  // Decimal.ToDouble converts the low 64 and high 32 bits separately.
  const low = Number(BigInt.asUintN(64, percent)), high = Number(percent >> 64n);
  return (low + high * 2 ** 64) / Number(scale);
}

/** Match the doubles uploaded by Game's ObjectCounter.UpdateAccRate and GetPlayRecord. */
export function gameAccuracy(score: ReplayScore | undefined, totals: readonly number[]) {
  const maxBase = maxBaseScore(totals);
  if (!score || !maxBase) return { classic: 0, deluxe: 0 };
  const base = decimalRatio(score.base, maxBase);
  const classic = score.classicBonus ? decimalRatio(score.base + score.classicBonus, maxBase) : base;
  const bonus = decimalRatio(score.deluxeBonus, (totals[BREAK] * 100 || 1) * 100);
  return { classic: gamePercent(classic), deluxe: gamePercent(base, bonus) };
}

/** Ten-thousandths of a percentage point as displayed by Game's ObjectCounter. */
export function displayedDeluxe(rate: number, score: ReplayScore | undefined, totals: readonly number[]) {
  const scaled = rate * 10000;
  if (!score?.deluxeBonus || !totals[BREAK] || Math.abs(scaled - Math.round(scaled)) > 2 * Number.EPSILON * scaled)
    return Math.floor(scaled);
  return Math.floor(gameAccuracy(score, totals).deluxe * 10000);
}
