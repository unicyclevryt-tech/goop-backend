import { discordCommand } from './community.mjs';
import {createHash} from 'node:crypto';
import {clean, isImage, maxImageBytes} from './chat-policy.mjs';
import {all, one, run, trimMessages, withStore} from './chat-store.mjs';

const snowflake = value => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value);
const epoch = 1420070400000n;
const pause = 8000;
const dedicatedRoom = 'discord';

export function bridgeConfig() {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  const channel = process.env.DISCORD_CHANNEL_ID?.trim();
  const room = process.env.GOOP_CHAT_ROOM_ID?.trim() || 'general';
  if (token && snowflake(channel) && /^[\w-]{1,64}$/.test(room)) return {token, channel, room};
}

// Called in the transaction that accepts a local text message.
export async function queueDiscordMessage(room, id) {
  const config = bridgeConfig();
  if (config?.room === room) await run('INSERT INTO discord_links(goop_id,channel) VALUES(?,?)',id,config.channel);
}

function senderLabel(author) {
  for (const name of [author.global_name, author.username]) {
    try { return clean(name,'name',24)+' (Discord)'; } catch (error) { if (error.status !== 400) throw error; }
  }
  return 'Member (Discord)';
}

const fromMember = (config, msg) => msg.channel_id === config.channel && [0,19].includes(msg.type) && !msg.author?.bot &&
  !msg.webhook_id && msg.message_reference?.type !== 1 && snowflake(msg.author?.id);
const discordImageHosts = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
// Download the first picture of a Discord message. Discord's media server resizes it to WebP,
// so a phone photo arrives at a size Goop keeps. Animated GIFs stay GIFs when they are small enough.
async function discordPicture(msg, request) {
  const file = (msg.attachments || []).find(a => /^image\/(jpeg|png|webp|gif)$/.test(a?.content_type || ''));
  if (!file) return null;
  let base;
  try { base = new URL(file.proxy_url || file.url); } catch { return null; }
  if (base.protocol !== 'https:' || !discordImageHosts.has(base.hostname)) return null;
  const tries = [];
  if (file.content_type === 'image/gif' && file.size <= maxImageBytes) tries.push(new URL(base));
  for (const width of [1280, 800, 512]) {
    const url = new URL(base);
    url.searchParams.set('format', 'webp');
    if (file.width > width && file.height) {
      url.searchParams.set('width', String(width));
      url.searchParams.set('height', String(Math.max(1, Math.round(file.height * width / file.width))));
    }
    tries.push(url);
  }
  for (const url of tries) {
    try {
      const response = await request(url.href, {redirect:'error', signal:AbortSignal.timeout(15000)});
      if (!response.ok) return null;
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > maxImageBytes) continue;
      const type = (response.headers.get('content-type') || '').split(';')[0].trim();
      return isImage(type, bytes) ? {type, data:bytes.toString('base64')} : null;
    } catch { return null; }
  }
  return null;
}

async function importText(config, msg, picture=null) {
  if (!fromMember(config, msg) || (!msg.content && !picture)) return;
  let text='';
  if (msg.content) {
    try { text=clean(msg.content,'message',1200); } catch (error) { if (error.status === 400) return; throw error; }
  }
  const room=await one(`SELECT r.kind,l.owner FROM rooms r LEFT JOIN channel_locks l ON l.room=r.id WHERE r.id=?`,config.room);
  if (room?.kind !== 'text' || room.owner) return;
  const uid='discord:'+msg.author.id, label=senderLabel(msg.author);
  const user=await one('SELECT muted FROM users WHERE id=?',uid);
  if (user?.muted > Date.now() || await one('SELECT 1 AS banned FROM bans WHERE uid=? AND (until IS NULL OR until>?)',uid,Date.now())) return;
  const time=Number((BigInt(msg.id)>>22n)+epoch);
  // Use message time so a burst of history after a restart follows the same per-minute limit.
  const recent=await one('SELECT count(*) AS n FROM msgs WHERE uid=? AND room=? AND time BETWEEN ? AND ?',uid,config.room,time-60000,time);
  if (recent.n>=20) return;
  // A NULL handle leaves the external identity unavailable to Goop login and DM lookup.
  if (!user) await run('INSERT INTO users(id,label) VALUES(?,?)',uid,label);
  const id='discord:'+msg.id;
  if (!await run('INSERT OR IGNORE INTO msgs VALUES(?,?,?,?,?,?,?)',id,config.room,uid,label,text,time,msg.id)) return;
  if (picture) await run('INSERT INTO msg_images(message_id,type,data) VALUES(?,?,?)',id,picture.type,picture.data);
  const ref=msg.message_reference;
  const reply=msg.type===19 && (!ref?.channel_id || ref.channel_id===config.channel) && snowflake(ref?.message_id) ? ref.message_id : null;
  await run('INSERT INTO discord_links(goop_id,channel,discord_id,reply_to) VALUES(?,?,?,?)',id,config.channel,msg.id,reply);
  await trimMessages(config.room);
}

function markdownName(name) { return name.replace(/([\\*_~`|])/g,'\\$1'); }
// Goop chat roles appear in brackets after the name, like **amy** [Helpers]: hi
const discordContent = msg => '**'+markdownName(msg.label)+'**'+(msg.roles?' ['+markdownName(msg.roles)+']':'')+(msg.text?': '+msg.text:'');
const rolesOf = `(SELECT group_concat(name,', ') FROM (SELECT r.name FROM member_roles mr JOIN roles r ON r.id=mr.role WHERE mr.uid=m.uid ORDER BY r.name)) AS roles`;

export function discordRelay(config, request=fetch) {
  const {channel,room,token}=config;
  const startedAt=String((BigInt(Date.now())-epoch)<<22n);
  let initialized;
  async function api(path, body, file, method='POST') {
    // A message with a picture goes as a form with the file attached; others as JSON.
    let payload;
    if (file) {
      payload=new FormData();
      payload.append('payload_json',JSON.stringify({...body,attachments:[{id:0,filename:file.name}]}));
      payload.append('files[0]',new Blob([file.bytes],{type:file.type}),file.name);
    }
    const response=await request('https://discord.com/api/v10/channels/'+channel+path,{
      method:body?method:'GET', redirect:'error', signal:AbortSignal.timeout(file?30000:12000),
      headers:{Authorization:'Bot '+token,...(file?{}:{'Content-Type':'application/json'})},
      ...(body ? {body:file?payload:JSON.stringify(body)} : {})
    });
    if (!response.ok) {
      const detail=await response.json().catch(()=>({}));
      const error=Object.assign(new Error('Discord HTTP '+response.status),{status:response.status,code:detail.code});
      if (response.status===429) {
        error.retryMs=Math.ceil(1000*(Number(detail.retry_after)||Number(response.headers.get('retry-after'))||5));
      }
      throw error;
    }
    return response.json();
  }
  async function initialize() {
    const target=await api('');
    if(target.id!==channel || target.type!==0 || !snowflake(target.guild_id)) throw Error('Select a Discord server text channel.');
    await withStore(true,async()=>{
      const existing = await one('SELECT kind FROM rooms WHERE id=?',room);
      if (!existing && room === dedicatedRoom) {
        // Keep any pre-existing user-created channel with this name separate.
        const names = new Set((await all('SELECT lower(name) AS name FROM rooms')).map(r=>r.name));
        let name = dedicatedRoom;
        for (let n=1; names.has(name); n++) {
          name = n === 1 ? 'discord-bridge' : 'discord-bridge-'+n;
        }
        await run('INSERT INTO rooms(id,name,kind) VALUES(?,?,?)',room,name,'text');
      } else if (existing?.kind !== 'text') {
        throw Error('Select an existing Goop text room.');
      }
      await run('INSERT OR IGNORE INTO discord_cursors(channel,room,last_id) VALUES(?,?,?)',channel,room,startedAt);
    });
  }
  function ready() {
    return initialized ??= initialize().catch(error=>{ initialized=undefined; throw error; });
  }
  async function pull() {
    await ready();
    const cursor=()=>one('SELECT last_id FROM discord_cursors WHERE channel=? AND room=?',channel,room);
    const {last_id}=await withStore(false,cursor);
    const batch=await api('/messages?limit=50&after='+last_id);
    if (!Array.isArray(batch)) throw Error('Invalid Discord message list.');
    const messages=batch.filter(m=>snowflake(m?.id) && BigInt(m.id)>BigInt(last_id))
      .sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1);
    for(const message of messages) {
      // "!goop ..." commands get an answer instead of being copied into Goop chat.
      if(fromMember(config,message) && /^!goop\b/i.test(message.content||'')) {
        try {
          const answer=await withStore(false,()=>discordCommand(message.content));
          await api('/messages',{content:String(answer).slice(0,1900),allowed_mentions:{parse:[]},message_reference:{message_id:message.id,fail_if_not_exists:false}});
        } catch(error) { if(error.retryMs) throw error; console.error('Discord command failed:',error.message); }
        await withStore(true,()=>run('UPDATE discord_cursors SET last_id=? WHERE channel=? AND room=? AND CAST(last_id AS INTEGER)<CAST(? AS INTEGER)',message.id,channel,room,message.id));
        continue;
      }
      // Download a picture before the database step, so a slow download never holds it open.
      const picture=fromMember(config,message) ? await discordPicture(message,request) : null;
      // Store each message and its cursor together, including intentionally skipped messages.
      await withStore(true,async()=>{
        if(BigInt((await cursor()).last_id)>=BigInt(message.id)) return;
        await importText(config,message,picture);
        await run('UPDATE discord_cursors SET last_id=? WHERE channel=? AND room=?',message.id,channel,room);
      });
    }
    return messages.length===50;
  }
  async function push() {
    await ready();
    const pending=await withStore(false,()=>all(`SELECT m.id,m.label,m.text,x.type AS imageType,x.data AS imageData,${rolesOf},
      (SELECT dl.discord_id FROM msg_replies rp JOIN discord_links dl ON dl.goop_id=rp.reply_to AND dl.channel=l.channel WHERE rp.message_id=m.id) AS replyDiscordId
      FROM discord_links l JOIN msgs m ON m.id=l.goop_id LEFT JOIN msg_images x ON x.message_id=m.id
      JOIN rooms r ON r.id=m.room AND r.kind='text' WHERE l.channel=? AND m.room=? AND l.discord_id IS NULL
      ORDER BY m.time,m.rowid LIMIT 10`,channel,room));
    for(const msg of pending) {
      const body={
        content:discordContent(msg),
        allowed_mentions:{parse:[],replied_user:false},
        // A Goop reply to a message that is also in Discord becomes a Discord reply.
        ...(snowflake(msg.replyDiscordId)?{message_reference:{message_id:msg.replyDiscordId,fail_if_not_exists:false}}:{}),
        flags:4, // Suppress automatic link embeds.
        nonce:createHash('sha256').update(channel+'/'+msg.id).digest('hex').slice(0,24),enforce_nonce:true
      };
      const file=msg.imageData ? {bytes:Buffer.from(msg.imageData,'base64'),type:msg.imageType,
        name:'goop-image.'+({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'}[msg.imageType]||'png')} : null;
      let sent;
      try { sent=await api('/messages',body,file); }
      catch(error) {
        if (![200000,240000].includes(error.code)) throw error;
        // Honor Discord's moderation decision and continue sending other accepted messages.
        await withStore(true,()=>run('DELETE FROM discord_links WHERE goop_id=? AND channel=? AND discord_id IS NULL',msg.id,channel));
        continue;
      }
      if (!snowflake(sent.id) || sent.channel_id !== channel) throw Error('Invalid Discord send acknowledgement.');
      await withStore(true,()=>run('UPDATE discord_links SET discord_id=? WHERE goop_id=? AND channel=? AND discord_id IS NULL',sent.id,msg.id,channel));
    }
    // Messages edited in Goop after they reached Discord: update the Discord copy.
    const edits=await withStore(false,()=>all(`SELECT e.message_id,e.edited,m.label,m.text,l.discord_id,${rolesOf}
      FROM msg_edits e JOIN msgs m ON m.id=e.message_id JOIN discord_links l ON l.goop_id=m.id AND l.channel=?
      WHERE e.synced=0 AND l.discord_id IS NOT NULL AND m.room=? LIMIT 10`,channel,room));
    for(const msg of edits) {
      try { await api('/messages/'+msg.discord_id,{content:discordContent(msg),allowed_mentions:{parse:[]}},null,'PATCH'); }
      catch(error) { if (error.status!==404 && error.status!==403) throw error; } // Gone or not ours: nothing to update.
      await withStore(true,()=>run('UPDATE msg_edits SET synced=1 WHERE message_id=? AND edited=?',msg.message_id,msg.edited));
    }
    return pending.length===10 || edits.length===10;
  }
  return {pull,push};
}

export function startDiscordBridge() {
  const config=bridgeConfig();
  if (!config) {
    if (process.env.DISCORD_BOT_TOKEN || process.env.DISCORD_CHANNEL_ID) console.warn('Discord bridge disabled. Check DISCORD_CHANNEL_ID, DISCORD_BOT_TOKEN and GOOP_CHAT_ROOM_ID.');
    return;
  }
  const relay=discordRelay(config);
  console.log('Discord bridge enabled for Goop room '+config.room+'.');
  // Separate directions so a missing send permission does not stall incoming replies.
  for(const [direction,work] of Object.entries(relay)) {
    let failures=0;
    async function tick() {
      let delay=pause;
      try { if(await work()) delay=350; failures=0; }
      catch(error) {
        if (!failures || failures%10===0) console.warn('Discord bridge '+direction+' failed ('+(error.status || 'configuration, network or storage')+'). Check channel permissions, IDs and gateway storage.');
        failures++;
        delay=Math.max(error.retryMs || 0,Math.min(120000,pause*2**Math.min(failures,4)));
      }
      setTimeout(tick,delay).unref();
    }
    void tick();
  }
}
