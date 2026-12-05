// Business-rule verification suite. Runs in the browser (Tests page) and in Node (tests/selftest.test.mjs).
import { basePoints, winDeltas, instantDeltas, manualDeltas, audit, reassignShooter } from './scoring.js';
import { mergeRules, dealerState, HOUSE_DEFAULTS, TAI_CATALOG } from './rules.js';
import { evaluateHand, emptySelection, selectionToList, listToSelection } from './hand.js';
import { computeLeaderboard } from './stats.js';
import { buildRecap, recapText } from './recap-core.js';
import { parseScan, buildScanPrompt } from './scan-core.js';
import { blankHand, simulate, handProblems } from './handcalc.js';
import { mapClass, bestHand } from './detect-core.js';
import { SAMPLES, sampleHand, sampleCtx } from './samples.js';
import { tableResume, resumeText, seatsFor, samePlayers, sameFour, roomsWith, resumeForSeats, idleText } from './continue.js';

const eq = (a, b, msg) => {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg || 'Expected'}: got ${A}, want ${B}`);
};
const ok = (c, msg) => { if (!c) throw new Error(msg || 'Assertion failed'); };
const R = () => mergeRules({});
const sel = (o) => ({ ...emptySelection(), ...o, flags: { ...(o.flags || {}) }, counts: { ...(o.counts || {}) } });
const sum = (d) => d.reduce((a, b) => a + b, 0);
const win = (winner, extra = {}) => ({ type: 'win', winner, voided: false, createdAt: 1, ...extra });

export const TESTS = [
  ['Invalid chicken hand', 'A 0-Tai hand must be rejected as a win.', () => {
    const h = evaluateHand(sel({ base: 'chicken' }), R());
    eq(h.actual, 0); ok(!h.valid, 'chicken hand should be invalid');
  }],
  ['1-Tai self-draw', '1 Tai self-draw → base 2, opponents pay 4 each, winner +12.', () => {
    eq(winDeltas({ winner: 0, selfDraw: true, tai: 1 }), [12, -4, -4, -4]);
  }],
  ['2-Tai discard win', '2 Tai discard → base 4, discarder pays 8, others 4, winner +16.', () => {
    eq(winDeltas({ winner: 0, shooter: 1, tai: 2 }), [16, -8, -4, -4]);
  }],
  ['4-Tai pay-all', '4 Tai pay-all → base 16, responsible pays 96 (6×16), others 0.', () => {
    eq(winDeltas({ winner: 2, shooter: 3, tai: 4, baoBy: 3 }), [0, 0, 96, -96]);
  }],
  ['7-Tai self-draw capped at 5', 'Effective 5 Tai, base 32, opponents pay 64 each, winner +192.', () => {
    eq(basePoints(7), 32); eq(winDeltas({ winner: 1, selfDraw: true, tai: 7 }), [-64, 192, -64, -64]);
  }],
  ['Seven Pairs by discard', 'Seven Pairs off a discard = 2 Tai, winner +16.', () => {
    const h = evaluateHand(sel({ base: 'sevenPairs' }), R(), { selfDraw: false });
    eq(h.actual, 2); eq(winDeltas({ winner: 0, shooter: 1, tai: h.actual }), [16, -8, -4, -4]);
  }],
  ['Seven Pairs by self-draw', 'Seven Pairs self-drawn = 4 Tai (max 4), base 16, opponents pay 32 each.', () => {
    const h = evaluateHand(sel({ base: 'sevenPairs' }), R(), { selfDraw: true });
    eq([h.actual, h.effective, h.base], [4, 4, 16]);
    eq(winDeltas({ winner: 0, selfDraw: true, tai: h.actual }), [96, -32, -32, -32]);
  }],
  ['Exposed kong instant payout', 'Opponents pay 2 each, receiver +6, sum 0.', () => {
    const d = instantDeltas({ player: 0, kind: 'exposedKong' }, R()); eq(d, [6, -2, -2, -2]); eq(sum(d), 0);
  }],
  ['Concealed kong instant payout', 'Opponents pay 4 each, receiver +12, sum 0.', () => {
    const d = instantDeltas({ player: 3, kind: 'concealedKong' }, R()); eq(d, [-4, -4, -4, 12]); eq(sum(d), 0);
  }],
  ['Undo / void transaction', 'A voided round stays in history but no longer counts.', () => {
    const evs = [{ id: 'a', type: 'win', deltas: [16, -8, -4, -4] }, { id: 'b', type: 'win', deltas: [-4, 12, -4, -4], voided: true }];
    const a = audit(evs); eq(a.balances, [16, -8, -4, -4]); eq(a.voided, 1); ok(a.balanced);
  }],
  ['Single base hand rule', 'Only one base hand can be selected (the picker replaces it).', () => {
    const s = sel({ base: 'allChow' }); s.base = 'allPong';
    eq(selectionToList(s).filter((x) => ['allChow', 'allPong'].includes(x.id)).length, 1);
  }],
  ['Base vs limit hand exclusivity', 'A base hand cannot be combined with a limit hand.', () => {
    const h = evaluateHand(sel({ base: 'allPong', limit: 'bigDragons' }), R()); ok(!h.valid, 'should be rejected');
    const h2 = evaluateHand(sel({ limit: 'bigDragons', flags: { flower: true } }), R()); ok(h2.valid, 'limit + bonus ok'); eq(h2.actual, 8);
  }],
  ['Matched flower + season', 'Own flower and own season give +1 each and stack with a base hand.', () => {
    eq(evaluateHand(sel({ base: 'allChow', flags: { flower: true, season: true } }), R()).actual, 3);
  }],
  ['Backup JSON round-trip', 'Selections survive JSON serialisation for export/import.', () => {
    const s = sel({ base: 'allPong', suit: 'halfColour', flags: { concealed: true }, counts: { dragonPung: 2 } });
    const back = listToSelection(JSON.parse(JSON.stringify(selectionToList(s))));
    eq(evaluateHand(back, R()).actual, evaluateHand(s, R()).actual);
  }],
  ['Custom house rules', 'All Pong = 3 Tai, min Tai 2 rejects 1-Tai wins, cap is flexible.', () => {
    const r = mergeRules({ minTai: 2, taiCap: 6, tai: { allPong: 3 } });
    eq(evaluateHand(sel({ base: 'allPong' }), r).actual, 3);
    ok(!evaluateHand(sel({ base: 'allChow' }), r).valid, '1 Tai should be rejected');
    eq(basePoints(7, r.taiCap), 64);
  }],
  ['Auto dealer rotation & draw rule', 'Dealer stays on a dealer win, moves otherwise, draw follows the house rule.', () => {
    eq(dealerState([win(0), win(0)]).dealer, 0);
    eq(dealerState([win(2)]).dealer, 1);
    eq(dealerState([{ type: 'draw' }], { drawRule: 'stay' }).dealer, 0);
    eq(dealerState([{ type: 'draw' }], { drawRule: 'rotate' }).dealer, 1);
  }],
  ['Nine Gates & override', 'Nine Gates = 10 Tai (effective 5, base 32); override to 13 with no cap → base 8192.', () => {
    const h = evaluateHand(sel({ limit: 'nineGates' }), R()); eq([h.actual, h.effective, h.base], [10, 5, 32]);
    const r = mergeRules({ taiCap: 13, tai: { nineGates: 13 } });
    eq(evaluateHand(sel({ limit: 'nineGates' }), r).base, 8192);
  }],
  ['Ping Hu vs All Chow & suits', 'Ping Hu = 4 with no flowers; All Chow + flower = 2; colours stack.', () => {
    eq(evaluateHand(sel({ base: 'pingHu' }), R()).actual, 4);
    ok(!evaluateHand(sel({ base: 'pingHu', flags: { flower: true } }), R()).valid, 'Ping Hu with flower rejected');
    eq(evaluateHand(sel({ base: 'allChow', flags: { flower: true } }), R()).actual, 2);
    eq(evaluateHand(sel({ base: 'allChow', suit: 'fullColour' }), R()).actual, 5);
    eq(evaluateHand(sel({ base: 'sevenPairs', suit: 'halfColour' }), R()).actual, 4);
  }],
  ['Double wind house rule', 'Seat = prevailing wind pong counts twice by default (+2), once when set to 1x.', () => {
    const s = sel({ base: 'allPong', flags: { seatWind: true, roundWind: true } });
    eq(evaluateHand(s, R(), { sameWind: true }).actual, 4);
    eq(evaluateHand(s, mergeRules({ doubleWind: '1x' }), { sameWind: true }).actual, 3);
  }],
  ['Manual adjust is zero-sum', 'Adjustments must add up to 0.', () => {
    eq(manualDeltas([10, -5, -5, 0]), [10, -5, -5, 0]);
    let threw = false; try { manualDeltas([10, 0, 0, 0]); } catch { threw = true; } ok(threw, 'non-zero sum rejected');
  }],
  ['Finish-game recap', 'Recap counts wins by method and lists what each player won with.', () => {
    const room = { code: 'T', players: ['A', 'B', 'C', 'D'], createdAt: 0, finishedAt: 3600e3, settings: {} };
    const evs = [
      { ...win(0, { selfDraw: true, tai: 3, patterns: [{ id: 'allPong', n: 1 }, { id: 'flower', n: 1 }] }), deltas: [48, -16, -16, -16] },
      { ...win(1, { shooter: 2, tai: 2, patterns: [{ id: 'allChow', n: 1 }, { id: 'season', n: 1 }] }), deltas: [-4, 16, -8, -4] },
      { ...win(1, { shooter: 3, baoBy: 3, tai: 4, patterns: [{ id: 'fullColour', n: 1 }] }), deltas: [0, 96, 0, -96] },
    ];
    const r = buildRecap(room, evs, R());
    eq(r.standings[0].seat, 1); eq(r.players[1].wins, 2); eq(r.players[1].payAll, 1); eq(r.players[0].selfDraws, 1);
    ok(/All Pong/.test(recapText(r, 'whatsapp')), 'recap mentions patterns');
    eq(r.highest.tai, 4);
  }],
  ['Recap: change who discarded', 'Only plain discard wins can be corrected; the new discarder pays 2×, the old one 1×, the total stays 0.', () => {
    const room = { code: 'T', players: ['A', 'B', 'C', 'D'], createdAt: 0, settings: {} };
    const evs = [
      { ...win(0, { id: 'e1', shooter: 2, tai: 3 }), deltas: winDeltas({ winner: 0, shooter: 2, tai: 3 }) },
      { ...win(1, { id: 'e2', selfDraw: true, tai: 2 }), deltas: winDeltas({ winner: 1, selfDraw: true, tai: 2 }) },
      { ...win(3, { id: 'e3', shooter: 2, baoBy: 2, tai: 4 }), deltas: winDeltas({ winner: 3, shooter: 2, baoBy: 2, tai: 4 }) },
    ];
    const r = buildRecap(room, evs, R());
    eq(r.players.flatMap((p) => p.winsDetail).map((w) => [w.id, w.changeShooter]), [['e1', true], ['e2', false], ['e3', false]]);
    const fixed = reassignShooter(evs[0].deltas, 0, 2, 3);
    eq(fixed, [32, -8, -8, -16]); eq(sum(fixed), 0);
    eq(buildRecap(room, [{ ...evs[0], shooter: 3, deltas: fixed }], R()).rounds[0].text, 'A (from D)');
  }],
  ['Continue a closed table', 'A closed game offers to continue: same seats, and the dealer / round wind / streak pick up where it stopped.', () => {
    const room = (over = {}) => ({ code: 'A', players: ['Ann', 'Bo', 'Cy', 'Di'], playerIds: ['p1', 'p2', 'p3', 'p4'], status: 'completed', createdAt: 100, settings: {}, ...over });
    const evs = [win(1), win(2), win(2)]; // dealer 0 -> 1 (Bo won) -> 2 (Cy won) -> Cy wins again and stays, streak 1
    eq(tableResume(room(), evs), { dealer: 2, round: 0, streak: 1 });
    eq(tableResume(room(), []), null);                                  // nothing played
    eq(tableResume(room({ settings: { autoDealer: false } }), evs), null); // dealer was not tracked
    eq(tableResume(room({ settings: { resume: { dealer: 3, round: 1, streak: 0 } } }), [win(3)]), { dealer: 3, round: 1, streak: 1 }); // a continued game continues again
    eq(resumeText({ dealer: 2, round: 1, streak: 1 }, ['Ann', 'Bo', 'Cy', 'Di']), 'South round · dealer Cy (连+1)');
    eq(seatsFor(room(), [{ id: 'p3', name: 'Cy' }, { id: 'x', name: 'Ann' }, { id: 'p2', name: 'Bo' }]), ['x', 'p2', 'p3', null]); // by id, else by name
    // only the same four players continue a table
    const four = ['Ann', 'Bo', 'Cy', 'Di'];
    ok(samePlayers(four, ['di', 'Cy', ' ann', 'Bo']), 'same four in any order / case');
    ok(!samePlayers(four, ['Ann', 'Bo', 'Cy', 'Ed']), 'one different player');
    ok(!samePlayers(four, ['Ann', 'Bo', 'Cy', '']) && !samePlayers(four, ['Ann', 'Bo', 'Cy']), 'incomplete table');
    const ids = ['p1', 'p2', 'p3', 'p4'];
    eq(roomsWith([room({ createdAt: 1 }), room({ code: 'B', createdAt: 5, status: 'active' }), room({ code: 'C', createdAt: 9, players: ['Ann', 'Bo', 'Cy', 'Ed'], playerIds: ['p1', 'p2', 'p3', 'p5'] })], { ids, names: four }).map((r) => r.code), ['B', 'A']); // newest first, any status
    eq(roomsWith([room({ players: ['Ann', 'Bo', 'Cy', 'Ed'], playerIds: ['p1', 'p2', 'p3', 'p5'] })], { ids, names: four }), []);
    ok(sameFour(room(), { ids, names: ['Annie', 'Bo', 'Cy', 'Di'] }), 'a renamed player is still the same (directory id)');
    ok(sameFour(room({ playerIds: undefined }), { ids, names: ['di', 'Cy', 'ann', 'Bo'] }), 'older game without ids: matched by name');
    ok(sameFour(room(), { ids: ['n1', 'n2', 'n3', 'n4'], names: ['Ann', 'Bo', 'Cy', 'Di'] }), 'a re-created player (new id, same name) still matches');
    ok(!sameFour(room(), { ids: ['p1', 'p2', 'p3', 'p5'], names: ['Ann', 'Bo', 'Cy', 'Ed'] }), 'a different fourth player');
    const sel = (names, i = ids) => ({ ids: i, names });
    eq(resumeForSeats({ dealer: 2, round: 1, streak: 1 }, room(), sel(four)), { dealer: 2, round: 1, streak: 1 });
    eq(resumeForSeats({ dealer: 2, round: 1, streak: 1 }, room(), sel(['Cy', 'Ann', 'Bo', 'Di'], ['p3', 'p1', 'p2', 'p4'])).dealer, 0);   // Cy deals and now sits East
    eq(resumeForSeats({ dealer: 2, round: 1, streak: 1 }, room(), sel(['Ann', 'Bo', 'Cy', 'Ed'], ['p1', 'p2', 'p3', 'p5'])), null);        // a different player: wind table starts again
    eq(resumeForSeats({ dealer: 2, round: 1, streak: 1 }, room(), sel(['Annie', 'Bo', 'Cy', 'Di'])).dealer, 2);                            // renamed player: still found by id
    eq(resumeForSeats(null, room(), sel(four)), null);
    eq([idleText(3600e3), idleText(5 * 3600e3), idleText(72 * 3600e3)], ['1 hour', '5 hours', '3 days']);
  }],
  ['3-player game', 'Only the 2 other players pay a win, the empty 4th seat stays 0 and never shows in the recap.', () => {
    const d = winDeltas({ winner: 0, shooter: 2, tai: 3, n: 3 }); eq(d, [24, -8, -16, 0]); eq(sum(d), 0);
    eq(winDeltas({ winner: 1, selfDraw: true, tai: 2, n: 3 }), [-8, 16, -8, 0]);
    eq(instantDeltas({ player: 0, kind: 'exposedKong' }, { ...R(), playerCount: 3 }), [4, -2, -2, 0]);
    eq(dealerState([win(1), win(2), win(0)], { playerCount: 3 }).round, 1);   // the deal rotates between 3 seats
    const room = { code: 'T', players: ['A', 'B', 'C', ''], createdAt: 0, settings: { playerCount: 3 } };
    const r = buildRecap(room, [{ ...win(0, { id: 'e1', shooter: 1, tai: 3 }), deltas: d }], R());
    eq(r.standings.map((p) => p.name), ['A', 'B', 'C']); ok(r.standings.every((p) => p.name), 'no blank player in the standings'); eq(r.balanced, true);
  }],
  ['Leaderboard is zero-sum', 'All players’ points across games add up to 0.', () => {
    const rooms = [{ code: 'X', players: ['A', 'B', 'C', 'D'], createdAt: 1 }];
    const lb = computeLeaderboard(rooms, { X: [{ type: 'win', winner: 0, shooter: 1, tai: 2, deltas: [16, -8, -4, -4] }] });
    eq(lb.reduce((s, p) => s + p.points, 0), 0);
  }],
  ['AI scan answer parsing', 'Gemini JSON is validated: unknown ids dropped, limit hand clears base/suit, result scores correctly.', () => {
    const r = parseScan('```json\n{"tiles":["East","East","East"],"base":"allPong","suit":"halfColour","limit":null,"flags":{"seatWind":true,"bogus":true},"counts":{"dragonPung":2},"confidence":0.8,"notes":"ok"}\n```');
    eq(evaluateHand(r.selection, R()).actual, 2 + 2 + 1 + 2); eq(r.warnings.length, 1); eq(r.confidence, 0.8);
    const l = parseScan('{"base":"allPong","suit":"fullColour","limit":"nineGates","flags":{},"counts":{}}');
    eq([l.selection.base, l.selection.suit, l.selection.limit], [null, null, 'nineGates']);
    ok(/allPong/.test(buildScanPrompt(R(), { seatWind: 'East', seatNo: 1 })), 'prompt lists pattern ids');
    let threw = false; try { parseScan('sorry, I cannot see'); } catch { threw = true; } ok(threw, 'non-JSON rejected');
  }],
  ['Winning-hand simulator: tiles → patterns', 'Built hands are recognised (Ping Hu, All Pong, dragons, winds, flowers, Seven Pairs, limits) and illegal hands rejected.', () => {
    const H = (sets, pair, o = {}) => ({ ...blankHand(), sets: sets.map(([type, tile, open]) => ({ type, tile, open: !!open })), pair, ...o });
    const sim = (h, ctx = {}) => simulate(h, R(), ctx);
    // 4 runs + plain pair, no flowers -> Ping Hu 4 + concealed 1 (no wait rule)
    eq(sim(H([['chow', 'm1'], ['chow', 'p4'], ['chow', 's6'], ['chow', 'm5']], 'p9', { called: false })).actual, 5);
    // same with own seat flower -> All Chow 1 + concealed 1 + flower 1
    eq(sim(H([['chow', 'm1'], ['chow', 'p4'], ['chow', 's6'], ['chow', 'm5']], 'p9', { flowers: [1], called: false }), { seatWind: 0 }).actual, 3);
    // not answered / called -> no Concealed bonus
    eq(sim(H([['chow', 'm1'], ['chow', 'p4'], ['chow', 's6'], ['chow', 'm5']], 'p9')).actual, 4);
    eq(sim(H([['chow', 'm1'], ['chow', 'p4'], ['chow', 's6'], ['chow', 'm5']], 'p9', { called: true })).actual, 4);
    // an edge wait (7-8-9 won on the 7) is still Ping Hu: the rule is just All Chow with no bonus tiles
    eq(sim(H([['chow', 'm7'], ['chow', 'p4'], ['chow', 's6'], ['chow', 'm2']], 'p9')).selection.base, 'pingHu');
    // a dragon pair spoils All Chow / Ping Hu
    eq(sim(H([['chow', 'm7'], ['chow', 'p4'], ['chow', 's6'], ['chow', 'm2']], 'd1')).selection.base, null);
    // all pong (one called) + 2 dragon pongs + dragon pair -> 2 + 2 + small dragons 1
    const r = sim(H([['pong', 'd1', true], ['pong', 'd2'], ['pong', 'p3'], ['pong', 'm8']], 'd3'));
    eq(r.actual, 5); ok(r.headline.includes('All Pong'), 'All Pong named');
    // one suit + winds -> Half Colour
    eq(sim(H([['pong', 'w1', true], ['chow', 's1'], ['chow', 's4'], ['pong', 's9', true]], 's5'), { seatWind: 0, roundWind: 1 }).selection.suit, 'halfColour');
    // three dragon sets -> Big Three Dragons
    eq(sim(H([['pong', 'd1'], ['pong', 'd2'], ['kong', 'd3'], ['chow', 'm1']], 'p2')).selection.limit, 'bigDragons');
    // seven pairs self-draw, one suit = 4 + 4
    eq(sim({ ...blankHand(), kind: 'sevenPairs', pairs: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'] }, { selfDraw: true }).actual, 8);
    // a tile used more than 4 times is rejected
    ok(!sim(H([['pong', 'm1'], ['pong', 'm1'], ['chow', 'p1'], ['chow', 'p4']], 's2')).valid, 'too many tiles rejected');
  }],
  ['Tile detector: names → tiles → hand', 'Model class names are understood and 14 detected tiles are grouped into the best 4 sets + 1 pair.', () => {
    eq(['1m', '0p', '7z', '1z', 'f6', 'bamboo_3', 'xx'].map((n) => mapClass(n)), ['m1', 'p5', 'd1', 'w1', 'S2', 's3', null]);
    const r = bestHand(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 'd1', 'd1', 'd1', 'p5', 'p5', 'F1'], R(), { seatWind: 0 });
    eq(r.hand.pair, 'p5'); eq(r.tai, 4); // 1-9 in bamboo = Pure Straight 2, red dragon pong 1, seat flower 1
    ok(bestHand(['m1', 'm2'], R()).problem, 'too few tiles reported');
  }],
  ['SG extras: Small Four Winds, new limit hands, animal payouts', 'Small Four Winds +2, All Honours / All Kongs / Four Concealed Pongs / Pure Green are limit hands, animal payouts and ×2 from the deal.', () => {
    const H = (sets, pair, o = {}) => ({ ...blankHand(), sets: sets.map(([type, tile]) => ({ type, tile })), pair, ...o });
    const sim = (h, ctx = {}) => simulate(h, R(), ctx);
    ok(sim(H([['pong', 'w1'], ['pong', 'w2'], ['pong', 'w3'], ['chow', 'm1']], 'w4')).selection.flags.smallWinds, 'small four winds');
    eq(sim(H([['pong', 'w1'], ['pong', 'w2'], ['pong', 'd1'], ['pong', 'd2']], 'd3')).selection.limit, 'allHonours');
    eq(sim(H([['kong', 'm1'], ['kong', 'p2'], ['kong', 's3'], ['kong', 'm9']], 'p5')).selection.limit, 'allKongs');
    eq(sim(H([['pong', 'm1'], ['pong', 'p2'], ['pong', 's3'], ['pong', 'm9']], 'p5', { called: false }), { selfDraw: true }).selection.limit, 'fourConcealed');
    eq(sim(H([['chow', 's2'], ['pong', 's6'], ['pong', 's8'], ['pong', 'd2']], 's4')).selection.limit, 'pureGreen');
    eq(instantDeltas({ player: 0, kind: 'animalPair' }, R()), [6, -2, -2, -2]);
    eq(instantDeltas({ player: 0, kind: 'animalPair', fromDeal: true }, R()), [12, -4, -4, -4]);
    eq(instantDeltas({ player: 0, kind: 'animalSet' }, R()), [12, -4, -4, -4]);
    eq(instantDeltas({ player: 0, kind: 'exposedKong', fromDeal: true }, R()), [6, -2, -2, -2]); // kongs never double
  }],
  ['Mixed / Pure Orphans & Pure Straight', 'Mixed Orphans 2, Pure Orphans 4 (best base hand wins), Pure Straight +2 needs 1-2-3 / 4-5-6 / 7-8-9 of one suit.', () => {
    const H = (sets, pair, o = {}) => ({ ...blankHand(), sets: sets.map(([type, tile]) => ({ type, tile })), pair, ...o });
    const sim = (h, ctx = {}) => simulate(h, R(), ctx);
    // 123m 789m red dragon, 999p, East pair -> every group has a 1, 9 or honour: Mixed Orphans 2 + dragon 1
    const mixed = sim(H([['chow', 'm1'], ['chow', 'm7'], ['pong', 'd1'], ['pong', 'p9']], 'w1'));
    eq([mixed.selection.base, mixed.actual], ['mixedOrphans', 3]);
    // no honours at all -> Pure Orphans 4
    const pure = sim(H([['chow', 'm1'], ['chow', 'm7'], ['chow', 'p7'], ['pong', 's9']], 'p1'));
    eq([pure.selection.base, pure.actual], ['pureOrphans', 4]);
    // 4 runs that all touch a 1 or 9: Ping Hu ties on 4 (listed first); with a flower Pure Orphans (4) beats All Chow (1)
    eq(sim(H([['chow', 'm1'], ['chow', 'm7'], ['chow', 'p1'], ['chow', 'p7']], 's9')).selection.base, 'pingHu');
    const flower = sim(H([['chow', 'm1'], ['chow', 'm7'], ['chow', 'p1'], ['chow', 'p7']], 's9', { flowers: [1] }), { seatWind: 0 });
    eq([flower.selection.base, flower.actual], ['pureOrphans', 5]);
    // a middle run (4-5-6) breaks it
    eq(sim(H([['chow', 'm1'], ['chow', 'm4'], ['pong', 'd1'], ['pong', 'p9']], 'w1')).selection.base, null);
    // all 1s / 9s / honours in pongs: Half Terminals 4 still beats All Pong 2 and Mixed Orphans 2
    eq(sim(H([['pong', 'm1'], ['pong', 'm9'], ['pong', 'p1'], ['pong', 'd2']], 'w2')).selection.base, 'halfTerminals');
    // Pure Straight: 123 + 456 + 789 of one suit, +2 on top of everything else
    const ps = sim(H([['chow', 'm1'], ['chow', 'm4'], ['chow', 'm7'], ['pong', 'p5']], 's2', { called: false }));
    ok(ps.selection.flags.pureStraight, 'pure straight found'); eq(ps.actual, 3);   // straight 2 + concealed 1 (mixed suits, so no colour bonus)
    ok(!sim(H([['chow', 'm1'], ['chow', 'p4'], ['chow', 's7'], ['pong', 'p5']], 's2')).selection.flags.pureStraight, 'different suits are not a straight');
  }],
  ['Guide sample hands', 'Every sample picture in the scoring guide is a legal hand that really scores as the pattern it illustrates.', () => {
    for (const id of Object.keys(SAMPLES)) {
      const hand = sampleHand(id);
      const r = simulate(hand, R(), sampleCtx(id));
      ok(!handProblems(hand).length, `${id}: sample hand is not legal (${handProblems(hand).join(', ')})`);
      if (id === 'chicken') { eq(r.actual, 0); continue; }
      ok(r.valid, `${id}: sample is not a valid win (${r.errors.join(', ')})`);
      ok(r.patterns.some((p) => p.id === id), `${id}: sample scores as ${r.patterns.map((p) => p.id).join(', ') || 'nothing'}`);
    }
    // every Tai-catalogue pattern that can be drawn has a picture (situational ones — Heavenly, Earthly, Human, win circumstances — do not)
    const situational = ['heavenly', 'earthly', 'human', 'kongWin', 'lastTile', 'robKong'];
    const missing = TAI_CATALOG.filter((x) => !SAMPLES[x.id] && !situational.includes(x.id)).map((x) => x.id);
    eq(missing, []);
  }],
  ['House rule defaults', 'Defaults match the Singapore / SEA reference.', () => {
    eq([HOUSE_DEFAULTS.minTai, HOUSE_DEFAULTS.taiCap, HOUSE_DEFAULTS.baoMultiplier], [1, 5, 6]);
  }],
];

export function runAll() {
  return TESTS.map(([name, desc, fn], i) => {
    try { fn(); return { n: i + 1, name, desc, pass: true }; }
    catch (err) { return { n: i + 1, name, desc, pass: false, error: err.message }; }
  });
}
