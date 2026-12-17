// 이 기기에서 둔 판의 전적. { easy: [판 수, 이긴 수], normal: …, hard: … }
const LEVELS = { easy: '쉬움', normal: '보통', hard: '최강' };
const blank = () => Object.fromEntries(Object.keys(LEVELS).map((level) => [level, [0, 0]]));
const valid = (row) => Array.isArray(row) && row.length === 2 && row.every(Number.isInteger) && row[1] >= 0 && row[1] <= row[0];

export function parseRecord(json) {
  try {
    const saved = JSON.parse(json);
    return Object.keys(LEVELS).every((level) => valid(saved[level])) ? Object.fromEntries(Object.keys(LEVELS).map((level) => [level, saved[level]])) : blank();
  } catch {
    return blank();
  }
}

export const addResult = (record, level, won) => ({ ...record, [level]: [record[level][0] + 1, record[level][1] + (won ? 1 : 0)] });

export function recordText(record) {
  const n = (count) => count.toLocaleString('ko-KR');
  const rows = Object.entries(LEVELS).filter(([level]) => record[level][0]).map(([level, name]) => `${name} ${n(record[level][0])}판 ${n(record[level][1])}승`);
  return `내 전적: ${rows.join(', ') || '아직 둔 판이 없어요.'}`;
}
