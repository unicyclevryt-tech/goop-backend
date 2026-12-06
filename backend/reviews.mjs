// Goop reviews: 1 to 5 stars and a short comment on any game. No account needed: like ratings,
// a review belongs to the browser's random visitor id, so each visitor has one review per game.
//
//   GET  /api/plays/reviews?source=&name=&voter=   -> {average, count, reviews:[{label,stars,text,time}], mine}
//   POST /api/plays/review {source,name,voter,stars,text,label}   (stars 0 removes your review)
import { withStore, one, all, run } from './chat-store.mjs';
import { fail, rate, clean } from './chat-policy.mjs';

export async function reviews(game, voter) {
  return withStore(false, async () => {
    const sum = await one('SELECT avg(stars) AS a, count(*) AS n FROM game_reviews WHERE source=? AND name=?', game.source, game.name);
    const list = await all("SELECT label,stars,text,time FROM game_reviews WHERE source=? AND name=? AND text<>'' ORDER BY time DESC LIMIT 30", game.source, game.name);
    const mine = voter && /^[A-Za-z0-9_-]{8,40}$/.test(voter) ? await one('SELECT stars,text,label FROM game_reviews WHERE source=? AND name=? AND voter=?', game.source, game.name, voter) : null;
    return { average: sum?.n ? Math.round(Number(sum.a) * 10) / 10 : 0, count: Number(sum?.n || 0), reviews: list.map(r => ({ ...r, stars: Number(r.stars), time: Number(r.time) })), mine: mine ? { ...mine, stars: Number(mine.stars) } : null };
  });
}
export async function review(game, voter, d, ip) {
  rate('review:' + ip, 15, 3600000);
  const stars = Number(d.stars);
  if (!Number.isInteger(stars) || stars < 0 || stars > 5) fail(400, 'Pick 1 to 5 stars.');
  const text = typeof d.text === 'string' && d.text.trim() ? clean(d.text, 'message', 300) : '';
  let label = 'Someone'; if (typeof d.label === 'string' && d.label.trim()) { try { label = clean(d.label, 'name', 20); } catch { fail(400, 'Choose a different name.'); } }
  await withStore(true, async () => {
    if (!stars) return run('DELETE FROM game_reviews WHERE source=? AND name=? AND voter=?', game.source, game.name, voter);
    if (Number((await one('SELECT count(*) AS n FROM game_reviews')).n) > 50000) fail(503, 'Reviews are full right now.');
    await run(`INSERT INTO game_reviews(source,name,voter,label,stars,text,time) VALUES(?,?,?,?,?,?,?) ON CONFLICT(source,name,voter) DO UPDATE SET
      label=excluded.label, stars=excluded.stars, text=excluded.text, time=excluded.time`, game.source, game.name, voter, label, stars, text, Date.now());
  });
  return reviews(game, voter);
}
