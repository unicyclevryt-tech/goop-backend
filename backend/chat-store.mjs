import { DatabaseSync } from 'node:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { clean, fail } from './chat-policy.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, handle TEXT UNIQUE COLLATE NOCASE, label TEXT NOT NULL, email TEXT, salt TEXT, hash TEXT, recovery TEXT, admin INTEGER DEFAULT 0, muted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, uid TEXT REFERENCES users, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS session_users ON sessions(uid);
CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, kind TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS channel_locks(room TEXT PRIMARY KEY REFERENCES rooms(id), owner TEXT NOT NULL REFERENCES users(id));
CREATE TABLE IF NOT EXISTS roles(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS member_roles(uid TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL REFERENCES roles(id), PRIMARY KEY(uid,role));
CREATE TABLE IF NOT EXISTS dms(id TEXT PRIMARY KEY, a TEXT REFERENCES users, b TEXT REFERENCES users, UNIQUE(a,b));
CREATE INDEX IF NOT EXISTS dm_inbox ON dms(b);
CREATE TABLE IF NOT EXISTS msgs(id TEXT PRIMARY KEY, room TEXT NOT NULL, uid TEXT NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, nonce TEXT NOT NULL, UNIQUE(room,uid,nonce));
CREATE INDEX IF NOT EXISTS msg_room ON msgs(room,time);
CREATE TABLE IF NOT EXISTS discord_links(goop_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, channel TEXT NOT NULL, discord_id TEXT, reply_to TEXT, UNIQUE(channel,discord_id));
CREATE INDEX IF NOT EXISTS discord_pending ON discord_links(channel,goop_id) WHERE discord_id IS NULL;
CREATE TABLE IF NOT EXISTS discord_cursors(channel TEXT NOT NULL, room TEXT NOT NULL, last_id TEXT NOT NULL, PRIMARY KEY(channel,room));
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, by_user TEXT, target TEXT, detail TEXT, message TEXT, time INTEGER, UNIQUE(by_user,target,message));
CREATE TABLE IF NOT EXISTS blocks(owner TEXT REFERENCES users,target TEXT REFERENCES users,PRIMARY KEY(owner,target));
CREATE TABLE IF NOT EXISTS player_items(uid TEXT NOT NULL REFERENCES users(id), key TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY(uid,key));
CREATE TABLE IF NOT EXISTS game_reports(id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id), source TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(uid,source,title));
CREATE TABLE IF NOT EXISTS game_invites(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, invite TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS bans(uid TEXT PRIMARY KEY, by_user TEXT, time INTEGER NOT NULL, until INTEGER);
CREATE TABLE IF NOT EXISTS staff_rooms(room TEXT PRIMARY KEY REFERENCES rooms(id));
CREATE TABLE IF NOT EXISTS role_perms(role TEXT NOT NULL REFERENCES roles(id), perm TEXT NOT NULL, PRIMARY KEY(role,perm));
CREATE TABLE IF NOT EXISTS msg_images(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, type TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS msg_replies(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, reply_to TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reactions(message_id TEXT NOT NULL REFERENCES msgs(id) ON DELETE CASCADE, uid TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY(message_id,uid,emoji));
CREATE TABLE IF NOT EXISTS msg_edits(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, edited INTEGER NOT NULL, synced INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS channel_rules(room TEXT PRIMARY KEY REFERENCES rooms(id), slowmode INTEGER NOT NULL DEFAULT 0, links_need_perm INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS mod_log(id TEXT PRIMARY KEY, time INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS mod_log_time ON mod_log(time);
CREATE TABLE IF NOT EXISTS pins(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, room TEXT NOT NULL, by_user TEXT, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS polls(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, options TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS poll_votes(message_id TEXT NOT NULL, uid TEXT NOT NULL, choice INTEGER NOT NULL, PRIMARY KEY(message_id,uid));
CREATE TABLE IF NOT EXISTS profiles(uid TEXT PRIMARY KEY, bio TEXT, joined INTEGER);
CREATE TABLE IF NOT EXISTS room_reads(uid TEXT NOT NULL, room TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY(uid,room));
CREATE TABLE IF NOT EXISTS user_activity(uid TEXT NOT NULL, day INTEGER NOT NULL, msgs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,day));
CREATE TABLE IF NOT EXISTS profile_style(uid TEXT PRIMARY KEY, color TEXT, emoji TEXT, banner TEXT, fav_games TEXT, recent_games TEXT, avatar_type TEXT, avatar_data TEXT);
CREATE TABLE IF NOT EXISTS friends(a TEXT NOT NULL, b TEXT NOT NULL, status TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(a,b));
CREATE TABLE IF NOT EXISTS emojis(name TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL, by_user TEXT, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS announcements(id TEXT PRIMARY KEY, text TEXT NOT NULL, starts INTEGER NOT NULL, ends INTEGER NOT NULL, by_user TEXT, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_slowmode(uid TEXT PRIMARY KEY, seconds INTEGER NOT NULL, until INTEGER NOT NULL, by_user TEXT);
CREATE TABLE IF NOT EXISTS poll_settings(message_id TEXT PRIMARY KEY, ends INTEGER);
CREATE TABLE IF NOT EXISTS profile_extra(uid TEXT PRIMARY KEY, pronouns TEXT, status_text TEXT, status_emoji TEXT, presence TEXT, banner_color TEXT, banner_type TEXT, banner_data TEXT);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, title TEXT NOT NULL, details TEXT, starts INTEGER NOT NULL, by_user TEXT, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS event_rsvps(event_id TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(event_id,uid));
CREATE TABLE IF NOT EXISTS game_requests(id TEXT PRIMARY KEY, name TEXT NOT NULL, link TEXT, time INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS wallets(uid TEXT PRIMARY KEY, coins INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS earn_log(uid TEXT NOT NULL, day INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,day,kind));
CREATE TABLE IF NOT EXISTS level_paid(uid TEXT PRIMARY KEY, level INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS owned_items(uid TEXT NOT NULL, item TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(uid,item));
CREATE TABLE IF NOT EXISTS cosmetics(uid TEXT PRIMARY KEY, color TEXT, frame TEXT, effect TEXT, badge TEXT);
CREATE TABLE IF NOT EXISTS game_scores_week(board TEXT NOT NULL, voter TEXT NOT NULL, week INTEGER NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL, PRIMARY KEY(board,voter,week));
CREATE TABLE IF NOT EXISTS user_visitors(visitor TEXT PRIMARY KEY, uid TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS champions(uid TEXT NOT NULL, week INTEGER NOT NULL, board TEXT NOT NULL, PRIMARY KEY(uid,week,board));
CREATE TABLE IF NOT EXISTS clubs(id TEXT PRIMARY KEY, name TEXT NOT NULL, emoji TEXT, about TEXT, owner TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS club_members(club TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(club,uid));
CREATE TABLE IF NOT EXISTS club_posts(id TEXT PRIMARY KEY, club TEXT NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS club_posts_by_club ON club_posts(club,time);
CREATE TABLE IF NOT EXISTS reminders(id TEXT PRIMARY KEY, uid TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reminders_by_user ON reminders(uid,at);
CREATE TABLE IF NOT EXISTS guestbook(id TEXT PRIMARY KEY, owner TEXT NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS guestbook_by_owner ON guestbook(owner,time);
CREATE TABLE IF NOT EXISTS game_reviews(source TEXT NOT NULL, name TEXT NOT NULL, voter TEXT NOT NULL, label TEXT NOT NULL, stars INTEGER NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(source,name,voter));
CREATE TABLE IF NOT EXISTS appeals(id TEXT PRIMARY KEY, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, status TEXT NOT NULL, reply TEXT);
CREATE TABLE IF NOT EXISTS usage_bytes(day INTEGER NOT NULL, kind TEXT NOT NULL, host TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,kind,host));
CREATE TABLE IF NOT EXISTS pickem(uid TEXT NOT NULL, league TEXT NOT NULL, game TEXT NOT NULL, date TEXT NOT NULL, side TEXT NOT NULL, week INTEGER NOT NULL, time INTEGER NOT NULL, result INTEGER, PRIMARY KEY(uid,league,game));
CREATE TABLE IF NOT EXISTS game_chat(id TEXT PRIMARY KEY, room TEXT NOT NULL, uid TEXT NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS fantasy(uid TEXT NOT NULL, week INTEGER NOT NULL, player TEXT NOT NULL, name TEXT NOT NULL, added INTEGER NOT NULL, removed INTEGER, PRIMARY KEY(uid,week,player,added));
CREATE TABLE IF NOT EXISTS sports_trivia(uid TEXT NOT NULL, day INTEGER NOT NULL, score INTEGER NOT NULL, PRIMARY KEY(uid,day));
CREATE TABLE IF NOT EXISTS play_streaks(uid TEXT PRIMARY KEY, last INTEGER NOT NULL, streak INTEGER NOT NULL, best INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS qotd(day INTEGER NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(day,uid));
CREATE TABLE IF NOT EXISTS gifts(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, coins INTEGER NOT NULL, message TEXT, note TEXT, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS gifts_message ON gifts(message);
CREATE TABLE IF NOT EXISTS showcases(uid TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS temp_rooms(room TEXT PRIMARY KEY, owner TEXT NOT NULL, created INTEGER NOT NULL, busy INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS advent(uid TEXT NOT NULL, year INTEGER NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(uid,year,day));
CREATE TABLE IF NOT EXISTS mod_notes(id TEXT PRIMARY KEY, target TEXT NOT NULL, author TEXT, text TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS shared_playlists(code TEXT PRIMARY KEY, owner TEXT, name TEXT NOT NULL, songs TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS suggestions(id TEXT PRIMARY KEY, text TEXT NOT NULL, name TEXT, time INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS channel_post_roles(room TEXT NOT NULL REFERENCES rooms(id), role TEXT NOT NULL REFERENCES roles(id), PRIMARY KEY(room,role));
CREATE TABLE IF NOT EXISTS save_backups(uid TEXT PRIMARY KEY, data TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tournaments(id TEXT PRIMARY KEY, name TEXT NOT NULL, game TEXT NOT NULL, owner TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL, bracket TEXT, winner TEXT, created INTEGER NOT NULL, starts INTEGER);
CREATE TABLE IF NOT EXISTS tourney_players(tid TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(tid,uid));
CREATE TABLE IF NOT EXISTS tourney_wins(uid TEXT NOT NULL, day INTEGER NOT NULL, PRIMARY KEY(uid,day));
CREATE TABLE IF NOT EXISTS club_emojis(name TEXT PRIMARY KEY, club TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scheduled_msgs(id TEXT PRIMARY KEY, uid TEXT NOT NULL, room TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS scheduled_due ON scheduled_msgs(at);
CREATE TABLE IF NOT EXISTS user_prefs(uid TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(uid,key));
CREATE TABLE IF NOT EXISTS wheel_spins(uid TEXT NOT NULL, day INTEGER NOT NULL, prize TEXT NOT NULL, PRIMARY KEY(uid,day));
CREATE TABLE IF NOT EXISTS trade_offers(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, give TEXT NOT NULL, want TEXT, coins INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS profile_themes(uid TEXT PRIMARY KEY, item TEXT);
CREATE TABLE IF NOT EXISTS event_kinds(event_id TEXT PRIMARY KEY, kind TEXT NOT NULL, link TEXT);
CREATE TABLE IF NOT EXISTS manga_lists(code TEXT PRIMARY KEY, owner TEXT, name TEXT NOT NULL, items TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS activity_hours(day INTEGER NOT NULL, hour INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,hour,kind));
CREATE TABLE IF NOT EXISTS one_time(uid TEXT NOT NULL, key TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(uid,key));
CREATE TABLE IF NOT EXISTS coin_log(uid TEXT NOT NULL, time INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS coin_log_uid ON coin_log(uid,time);
CREATE TABLE IF NOT EXISTS invites(invitee TEXT PRIMARY KEY, inviter TEXT NOT NULL, time INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS maker_levels(id TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT NOT NULL, tiles TEXT NOT NULL, time INTEGER NOT NULL, plays INTEGER NOT NULL DEFAULT 0, likes INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS maker_likes(lid TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY(lid,uid));
CREATE TABLE IF NOT EXISTS game_tags(game TEXT NOT NULL, tag TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY(game,tag,uid));
CREATE TABLE IF NOT EXISTS synced_lists(uid TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(uid,key));
CREATE TABLE IF NOT EXISTS suggestion_board(id TEXT PRIMARY KEY, text TEXT NOT NULL, time INTEGER NOT NULL, status TEXT NOT NULL, discord_id TEXT, discord_up INTEGER DEFAULT 0, discord_down INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS suggestion_votes(sid TEXT NOT NULL, uid TEXT NOT NULL, v INTEGER NOT NULL, PRIMARY KEY(sid,uid));
CREATE TABLE IF NOT EXISTS discord_accounts(uid TEXT PRIMARY KEY, discord_id TEXT UNIQUE NOT NULL, time INTEGER NOT NULL, roles TEXT);
CREATE TABLE IF NOT EXISTS tourney_big(tid TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS item_gifts(id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, item TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS high_scores(game TEXT NOT NULL, uid TEXT NOT NULL, label TEXT NOT NULL, score INTEGER NOT NULL, replay TEXT, time INTEGER NOT NULL, PRIMARY KEY(game,uid));
CREATE INDEX IF NOT EXISTS high_scores_board ON high_scores(game,score);
CREATE TABLE IF NOT EXISTS collections(code TEXT PRIMARY KEY, uid TEXT NOT NULL, name TEXT NOT NULL, games TEXT NOT NULL, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS collections_by_user ON collections(uid,time);
CREATE TABLE IF NOT EXISTS raffle_tickets(week INTEGER NOT NULL, uid TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(week,uid));
CREATE TABLE IF NOT EXISTS bounties(id TEXT PRIMARY KEY, text TEXT NOT NULL, reward INTEGER NOT NULL, status TEXT NOT NULL, winner TEXT, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kudos(mid TEXT NOT NULL, giver TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(mid,giver));
CREATE INDEX IF NOT EXISTS kudos_uid ON kudos(uid);
CREATE TABLE IF NOT EXISTS market_listings(id TEXT PRIMARY KEY, seller TEXT NOT NULL, item TEXT NOT NULL, price INTEGER NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS guestbook_likes(gid TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY(gid,uid));
CREATE TABLE IF NOT EXISTS score_duels(id TEXT PRIMARY KEY, game TEXT NOT NULL, label TEXT NOT NULL, challenger TEXT NOT NULL, target TEXT NOT NULL, c_score INTEGER NOT NULL, t_score INTEGER, status TEXT NOT NULL, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS score_duels_target ON score_duels(target,status);
CREATE INDEX IF NOT EXISTS score_duels_challenger ON score_duels(challenger,time);
CREATE TABLE IF NOT EXISTS compliments(id TEXT PRIMARY KEY, uid TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS compliments_uid ON compliments(uid,status);
CREATE TABLE IF NOT EXISTS birthdays(uid TEXT PRIMARY KEY, month INTEGER NOT NULL, day INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS movie_noms(week INTEGER NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(week,id));
CREATE TABLE IF NOT EXISTS movie_votes(week INTEGER NOT NULL, uid TEXT NOT NULL, nom TEXT NOT NULL, PRIMARY KEY(week,uid));
CREATE TABLE IF NOT EXISTS santa_signups(year INTEGER NOT NULL, uid TEXT NOT NULL, match TEXT, gifted INTEGER NOT NULL DEFAULT 0, time INTEGER NOT NULL, PRIMARY KEY(year,uid));
CREATE TABLE IF NOT EXISTS watchlist(id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, uid TEXT NOT NULL, label TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, time INTEGER NOT NULL);
UPDATE users SET admin=0 WHERE admin<>0;
CREATE TABLE IF NOT EXISTS msg_audio(message_id TEXT PRIMARY KEY REFERENCES msgs(id) ON DELETE CASCADE, type TEXT NOT NULL, data TEXT NOT NULL, secs INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS group_dms(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS group_members(grp TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(grp,uid));
CREATE TABLE IF NOT EXISTS channel_categories(room TEXT PRIMARY KEY, category TEXT NOT NULL, pos INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS cloud_saves(uid TEXT NOT NULL, game TEXT NOT NULL, slot INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, size INTEGER NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(uid,game,slot));
CREATE TABLE IF NOT EXISTS game_tips(id TEXT PRIMARY KEY, game TEXT NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tip_votes(tip TEXT NOT NULL, uid TEXT NOT NULL, v INTEGER NOT NULL, PRIMARY KEY(tip,uid));
CREATE TABLE IF NOT EXISTS game_difficulty(game TEXT NOT NULL, uid TEXT NOT NULL, v INTEGER NOT NULL, PRIMARY KEY(game,uid));
CREATE TABLE IF NOT EXISTS showcase_plus(uid TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS song_noms(id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, video TEXT, uid TEXT NOT NULL, day INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS song_days(day INTEGER PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, video TEXT);
CREATE TABLE IF NOT EXISTS song_ratings(day INTEGER NOT NULL, uid TEXT NOT NULL, stars INTEGER NOT NULL, PRIMARY KEY(day,uid));
CREATE TABLE IF NOT EXISTS pixel_board(i INTEGER PRIMARY KEY, c INTEGER NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pixel_wait(uid TEXT PRIMARY KEY, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS caption_weeks(week INTEGER PRIMARY KEY, image TEXT NOT NULL, credit TEXT, paid INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS captions(id TEXT PRIMARY KEY, week INTEGER NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL, UNIQUE(week,uid));
CREATE TABLE IF NOT EXISTS caption_votes(week INTEGER NOT NULL, uid TEXT NOT NULL, caption TEXT NOT NULL, PRIMARY KEY(week,uid));
CREATE TABLE IF NOT EXISTS movie_ratings(uid TEXT NOT NULL, mid TEXT NOT NULL, title TEXT NOT NULL, stars INTEGER NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(uid,mid));
CREATE TABLE IF NOT EXISTS site_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS site_errors(hash TEXT PRIMARY KEY, message TEXT NOT NULL, source TEXT, line INTEGER, page TEXT, stack TEXT, ua TEXT, count INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS online_samples(t INTEGER PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ad_events(day INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,kind));
CREATE TABLE IF NOT EXISTS play_minutes(week INTEGER NOT NULL, uid TEXT NOT NULL, minutes INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(week,uid));
CREATE TABLE IF NOT EXISTS chapter_comments(id TEXT PRIMARY KEY, key TEXT NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, time INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS chapter_comments_key ON chapter_comments(key,time);
CREATE TABLE IF NOT EXISTS crossword_solved(week INTEGER NOT NULL, word TEXT NOT NULL, uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(week,word));
CREATE TABLE IF NOT EXISTS bingo(id TEXT PRIMARY KEY, host TEXT NOT NULL, started INTEGER NOT NULL, every INTEGER NOT NULL, seed INTEGER NOT NULL, prize INTEGER NOT NULL, winner TEXT, won_at INTEGER, ended INTEGER);
CREATE TABLE IF NOT EXISTS bingo_players(game TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY(game,uid));
CREATE TABLE IF NOT EXISTS status_until(uid TEXT PRIMARY KEY, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS welcome_squad(uid TEXT PRIMARY KEY, since INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS welcome_greets(new_uid TEXT NOT NULL, by_uid TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(new_uid,by_uid));
CREATE TABLE IF NOT EXISTS stickers(name TEXT PRIMARY KEY, uid TEXT NOT NULL, time INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sticker_saves(uid TEXT NOT NULL, owner TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY(uid,owner));
CREATE TABLE IF NOT EXISTS staff_duty(uid TEXT PRIMARY KEY, since INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS site_schedules(id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, repeat TEXT NOT NULL, by TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS uptime(slot INTEGER PRIMARY KEY, services TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS save_shares(code TEXT PRIMARY KEY, uid TEXT NOT NULL, game TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dead_games(source TEXT NOT NULL, name TEXT NOT NULL, fails INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(source,name));
`;
const rooms = [['general','general','text'],['games','games','text'],['off-topic','off-topic','text'],['voice-lounge','Lounge','voice']];
const context = new AsyncLocalStorage();
let ready, localQueue = Promise.resolve();

function localTransaction(database, write, work) {
  const execute = async () => {
    database.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = await work();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };
  const next = localQueue.then(execute);
  localQueue = next.catch(() => {});
  return next;
}

function openLocal() {
  const legacy = path.resolve(process.env.CHAT_DATA_FILE || 'data/goop-chat.json');
  const filename = path.resolve(process.env.CHAT_DB_FILE || legacy+'.sqlite');
  if (process.env.RENDER === 'true') {
    // Render Docker disks appear as a separate mount. Avoid accepting accounts on its temporary root.
    const mounts = readFileSync('/proc/self/mountinfo','utf8').split('\n').map(line=>line.split(' ')[4]);
    const durable = mounts.some(mount => mount && mount!=='/' && filename.startsWith(mount+'/'));
    if (!durable) fail(503,'Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN on the Goop gateway to enable durable chat storage.');
  }
  mkdirSync(path.dirname(filename),{recursive:true,mode:0o700});
  const sql=new DatabaseSync(filename);
  try {
    chmodSync(filename,0o600);
    sql.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    sql.exec(schema);
    if(!sql.prepare("SELECT 1 FROM meta WHERE key='initialized'").get()){
      sql.exec('BEGIN IMMEDIATE');
      const add=sql.prepare('INSERT OR IGNORE INTO rooms VALUES(?,?,?)');
      for(const room of rooms)add.run(...room);
      let previous={};
      try { previous=JSON.parse(readFileSync(legacy,'utf8')); } catch(e) { if(e.code!=='ENOENT')throw e; }
      const insert=sql.prepare('INSERT OR IGNORE INTO msgs VALUES(?,?,?,?,?,?,?)');
      for(const [room,,kind] of rooms){
        if(kind!=='text')continue;
        for(const m of (Array.isArray(previous[room])?previous[room]:[]).slice(-150)){
          let label,text;
          try{label=clean(m.nick,'name',24);text=clean(m.text,'message',1200);}catch{continue;}
          if(typeof m.id==='string' && Number.isSafeInteger(m.time))insert.run(m.id,room,'legacy:'+m.id,label+' (guest)',text,m.time,m.id);
        }
      }
      sql.exec("INSERT INTO meta VALUES('initialized'); COMMIT;");
    }
    const queries={
      one:(q,args)=>sql.prepare(q).get(...args),
      all:(q,args)=>sql.prepare(q).all(...args),
      run:(q,args)=>sql.prepare(q).run(...args).changes
    };
    return {scope:(write,work)=>localTransaction(sql,write,()=>context.run(queries,work))};
  } catch(error){sql.close();throw error;}
}

async function openStore(){
  const url=process.env.TURSO_DATABASE_URL?.trim(),authToken=process.env.TURSO_AUTH_TOKEN?.trim();
  if(!url && !authToken)return openLocal();
  if(!url || !authToken)fail(503,'Set both Turso environment variables on the Goop gateway.');
  const address=new URL(url);
  const local=['localhost','127.0.0.1','[::1]'].includes(address.hostname);
  if(!['libsql:','https:'].includes(address.protocol) && !(local && address.protocol==='http:'))
    fail(503,'Use the secure database URL from Turso.');
  if(address.username || address.password || address.search || address.hash)fail(503,'Use the database URL without embedded credentials or query parameters.');
  if(address.protocol==='libsql:')address.href='https://'+address.host+address.pathname;
  const {createClient}=await import('@libsql/client/http');
  const client=createClient({url:address.href,authToken});
  try{
    // One round trip and one transaction, including on a brand-new hosted database.
    await client.batch([...schema.split(';').filter(q=>q.trim()),
      ...rooms.map(args=>({sql:'INSERT OR IGNORE INTO rooms VALUES(?,?,?)',args})),
      "INSERT OR IGNORE INTO meta VALUES('initialized')"], 'write');
  }catch(error){client.close();throw error;}
  return {async scope(write,work){
    const tx=await client.transaction(write?'write':'read');
    const query=(sql,args)=>tx.execute({sql,args});
    const queries={
      one:async(q,args)=>(await query(q,args)).rows[0],
      all:async(q,args)=>(await query(q,args)).rows,
      run:async(q,args)=>(await query(q,args)).rowsAffected
    };
    try{
      const value=await context.run(queries,work);
      await tx.commit();
      return value;
    }catch(error){
      if(!tx.closed)await tx.rollback().catch(()=>{});
      throw error;
    }finally{tx.close();}
  }};
}

export async function withStore(write,work){
  ready ??= openStore().catch(error=>{ready=undefined;throw error;});
  return (await ready).scope(write,work);
}
export const one=(q,...args)=>context.getStore().one(q,args);
export const all=(q,...args)=>context.getStore().all(q,args);
export const run=(q,...args)=>context.getStore().run(q,args);

// Remove pictures whose message is gone (foreign-key cascades are not on in every database).
export const dropOrphanImages = async () => {
  for (const table of ['msg_images','msg_replies','reactions','msg_edits','pins','polls','poll_votes'])
    await run('DELETE FROM '+table+' WHERE message_id NOT IN (SELECT id FROM msgs)');
};
export const trimMessages = async room => {
  await run('DELETE FROM msgs WHERE room=? AND rowid NOT IN(SELECT rowid FROM msgs WHERE room=? ORDER BY time DESC,rowid DESC LIMIT 150)', room,room);
  await dropOrphanImages();
};
