// Goop Chat social extras: clubs, reminders (/remind), profile guestbooks, ban appeals and the spam shield.
import { randomUUID } from 'node:crypto';
import { one, all, run } from './chat-store.mjs';
import { fail, clean, rate, permissions } from './chat-policy.mjs';

const DAY = 86400000;
const id = () => randomUUID().slice(0, 12);
const str = (v, n) => typeof v === 'string' && v.length && v.length <= n ? v : fail(400, 'Invalid input.');
async function automod(text) {
  const r = await one("SELECT value FROM site_settings WHERE key='automod'");
  let words = []; try { words = r ? JSON.parse(r.value) : []; } catch {}
  const plain = ' ' + String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ') + ' ';
  if (words.some(w => plain.includes(' ' + w + ' '))) fail(400, 'Please choose different wording. A server rule blocked this message.');
}

// ---------- Spam shield: stops floods, copy-paste spam and mass mentions (staff are not checked) ----------
const recent = new Map();   // uid -> {sends: [{t, text}], until}
setInterval(() => { const now = Date.now(); for (const [k, v] of recent) if (now - (v.sends.at(-1)?.t || 0) > 120000 && v.until < now) recent.delete(k); }, 60000).unref();
export function spamShield(uid, text) {
  const now = Date.now(), r = recent.get(uid) || { sends: [], until: 0 };
  recent.set(uid, r);
  if (r.until > now) fail(429, 'Spam shield: please wait ' + Math.ceil((r.until - now) / 1000) + ' seconds before sending again.');
  r.sends = r.sends.filter(s => now - s.t < 60000);
  const t = String(text || '').trim().toLowerCase();
  const block = seconds => { r.until = now + seconds * 1000; r.sends = []; fail(429, 'Spam shield: slow down. You can send again in ' + seconds + ' seconds.'); };
  if (r.sends.filter(s => now - s.t < 10000).length >= 7) block(30);
  if (t && r.sends.filter(s => s.text === t).length >= 3) block(60);
  if ((t.match(/@[\w-]+/g) || []).length > 6) fail(400, 'Spam shield: too many mentions in one message.');
  if ((t.match(/https?:\/\//g) || []).length > 4) fail(400, 'Spam shield: too many links in one message.');
  if (t.length > 40 && /^(.{1,8})\1{6,}$/s.test(t.replace(/\s+/g, ''))) fail(400, 'Spam shield: that looks like spam.');
  r.sends.push({ t: now, text: t });
}

// ---------- Clubs ----------
async function clubInfo(c, uid) {
  const members = Number((await one('SELECT count(*) AS n FROM club_members WHERE club=?', c.id)).n);
  const mine = uid ? !!(await one('SELECT 1 FROM club_members WHERE club=? AND uid=?', c.id, uid)) : false;
  const owner = await one('SELECT handle,label FROM users WHERE id=?', c.owner);
  return { id: c.id, name: c.name, emoji: c.emoji || '', about: c.about || '', members, mine, owner: owner?.label || 'Someone', ownerHandle: owner?.handle || '', isOwner: c.owner === uid, time: Number(c.time) };
}
async function club(cid) { const c = await one('SELECT * FROM clubs WHERE id=?', str(cid, 20)); if (!c) fail(404, 'That club no longer exists.'); return c; }

// ---------- Requests from signed-in members ----------
export async function socialGet(action, u) {
  if (action === 'clubs') {
    const rows = await all('SELECT c.* FROM clubs c LEFT JOIN club_members m ON m.club=c.id GROUP BY c.id ORDER BY count(m.uid) DESC, c.time DESC LIMIT 100');
    return { clubs: await Promise.all(rows.map(c => clubInfo(c, u.id))) };
  }
  if (/^club\/[\w-]{1,20}$/.test(action)) {
    const c = await club(action.slice(5));
    const posts = await all('SELECT p.id,p.text,p.time,p.uid,u.label,u.handle FROM club_posts p JOIN users u ON u.id=p.uid WHERE p.club=? ORDER BY p.time DESC LIMIT 100', c.id);
    const members = await all('SELECT u.label,u.handle FROM club_members m JOIN users u ON u.id=m.uid WHERE m.club=? ORDER BY m.time LIMIT 200', c.id);
    const staff = permissions(u.staff || 0).kick;
    return { club: await clubInfo(c, u.id), members, posts: posts.map(p => ({ id: p.id, text: p.text, time: Number(p.time), label: p.label, handle: p.handle, canDelete: p.uid === u.id || c.owner === u.id || staff })) };
  }
  if (action === 'reminders') {
    const due = await all('SELECT id,text,at FROM reminders WHERE uid=? AND at<=? ORDER BY at', u.id, Date.now());
    if (due.length) await run('DELETE FROM reminders WHERE uid=? AND at<=?', u.id, Date.now());
    const upcoming = await all('SELECT id,text,at FROM reminders WHERE uid=? ORDER BY at LIMIT 20', u.id);
    return { due: due.map(r => ({ ...r, at: Number(r.at) })), upcoming: upcoming.map(r => ({ ...r, at: Number(r.at) })) };
  }
  if (/^guestbook\/[\w-]{1,24}$/.test(action)) {
    const owner = await one('SELECT id FROM users WHERE handle=?', action.slice(10));
    if (!owner) fail(404, 'No account has that name.');
    const staff = permissions(u.staff || 0).kick;
    const rows = await all(`SELECT g.id,g.text,g.time,g.uid,u.label,u.handle,
      (SELECT count(*) FROM guestbook_likes k WHERE k.gid=g.id) AS likes,
      (SELECT count(*) FROM guestbook_likes k WHERE k.gid=g.id AND k.uid=?) AS liked
      FROM guestbook g JOIN users u ON u.id=g.uid WHERE g.owner=? ORDER BY g.time DESC LIMIT 50`, u.id, owner.id);
    return { entries: rows.map(r => ({ id: r.id, text: r.text, time: Number(r.time), label: r.label, handle: r.handle, likes: Number(r.likes), liked: !!Number(r.liked), canDelete: r.uid === u.id || owner.id === u.id || staff })) };
  }
  if (action === 'appeals') {
    if (!permissions(u.staff || 0).tempBan) fail(403, 'Admins and above review ban appeals.');
    const rows = await all(`SELECT a.id,a.text,a.time,a.status,a.reply,u.handle,u.label,b.until,b.time AS bannedAt FROM appeals a JOIN users u ON u.id=a.uid
      LEFT JOIN bans b ON b.uid=a.uid ORDER BY a.status='open' DESC, a.time DESC LIMIT 100`);
    return { appeals: rows.map(r => ({ ...r, time: Number(r.time), until: r.until === null ? null : Number(r.until), bannedAt: r.bannedAt === null ? null : Number(r.bannedAt) })) };
  }
  return undefined;
}
export async function socialPost(action, u, d, logMod) {
  const staff = permissions(u.staff || 0);
  if (action === 'club-create') {
    rate('club-create:' + u.id, 3, DAY);
    if (Number((await one('SELECT count(*) AS n FROM clubs WHERE owner=?', u.id)).n) >= 3) fail(409, 'You can own up to 3 clubs.');
    if (Number((await one('SELECT count(*) AS n FROM clubs')).n) >= 500) fail(409, 'There are a lot of clubs already. Join one instead!');
    const name = clean(d.name, 'message', 40), about = d.about ? clean(d.about, 'message', 300) : '';
    await automod(name + ' ' + about);
    const emoji = typeof d.emoji === 'string' ? [...d.emoji.trim()].slice(0, 2).join('') : '';
    if (await one('SELECT 1 FROM clubs WHERE lower(name)=lower(?)', name)) fail(409, 'A club already has that name.');
    const cid = id();
    await run('INSERT INTO clubs(id,name,emoji,about,owner,time) VALUES(?,?,?,?,?,?)', cid, name, emoji, about, u.id, Date.now());
    await run('INSERT INTO club_members(club,uid,time) VALUES(?,?,?)', cid, u.id, Date.now());
    return { id: cid };
  }
  if (action === 'club-join') {
    const c = await club(d.club);
    if (d.leave) {
      if (c.owner === u.id) fail(400, 'You own this club. Delete it instead of leaving.');
      await run('DELETE FROM club_members WHERE club=? AND uid=?', c.id, u.id); return { mine: false };
    }
    if (Number((await one('SELECT count(*) AS n FROM club_members WHERE club=?', c.id)).n) >= 300) fail(409, 'This club is full.');
    await run('INSERT OR IGNORE INTO club_members(club,uid,time) VALUES(?,?,?)', c.id, u.id, Date.now());
    return { mine: true };
  }
  if (action === 'club-post') {
    const c = await club(d.club);
    if (!await one('SELECT 1 FROM club_members WHERE club=? AND uid=?', c.id, u.id)) fail(403, 'Join the club to post.');
    rate('club-post:' + u.id, 20);
    const text = clean(d.text, 'message', 1000);
    if (!staff.timeout) { spamShield(u.id, text); await automod(text); }
    const pid = id();
    await run('INSERT INTO club_posts(id,club,uid,text,time) VALUES(?,?,?,?,?)', pid, c.id, u.id, text, Date.now());
    await run('DELETE FROM club_posts WHERE club=? AND id NOT IN (SELECT id FROM club_posts WHERE club=? ORDER BY time DESC LIMIT 500)', c.id, c.id);
    return { id: pid };
  }
  if (action === 'club-delete') {
    const c = await club(d.club);
    if (d.post) {
      const p = await one('SELECT uid FROM club_posts WHERE id=? AND club=?', str(d.post, 20), c.id);
      if (!p) return {};
      if (p.uid !== u.id && c.owner !== u.id && !staff.kick) fail(403, 'You cannot delete this post.');
      await run('DELETE FROM club_posts WHERE id=?', d.post); return {};
    }
    if (c.owner !== u.id && !staff.kick) fail(403, 'Only the club owner can delete the club.');
    for (const t of ['club_posts', 'club_members']) await run(`DELETE FROM ${t} WHERE club=?`, c.id);
    await run('DELETE FROM clubs WHERE id=?', c.id);
    if (c.owner !== u.id) await logMod(u, 'club-delete', c.owner, c.name);
    return {};
  }
  if (action === 'remind') {
    rate('remind:' + u.id, 20);
    const minutes = Number(d.minutes), text = clean(d.text, 'message', 200);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 7 * 24 * 60) fail(400, 'Pick a time from 1 minute to 7 days.');
    if (Number((await one('SELECT count(*) AS n FROM reminders WHERE uid=?', u.id)).n) >= 20) fail(409, 'You have 20 reminders already.');
    const at = Date.now() + Math.round(minutes * 60000);
    await run('INSERT INTO reminders(id,uid,text,at) VALUES(?,?,?,?)', id(), u.id, text, at);
    return { at };
  }
  if (action === 'remind-cancel') { await run('DELETE FROM reminders WHERE id=? AND uid=?', str(d.id, 20), u.id); return {}; }
  if (action === 'guestbook-sign') {
    const owner = await one('SELECT id FROM users WHERE handle=?', str(d.handle, 24));
    if (!owner) fail(404, 'No account has that name.');
    rate('guestbook:' + u.id, 5, 600000);
    const text = clean(d.text, 'message', 300);
    if (!staff.timeout) { spamShield(u.id, text); await automod(text); }
    if (await one('SELECT 1 FROM blocks WHERE owner=? AND target=?', owner.id, u.id)) fail(403, 'You cannot sign this guestbook.');
    await run('INSERT INTO guestbook(id,owner,uid,text,time) VALUES(?,?,?,?,?)', id(), owner.id, u.id, text, Date.now());
    await run('DELETE FROM guestbook WHERE owner=? AND id NOT IN (SELECT id FROM guestbook WHERE owner=? ORDER BY time DESC LIMIT 200)', owner.id, owner.id);
    return {};
  }
  if (action === 'guestbook-delete') {
    const g = await one('SELECT owner,uid FROM guestbook WHERE id=?', str(d.id, 20));
    if (!g) return {};
    if (g.uid !== u.id && g.owner !== u.id && !staff.kick) fail(403, 'You cannot delete this.');
    await run('DELETE FROM guestbook WHERE id=?', d.id); return {};
  }
  if (action === 'appeal-decide') {
    if (!staff.tempBan) fail(403, 'Admins and above review ban appeals.');
    const a = await one('SELECT uid,status FROM appeals WHERE id=?', str(d.id, 20));
    if (!a) fail(404, 'That appeal is gone.');
    const reply = d.reply ? clean(d.reply, 'message', 300) : '';
    const ban = await one('SELECT until FROM bans WHERE uid=?', a.uid);
    if (d.accept && ban && !ban.until && !staff.permBan) fail(403, 'Only co-owners and owners can lift permanent bans.');
    await run('UPDATE appeals SET status=?,reply=? WHERE id=?', d.accept ? 'accepted' : 'denied', reply, d.id);
    if (d.accept) await run('DELETE FROM bans WHERE uid=?', a.uid);
    await logMod(u, d.accept ? 'appeal-accept' : 'appeal-deny', a.uid, reply);
    return {};
  }
  return undefined;
}
// Banned people can't sign in, so chat.mjs checks their password and then calls this.
export async function banAppeal(uid, text) {
  const ban = await one('SELECT until FROM bans WHERE uid=?', uid);
  const last = await one('SELECT id,text,time,status,reply FROM appeals WHERE uid=? ORDER BY time DESC LIMIT 1', uid);
  if (text === undefined || text === null || text === '') return { banned: !!ban && (!ban.until || ban.until > Date.now()), until: ban?.until ? Number(ban.until) : null, appeal: last ? { ...last, time: Number(last.time) } : null };
  if (!ban) fail(400, 'This account is not banned.');
  if (last?.status === 'open') fail(409, 'Your appeal is waiting for staff. Check back later.');
  if (last && Date.now() - Number(last.time) < 7 * DAY) fail(429, 'You can appeal once a week.');
  const t = clean(text, 'message', 1000);
  await run("INSERT INTO appeals(id,uid,text,time,status,reply) VALUES(?,?,?,?,'open','')", id(), uid, t, Date.now());
  return { sent: true };
}
