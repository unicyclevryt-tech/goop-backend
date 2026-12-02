import http from 'node:http';
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
async function call(path,{token,visit,data}={}){const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),...(data===undefined?{}:{'Content-Type':'application/json'})},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
for(const name of ['amy','bob','boss'])await call('signup',{data:{name,password:pw}});
const amy=(await call('signin',{data:{name:'amy',password:pw}})).token,bob=(await call('signin',{data:{name:'bob',password:pw}})).token;
const c=await call('signin',{data:{name:'test-co-owner-key-0123456789'}});const a=await call('signin',{data:{name:'boss',password:pw,continuation:c.continuation}});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+a.token,'X-Goop-Visit':a.visit}},r=>r.once('data',res)));const BOSS={token:a.token,visit:a.visit};
// messages, typing, seen by, looks
await call('style',{token:amy,data:{emoji:'🐸',color:'#22aa66',banner:'ocean'}});
let r=await call('messages/general',{token:amy,data:{text:'hello all',nonce:nonce()}});ok(r.id,'amy posts');
await call('typing',{token:bob,data:{room:'general'}});
r=await call('messages/general',{token:amy});ok(r.typing?.includes('bob'),'amy sees bob typing: '+JSON.stringify(r.typing));
ok(r.looks?.[r.messages.at(-1).uid]?.emoji==='🐸','looks with messages');
await call('read',{token:bob,data:{room:'general'}});r=await call('messages/general',{token:amy});ok(r.seenBy?.includes('bob'),'seen by bob: '+JSON.stringify(r.seenBy));
// profile extras
r=await call('profile/amy',{token:bob});ok(r.level>=1&&r.streak===1&&r.look.emoji==='🐸'&&r.online===true,'profile extras: '+JSON.stringify({l:r.level,s:r.streak,b:r.badges,o:r.online}));
ok((await call('style',{token:amy,data:{emoji:'not an emoji'}})).status===400,'bad emoji refused');
ok((await call('style',{token:amy,data:{picture:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='}})).status===403,'picture needs permission');
// recent games merge
await call('style',{token:amy,data:{recentGames:[{source:'ugs',name:'Slope'}]}});r=await call('style',{token:amy,data:{recentGames:[{source:'offline',name:'2048'}]}});
ok(r.recentGames?.length===2,'recent games merged: '+JSON.stringify(r.recentGames));
// presence + friends
await call('presence',{token:amy,data:{playing:'Slope'}});
r=await call('friend',{token:bob,data:{handle:'amy'}});ok(r.status==='sent','friend request sent');
r=await call('friends',{token:amy});ok(r.incoming?.[0]?.handle==='bob','amy sees request');
await call('friend',{token:amy,data:{handle:'bob',op:'accept'}});r=await call('friends',{token:bob});ok(r.friends?.[0]?.handle==='amy'&&r.friends[0].playing==='Slope'&&r.friends[0].online,'friends with playing now: '+JSON.stringify(r.friends));
// leaderboard
r=await call('leaderboard',{token:bob});ok(r.week?.[0]?.handle==='amy'&&r.levels?.length,'chat leaderboard');
// poll with end
r=await call('messages/general',{token:amy,data:{poll:{question:'Q?',options:['a','b'],hours:1},nonce:nonce()}});ok(r.id,'poll with end time');
let m=(await call('messages/general',{token:bob})).messages.find(x=>x.id===r.id);ok(m.poll.ends>Date.now(),'poll ends shown');
// staff: automod, slowmode, announcement, rules, dashboard, emoji
ok((await call('automod',{token:amy,data:{words:['x']}})).status===403,'members cannot edit automod');
await call('automod',{...BOSS,data:{words:['pineapple pizza','spoilers']}});
r=await call('messages/general',{token:bob,data:{text:'no SPOILERS please',nonce:nonce()}});ok(r.status===400,'automod blocks word');
await call('user-slowmode',{...BOSS,data:{target:'bob',seconds:60,hours:1}});
await call('messages/general',{token:bob,data:{text:'one',nonce:nonce()}});r=await call('messages/general',{token:bob,data:{text:'two',nonce:nonce()}});ok(r.status===429&&/slow mode/.test(r.error),'per-member slow mode');
await call('announce',{...BOSS,data:{text:'Game night Friday!',hours:2}});await call('rules',{...BOSS,data:{text:'Be kind.'}});
r=await (await fetch(B+'public-info')).json();ok(r.announcement?.text==='Game night Friday!'&&r.rules==='Be kind.','public announcement and rules');
await call('announce',{...BOSS,data:{text:'Later',starts:Date.now()+3600000,hours:2}});r=await (await fetch(B+'public-info')).json();ok(r.announcement.text==='Game night Friday!','scheduled one waits');
r=await call('dashboard',{...BOSS});ok(r.accounts===3&&r.announcements.length===2&&r.slowed===1,'dashboard: '+JSON.stringify({a:r.accounts,o:r.onlineNow,t:r.activeToday}));
ok((await call('dashboard',{token:amy})).status===403,'members cannot see dashboard');
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
await call('emoji-add',{...BOSS,data:{name:'goop',image:png}});r=await call('emojis',{token:amy});ok(r.emojis?.includes('goop'),'custom emoji');
r=await call('emoji/goop',{token:amy});ok(/^data:image\/png/.test(r.src),'emoji image');
console.log("FAILURES:",fails);process.exit(fails?1:0);
