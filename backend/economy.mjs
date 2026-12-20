// Goop coins, the cosmetic shop, level rewards and weekly tournaments.
// Coins can't be bought with money: they're earned by chatting, playing and daily challenges,
// with a daily cap on each so they can't be farmed.
import { one, all, run } from './chat-store.mjs';
import { fail, rate } from './chat-policy.mjs';

const DAY = 86400000;
const today = () => Math.floor(Date.now() / DAY);
const weekOf = day => Math.floor((day + 3) / 7);           // weeks start on Monday
const level = xp => Math.floor(Math.sqrt(xp / 5)) + 1;

// ---------- Earning ----------
const EARN = { message: { coins: 1, cap: 50 }, play: { coins: 2, cap: 10 }, challenge: { coins: 20, cap: 1 }, login: { coins: 5, cap: 1 }, study: { coins: 15, cap: 2 } };
export async function add(uid, coins, reason = 'Other') {
  await run('INSERT INTO wallets(uid,coins) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET coins=coins+excluded.coins', uid, coins);
  await logCoins(uid, coins, reason);
}
// Every change to a wallet, for the coin history page (kept for 90 days).
export async function logCoins(uid, delta, reason) {
  if (!delta) return;
  await run('INSERT INTO coin_log(uid,time,delta,reason) VALUES(?,?,?,?)', uid, Date.now(), Math.round(delta), String(reason).slice(0, 80));
  if (Math.random() < 0.01) await run('DELETE FROM coin_log WHERE time<?', Date.now() - 90 * DAY);
}
// Double coins: staff can turn it on for a while. The first one celebrates 100 members.
export async function coinMultiplier() {
  const r = await one("SELECT value FROM site_settings WHERE key='double-coins'");
  let until = Number(process.env.GOOP_DOUBLE_UNTIL ?? Date.UTC(2026, 11, 14, 8)); try { if (r) until = Number(JSON.parse(r.value).until); } catch {}
  return Date.now() < until ? 2 : 1;
}
const EARN_REASON = { message: 'Chatting', play: 'Playing games', challenge: 'Daily challenge', login: 'Daily login', study: 'Study time' };
export async function earn(uid, kind) {
  const e = EARN[kind]; if (!e) return 0;
  const used = await one('SELECT n FROM earn_log WHERE uid=? AND day=? AND kind=?', uid, today(), kind);
  if ((used?.n || 0) >= e.cap) return 0;
  await run('INSERT INTO earn_log(uid,day,kind,n) VALUES(?,?,?,1) ON CONFLICT(uid,day,kind) DO UPDATE SET n=n+1', uid, today(), kind);
  const coins = e.coins * await coinMultiplier();
  await add(uid, coins, EARN_REASON[kind]);
  return coins;
}
// A level-up bonus the first time someone reaches a level: 25 coins times the level.
// Play streaks: playing on days in a row. Milestones pay a bonus once per streak.
const STREAK_BONUS = { 3: 15, 7: 40, 14: 80, 30: 200 };
export async function playStreak(uid) {
  const d = today(), row = await one('SELECT last,streak,best FROM play_streaks WHERE uid=?', uid);
  if (row && Number(row.last) === d) return { streak: Number(row.streak), best: Number(row.best), bonus: 0 };
  const streak = row && Number(row.last) === d - 1 ? Number(row.streak) + 1 : 1, best = Math.max(streak, Number(row?.best || 0));
  await run('INSERT INTO play_streaks(uid,last,streak,best) VALUES(?,?,?,?) ON CONFLICT(uid) DO UPDATE SET last=excluded.last,streak=excluded.streak,best=excluded.best', uid, d, streak, best);
  const bonus = STREAK_BONUS[streak] || 0; if (bonus) await add(uid, bonus, streak + '-day play streak');
  return { streak, best, bonus };
}
async function streakOf(uid) {
  const row = await one('SELECT last,streak,best FROM play_streaks WHERE uid=?', uid), d = today();
  return { streak: row && Number(row.last) >= d - 1 ? Number(row.streak) : 0, best: Number(row?.best || 0), playedToday: !!row && Number(row.last) === d, milestones: STREAK_BONUS };
}
export async function levelBonus(uid) {
  const xp = Number((await one('SELECT sum(msgs) AS n FROM user_activity WHERE uid=?', uid))?.n || 0), lv = level(xp);
  const done = Number((await one('SELECT level FROM level_paid WHERE uid=?', uid))?.level || 1);
  if (lv <= done) return 0;
  let bonus = 0; for (let l = done + 1; l <= lv; l++) bonus += 25 * l;
  await run('INSERT INTO level_paid(uid,level) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET level=excluded.level', uid, lv);
  await add(uid, bonus, 'Reached level ' + lv);
  return bonus;
}

// ---------- The shop ----------
// kind: color (name colour), frame (around the avatar), effect (on the profile banner), badge (next to the name in chat)
export const ITEMS = [
  { id: 'color-mint', kind: 'color', name: 'Mint name', value: '#6ee7b7', price: 50 },
  { id: 'color-sky', kind: 'color', name: 'Sky name', value: '#7dd3fc', price: 50 },
  { id: 'color-rose', kind: 'color', name: 'Rose name', value: '#fda4af', price: 50 },
  { id: 'color-gold', kind: 'color', name: 'Gold name', value: '#fcd34d', price: 120 },
  { id: 'color-violet', kind: 'color', name: 'Violet name', value: '#c4b5fd', price: 120 },
  { id: 'color-rainbow', kind: 'color', name: 'Rainbow name', value: 'rainbow', price: 0, level: 30 },
  { id: 'frame-bronze', kind: 'frame', name: 'Bronze frame', value: '#cd7f32', price: 0, level: 5 },
  { id: 'frame-silver', kind: 'frame', name: 'Silver frame', value: '#c0c0c0', price: 0, level: 10 },
  { id: 'frame-gold', kind: 'frame', name: 'Gold frame', value: '#ffd700', price: 0, level: 20 },
  { id: 'frame-neon', kind: 'frame', name: 'Neon frame', value: '#39ff14', price: 200 },
  { id: 'frame-fire', kind: 'frame', name: 'Fire frame', value: '#ff5a1f', price: 250 },
  { id: 'effect-sparkle', kind: 'effect', name: 'Sparkle banner', value: 'sparkle', price: 150 },
  { id: 'effect-snow', kind: 'effect', name: 'Snowy banner', value: 'snow', price: 150 },
  { id: 'effect-glow', kind: 'effect', name: 'Glowing banner', value: 'glow', price: 0, level: 15 },
  { id: 'badge-star', kind: 'badge', name: 'Star badge', value: '★', price: 80 },
  { id: 'badge-fire', kind: 'badge', name: 'Flame badge', value: '✶', price: 80 },
  { id: 'badge-crown', kind: 'badge', name: 'Crown badge', value: '♛', price: 300 },
  { id: 'badge-gem', kind: 'badge', name: 'Gem badge', value: '◆', price: 500 },
  // Limited time: only in the shop in December (two also come free from the advent calendar).
  { id: 'color-holly', kind: 'color', name: 'Holly name', value: '#4ade80', price: 100, season: 12 },
  { id: 'frame-candy', kind: 'frame', name: 'Candy cane frame', value: '#ef4444', price: 150, season: 12 },
  { id: 'effect-lights', kind: 'effect', name: 'Holiday lights banner', value: 'lights', price: 200, season: 12 },
  { id: 'badge-goop', kind: 'badge', name: 'Goop badge', value: '●', price: 0, level: 3 },
  // Profile themes: a background for your profile card.
  { id: 'theme-forest', kind: 'theme', name: 'Forest profile', value: 'linear-gradient(160deg,#14532d,#052e16)', price: 150 },
  { id: 'theme-ocean', kind: 'theme', name: 'Deep sea profile', value: 'linear-gradient(160deg,#0c4a6e,#082f49)', price: 150 },
  { id: 'theme-candy', kind: 'theme', name: 'Candy profile', value: 'linear-gradient(135deg,#9d174d,#4338ca)', price: 150 },
  { id: 'theme-sunset', kind: 'theme', name: 'Sunset profile', value: 'linear-gradient(135deg,#c2410c,#9d174d)', price: 200 },
  { id: 'theme-aurora', kind: 'theme', name: 'Aurora profile', value: 'linear-gradient(135deg,#0f766e,#4338ca)', price: 200 },
  { id: 'theme-space', kind: 'theme', name: 'Space profile', value: 'radial-gradient(circle at 30% 20%,#4c1d95,#0b0b1e 70%)', price: 300 },
  { id: 'theme-gold', kind: 'theme', name: 'Golden profile', value: 'linear-gradient(135deg,#713f12,#a16207)', price: 0, level: 25 },
  // Animated profile backgrounds: the page animates "animated:<name>" and uses the colours after the | as the still picture (and with reduced motion).
  { id: 'anim-aurora', kind: 'theme', name: 'Moving aurora profile', value: 'animated:aurora|linear-gradient(135deg,#0f766e,#4338ca)', price: 350 },
  { id: 'anim-lava', kind: 'theme', name: 'Lava lamp profile', value: 'animated:lava|linear-gradient(135deg,#9a3412,#be185d)', price: 350 },
  { id: 'anim-stars', kind: 'theme', name: 'Twinkling stars profile', value: 'animated:stars|radial-gradient(circle at 30% 20%,#1e1b4b,#030712 70%)', price: 400 },
  { id: 'anim-waves', kind: 'theme', name: 'Ocean waves profile', value: 'animated:waves|linear-gradient(180deg,#0369a1,#082f49)', price: 350 },
  { id: 'anim-goo', kind: 'theme', name: 'Goo drip profile', value: 'animated:goo|linear-gradient(180deg,#14532d,#052e16)', price: 300 },
  { id: 'anim-rainbow', kind: 'theme', name: 'Rainbow shift profile', value: 'animated:rainbow|linear-gradient(135deg,#dc2626,#7c3aed)', price: 450 },
  // Never in the shop: the Founding 100 (the first 100 members) and the free season rewards.
  { id: 'frame-founder', kind: 'frame', name: 'Founding 100 frame', value: '#a855f7', price: 0, special: 'founder' },
  { id: 'badge-founder', kind: 'badge', name: 'Founding 100 badge', value: '❖', price: 0, special: 'founder' },
  ...['#38bdf8', '#f472b6', '#4ade80', '#facc15', '#fb923c', '#a78bfa', '#2dd4bf', '#f87171', '#60a5fa', '#e879f9', '#a3e635', '#fbbf24'].flatMap((c, i) => [
    { id: 'season' + (i + 1) + '-frame', kind: 'frame', name: 'Season ' + (i + 1) + ' frame', value: c, price: 0, special: 'season' },
    { id: 'season' + (i + 1) + '-theme', kind: 'theme', name: 'Season ' + (i + 1) + ' profile', value: 'linear-gradient(135deg,' + c + '55,#0b0b1e 75%)', price: 0, special: 'season' },
    { id: 'season' + (i + 1) + '-badge', kind: 'badge', name: 'Season ' + (i + 1) + ' badge', value: '★' + (i + 1), price: 0, special: 'season' }]),
];
// Today's sale: one shop item a day is 30% off.
export function saleToday() {
  if (process.env.GOOP_SALE === 'off') return { item: null, price: 0, was: 0 };
  const list = ITEMS.filter(i => i.price > 0 && !i.level && !i.special && !i.season);
  const item = list[(today() * 7 + 3) % list.length];
  return { item: item.id, price: Math.round(item.price * 0.7), was: item.price };
}
const priceOf = item => saleToday().item === item.id ? saleToday().price : item.price;
const byId = Object.fromEntries(ITEMS.map(i => [i.id, i]));
async function myLevel(uid) { return level(Number((await one('SELECT sum(msgs) AS n FROM user_activity WHERE uid=?', uid))?.n || 0)); }
async function owns(uid, item) {
  if (item.level) return (await myLevel(uid)) >= item.level;
  return !!(await one('SELECT 1 FROM owned_items WHERE uid=? AND item=?', uid, item.id));
}
// The cosmetics people have on, for showing in chat and on profiles.
export async function cosmeticsFor(uids) {
  if (!uids.length) return {};
  const rows = await all(`SELECT uid,color,frame,effect,badge FROM cosmetics WHERE uid IN (${uids.map(() => '?').join(',')})`, ...uids);
  const out = {};
  for (const r of rows) out[r.uid] = { color: byId[r.color]?.value || null, frame: byId[r.frame]?.value || null, effect: byId[r.effect]?.value || null, badge: byId[r.badge]?.value || null };
  for (const r of await all(`SELECT uid,item FROM profile_themes WHERE item IS NOT NULL AND uid IN (${uids.map(() => '?').join(',')})`, ...uids))
    if (byId[r.item]) out[r.uid] = { ...(out[r.uid] || { color: null, frame: null, effect: null, badge: null }), theme: byId[r.item].value };
  return out;
}

// ---------- Weekly tournaments (the built-in games' leaderboards, reset every Monday) ----------
export async function recordWeekly(board, voter, name, score, lower) {
  const week = weekOf(today());
  const better = lower ? 'excluded.score<game_scores_week.score' : 'excluded.score>game_scores_week.score';
  await run(`INSERT INTO game_scores_week(board,voter,week,name,score) VALUES(?,?,?,?,?) ON CONFLICT(board,voter,week) DO UPDATE SET
    name=excluded.name, score=CASE WHEN ${better} THEN excluded.score ELSE game_scores_week.score END`, board, voter, week, name, score);
}
export async function weekly(board, lower) {
  const week = weekOf(today());
  const order = lower ? 'ASC' : 'DESC';
  const top = await all(`SELECT name,score FROM game_scores_week WHERE board=? AND week=? ORDER BY score ${order} LIMIT 10`, board, week);
  const last = await one(`SELECT name,score FROM game_scores_week WHERE board=? AND week=? ORDER BY score ${order} LIMIT 1`, board, week - 1);
  const endsAt = (week + 1) * 7 * DAY - 3 * DAY;
  return { top: top.map(r => ({ name: r.name, score: Number(r.score) })), champion: last ? { name: last.name, score: Number(last.score) } : null, endsAt };
}
// Game of the week: one built-in game a week gets a bigger tournament. The top 3 win 300, 200 and 100 coins
// on top of the usual prize, and a "Game of the week" badge for the next week.
export const GOTW_BOARDS = ['2048', 'snake', 'flap', 'word', 'mines-medium', 'sudoku-medium'];
export const gotwBoard = (week = weekOf(today())) => GOTW_BOARDS[week % GOTW_BOARDS.length];
// Last week's winners get 100 coins and a trophy badge (through the browsers they've signed in to chat on).
const LOWER = b => /^(mines|sudoku|nono|memory)-|^(tiles|reaction|wsearch|cross|sudoku6|killer)$/.test(b);
export async function payChampions() {
  const week = weekOf(today()) - 1;
  const done = await one("SELECT value FROM site_settings WHERE key='champions-paid'");
  if (done && Number(JSON.parse(done.value)) >= week) return;
  const boards = (await all('SELECT DISTINCT board FROM game_scores_week WHERE week=?', week)).map(r => r.board);
  for (const board of boards) {
    const top = await one(`SELECT voter FROM game_scores_week WHERE board=? AND week=? ORDER BY score ${LOWER(board) ? 'ASC' : 'DESC'} LIMIT 1`, board, week);
    const who = top && await one('SELECT uid FROM user_visitors WHERE visitor=?', top.voter);
    if (who) { await add(who.uid, 100, 'Weekly tournament champion'); await run('INSERT OR IGNORE INTO champions(uid,week,board) VALUES(?,?,?)', who.uid, week, board); }
  }
  const g = gotwBoard(week);
  const top3 = await all(`SELECT voter FROM game_scores_week WHERE board=? AND week=? ORDER BY score ${LOWER(g) ? 'ASC' : 'DESC'} LIMIT 3`, g, week);
  for (const [i, t] of top3.entries()) {
    const who = await one('SELECT uid FROM user_visitors WHERE visitor=?', t.voter);
    if (who) { await add(who.uid, [300, 200, 100][i], 'Game of the week prize'); await run('INSERT OR IGNORE INTO champions(uid,week,board) VALUES(?,?,?)', who.uid, week, 'gotw-' + (i + 1)); }
  }
  await run("INSERT INTO site_settings(key,value) VALUES('champions-paid',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", JSON.stringify(week));
}
export async function championBadges(uid) {
  const rows = await all('SELECT board FROM champions WHERE uid=? AND week>=?', uid, weekOf(today()) - 1);
  const names = { '2048': '2048', snake: 'Snake', flap: 'Goop Flap', word: 'Goop Word', 'mines-easy': 'Minesweeper', 'mines-medium': 'Minesweeper', 'sudoku-easy': 'Sudoku', 'sudoku-medium': 'Sudoku', 'sudoku-hard': 'Sudoku', stack: 'Block Stacker', bricks: 'Brick Breaker', pinball: 'Pinball', 'nono-5': 'Nonograms', 'nono-10': 'Nonograms', tiles: 'Tile Match', survive: 'Goop Survivors', beats: 'Goop Beats', typing: 'Typing Test', aim: 'Reflex Trainer', reaction: 'Reflex Trainer', 'memory-4': 'Memory Match', 'memory-6': 'Memory Match', wsearch: 'Word Search', cross: 'Mini Crossword', sudoku6: 'Sudoku Plus', killer: 'Sudoku Plus' };
  return [...new Set(rows.map(r => /^gotw-\d$/.test(r.board) ? 'Game of the week ' + ['winner', 'runner-up', 'third place'][r.board.slice(5) - 1] : (names[r.board] || r.board) + ' champion'))];
}

// ---------- Requests from signed-in chat members ----------
export async function economyGet(action, u) {
  if (action === 'wallet') {
    await levelBonus(u.id);
    const w = await one('SELECT coins FROM wallets WHERE uid=?', u.id);
    const lv = await myLevel(u.id);
    const owned = new Set((await all('SELECT item FROM owned_items WHERE uid=?', u.id)).map(r => r.item));
    const on = { ...(await one('SELECT color,frame,effect,badge FROM cosmetics WHERE uid=?', u.id) || {}), theme: (await one('SELECT item FROM profile_themes WHERE uid=?', u.id))?.item || null };
    const earnedToday = Object.fromEntries((await all('SELECT kind,n FROM earn_log WHERE uid=? AND day=?', u.id, today())).map(r => [r.kind, Number(r.n)]));
    const owner = (u.staff || 0) >= 5;
    return { coins: Number(w?.coins || 0), level: lv, earnedToday, caps: EARN, streak: await streakOf(u.id),
      sale: saleToday(), double: await coinMultiplier() > 1, owner,
      items: ITEMS.filter(i => owner || ((!i.season || new Date().getUTCMonth() + 1 === i.season || owned.has(i.id)) && (!i.special || owned.has(i.id)))).map(i => ({ ...i, price: owner ? 0 : priceOf(i), limited: !!i.season, owned: owner || (i.level ? lv >= i.level : owned.has(i.id)), equipped: on[i.kind] === i.id })) }
  }
  if (action === 'coin-history') {
    const rows = await all('SELECT time,delta,reason FROM coin_log WHERE uid=? ORDER BY time DESC LIMIT 150', u.id);
    const w = await one('SELECT coins FROM wallets WHERE uid=?', u.id);
    return { coins: Number(w?.coins || 0), history: rows.map(r => ({ time: Number(r.time), delta: Number(r.delta), reason: r.reason })) };;
  }
  return undefined;
}
export async function economyPost(action, u, d) {
  if (action === 'claim') {
    rate('claim:' + u.id, 30);
    if (!['play', 'challenge', 'login', 'study'].includes(d.kind)) fail(400, 'Unknown reward.');
    const got = await earn(u.id, d.kind);
    const streak = d.kind === 'play' ? await playStreak(u.id) : undefined;
    return { got, streak, coins: Number((await one('SELECT coins FROM wallets WHERE uid=?', u.id))?.coins || 0) };
  }
  if (action === 'buy') {
    rate('buy:' + u.id, 30);
    const item = byId[d.item];
    if (!item) fail(404, 'That item is not in the shop.');
    if ((u.staff || 0) >= 5) {
      // Owners get everything free. Record non-level items so they stay owned; level items need no row.
      if (!item.level && !(await owns(u.id, item))) await run('INSERT OR IGNORE INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, item.id, Date.now());
      return { owned: true };
    }
    if (item.level) fail(400, 'This one unlocks by itself at level ' + item.level + '.');
    if (item.special) fail(400, 'This item is not in the shop.');
    if (item.season && new Date().getUTCMonth() + 1 !== item.season) fail(400, 'This is a limited-time item. It is back in the shop next December.');
    if (await owns(u.id, item)) return { owned: true };
    const price = priceOf(item), w = await one('SELECT coins FROM wallets WHERE uid=?', u.id);
    if (Number(w?.coins || 0) < price) fail(400, 'You need ' + (price - Number(w?.coins || 0)) + ' more coins.');
    await run('UPDATE wallets SET coins=coins-? WHERE uid=?', price, u.id);
    await logCoins(u.id, -price, 'Bought ' + item.name);
    await run('INSERT INTO owned_items(uid,item,time) VALUES(?,?,?)', u.id, item.id, Date.now());
    return { owned: true };
  }
  if (action === 'gift-item') {
    // Buy a shop item for someone else. They get it straight away.
    rate('gift-item:' + u.id, 10, 3600000);
    const item = byId[d.item];
    if (!item || item.level || item.special || (item.season && new Date().getUTCMonth() + 1 !== item.season)) fail(400, 'That item cannot be given.');
    const name = String(d.to || '').trim().replace(/^@/, '').toLowerCase().slice(0, 40);
    const to = name && await one('SELECT id,label FROM users WHERE handle=?', name);
    if (!to) fail(404, 'No account has that name.');
    if (to.id === u.id) fail(400, 'Buy it for yourself in the shop instead.');
    if (await one('SELECT 1 FROM blocks WHERE (owner=? AND target=?) OR (owner=? AND target=?)', u.id, to.id, to.id, u.id)) fail(403, 'You cannot send gifts to this account.');
    if (await owns(to.id, item)) fail(409, to.label + ' already has that.');
    const price = (u.staff || 0) >= 5 ? 0 : priceOf(item), w = await one('SELECT coins FROM wallets WHERE uid=?', u.id);
    if (Number(w?.coins || 0) < price) fail(400, 'You need ' + (price - Number(w?.coins || 0)) + ' more coins.');
    if (price) await run('UPDATE wallets SET coins=coins-? WHERE uid=?', price, u.id);
    if (price) await logCoins(u.id, -price, 'Gave ' + item.name + ' to ' + to.label);
    await run('INSERT INTO owned_items(uid,item,time) VALUES(?,?,?)', to.id, item.id, Date.now());
    await run('INSERT INTO item_gifts(id,sender,recipient,item,time) VALUES(?,?,?,?,?)', Math.random().toString(36).slice(2, 14), u.id, to.id, item.id, Date.now());
    return { sent: true, to: to.label, coins: Number(w?.coins || 0) - price };
  }
  if (action === 'equip') {
    const kinds = ['color', 'frame', 'effect', 'badge', 'theme'];
    if (d.item === null && d.kind === 'theme') { await run('INSERT INTO profile_themes(uid,item) VALUES(?,NULL) ON CONFLICT(uid) DO UPDATE SET item=NULL', u.id); return { equipped: null }; }
    if (d.item === null && kinds.includes(d.kind)) {
      await run(`INSERT INTO cosmetics(uid,${d.kind}) VALUES(?,NULL) ON CONFLICT(uid) DO UPDATE SET ${d.kind}=NULL`, u.id);
      return { equipped: null };
    }
    const item = byId[d.item];
    if (!item) fail(404, 'That item is not in the shop.');
    if ((u.staff || 0) < 5 && !await owns(u.id, item)) fail(403, item.level ? 'Reach level ' + item.level + ' to use this.' : 'Buy it first.');
    if (item.kind === 'theme') { await run('INSERT INTO profile_themes(uid,item) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET item=excluded.item', u.id, item.id); return { equipped: item.id }; }
    await run(`INSERT INTO cosmetics(uid,${item.kind}) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET ${item.kind}=excluded.${item.kind}`, u.id, item.id);
    return { equipped: item.id };
  }
  if (action === 'link-visitor') {
    // Ties this browser's game scores to the account, for tournament trophies.
    if (typeof d.visitor !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(d.visitor)) fail(400, 'Invalid visitor id.');
    await run('INSERT INTO user_visitors(visitor,uid) VALUES(?,?) ON CONFLICT(visitor) DO UPDATE SET uid=excluded.uid', d.visitor, u.id);
    return {};
  }
  return undefined;
}
