// Run: node tests/stats.test.mjs
import assert from 'node:assert/strict';
import { winDeltas, kongDeltas } from '../js/scoring.js';
import { computeLeaderboard, rankPlayers, tableGroups, tableBreakdown, visiblePlayers } from '../js/stats.js';

const ev = (o) => ({ voided: false, createdAt: 1, ...o });
const win = (winner, shooter, tai, selfDraw = false) =>
  ev({ type: 'win', winner, shooter: selfDraw ? null : shooter, selfDraw, tai, deltas: winDeltas({ winner, shooter, selfDraw, tai }) });

const rooms = [
  { code: 'AAA', players: ['William', 'Mei', 'Hock', 'Lan'], createdAt: 1 },
  { code: 'BBB', players: ['mei', 'william ', 'Ah Kow', 'Lan'], createdAt: 2 },
  { code: 'CCC', players: ['A', 'B', 'C', 'D'], createdAt: 3 }, // empty -> skipped
];
const events = {
  AAA: [win(0, 1, 3), win(2, null, 5, true), ev({ type: 'kong', player: 3, kind: 'concealed', deltas: kongDeltas({ player: 3, kind: 'concealed' }) }),
        { ...win(1, 0, 5), voided: true }, ev({ type: 'draw', deltas: [0, 0, 0, 0] })],
  BBB: [win(1, 0, 2), win(1, 2, 1)],
  CCC: [],
};

const lb = computeLeaderboard(rooms, events);
const by = Object.fromEntries(lb.map((p) => [p.key.replace(/^name:/, ''), p]));
let n = 0; const t = (name, fn) => { fn(); n++; console.log('  ok -', name); };

t('names merged case-insensitively, empty tables skipped', () => {
  assert.equal(lb.length, 5);
  assert.equal(by.william.tables, 2);
  assert.equal(by.mei.tables, 2);
  assert.ok(!by.a);
});
t('points sum across tables and stay zero-sum', () => {
  // AAA: William +32 -64 -2 = -34 ; BBB: william wins 2tai (+16 from mei 8.. ) compute via deltas
  const total = lb.reduce((s, p) => s + p.points, 0);
  assert.equal(total, 0);
  assert.equal(by.william.points, 32 - 64 - 2 + 16 + 8);
});
t('wins, self-draws, shots, kongs, limit hands, voided ignored', () => {
  assert.equal(by.william.wins, 3);
  assert.equal(by.hock.selfDraws, 1);
  assert.equal(by.hock.limitHands, 1);
  assert.equal(by.mei.shots, 2);        // shot in AAA (to William) + BBB (seat0 = mei)
  assert.equal(by.lan.kongs, 1);
  assert.equal(by.mei.wins, 0);          // voided win not counted
});
t('hands and rates', () => {
  assert.equal(by.william.hands, 3 + 2); // AAA: 2 wins + 1 draw (voided excluded); BBB: 2
  assert.equal(by.william.winRate, 3 / 5);
});
t('ranking with ties', () => {
  const r = rankPlayers(lb, 'points');
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].points >= r[i].points);
  const tie = rankPlayers([{ name: 'x', points: 5 }, { name: 'y', points: 5 }, { name: 'z', points: 1 }], 'points');
  assert.deepEqual(tie.map((p) => p.rank), [1, 1, 3]);
});
// ----- tables: the same four players, any seat order -----
const T = [
  { code: 'T1', players: ['Ann', 'Bo', 'Cy', 'Di'], createdAt: 10 },
  { code: 'T2', players: ['di', 'Cy', ' ann', 'Bo'], createdAt: 20 },          // same four, other seats, other spelling
  { code: 'T3', players: ['Ann', 'Bo', 'Cy', 'Ed'], createdAt: 30 },          // a different table
  { code: 'T4', players: ['Ann', 'Bo', 'Cy', 'Di'], createdAt: 40, status: 'cancelled' },
  { code: 'T5', players: ['Ann', 'Bo', 'Cy', 'Di'], createdAt: 50 },          // nothing played
];
const TE = {
  T1: [win(0, 1, 3)],                       // Ann wins off Bo
  T2: [win(3, null, 2, true)],              // seat 3 = Bo wins by self-draw
  T3: [win(1, 0, 4)],
  T4: [win(0, 1, 3)],
  T5: [],
};
const groups = tableGroups(T, TE);
t('tables group the same four players in any seat order; cancelled and empty games do not count', () => {
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.rooms.map((r) => r.code)), [['T3'], ['T2', 'T1']]);   // most recently played table first, newest game first
  assert.deepEqual(groups.map((g) => g.games), [1, 2]);
  assert.deepEqual(groups[1].players, ['di', 'Cy', 'ann', 'Bo']);                              // seats of the newest game
});
t('a table ranks its four players on their points together', () => {
  const board = rankPlayers(computeLeaderboard(groups[1].rooms, TE, []), 'points');
  assert.equal(board.length, 4);
  assert.equal(board.reduce((s, p) => s + p.points, 0), 0);
  assert.ok(board.every((p) => p.games === 2));
});
t('game by game breakdown adds up to the same totals', () => {
  const g = groups[1];
  const b = tableBreakdown(g, TE);
  assert.deepEqual(b.rows.map((r) => r.code), ['T2', 'T1']);
  const board = Object.fromEntries(computeLeaderboard(g.rooms, TE, []).map((p) => [p.key, p.points]));
  for (const c of b.columns) assert.equal(c.total, board[c.key]);                              // same numbers as the ranking
  for (const r of b.rows) assert.equal(Object.values(r.nets).reduce((s, x) => s + x, 0), 0);  // every game is zero-sum
  for (let i = 1; i < b.columns.length; i++) assert.ok(b.columns[i - 1].total >= b.columns[i].total);
});
t('directory ids keep a renamed player in the same table', () => {
  const r = [{ code: 'X1', players: ['Ann', 'Bo', 'Cy', 'Di'], playerIds: ['1', '2', '3', '4'], createdAt: 1 }, { code: 'X2', players: ['Annie', 'Bo', 'Cy', 'Di'], playerIds: ['1', '2', '3', '4'], createdAt: 2 }];
  assert.equal(tableGroups(r, { X1: [win(0, 1, 2)], X2: [win(1, 0, 2)] }).length, 1);
});
// ----- 3-player tables: seat 4 is empty and must never show up -----
const w3 = (winner, shooter, tai, selfDraw = false) => ev({ type: 'win', winner, shooter: selfDraw ? null : shooter, selfDraw, tai, deltas: winDeltas({ winner, shooter, selfDraw, tai, n: 3 }) });
const R3 = [
  { code: 'Q1', players: ['Ann', 'Bo', 'Cy', ''], playerIds: ['1', '2', '3', null], settings: { playerCount: 3 }, createdAt: 100 },
  { code: 'Q2', players: ['Cy', 'Ann', 'Bo', ''], playerIds: ['3', '1', '2', null], settings: { playerCount: 3 }, createdAt: 200 },
  { code: 'Q3', players: ['Ann', 'Bo', 'Cy', 'Di'], playerIds: ['1', '2', '3', '4'], createdAt: 300 },       // the same three plus Di: a different (4-player) table
];
const E3 = { Q1: [w3(0, 1, 3)], Q2: [w3(2, null, 2, true)], Q3: [win(0, 1, 2)] };
t('3-player games: no phantom player in the rankings, tables stay apart', () => {
  const board = computeLeaderboard(R3.slice(0, 2), E3, []);
  assert.equal(board.length, 3);                                           // no blank 4th player
  assert.equal(board.reduce((s, p) => s + p.points, 0), 0);
  assert.ok(board.every((p) => p.name && p.games === 2));
  const g = tableGroups(R3, E3);
  assert.equal(g.length, 2);                                               // the 3-player table and the 4-player table are different
  const three = g.find((x) => x.players.length === 3);
  assert.deepEqual(three.rooms.map((r) => r.code), ['Q2', 'Q1']);
  const b = tableBreakdown(three, E3);
  assert.equal(b.columns.length, 3);
  for (const r of b.rows) assert.equal(Object.values(r.nets).reduce((s, x) => s + x, 0), 0);
  assert.equal(b.columns.reduce((s, c) => s + c.total, 0), 0);
});
t('hidden players are left out of the ranking but their games still count for the others', () => {
  const all = computeLeaderboard(rooms, events);
  const shown = visiblePlayers(all, ['name:mei', 'name:nobody']);
  assert.equal(shown.length, all.length - 1);
  assert.ok(!shown.some((p) => p.key === 'name:mei'));
  assert.equal(all.reduce((s, p) => s + p.points, 0), 0);                    // the zero-sum check is done on everyone
  assert.equal(shown.find((p) => p.key === 'name:william').points, all.find((p) => p.key === 'name:william').points);   // nobody else's points change
  assert.equal(visiblePlayers(all, []).length, all.length);
  assert.equal(visiblePlayers(all).length, all.length);
  const ranked = rankPlayers(shown, 'points');
  for (const p of ranked) assert.equal(p.rank, 1 + ranked.filter((q) => q.points > p.points).length);   // ranks follow the points: hiding leaves no gap
});
console.log(`\n${n} tests passed`);
