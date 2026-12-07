import http from 'node:http';
// Question of the day, coin gifts and tips, profile showcases, temporary voice rooms, advent calendar,
// coin hunt, auto-timeouts after reports and staff notes. Start the gateway with GOOP_TEMP_ROOM_SWEEP=500 GOOP_TEMP_ROOM_IDLE=1.
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const name of ['amy','bob','cat','dan','moddy'])await call('signup',null,{name,password:pw});
const tok={};for(const name of ['amy','bob','cat','dan'])tok[name]=(await call('signin',null,{name,password:pw})).token;
const c=await call('signin',null,{name:'test-moderator-key-0123456789'});const mod=await call('signin',null,{name:'moddy',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+mod.token,'X-Goop-Visit':mod.visit}},r=>r.once('data',res)));
const {amy,bob,cat,dan}=tok;
// question of the day
let r=await call('qotd',amy);ok(typeof r.question==='string'&&r.mine===null,'question of the day: '+r.question);
ok((await call('qotd',amy,{text:'Minecraft, obviously'})).ok,'answer it');
await call('qotd',bob,{text:'Pizza world'});
r=await call('qotd',bob);ok(r.count===2&&r.mine==='Pizza world'&&r.answers.some(a=>a.text==='Minecraft, obviously'),'answers listed');
await call('qotd',amy,{text:'Changed my mind'});ok((await call('qotd',amy)).mine==='Changed my mind','answer can be changed');
r=await call('public-info');ok(r.qotd?.question&&r.qotd.count===2,'question shown publicly with a count');
// gifts and tips
for(const i of [1,9]){await call('messages/general',amy,{text:'hi '+i,nonce:nonce()});await new Promise(res=>setTimeout(res,1200));}
await call('claim',amy,{kind:'challenge'});
const before=(await call('wallet',amy)).coins;
ok((await call('gift',amy,{to:'amy',coins:5})).status===400,'no gifts to yourself');
ok((await call('gift',amy,{to:'bob',coins:before+1})).status===400,'cannot send more than you have');
r=await call('gift',amy,{to:'@bob',coins:10,note:'gg'});ok(r.coins===before-10,'gift sent');
ok((await call('wallet',bob)).coins>=10,'bob got the coins');
const msgs=(await call('messages/general',bob)).messages;const mine=msgs.find(m=>m.text==='hi 9');
r=await call('gift',bob,{message:mine.id,coins:3});ok(r.coins!==undefined,'tip a message');
ok((await call('messages/general',amy)).messages.find(m=>m.id===mine.id).tips===3,'tips shown on the message');
r=await call('gifts',amy);ok(r.sent[0].coins===10&&r.received[0].coins===3,'gift history');
// showcase
ok((await call('showcase',amy,{team:'Owls',song:{title:'Lose Yourself',artist:'Eminem'}})).ok,'showcase saved');
r=await call('profile/amy',bob);ok(r.showcase?.team==='Owls'&&r.showcase.song.title==='Lose Yourself','showcase on the profile');
// temporary voice rooms
r=await call('voice-rooms',amy,{name:'Late night'});ok(r.id?.startsWith('tmp-'),'temporary voice room');
ok((await call('voice-rooms',amy,{name:'Another'})).status===409,'one room each');
ok((await call('home',bob)).rooms.some(x=>x.id===r.id&&x.kind==='voice'),'room listed');
await new Promise(res=>setTimeout(res,1500));
ok(!(await call('home',bob)).rooms.some(x=>x.id===r.id),'empty room removed');
// advent and coin hunt (only in December)
r=await call('advent',amy);
if(r.active){const w=(await call('wallet',amy)).coins;const o=await call('advent',amy,{day:r.today});ok(o.coins>=10&&(await call('wallet',amy)).coins===w+o.coins,'advent door opened: +'+o.coins);
  ok((await call('advent',amy,{day:r.today})).status===409,'one door a day');ok((await call('advent',amy,{day:r.today+1})).status===400||r.today===25,'no peeking');
  const h=await call('coin-hunt',amy,{});ok(h.coins===5&&h.left===4,'coin hunt: '+JSON.stringify(h));
  ok((await call('wallet',amy)).items.some(i=>i.id==='frame-candy'&&i.limited),'limited-time items in the shop');}
else{ok((await call('advent',amy,{day:1})).status===409,'advent closed outside December');ok(!(await call('wallet',amy)).items.some(i=>i.limited),'no limited items outside December');}
// auto-timeout after 3 reports, and staff notes
const target=(await call('messages/general',bob)).messages.find(m=>m.text==='hi 1');
for(const t of [bob,cat,dan])await call('report',t,{room:'general',message:target.id});
r=await call('messages/general',amy,{text:'still here?',nonce:nonce()});ok(r.status===403,'auto timeout after 3 reports');
r=await call('mod-notes/amy',mod);ok(r.mutedUntil>Date.now()&&r.reports===3,'staff see the timeout and reports');
ok((await call('mod-note',mod,{target:'amy',text:'Spammed links, warned.'})).ok,'note added');
r=await call('mod-notes/amy',mod);ok(r.notes[0].text==='Spammed links, warned.'&&r.notes[0].author==='moddy','notes listed');
ok((await call('mod-notes/amy',bob)).status===403,'members cannot see notes');
console.log(fails?fails+' failed':'all passed');process.exit(fails?1:0);
