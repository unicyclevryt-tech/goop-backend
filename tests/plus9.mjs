// Part 9: the online maths duel and Hangman in "Play a friend", scheduled switches and announcements,
// the public uptime history and the owner's coin and member charts.
// Start the gateway with GOOP_SCHEDULE_TICK=500 and GOOP_UPTIME_SAMPLE=1000 so schedules and samples run fast.
import { _test as g3 } from '../backend/duel-games3.mjs';
import { _test as p9 } from '../backend/plus9.mjs';
import { WORDS } from '../backend/plus8.mjs';
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/',D=G+'/api/duel';
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const j=await r.json().catch(()=>({}));return r.ok?j:{...j,status:r.status};}
const post=async(p,d)=>{const r=await fetch(D+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});return {status:r.status,...await r.json()};};
const get=async(id,key)=>(await fetch(D+'/'+id+'?key='+key)).json();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// ----- unit checks -----
{let good=true;for(let l=0;l<15;l++)for(let i=0;i<40;i++){const [q,a]=g3.makeSum(l);const e=q.replace('−','-').replace('×','*').replace('÷','/');if(Function('return '+e)()!==a||!Number.isInteger(a)||a<0)good=false;}ok(good,'maths: every sum has a whole, non-negative answer');}
{const w=g3.pickWords();ok(w.length===3&&new Set(w.map(x=>x[0])).size===3&&w.every(([x,c])=>x.length>=4&&x.length<=9&&c),'hangman: 3 different words with clues');}
{const mon=Date.UTC(2026,11,14,9),fri=Date.UTC(2026,11,18,9);ok(p9.nextRun(mon,'daily')===mon+864e5&&p9.nextRun(mon,'weekly')===mon+7*864e5&&p9.nextRun(mon,'none')===0,'schedule repeats: daily, weekly, once');
 ok(p9.nextRun(fri,'weekdays')===fri+3*864e5,'schedule repeats: weekdays skip the weekend');}

// ----- maths duel -----
let a=await post('',{game:'maths',name:'amy'}),b=await post('/'+a.id+'/join',{name:'bob'});
ok(!b.started&&b.max===8,'maths: waits for the host with up to 8 players');
let r=await post('/'+a.id+'/start',{key:a.key});ok(r.started&&r.total===15&&r.startsIn>2000&&typeof r.sum==='string','maths: starts with a countdown and the first sum');
ok((await post('/'+a.id+'/move',{key:a.key,answer:1})).status===400,'maths: no answers during the countdown');
await sleep(4100);
const solve=q=>Function('return '+q.replace('−','-').replace('×','*').replace('÷','/'))();
r=await get(a.id,a.key);const wrong=await post('/'+a.id+'/move',{key:a.key,answer:solve(r.sum)+1});ok(wrong.pos[0]===0&&wrong.waitFor>1000&&wrong.wrong[0]===1,'maths: a wrong answer means a short wait');
ok((await post('/'+a.id+'/move',{key:a.key,answer:solve(r.sum)})).status===400,'maths: answers are refused during the wait');
await sleep(1600);
for(let i=0;i<15;i++){r=await get(a.id,a.key);if(!r.sum)break;r=await post('/'+a.id+'/move',{key:a.key,answer:String(solve(r.sum))});}
ok(r.pos[0]===15&&r.done[0]>0&&r.winner===null,'maths: amy finishes all 15 while bob is still going');
r=await post('/'+a.id+'/move',{key:b.key,answer:String(solve((await get(a.id,b.key)).sum))});ok(r.pos[1]===1,'maths: bob answers his own sums');
// The round ends when everyone finishes; the first to finish wins.
for(let i=0;i<14;i++){r=await get(a.id,b.key);r=await post('/'+a.id+'/move',{key:b.key,answer:String(solve(r.sum))});}
ok(r.winner===0&&r.score[0]===1&&r.answers?.length===15,'maths: first to finish wins, and the answers are shown');

// ----- hangman -----
a=await post('',{game:'hangman',name:'amy'});b=await post('/'+a.id+'/join',{name:'bob'});r=await post('/'+a.id+'/start',{key:a.key});
ok(r.started&&r.phase==='guess'&&r.lives===7&&r.mask.every(c=>c==='_')&&r.hint&&r.round===1&&r.of===3,'hangman: starts with a hidden word and a clue');
const key=s=>s===0?a.key:b.key;
const word=()=>WORDS.find(([w,c])=>c===r.hint&&w.length===r.length)[0];
ok((await post('/'+a.id+'/move',{key:key(1-r.turn),letter:'E'})).status===409,'hangman: only the player whose turn it is can guess');
{const w=word(),miss=[...'QZXJVKWYFBGPMHDCULSNTROIAE'].find(c=>!w.includes(c)),hit=w[0],t=r.turn;
 r=await post('/'+a.id+'/move',{key:key(t),letter:miss});ok(r.lives===6&&r.turn===1-t&&r.wrong.includes(miss),'hangman: a wrong letter costs a life and passes the turn');
 ok((await post('/'+a.id+'/move',{key:key(r.turn),letter:miss})).status===400,'hangman: a letter cannot be guessed twice');
 const t2=r.turn;r=await post('/'+a.id+'/move',{key:key(t2),letter:hit});const n=[...w].filter(c=>c===hit).length;
 ok(r.points[t2]===n&&r.turn===t2&&r.mask.filter(c=>c===hit).length===n,'hangman: a right letter scores and keeps the turn');
 ok((await post('/'+a.id+'/move',{key:key(t2),solve:w.toLowerCase()})).phase==='reveal','hangman: solving the word ends the round');
 r=await get(a.id,a.key);ok(r.points[t2]>=n+5&&r.mask.join('')===w&&r.solvedBy===t2,'hangman: solving scores a bonus and shows the word');}
ok(r.log.some(l=>/solved it/.test(l)),'hangman: the log says who solved it');

// ----- accounts -----
for(const name of ['amy','bob','own'])await call('signup',null,{name,password:pw});
const amy=(await call('signin',null,{name:'amy',password:pw})).token;
const c=await call('signin',null,{name:'test-owner-key-01234567890123'});const o=await call('signin',null,{name:'own',password:pw,continuation:c.continuation});
await new Promise(res=>import('node:http').then(http=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+o.token,'X-Goop-Visit':o.visit}},r=>r.once('data',res))));
const OWN={token:o.token,visit:o.visit};

// ----- scheduled switches and announcements -----
ok((await call('site-schedules',amy)).status===403,'schedules: members cannot see them');
ok((await call('site-schedule',amy,{kind:'banner',at:Date.now()+1000,text:'hi'})).status===403,'schedules: members cannot add them');
r=await call('site-schedules',OWN);ok(Array.isArray(r.schedules)&&r.features&&Object.keys(r.features).length>3,'schedules: the owner sees the list and the switches');
const feature=Object.keys(r.features)[0];
ok((await call('site-schedule',OWN,{kind:'switch',feature:'nope',at:Date.now()+1000})).status===400,'schedules: an unknown switch is refused');
ok((await call('site-schedule',OWN,{kind:'banner',text:'',at:Date.now()+1000})).status===400,'schedules: an empty announcement is refused');
ok((await call('site-schedule',OWN,{kind:'banner',text:'x',at:Date.now()+365*864e5})).status===400,'schedules: too far ahead is refused');
const s1=await call('site-schedule',OWN,{kind:'switch',feature,on:false,at:Date.now()+800,repeat:'none'});
const s2=await call('site-schedule',OWN,{kind:'banner',text:'Movie night starts now!',tone:'info',hours:1,chat:true,at:Date.now()+800,repeat:'daily'});
const s3=await call('site-schedule',OWN,{kind:'banner-off',at:Date.now()+30*864e5});
ok(s1.id&&s2.id&&s3.id&&s2.repeat==='daily'&&s2.chat===true,'schedules: a switch, an announcement and a banner removal are saved');
await sleep(2500);
r=await call('site-schedules',OWN);ok(!r.schedules.some(x=>x.id===s1.id)&&r.schedules.find(x=>x.id===s2.id)?.at>Date.now()+20*36e5,'schedules: a one-off runs and goes, a daily one moves to tomorrow');
{const cfg=await (await fetch(G+'/api/site/config')).json();ok(cfg.features?.[feature]===false&&cfg.banner?.text==='Movie night starts now!','schedules: the switch turned off and the banner went up');}
ok((await call('messages/general',amy)).messages?.some(m=>m.text==='Movie night starts now!'),'schedules: the announcement was posted in chat');
ok((await call('site-schedule-delete',OWN,{id:s2.id})).ok&&!(await call('site-schedules',OWN)).schedules.some(x=>x.id===s2.id),'schedules: the owner can cancel one');
await call('site-config',OWN,{features:{[feature]:true},banner:null});

// ----- uptime -----
await sleep(1500);
r=await (await fetch(G+'/api/site/uptime')).json();
ok(r.days?.length===30&&r.since>0&&r.days.at(-1).gateway>0&&r.days.at(-1).gateway<=100&&'movies' in r.days.at(-1)&&r.now,'uptime: 30 days with today recorded');
ok(r.days[0].gateway===null&&r.overall.gateway>0,'uptime: days before the gateway started have no data');

// ----- owner charts -----
ok((await call('owner-charts',amy)).status===403,'charts: members cannot see them');
r=await call('owner-charts',OWN);
ok(r.coins?.days?.length===30&&r.members?.days?.length===30&&r.members.total>=3&&r.members.days.at(-1).joined>=3&&r.members.days.at(-1).total===r.members.total,'charts: 30 days of coins and members, with today\'s sign-ups');
ok(typeof r.coins.wallets==='number'&&Array.isArray(r.coins.reasons),'charts: total coins in wallets and where coins came from');
console.log(fails?'FAILURES: '+fails:'ALL PASSED');process.exit(fails?1:0);
