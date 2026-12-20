import { alertStaff } from './staff-alerts.mjs';
import { communityGet, communityPost, communityPublic, goopCommand } from './community.mjs';
import { economyGet, economyPost } from './economy.mjs';
import { hangoutGet, hangoutPost, hangoutPublic, autoMute, tipsFor } from './hangout.mjs';
import { socialGet, socialPost, banAppeal } from './social.mjs';
import { adEarnings } from './ads.mjs';
import { sportsFun } from './sports-fun.mjs';
import { moreGet, morePost, countActivity } from './more.mjs';
import { hundredGet, hundredPost, hundredPublic, publicGameTags, recordInvite, welcome } from './hundred.mjs';
import { plusGet, plusPost, plusPublic, plusScores } from './plus.mjs';
import { plus2Get, plus2Post, plus2Public } from './plus2.mjs';
import { plus3Get, plus3Post } from './plus3.mjs';
import { plus5Get, plus5Post, CLOUD_MAX } from './plus5.mjs';
import { plus6Get, plus6Post } from './plus6.mjs';
import { plus7Get, plus7Post } from './plus7.mjs';
import { plus8Get, plus8Post } from './plus8.mjs';
import { plus9Get, plus9Post } from './plus9.mjs';
import { plus4Get, plus4Post, parseVoice, saveVoice, voiceFor, inGroup, groupsFor, categories } from './chat-plus4.mjs';
import { touch, beforeSend, afterSend, pollEnds, savePollEnd, pollOpen, roomExtras, profileExtras, extrasGet, extrasPost, publicInfo, publicProfile, publicImage } from './chat-extras.mjs';
import { invitation, playerRoute } from './player.mjs';
import {randomBytes, randomUUID} from 'node:crypto';
import {bridgeConfig, queueDiscordMessage} from './discord-bridge.mjs';
import {one,all,run,withStore,trimMessages,dropOrphanImages} from './chat-store.mjs';
import {clean, digest, equal, fail, handle, hashPassword, isImage, maxImageBytes, newPassword, permissions, rate, secret, staffRanks} from './chat-policy.mjs';
import {beginCodeLogin, useContinuation, openVisit, connectVisit, hasVisit, closeVisit, endAccountVisits, currentlyAdmin} from './chat-visit.mjs';
import {blocked, disconnect, voice} from './chat-voice.mjs';

const s3=['https://mathscholar.s3.amazonaws.com','https://mathscholar.s3.us-east-1.amazonaws.com'];
// admin: whether staff tools are shown. staff: rank number (see staffRanks). perms: what this rank may do.
const publicUser = (u,level=0) => ({id:u.id,handle:u.handle,label:u.label,admin:level>0,staff:level,rank:staffRanks[level]||'',
  perms:permissions(level),mutedUntil:u.muted});
const day=86400000;
const sessionKey = req => digest(/^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization||'')?.[1] || '');
async function issue(uid) {
  const token=secret();
  await run('DELETE FROM sessions WHERE expires<=?',Date.now());
  await run('INSERT INTO sessions VALUES(?,?,?)',digest(token),uid,Date.now()+day);
  return token;
}
const accountByName = name => one('SELECT * FROM users WHERE handle=?',name);
const getUser = id => one('SELECT * FROM users WHERE id=?',id);
const forever=253402300799000; // a mute that never ends (the year 9999)
function canSpeak(u){
  if(u.muted>=forever) fail(403,'Your account is muted permanently.');
  if(u.muted>Date.now()) fail(403,'Your account is muted until '+new Date(u.muted).toUTCString()+'.');
}
async function isBanned(uid){
  const ban=await one('SELECT until FROM bans WHERE uid=?',uid);
  if(!ban || (ban.until && ban.until<=Date.now()))return null;
  return ban;
}
const banMessage = ban => ban.until ? 'This account is banned from Goop Chat until '+new Date(ban.until).toUTCString()+'.' : 'This account is banned from Goop Chat.';
const staffRoom = room => one('SELECT 1 AS staff FROM staff_rooms WHERE room=?',room);
// A locked channel accepts posts from the admin who locked it and from members of its posting roles.
async function canPostIn(room,channel,u){
  if(!channel?.owner)return true;
  if(channel.owner===u.id && u.staff>=4)return true;
  return !!await one(`SELECT 1 AS ok FROM channel_post_roles c JOIN member_roles m ON m.role=c.role
    WHERE c.room=? AND m.uid=?`,room,u.id);
}
function requireAdmin(u){ if(!u.admin)fail(403,'Channel admin access is required.'); }
function requirePerm(u,perm){ if(!permissions(u.staff||0)[perm])fail(403,'Your staff rank cannot do that.'); }
// Permissions that roles can carry. Give someone a role with a permission to grant it.
const memberPerms={images:'Send images',links:'Post links',slowmode:'Skip slow mode'};
const reactionEmoji=['👍','😂','❤️','😮','😢','🔥','🎉','👀'];
const editWindow=5*60000;
const slowmodeChoices=[0,5,10,30,60,300,900];
// Something that looks like a link: a scheme, www., or a name ending in a common domain.
const linkPattern=/https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|gg|io|xyz|me|co|app|dev|tv|be|ly|info|site|online|link)\b/i;
async function logMod(u,action,target,detail=''){
  await run('INSERT INTO mod_log(id,time,actor,action,target,detail) VALUES(?,?,?,?,?,?)',randomUUID(),Date.now(),u.id,action,target||null,String(detail).slice(0,300));
  await run('DELETE FROM mod_log WHERE time<?',Date.now()-90*day);
}
async function hasPerm(u,perm){
  if((u.staff||0)>=5)return true;
  return !!await one(`SELECT 1 AS ok FROM role_perms p JOIN member_roles m ON m.role=p.role WHERE m.uid=? AND p.perm=?`,u.id,perm);
}
// A picture arrives as a data URL that the browser already shrank. Check its type by its first bytes.
function parseImage(value){
  const m=typeof value==='string' && /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!m)fail(400,'Send a JPEG, PNG, WebP or GIF image.');
  const bytes=Buffer.from(m[2],'base64');
  if(bytes.length>maxImageBytes)fail(413,'That image is too large. Try a smaller one.');
  if(!isImage(m[1],bytes))fail(400,'That file is not a valid image.');
  return {type:m[1],data:bytes.toString('base64')};
}
function validString(v,n=120){if(typeof v!=='string'||!v.length||v.length>n)fail(400,'Invalid input.');return v;}
async function body(req,limit=26000){
  if(req.headers['content-type']?.split(';')[0]!=='application/json')fail(415,'Use JSON.');
  let bytes=0;const pieces=[];
  for await(const chunk of req){bytes+=chunk.length;if(bytes>limit)fail(413,'Request too large.');pieces.push(chunk);}
  let obj;try{obj=JSON.parse(Buffer.concat(pieces).toString());}catch{}
  if(!obj||typeof obj!=='object'||Array.isArray(obj))fail(400,'Invalid request.');
  return obj;
}
async function auth(action,d,ip){
  rate('auth-ip:'+ip,150,600000);
  if(action==='signin' && !d.continuation){
    const input=validString(d.name,256);
    const continuation=beginCodeLogin(input);
    if(continuation)return {continuation};
    if(input.length>24)fail(401,'Username or password is incorrect.');
  }
  const name=action==='signup'?handle(d.name):validString(d.name,24);
  if(action==='signup'){
    rate('register:'+ip,12,600000);
    const email=typeof d.email==='string'?d.email.trim():'';
    if(email && (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))fail(400,'Enter a valid email address or leave it blank.');
    const password=newPassword(d.password);
    const salt=randomBytes(16).toString('hex'), pass=await hashPassword(password,salt);
    const id=randomUUID(), recovery=randomBytes(18).toString('hex');
    return withStore(true,async()=>{
      if(await accountByName(name))fail(409,'Choose another username.');
      await run('INSERT INTO users(id,handle,label,email,salt,hash,recovery) VALUES(?,?,?,?,?,?,?)',id,name,name,email||null,salt,pass,digest(recovery));
      await run('INSERT OR IGNORE INTO profiles(uid,joined) VALUES(?,?)',id,Date.now());
      await countActivity('join');
      if(typeof d.ref==='string'&&d.ref)await recordInvite(id,d.ref);
      await welcome(id);
      return {token:await issue(id),user:publicUser(await getUser(id)),recovery};
    });
  }
  rate(action+':'+digest(name.toLowerCase()),16,600000);
  const u=await withStore(false,()=>accountByName(name));
  if(action==='recover'){
    const key=validString(d.recovery,80);
    if(!u || !equal(digest(key),u.recovery))fail(400,'Username or recovery key is incorrect.');
    const salt=randomBytes(16).toString('hex'), pass=await hashPassword(newPassword(d.password),salt);
    const recovery=randomBytes(18).toString('hex');
    return withStore(true,async()=>{
      const changed=await run('UPDATE users SET salt=?,hash=?,recovery=? WHERE id=? AND recovery=?',salt,pass,digest(recovery),u.id,u.recovery);
      if(!changed)fail(409,'Recovery key already used.');
      await run('DELETE FROM sessions WHERE uid=?',u.id);disconnect(u.id);endAccountVisits(u.id);
      return {token:await issue(u.id),user:publicUser(await getUser(u.id)),recovery};
    });
  }
  const pass=await hashPassword(validString(d.password,128),u?.salt || '615cc3e3fbe32cb203883381b790c348');
  if(!u||!equal(pass,u.hash))fail(401,'Username or password is incorrect.');
  const level=d.continuation ? useContinuation(d.continuation) : 0;
  const login=await withStore(true,async()=>{
    const current=await getUser(u.id);
    if(!current || current.hash!==u.hash)fail(401,'Username or password is incorrect.');
    const ban=await isBanned(current.id);if(ban)fail(403,banMessage(ban));
    if(d.continuation)canSpeak(current);
    return {token:await issue(u.id),user:publicUser(current)};
  });
  if(level){
    login.visit=openVisit(login.token,u.id,level);
    login.user=publicUser(login.user,level);
  }
  return login;
}
function inbox(uid){
  return all(`SELECT d.id,u.handle,u.label,u.id AS peer FROM dms d JOIN users u ON u.id=CASE WHEN d.a=? THEN d.b ELSE d.a END
    WHERE (d.a=? OR d.b=?) AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=? AND target=u.id) OR (owner=u.id AND target=?))
    ORDER BY u.handle`,uid,uid,uid,uid,uid);
}
async function thread(room,user){
  const channel=await one('SELECT r.kind,l.owner FROM rooms r LEFT JOIN channel_locks l ON l.room=r.id WHERE r.id=?',room);
  if(channel && await staffRoom(room) && !permissions(user.staff||0).modChannels)fail(404,'Conversation unavailable.');
  if(channel?.kind==='text')return channel;
  if(!channel && await inGroup(room,user.id))return;
  const dm=await one('SELECT a,b FROM dms WHERE id=? AND (a=? OR b=?)',room,user.id,user.id);
  if(!dm || await blocked(dm.a,dm.b))fail(404,'Conversation unavailable.');
}
async function profile(u,d){
  rate('profile:'+u.id,10,600000);
  if(d.redeem)fail(400,'Invalid display name request.');
  canSpeak(u);
  // A short bio shown on the profile card; an empty one clears it.
  if(d.bio!==undefined){
    const bio=d.bio===''?null:clean(d.bio,'message',200);
    await run('INSERT INTO profiles(uid,bio) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET bio=excluded.bio',u.id,bio);
    if(d.name===undefined)return {user:publicUser(u,u.staff||0)};
  }
  const label=clean(d.name,'name',24);
  await run('UPDATE users SET label=? WHERE id=?',label,u.id);
  return {user:publicUser({...u,label},u.staff||0)};
}
async function messages(room,u,d){
  const channel=await thread(room,u);
  if(!d){
    const rows=await all(`WITH author_roles AS (
      SELECT mr.uid,r.name FROM member_roles mr JOIN roles r ON r.id=mr.role
      WHERE mr.uid IN (SELECT DISTINCT uid FROM msgs WHERE room=?) ORDER BY mr.uid,r.name
    ), badges AS (SELECT uid,group_concat(name) AS names FROM author_roles GROUP BY uid)
    SELECT m.id,m.uid,m.label,u.handle,m.text,m.time,b.names,i.invite,link.reply_to,original.id AS discordReplyId,original.label AS replyLabel,original.text AS replyText,
      gr.reply_to AS goopReplyId,gt.label AS goopReplyLabel,gt.text AS goopReplyText,e.edited,
      EXISTS(SELECT 1 FROM msg_images x WHERE x.message_id=m.id) AS image,EXISTS(SELECT 1 FROM pins pn WHERE pn.message_id=m.id) AS pinned
      FROM msgs m LEFT JOIN game_invites i ON i.message_id=m.id
    LEFT JOIN msg_replies gr ON gr.message_id=m.id LEFT JOIN msgs gt ON gt.id=gr.reply_to
    LEFT JOIN msg_edits e ON e.message_id=m.id
    LEFT JOIN users u ON u.id=m.uid LEFT JOIN badges b ON b.uid=m.uid
    LEFT JOIN discord_links link ON link.goop_id=m.id
    LEFT JOIN discord_links parent ON parent.channel=link.channel AND parent.discord_id=link.reply_to
    LEFT JOIN msgs original ON original.id=parent.goop_id AND original.room=m.room
    WHERE m.room=? ORDER BY m.time,m.rowid`,room,room);
    const counts=await all(`SELECT message_id,emoji,count(*) AS n,max(uid=?) AS mine FROM reactions
      WHERE message_id IN (SELECT id FROM msgs WHERE room=?) GROUP BY message_id,emoji`,u.id,room);
    const preview=text=>String(text||'').replace(/\s+/g,' ').slice(0,100);
    const polls=await all('SELECT message_id,options FROM polls WHERE message_id IN (SELECT id FROM msgs WHERE room=?)',room);
    const votes=polls.length?await all(`SELECT message_id,choice,count(*) AS n,max(uid=?) AS mine FROM poll_votes
      WHERE message_id IN (SELECT message_id FROM polls WHERE message_id IN (SELECT id FROM msgs WHERE room=?)) GROUP BY message_id,choice`,u.id,room):[];
    const list=rows.map(({names,invite,reply_to,discordReplyId,replyLabel,replyText,goopReplyId,goopReplyLabel,goopReplyText,edited,image,pinned,...message})=>{
      if(image)message.image=true;
      if(pinned)message.pinned=true;
      const poll=polls.find(p=>p.message_id===message.id);
      if(poll){
        const options=JSON.parse(poll.options),mine=votes.find(v=>v.message_id===message.id&&v.mine);
        message.poll={options:options.map((text,i)=>({text,votes:Number(votes.find(v=>v.message_id===message.id&&Number(v.choice)===i)?.n||0)})),
          mine:mine?Number(mine.choice):null};
      }
      if(edited)message.edited=true;
      // A reply made in Goop, or a Discord reply to a message Goop knows.
      if(goopReplyId)message.replyTo=goopReplyLabel?{id:goopReplyId,label:goopReplyLabel,text:preview(goopReplyText)}:{id:goopReplyId,missing:true};
      else if(reply_to)message.replyTo=discordReplyId?{id:discordReplyId,label:replyLabel,text:preview(replyText)}:{missing:true,label:'a Discord message'};
      const mine=counts.filter(c=>c.message_id===message.id);
      if(mine.length)message.reactions=reactionEmoji.flatMap(emoji=>{const c=mine.find(x=>x.emoji===emoji);return c?[{emoji,count:Number(c.n),mine:!!c.mine}]:[];});
      return {...message,...(invite?{invite:JSON.parse(invite)}:{}),roles:names?names.split(','):[]};
    });
    const tips=await tipsFor(list.map(m=>m.id));for(const m of list)if(tips[m.id])m.tips=tips[m.id];
    const voices=await voiceFor(list.map(m=>m.id));for(const m of list)if(voices[m.id]!==undefined){m.voice=true;m.voiceSecs=voices[m.id];}
    return {messages:list,...await roomExtras(room,u.id,list)};
  }
  canSpeak(u);
  const card=d.invite ? invitation(d.invite) : null;
  // A poll: a question with 2 to 6 answers. Its text is the question.
  let poll=null;
  if(d.poll!==undefined && !card){
    const options=Array.isArray(d.poll?.options)?d.poll.options.map(o=>typeof o==='string'?o.trim():'').filter(Boolean):[];
    if(options.length<2||options.length>6)fail(400,'A poll needs 2 to 6 answers.');
    poll={question:clean(d.poll.question,'message',200),options:options.map(o=>clean(o,'message',80)),ends:pollEnds(d)};
    d={...d,text:'Poll: '+poll.question};
  }
  let image=null;
  if(d.image!==undefined && !card){
    if(!await hasPerm(u,'images'))fail(403,'You need a role with the Send images permission.');
    image=parseImage(d.image);
  }
  // A voice message: a short recorded clip, up to 30 seconds.
  let voice=null;
  if(d.voice!==undefined && !card && !image && !poll){rate('voice:'+u.id,8,600000);voice=parseVoice(d.voice,d.secs);}
  // A picture or a voice message can be sent without a caption.
  const text=(image||voice) && (d.text===undefined || d.text==='') ? '' : clean(card?'Play '+card.name:d.text,'message',1200);
  const nonce=validString(d.nonce,48);
  if(!/^[a-z0-9-]{20,48}$/i.test(nonce))fail(400,'Invalid message ID.');
  const previous=await one('SELECT id FROM msgs WHERE room=? AND uid=? AND nonce=?',room,u.id,nonce);
  if(previous)return previous;
  if(!await canPostIn(room,channel,u))fail(403,'This channel is read-only.');
  const rules=await one('SELECT slowmode,links_need_perm FROM channel_rules WHERE room=?',room);
  const staff=(u.staff||0)>=1;
  if(rules?.links_need_perm && linkPattern.test(text) && !staff && !await hasPerm(u,'links'))
    fail(403,'You need a role with the Post links permission to post links in this channel.');
  if(rules?.slowmode>0 && !staff && !await hasPerm(u,'slowmode')){
    const last=await one('SELECT max(time) AS t FROM msgs WHERE room=? AND uid=?',room,u.id);
    const wait=last?.t ? rules.slowmode*1000-(Date.now()-last.t) : 0;
    if(wait>0)fail(429,'Slow mode is on in this channel. You can send again in '+Math.ceil(wait/1000)+' seconds.');
  }
  await beforeSend(u,text,staff);
  let replyTo=null;
  if(d.replyTo!==undefined){
    replyTo=await one('SELECT id FROM msgs WHERE id=? AND room=?',validString(d.replyTo,80),room);
    if(!replyTo)fail(404,'The message you replied to is gone.');
  }
  rate('send:'+u.id,20);
  if(image)rate('image:'+u.id,10,600000);
  const id=randomUUID();
  await run('INSERT INTO msgs VALUES(?,?,?,?,?,?,?)',id,room,u.id,u.label,text,Date.now(),nonce);
  if(image)await run('INSERT INTO msg_images(message_id,type,data) VALUES(?,?,?)',id,image.type,image.data);
  if(voice)await saveVoice(id,voice);
  if(replyTo)await run('INSERT INTO msg_replies(message_id,reply_to) VALUES(?,?)',id,replyTo.id);
  if(poll){await run('INSERT INTO polls(message_id,options) VALUES(?,?)',id,JSON.stringify(poll.options));await savePollEnd(id,poll.ends);}
  await afterSend(u,room);
  await countActivity('msg');
  if(card)await run('INSERT INTO game_invites(message_id,invite) VALUES(?,?)',id,JSON.stringify(card));
  if(channel?.kind==='text')await queueDiscordMessage(room,id);
  await trimMessages(room);
  return {id};
}
// ---------- Scheduled messages: written now, sent later by the server (even if the writer has closed Goop) ----------
async function scheduledList(u){
  const rows=await all(`SELECT s.id,s.room,s.text,s.at,r.name AS channel,p.label AS peer FROM scheduled_msgs s LEFT JOIN rooms r ON r.id=s.room
    LEFT JOIN dms d ON d.id=s.room LEFT JOIN users p ON p.id=CASE WHEN d.a=s.uid THEN d.b ELSE d.a END WHERE s.uid=? ORDER BY s.at`,u.id);
  return {scheduled:rows.map(r=>({id:r.id,room:r.room,text:r.text,at:Number(r.at),where:r.channel?'#'+r.channel:r.peer?'DM with '+r.peer:'a conversation'}))};
}
async function sendScheduled(){
  const due=await all('SELECT * FROM scheduled_msgs WHERE at<=? ORDER BY at LIMIT 20',Date.now());
  for(const s of due){
    await run('DELETE FROM scheduled_msgs WHERE id=?',s.id);
    const cur=await one('SELECT * FROM users WHERE id=?',s.uid);if(!cur||await isBanned(cur.id))continue;
    try{await messages(s.room,{...cur,admin:false,staff:0},{text:s.text,nonce:'scheduled-'+s.id});}
    catch(e){await run('INSERT INTO reminders(id,uid,text,at) VALUES(?,?,?,?)',randomUUID().slice(0,12),s.uid,('Your scheduled message was not sent: '+(e.status?e.message:'something went wrong')).slice(0,200),Date.now());}
  }
}
setInterval(()=>{withStore(true,sendScheduled).catch(e=>console.error('Scheduled messages:',e.message));},Number(process.env.GOOP_SCHEDULE_SWEEP)||20000).unref();
async function setChannelLock(room,u,locked){
  if(typeof locked!=='boolean')fail(400,'Choose a channel lock setting.');
  const channel=await one(`SELECT r.kind,l.owner FROM rooms r LEFT JOIN channel_locks l ON l.room=r.id
    WHERE r.id=?`,room);
  if(channel?.kind!=='text')fail(400,'Choose a text channel.');
  // The owner key can change any lock; co-owners only their own.
  if(channel.owner && channel.owner!==u.id && u.staff<5)fail(403,'Only the person who locked this channel can change it.');
  if(locked)await run('INSERT OR IGNORE INTO channel_locks(room,owner) VALUES(?,?)',room,u.id);
  else await run('DELETE FROM channel_locks WHERE room=?',room);
  return {};
}
async function changeMemberRole(d){
  if(typeof d.assigned!=='boolean')fail(400,'Choose whether to give or remove the role.');
  const member=await accountByName(validString(d.handle,24));
  if(!member)fail(404,'No account has that username.');
  const role=await one('SELECT id,name FROM roles WHERE id=?',validString(d.role));
  if(!role)fail(404,'Role unavailable.');
  if(d.assigned)await run('INSERT OR IGNORE INTO member_roles(uid,role) VALUES(?,?)',member.id,role.id);
  else await run('DELETE FROM member_roles WHERE uid=? AND role=?',member.id,role.id);
  return {handle:member.handle,role:role.name};
}
async function withPosting(u,home){
  const postRoles=await all('SELECT c.room,r.id,r.name FROM channel_post_roles c JOIN roles r ON r.id=c.role ORDER BY r.name');
  const mine=new Set((await all('SELECT role FROM member_roles WHERE uid=?',u.id)).map(r=>r.role));
  const staffOnly=new Set((await all('SELECT room FROM staff_rooms')).map(r=>r.room));
  const rules=await all('SELECT room,slowmode,links_need_perm FROM channel_rules');
  const seeStaff=permissions(u.staff||0).modChannels;
  // Database rows can be read-only, so build plain objects.
  home.rooms=home.rooms.filter(room=>seeStaff || !staffOnly.has(room.id)).map(room=>{
    const roles=postRoles.filter(p=>p.room===room.id);
    const rule=rules.find(r=>r.room===room.id);
    return {...room,staffOnly:staffOnly.has(room.id),slowmode:Number(rule?.slowmode||0),linksNeedPerm:!!rule?.links_need_perm,
      postRoles:roles.map(({id,name})=>({id,name})),
      canPost:room.kind==='text' && (!room.lockOwner || (room.lockOwner===u.id && u.staff>=4) || roles.some(r=>mine.has(r.id)))};
  });
  return home;
}
async function memberTarget(d){
  const target=typeof d.target==='string' ? await getUser(validString(d.target,80)) : await accountByName(validString(d.handle,24));
  if(!target)fail(404,'No account has that username.');
  return target;
}
const maxTimeout=40320; // 28 days, in minutes
// Staff moderation of one account. Each action needs a rank (see permissions in chat-policy.mjs).
async function moderateMember(u,d){
  const result=await moderateMemberNow(u,d);
  const target=await memberTarget(d);
  const detail=d.action==='mute'?(d.minutes==='forever'?'permanent':d.minutes+' minutes'):d.action==='ban'?(d.days?d.days+' days':'permanent')+(d.purge?', messages deleted':''):'';
  await logMod(u,d.action==='mute'?'timeout':d.action==='unmute'?'remove-timeout':d.action,target.id,detail);
  return result;
}
async function moderateMemberNow(u,d){
  const target=await memberTarget(d);
  const name=target.handle ? '@'+target.handle : target.label;
  const perms=permissions(u.staff||0);
  const need=perm=>{if(!perms[perm])fail(403,'Your staff rank cannot do that.');};
  if(['mute','kick','ban'].includes(d.action)){
    if(target.id===u.id)fail(400,'You cannot moderate your own account.');
    // Staff can only act on people below their own rank while that person is signed in with a key.
    if(currentlyAdmin(target.id)>=u.staff)fail(400,'This account has the same or a higher staff rank.');
  }
  if(d.action==='mute'){
    const minutes=d.minutes;
    if(minutes==='forever')need('permBan');
    else if(!(Number.isInteger(minutes) && minutes>=1 && minutes<=maxTimeout))fail(400,'Choose a timeout of up to 28 days.');
    else need('timeout');
    await run('UPDATE users SET muted=? WHERE id=?',minutes==='forever'?forever:Date.now()+minutes*60000,target.id);
    disconnect(target.id);
    return {message:name+(minutes==='forever'?' is muted permanently.':' is timed out.')};
  }
  if(d.action==='unmute'){need('timeout');await run('UPDATE users SET muted=0 WHERE id=?',target.id);return {message:name+' can chat again.'};}
  if(d.action==='kick'){
    need('kick');
    await run('DELETE FROM sessions WHERE uid=?',target.id);
    disconnect(target.id);endAccountVisits(target.id);
    return {message:name+' was kicked. They can sign in again.'};
  }
  if(d.action==='ban'){
    const days=d.days;
    if(days===undefined || days===null)need('permBan');
    else if(!(Number.isInteger(days) && days>=1 && days<=365))fail(400,'Choose a ban of 1 to 365 days.');
    else need('tempBan');
    if(d.purge===true)need('permBan');
    const until=days ? Date.now()+days*day : null;
    await run('INSERT OR REPLACE INTO bans(uid,by_user,time,until) VALUES(?,?,?,?)',target.id,u.id,Date.now(),until);
    await run('DELETE FROM sessions WHERE uid=?',target.id);
    if(d.purge===true){await run('DELETE FROM msgs WHERE uid=?',target.id);await dropOrphanImages();}
    disconnect(target.id);endAccountVisits(target.id);
    return {message:name+(days?' is banned for '+days+' day'+(days>1?'s':''):' is banned permanently')+(d.purge===true?' and their messages were deleted.':'.')};
  }
  if(d.action==='unban'){
    const ban=await one('SELECT until FROM bans WHERE uid=?',target.id);
    need(ban && !ban.until ? 'permBan' : 'tempBan');
    await run('DELETE FROM bans WHERE uid=?',target.id);return {message:name+' is no longer banned.'};
  }
  fail(400,'Unknown moderation action.');
}
async function moderationList(){
  return {
    banned:await all(`SELECT u.id,u.handle,u.label,b.time,b.until FROM bans b JOIN users u ON u.id=b.uid
      WHERE b.until IS NULL OR b.until>? ORDER BY b.time DESC LIMIT 200`,Date.now()),
    muted:await all(`SELECT id,handle,label,muted FROM users WHERE muted>? ORDER BY muted LIMIT 200`,Date.now()),
  };
}
async function deleteMessage(u,d){
  const room=validString(d.room), id=validString(d.message,80);
  await thread(room,u);
  const msg=await one('SELECT uid FROM msgs WHERE id=? AND room=?',id,room);
  if(!msg)fail(404,'Message unavailable.');
  if(msg.uid!==u.id && !permissions(u.staff||0).deleteAny)fail(403,'You can only delete your own messages.');
  if(msg.uid!==u.id)await logMod(u,'delete-message',msg.uid,(await one('SELECT text FROM msgs WHERE id=?',id))?.text||'');
  await run('DELETE FROM msgs WHERE id=?',id);
  await dropOrphanImages();
  await run('DELETE FROM msg_images WHERE message_id=?',id);
  await run('DELETE FROM reports WHERE message=?',id);
  return {};
}
async function channelSettings(u,d){
  const room=validString(d.room);
  if(typeof d.locked!=='boolean')fail(400,'Choose who can post.');
  const roles=Array.isArray(d.roles)?d.roles:[];
  if(roles.length>50 || roles.some(r=>typeof r!=='string'))fail(400,'Invalid roles.');
  await setChannelLock(room,u,d.locked);
  if(typeof d.staffOnly==='boolean'){
    if(d.staffOnly)await run('INSERT OR IGNORE INTO staff_rooms(room) VALUES(?)',room);
    else await run('DELETE FROM staff_rooms WHERE room=?',room);
  }
  await run('DELETE FROM channel_post_roles WHERE room=?',room);
  for(const role of new Set(roles)){
    if(!await one('SELECT 1 AS ok FROM roles WHERE id=?',role))fail(404,'Role unavailable.');
    await run('INSERT INTO channel_post_roles(room,role) VALUES(?,?)',room,role);
  }
  if(d.slowmode!==undefined || d.linksNeedPerm!==undefined){
    const current=await one('SELECT slowmode,links_need_perm FROM channel_rules WHERE room=?',room);
    const slowmode=d.slowmode===undefined?Number(current?.slowmode||0):d.slowmode;
    if(!slowmodeChoices.includes(slowmode))fail(400,'Choose a slow mode setting.');
    const links=d.linksNeedPerm===undefined?!!current?.links_need_perm:d.linksNeedPerm===true;
    await run('INSERT OR REPLACE INTO channel_rules(room,slowmode,links_need_perm) VALUES(?,?,?)',room,slowmode,links?1:0);
  }
  const name=(await one('SELECT name FROM rooms WHERE id=?',room))?.name||room;
  await logMod(u,'channel-settings',null,'#'+name);
  return {};
}
async function route(action,method,u,d,key) {
  const uid=u.id;touch(u);
  const memberCan=p=>hasPerm(u,p);
  if (['player-items','game-report','game-reports'].includes(action)) return playerRoute(action,method,u,d);
  if(method==='GET'){
    if(action==='home')return withPosting(u,{user:publicUser(u,u.staff||0), rooms:await all(`SELECT r.id,CASE WHEN r.kind='text' AND r.id=? AND r.id<>'discord' THEN r.name || ' (Discord)' ELSE r.name END AS name,r.kind,l.owner AS lockOwner,p.handle AS lockHandle
      FROM rooms r LEFT JOIN channel_locks l ON l.room=r.id LEFT JOIN users p ON p.id=l.owner ORDER BY r.rowid`,bridgeConfig()?.room || ''),dms:await inbox(uid),groups:await groupsFor(uid),categories:await categories(),
      myRoles:await all('SELECT r.name FROM member_roles m JOIN roles r ON r.id=m.role WHERE m.uid=? ORDER BY r.name',uid),
      myPerms:(await Promise.all(Object.keys(memberPerms).map(async p=>await hasPerm(u,p)?p:null))).filter(Boolean),
      // New messages from others since this account last looked at each channel (the last day, the first time).
      unread:Object.fromEntries((await all(`SELECT m.room,count(*) AS n FROM msgs m LEFT JOIN room_reads r ON r.uid=? AND r.room=m.room
        WHERE m.uid<>? AND m.time>COALESCE(r.seen,?) GROUP BY m.room`,uid,uid,Date.now()-day)).map(r=>[r.room,Math.min(99,Number(r.n))])),
      blocks:await all('SELECT u.id,u.handle FROM blocks b JOIN users u ON b.target=u.id WHERE b.owner=?',uid)});
    if(/^messages\/[\w-]+$/.test(action))return messages(action.slice(9),u);
    if(action==='reports'){requirePerm(u,'reports');return {reports:await all('SELECT * FROM reports ORDER BY time DESC LIMIT 100')};}
    if(action==='roles'){
      requirePerm(u,'manage');
      const perms=await all('SELECT role,perm FROM role_perms');
      const roles=(await all('SELECT id,name FROM roles ORDER BY name')).map(r=>({id:r.id,name:r.name,perms:perms.filter(p=>p.role===r.id).map(p=>p.perm)}));
      return {roles,permissions:memberPerms};
    }
    if(/^image\/[\w:-]{1,80}$/.test(action)){
      const msg=await one('SELECT room FROM msgs WHERE id=?',action.slice(6));
      if(!msg)fail(404,'Image unavailable.');
      await thread(msg.room,u);
      const img=await one('SELECT type,data FROM msg_images WHERE message_id=?',action.slice(6));
      if(!img)fail(404,'Image unavailable.');
      return {src:'data:'+img.type+';base64,'+img.data};
    }
    if(action==='moderation'){requirePerm(u,'timeout');return moderationList();}
    if(/^pins\/[\w-]+$/.test(action)){
      const room=action.slice(5);await thread(room,u);
      return {pins:await all(`SELECT m.id,m.label,m.text,m.time,p.time AS pinnedAt,b.handle AS pinnedBy FROM pins p JOIN msgs m ON m.id=p.message_id
        LEFT JOIN users b ON b.id=p.by_user WHERE p.room=? ORDER BY p.time DESC`,room)};
    }
    if(/^profile\/[\w:-]{1,80}$/.test(action)){
      const key=action.slice(8);
      const who=await one('SELECT u.id,u.handle,u.label,p.bio,p.joined FROM users u LEFT JOIN profiles p ON p.uid=u.id WHERE u.id=? OR u.handle=?',key,key);
      if(!who)fail(404,'No account has that name.');
      const roles=(await all('SELECT r.name FROM member_roles m JOIN roles r ON r.id=m.role WHERE m.uid=? ORDER BY r.name',who.id)).map(r=>r.name);
      return {id:who.id,handle:who.handle,label:who.label,bio:who.bio||'',joined:who.joined||null,roles,discord:String(who.id).startsWith('discord:'),...await profileExtras(who,uid)};
    }
    if(action==='mod-log'){
      requirePerm(u,'manage');
      return {entries:await all(`SELECT l.time,l.action,l.detail,a.handle AS actorHandle,a.label AS actorLabel,t.handle AS targetHandle,t.label AS targetLabel
        FROM mod_log l LEFT JOIN users a ON a.id=l.actor LEFT JOIN users t ON t.id=l.target ORDER BY l.time DESC LIMIT 200`)};
    }
    const extra=await extrasGet(action,u,memberCan);if(extra!==undefined)return extra;
    const more=await communityGet(action,u);if(more!==undefined)return more;
    const money=await economyGet(action,u);if(money!==undefined)return money;
    const social=await socialGet(action,u);if(social!==undefined)return social;
    const hang=await hangoutGet(action,u);if(hang!==undefined)return hang;
    if(action==='scheduled')return scheduledList(u);
    const extraMore=await moreGet(action,u);if(extraMore!==undefined)return extraMore;
    const big=await hundredGet(action,u);if(big!==undefined)return big;
    const plus=await plusGet(action,u);if(plus!==undefined)return plus;
    const plus2=await plus2Get(action,u);if(plus2!==undefined)return plus2;
    const plus3=await plus3Get(action,u);if(plus3!==undefined)return plus3;
    const plus4=await plus4Get(action,u,thread);if(plus4!==undefined)return plus4;
    const plus5=await plus5Get(action,u);if(plus5!==undefined)return plus5;
    const plus6=await plus6Get(action,u);if(plus6!==undefined)return plus6;
    const plus7=await plus7Get(action,u);if(plus7!==undefined)return plus7;
    const plus8=await plus8Get(action,u);if(plus8!==undefined)return plus8;
    const plus9=await plus9Get(action,u);if(plus9!==undefined)return plus9;
    fail(404,'Chat endpoint not found.');
  }
  if(action==='logout'){await run('DELETE FROM sessions WHERE hash=?',key);disconnect(uid,key);endAccountVisits(uid,key);return {};}
  if(action==='profile')return profile(u,d);
  { const extra=await extrasPost(action,u,d,memberCan,logMod);if(extra!==undefined)return extra; }
  { const more=await communityPost(action,u,d,logMod);if(more!==undefined)return more; }
  { const money=await economyPost(action,u,d);if(money!==undefined)return money; }
  { const social=await socialPost(action,u,d,logMod);if(social!==undefined)return social; }
  { const hang=await hangoutPost(action,u,d);if(hang!==undefined)return hang; }
  { const extraMore=await morePost(action,u,d);if(extraMore!==undefined)return extraMore; }
  { const big=await hundredPost(action,u,d);if(big!==undefined)return big; }
  { const plus=await plusPost(action,u,d);if(plus!==undefined)return plus; }
  { const plus2=await plus2Post(action,u,d);if(plus2!==undefined)return plus2; }
  { const plus3=await plus3Post(action,u,d);if(plus3!==undefined)return plus3; }
  { const plus4=await plus4Post(action,u,d);if(plus4!==undefined)return plus4; }
  { const plus5=await plus5Post(action,u,d);if(plus5!==undefined)return plus5; }
  { const plus6=await plus6Post(action,u,d);if(plus6!==undefined)return plus6; }
  { const plus7=await plus7Post(action,u,d);if(plus7!==undefined)return plus7; }
  { const plus8=await plus8Post(action,u,d,thread);if(plus8!==undefined)return plus8; }
  { const plus9=await plus9Post(action,u,d);if(plus9!==undefined)return plus9; }
  if(action==='schedule-message'){
    rate('schedule:'+uid,20,3600000);canSpeak(u);
    const room=validString(d.room,80);await thread(room,u);
    const text=clean(d.text,'message',1200),at=Number(d.at);
    if(!Number.isFinite(at)||at<Date.now()+(Number(process.env.GOOP_SCHEDULE_MIN)||30000)||at>Date.now()+30*86400000)fail(400,'Pick a time from 1 minute to 30 days from now.');
    if(Number((await one('SELECT count(*) AS n FROM scheduled_msgs WHERE uid=?',uid)).n)>=20)fail(409,'You have 20 scheduled messages already.');
    const id=randomUUID().replace(/-/g,'').slice(0,12);
    await run('INSERT INTO scheduled_msgs(id,uid,room,text,at,created) VALUES(?,?,?,?,?,?)',id,uid,room,text,Math.round(at),Date.now());
    return {id,at:Math.round(at)};
  }
  if(action==='schedule-cancel'){await run('DELETE FROM scheduled_msgs WHERE id=? AND uid=?',validString(d.id,20),uid);return {};}
  if(action==='goop-command'){rate('goop-command:'+uid,30);return {answer:await goopCommand(typeof d.args==='string'?d.args.slice(0,100):'')};}
  if(action==='rooms'){
    requirePerm(u,'manage');canSpeak(u);const name=clean(d.name,'channel name',32);
    if(!['text','voice'].includes(d.kind))fail(400,'Choose text or voice.');
    if((await one('SELECT count(*) AS n FROM rooms')).n>=100)fail(409,'Channel limit reached.');
    const id=randomUUID();
    if(!await run('INSERT OR IGNORE INTO rooms VALUES(?,?,?)',id,name,d.kind))fail(409,'That channel name is taken.');
    if(d.locked===true)await setChannelLock(id,u,true);
    if(d.staffOnly===true)await run('INSERT INTO staff_rooms(room) VALUES(?)',id);
    return {id};
  }
  if(action==='delete-message')return deleteMessage(u,d);
  if(action==='vote'){
    canSpeak(u);rate('vote:'+uid,60);
    const room=validString(d.room),id=validString(d.message,80);await thread(room,u);
    const poll=await one('SELECT p.options FROM polls p JOIN msgs m ON m.id=p.message_id WHERE p.message_id=? AND m.room=?',id,room);
    if(!poll)fail(404,'Poll unavailable.');
    await pollOpen(id);
    const choice=d.choice;
    if(!Number.isInteger(choice)||choice<0||choice>=JSON.parse(poll.options).length)fail(400,'Choose one of the answers.');
    // Voting for the same answer again takes the vote back.
    if(await run('DELETE FROM poll_votes WHERE message_id=? AND uid=? AND choice=?',id,uid,choice))return {voted:null};
    await run('INSERT INTO poll_votes(message_id,uid,choice) VALUES(?,?,?) ON CONFLICT(message_id,uid) DO UPDATE SET choice=excluded.choice',id,uid,choice);
    return {voted:choice};
  }
  if(action==='pin'){
    requirePerm(u,'kick');canSpeak(u);
    const room=validString(d.room),id=validString(d.message,80);const channel=await thread(room,u);
    if(channel?.kind!=='text')fail(400,'Messages can only be pinned in text channels.');
    const msg=await one('SELECT uid,text FROM msgs WHERE id=? AND room=?',id,room);if(!msg)fail(404,'Message unavailable.');
    if(d.pinned===false){await run('DELETE FROM pins WHERE message_id=?',id);await logMod(u,'unpin',msg.uid,msg.text);return {pinned:false};}
    if((await one('SELECT count(*) AS n FROM pins WHERE room=?',room)).n>=25)fail(409,'A channel can have up to 25 pinned messages. Unpin one first.');
    await run('INSERT OR IGNORE INTO pins(message_id,room,by_user,time) VALUES(?,?,?,?)',id,room,uid,Date.now());
    await logMod(u,'pin',msg.uid,msg.text);
    return {pinned:true};
  }
  if(action==='read'){
    const room=validString(d.room);await thread(room,u);
    await run('INSERT INTO room_reads(uid,room,seen) VALUES(?,?,?) ON CONFLICT(uid,room) DO UPDATE SET seen=max(seen,excluded.seen)',uid,room,Date.now());
    return {};
  }
  if(action==='react'){
    canSpeak(u);rate('react:'+uid,60);
    const room=validString(d.room),id=validString(d.message,80),emoji=d.emoji;
    if(!reactionEmoji.includes(emoji))fail(400,'Choose one of the reaction emoji.');
    await thread(room,u);
    if(!await one('SELECT 1 AS ok FROM msgs WHERE id=? AND room=?',id,room))fail(404,'Message unavailable.');
    if(await run('DELETE FROM reactions WHERE message_id=? AND uid=? AND emoji=?',id,uid,emoji))return {reacted:false};
    await run('INSERT INTO reactions(message_id,uid,emoji) VALUES(?,?,?)',id,uid,emoji);
    return {reacted:true};
  }
  if(action==='edit-message'){
    canSpeak(u);rate('edit:'+uid,30);
    const room=validString(d.room),id=validString(d.message,80);
    await thread(room,u);
    const msg=await one(`SELECT m.uid,m.time,EXISTS(SELECT 1 FROM msg_images x WHERE x.message_id=m.id) AS image,
      EXISTS(SELECT 1 FROM game_invites g WHERE g.message_id=m.id) AS invite FROM msgs m WHERE m.id=? AND m.room=?`,id,room);
    if(!msg)fail(404,'Message unavailable.');
    if(msg.uid!==uid)fail(403,'You can only edit your own messages.');
    if(msg.invite)fail(400,'Game invites cannot be edited.');
    if(Date.now()-msg.time>editWindow)fail(403,'Messages can only be edited for 5 minutes after sending.');
    const text=msg.image && d.text==='' ? '' : clean(d.text,'message',1200);
    await run('UPDATE msgs SET text=? WHERE id=?',text,id);
    await run('INSERT OR REPLACE INTO msg_edits(message_id,edited,synced) VALUES(?,?,0)',id,Date.now());
    return {};
  }
  if(action==='moderate-member'){requireAdmin(u);return moderateMember(u,d);}
  if(action==='channel-settings'){requirePerm(u,'manage');canSpeak(u);return channelSettings(u,d);}
  if(action==='role-perms'){
    requirePerm(u,'manage');canSpeak(u);
    const role=await one('SELECT id,name FROM roles WHERE id=?',validString(d.role));
    if(!role)fail(404,'Role unavailable.');
    const perms=Array.isArray(d.perms)?d.perms:[];
    if(perms.some(p=>!Object.hasOwn(memberPerms,p)))fail(400,'Unknown permission.');
    await run('DELETE FROM role_perms WHERE role=?',role.id);
    for(const p of new Set(perms))await run('INSERT INTO role_perms(role,perm) VALUES(?,?)',role.id,p);
    await logMod(u,'role-permissions',null,role.name+': '+([...new Set(perms)].map(p=>memberPerms[p]).join(', ')||'none'));
    return {role:role.name,perms:[...new Set(perms)]};
  }
  if(action==='room-lock' || action==='member-role' || action==='roles'){
    requirePerm(u,'manage');canSpeak(u);
    if(action==='room-lock')return setChannelLock(validString(d.room),u,d.locked);
    if(action==='member-role'){
      const result=await changeMemberRole(d);
      const member=await accountByName(result.handle);
      await logMod(u,d.assigned?'role-given':'role-removed',member?.id,result.role);
      return result;
    }
    const name=clean(d.name,'role name',32),id=randomUUID();
    if(!await run('INSERT OR IGNORE INTO roles(id,name) VALUES(?,?)',id,name))fail(409,'That role name is already in use.');
    return {id,name};
  }
  if(action==='dm'){
    canSpeak(u);rate('dm:'+uid,30);
    const peer=await accountByName(validString(d.handle,24));
    if(!peer || peer.id===uid || await blocked(uid,peer.id))fail(404,'That conversation is unavailable.');
    const [a,b]=[uid,peer.id].sort();
    await run('INSERT OR IGNORE INTO dms VALUES(?,?,?)',randomUUID(),a,b);
    return await one('SELECT id FROM dms WHERE a=? AND b=?',a,b);
  }
  if(action==='block' || action==='unblock'){
    const target=validString(d.target);
    if(!await getUser(target)||target===uid)fail(404,'Account unavailable.');
    if(action==='block')await run('INSERT OR IGNORE INTO blocks VALUES(?,?)',uid,target);
    else await run('DELETE FROM blocks WHERE owner=? AND target=?',uid,target);
    return {};
  }
  if(/^messages\/[\w-]+$/.test(action))return messages(action.slice(9),u,d);
  if(action.startsWith('voice/'))return voice(action.slice(6),u,key,d);
  if(action==='report'){
    rate('report:'+uid,10,600000);
    const room=validString(d.room), id=validString(d.message);
    let target,detail;
    if(id==='voice'){
      const snapshot=await voice('poll',u,key,{ticket:d.ticket});
      const person=snapshot.peers.find(p=>p.id===d.target);
      if(!person)fail(404,'Voice participant unavailable.');
      target=person.id;detail='Live voice report about @'+(await getUser(target)).handle;
    }else{
      await thread(room,u);const msg=await one('SELECT * FROM msgs WHERE id=? AND room=?',id,room);
      if(!msg)fail(404,'Message unavailable.');target=msg.uid;detail=msg.label+' · '+msg.text;
    }
    if(target===uid)fail(400,'Choose another participant.');
    const added=await run('INSERT OR IGNORE INTO reports VALUES(?,?,?,?,?,?)',randomUUID(),uid,target,detail,id,Date.now());
    if(added){alertStaff('New report from @'+u.handle+': '+String(detail).slice(0,300));if(await autoMute(target,logMod,t=>currentlyAdmin(t)>0)){disconnect(target);alertStaff('@'+(await getUser(target))?.handle+' was timed out for 15 minutes after 3 reports in an hour.');}}
    return {};
  }
  if(action==='moderate'){
    requirePerm(u,'reports');const r=await one('SELECT * FROM reports WHERE id=?',validString(d.report));
    if(!r)fail(404,'Report already resolved.');
    const actions={'mute':{action:'mute',minutes:1440},'mute-week':{action:'mute',minutes:10080},'kick':{action:'kick'},
      'ban-week':{action:'ban',days:7},'ban':{action:'ban'}};
    if(actions[d.decision]){
      await moderateMember(u,{target:r.target,...actions[d.decision]});
    }else if(d.decision==='remove'){
      requirePerm(u,'deleteAny');
      if(r.message==='voice')fail(400,'Choose mute or dismiss for a voice report.');
      await logMod(u,'report-remove-message',r.target,r.detail);
      await run('DELETE FROM msgs WHERE id=?',r.message);
      await run('DELETE FROM msg_images WHERE message_id=?',r.message);
    }else if(d.decision==='dismiss')await logMod(u,'report-dismissed',r.target,r.detail);
    else fail(400,'Unknown moderation action.');
    await run('DELETE FROM reports WHERE id=?',r.id);return {};
  }
  fail(404,'Chat endpoint not found.');
}
export async function chat(req,res,pathname,origins){
  function reply(status,obj){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(obj));}
  try{
    const origin=req.headers.origin;
    const legacy=origins.length===1&&origins[0]==='https://mathscholar.s3.us-east-2.amazonaws.com'&&s3.includes(origin);
    if(origin&&!legacy&&!origins.includes(origin)&&!origins.includes('*')){
      let same=false;try{const url=new URL(origin);same=['http:','https:'].includes(url.protocol)&&url.host===req.headers.host;}catch{}
      if(!same)fail(403,'This site is not enabled for chat.');
    }
    if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');}
    res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, X-Goop-Visit');
    if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
    if(!['GET','POST'].includes(req.method))fail(405,'Method not allowed.');
    const action=pathname.slice('/api/chat/'.length);
    // A small simple POST can revoke a visit during cross-origin page teardown.
    if(action==='end-visit' && req.method==='POST'){
      if(req.headers['content-type']?.split(';')[0]!=='text/plain')fail(415,'Use plain text.');
      let size=0;const parts=[];
      for await(const part of req){size+=part.length;if(size>64)fail(413,'Invalid request.');parts.push(part);}
      closeVisit(Buffer.concat(parts).toString());
      return reply(200,{});
    }
    if(action==='public-info'&&req.method==='GET')return reply(200,await withStore(false,async()=>({...await publicInfo(),...await communityPublic(),...await hangoutPublic(),...await hundredPublic(),...await plusPublic(),...await plus2Public()})));
    if(action==='public-game-tags'&&req.method==='GET')return reply(200,await withStore(false,publicGameTags));
    if(/^public-scores\/.+/.test(action)&&req.method==='GET'){rate('public-scores:'+req.socket.remoteAddress,120);return reply(200,await withStore(false,()=>plusScores(null,decodeURIComponent(action.slice(14)))));}
    if(/^public-profile\/[\w:-]{1,80}$/.test(action)&&req.method==='GET'){rate('public-profile:'+req.socket.remoteAddress,120);return reply(200,await withStore(false,()=>publicProfile(action.slice(15))));}
    if(/^public-image\/(avatar|banner)\/[\w:-]{1,80}$/.test(action)&&req.method==='GET'){const [,kind,uid]=action.split('/');return reply(200,await withStore(false,()=>publicImage(kind,uid)));}
    // Ban appeals: banned people can't sign in, so they prove it's their account with the password here.
    if(action==='appeal'&&req.method==='POST'){
      const d=await body(req);rate('appeal-ip:'+req.socket.remoteAddress,20,600000);
      const name=validString(d.name,24);rate('appeal:'+digest(name.toLowerCase()),10,600000);
      const u=await withStore(false,()=>accountByName(name));
      const pass=await hashPassword(validString(d.password,128),u?.salt||'615cc3e3fbe32cb203883381b790c348');
      if(!u||!equal(pass,u.hash))fail(401,'Username or password is incorrect.');
      return reply(200,await withStore(typeof d.text==='string'&&d.text.length>0,()=>banAppeal(u.id,d.text)));
    }
    if(['signup','signin','recover'].includes(action)&&req.method==='POST')
      return reply(200,await auth(action,await body(req),req.socket.remoteAddress));
    if(!/^Bearer [0-9a-f]{64}$/.test(req.headers.authorization||''))fail(401,'Sign in to Goop Chat.');
    const key=sessionKey(req);
    if(action==='visit-connection' && req.method==='GET'){
      return connectVisit(key,req.headers['x-goop-visit'],res);
    }
    // Ad earnings call Adsterra over the network, so they are fetched without holding the chat database.
    if(action==='ad-earnings'&&req.method==='GET'){
      if(!permissions(hasVisit(key,req.headers['x-goop-visit'])).manage)fail(403,'Only co-owners and owners can see ad earnings.');
      return reply(200,await adEarnings());
    }
    // Sports extras call ESPN, so they open the chat database themselves only around their own reads and writes.
    if(action.startsWith('sports/')){
      const d=req.method==='POST'?await body(req,8000):null;
      const u=await withStore(false,async()=>{
        const current=await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE s.hash=? AND s.expires>?',key,Date.now());
        if(!current)fail(401,'Sign in to Goop Chat.');
        const ban=await isBanned(current.id);if(ban)fail(403,banMessage(ban));
        return current;
      });
      return reply(200,await sportsFun(action.slice(7),req.method,u,d||{}));
    }
    // Messages can carry a picture, so they may be larger.
    const data=req.method==='POST'?await body(req,action==='cloud-save'?CLOUD_MAX+4096:action.startsWith('messages/')||action==='save-backup'||action==='caption-image'?600000:26000):null;
    const write=req.method==='POST' && !action.startsWith('voice/');
    const result=await withStore(write,async()=>{
      const current=await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.uid WHERE s.hash=? AND s.expires>?',key,Date.now());
      if(!current)fail(401,'Sign in to Goop Chat.');
      const ban=await isBanned(current.id);if(ban)fail(403,banMessage(ban));
      // The legacy users.admin column never authorizes a request. Staff rank comes only from a live key visit.
      const level=hasVisit(key,req.headers['x-goop-visit']);
      return route(action,req.method,{...current,admin:level>0,staff:level},data,key);
    });
    return reply(200,result);
  }catch(e){
    if(!e.status)console.error('Chat storage or request failed:',e.code||e.name);
    if(!res.destroyed)reply(e.status||503,{error:e.status?e.message:'Chat storage is unavailable. Please try again.'});
  }
}
