// Part 8: the weekly crossword, bingo night, reply threads, statuses that clear themselves, the welcome squad,
// sticker packs, staff on duty, the voice soundboard and animated profile backgrounds.
// Start the gateway with GOOP_BINGO_EVERY=200 and GOOP_STATUS_MINUTE_MS=1000 so bingo and statuses run fast.
import { _test } from '../backend/plus8.mjs';
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const j=await r.json().catch(()=>({}));return r.ok?j:{...j,status:r.status};}
const nonce=()=>crypto.randomUUID(),sleep=ms=>new Promise(r=>setTimeout(r,ms));
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// ----- unit checks -----
for(const week of [2900,2901,2950,3001]){
  const p=_test.buildCrossword(week),grid={};let good=true;
  for(const e of p.entries)for(let k=0;k<e.len;k++){const key=(e.row+(e.dir==='down'?k:0))+','+(e.col+(e.dir==='down'?0:k));if(grid[key]&&grid[key]!==e.word[k])good=false;grid[key]=e.word[k];}
  // Every run of letters in the grid is one of the words (no accidental words from touching letters).
  const at=(y,x)=>grid[y+','+x];const runs=[];
  for(let y=0;y<p.size;y++)for(let x=0;x<p.size;x++){if(at(y,x)&&!at(y,x-1)&&at(y,x+1)){let w='';for(let i=x;at(y,i);i++)w+=at(y,i);runs.push(w);}if(at(y,x)&&!at(y-1,x)&&at(y+1,x)){let w='';for(let i=y;at(i,x);i++)w+=at(i,x);runs.push(w);}}
  ok(good&&p.entries.length>=10&&runs.length===p.entries.length&&runs.every(w=>p.entries.some(e=>e.word===w)),'crossword week '+week+': '+p.entries.length+' words that fit together');
}
ok(JSON.stringify(_test.buildCrossword(2900))===JSON.stringify(_test.buildCrossword(2900)),'the same crossword all week');
{const c=_test.bingoCard(12345,'u1');ok(c[2][2]===0&&c.every((row)=>row.every((n,j)=>n===0||(n>j*15&&n<=j*15+15)))&&new Set(c.flat()).size===25,'bingo cards: B-I-N-G-O columns and a free middle');
 ok(_test.hasLine(c,new Set(c[0]))&&_test.hasLine(c,new Set([c[0][0],c[1][1],c[3][3],c[4][4]]))&&!_test.hasLine(c,new Set([c[0][0],c[0][1],c[1][0]])),'bingo lines (with the free middle)');
 ok(JSON.stringify(_test.bingoCard(12345,'u1'))!==JSON.stringify(_test.bingoCard(12345,'u2')),'everyone gets a different card');}

// ----- accounts -----
for(const name of ['amy','bob','own'])await call('signup',null,{name,password:pw});
const amy=(await call('signin',null,{name:'amy',password:pw})).token,bob=(await call('signin',null,{name:'bob',password:pw})).token;
const c=await call('signin',null,{name:'test-owner-key-01234567890123'});const o=await call('signin',null,{name:'own',password:pw,continuation:c.continuation});
await new Promise(res=>import('node:http').then(http=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+o.token,'X-Goop-Visit':o.visit}},r=>r.once('data',res))));
const OWN={token:o.token,visit:o.visit};let r;
const coins=async t=>(await call('wallet',t)).coins;

// ----- crossword -----
r=await call('crossword',amy);ok(r.entries?.length>=10&&r.entries.every(e=>!e.answer&&!e.word&&e.clue&&e.len)&&r.solved===0&&r.ends>Date.now(),'crossword: clues without answers');
{const p=_test.buildCrossword(r.week),e=p.entries[0],before=await coins(amy);
 ok((await call('crossword-guess',amy,{num:e.num,dir:e.dir,answer:'zzzz'})).correct===false,'crossword: a wrong answer');
 const g=await call('crossword-guess',amy,{num:e.num,dir:e.dir,answer:e.word.toLowerCase()});ok(g.correct&&g.coins===10&&g.entry.answer===e.word,'crossword: a right answer');
 ok((await call('crossword-guess',bob,{num:e.num,dir:e.dir,answer:e.word})).already===true,'crossword: someone already solved it');
 ok(await coins(amy)>=before+10,'crossword: coins for the solver');
 r=await call('crossword',bob);ok(r.solved===1&&r.entries.find(x=>x.num===e.num&&x.dir===e.dir).answer===e.word&&r.entries.find(x=>x.num===e.num&&x.dir===e.dir).by==='amy'&&r.solvers[0].handle==='amy','crossword: everyone sees the solved word and who solved it');
 ok((await call('crossword-guess',amy,{num:99,dir:'across',answer:'x'})).status===404,'crossword: unknown clue');}

// ----- bingo -----
ok((await call('bingo-start',amy,{prize:50})).status===403,'bingo: members cannot host');
r=await call('bingo',amy);ok(r.game===null,'bingo: nothing running at first');
r=await call('bingo-start',OWN,{prize:50,delay:0});ok(!!r.id&&r.prize===50,'bingo: staff start a game');
ok((await call('bingo-start',OWN,{prize:50})).status===409,'bingo: only one game at a time');
ok((await call('bingo-claim',amy,{})).status===400,'bingo: join before calling bingo');
r=await call('bingo-join',amy,{});const card=r.card;ok(card?.length===5&&card[2][2]===0,'bingo: joining deals a card');
await call('bingo-join',bob,{});
r=await call('bingo',amy);ok(r.joined&&r.game.players===2&&r.game.called.length>=1&&JSON.stringify(r.card)===JSON.stringify(card),'bingo: the game shows the calls and my card');
{const early=await call('bingo-claim',bob,{});ok(early.won===false||early.won===true,'bingo: a claim is checked');
 if(early.won===false)ok((await call('bingo-claim',bob,{})).status===429,'bingo: a false claim means a short wait');}
{const before=await coins(amy);let won=false;
 for(let i=0;i<120&&!won;i++){r=await call('bingo',amy);if(r.game.winner)break;if(_test.hasLine(card,new Set(r.game.called))){const w=await call('bingo-claim',amy,{});won=w.won===true;}else await sleep(200);}
 if(won){ok(true,'bingo: a real line wins');ok(await coins(amy)>=before+50,'bingo: the prize is paid');r=await call('bingo',bob);ok(r.game.winner==='amy'&&r.game.over,'bingo: everyone sees the winner');
   ok((await call('messages/general',bob)).messages?.some(m=>/BINGO! amy wins 50 coins/.test(m.text)),'bingo: the win is announced in chat');}
 else {r=await call('bingo',amy);ok(!!r.game.winner,'bingo: someone else got a line first ('+r.game.winner+')');}}
r=await call('bingo-start',OWN,{prize:0,delay:0});ok(!!r.id,'bingo: a new game after the last one ended');ok((await call('bingo-stop',OWN,{})).ok,'bingo: staff can stop a game');

// ----- reply threads -----
{const m1=await call('messages/general',amy,{text:'Which game is best?',nonce:nonce()});const root=m1.message?.id||m1.id;
 const all1=(await call('messages/general',amy)).messages;const rootId=root||all1.find(m=>m.text==='Which game is best?').id;
 const a=await call('messages/general',bob,{text:'Slope for sure',nonce:nonce(),replyTo:rootId});const aId=(await call('messages/general',bob)).messages.find(m=>m.text==='Slope for sure').id;
 await call('messages/general',amy,{text:'Why slope?',nonce:nonce(),replyTo:aId});await call('messages/general',bob,{text:'unrelated',nonce:nonce()});
 r=await call('thread',bob,{room:'general',id:rootId});ok(r.root?.text==='Which game is best?'&&r.replies?.length===2&&r.replies[1].text==='Why slope?'&&r.replies[1].replyTo===aId,'thread: replies to replies are included, other messages are not');
 ok((await call('thread',bob,{room:'nope',id:rootId})).status===404,'thread: only rooms you can read');
 const bid=(await call('home',bob)).user.id;await call('block',amy,{target:bid});r=await call('thread',amy,{room:'general',id:rootId});ok(r.replies&&!r.replies.some(m=>m.handle==='bob'),'thread: blocked people are hidden');await call('unblock',amy,{target:bid});}

// ----- statuses that clear themselves -----
await call('style',amy,{statusText:'Doing homework'});
r=await call('status-expiry',amy,{minutes:2});ok(r.until>Date.now(),'status: set to clear itself');
ok((await call('status-expiry',amy)).until===r.until,'status: the time is remembered');
ok((await call('status-expiry',amy,{minutes:99999})).status===400,'status: up to 7 days');
await sleep(3500);
r=await call('profile/amy',bob);ok(!r.status,'status: cleared when the time is up');
ok((await call('status-expiry',amy)).until===0,'status: nothing left to clear');

// ----- welcome squad -----
r=await call('welcome',bob);ok(r.member===false&&r.newcomers.some(n=>n.handle==='amy')&&r.recent.includes('amy'),'welcome: new members are listed');
ok((await call('welcome-greet',bob,{handle:'amy'})).status===403,'welcome: join the squad to greet');
r=await call('welcome-join',bob,{});ok(r.member&&r.squad.some(s=>s.handle==='bob'),'welcome: joined the squad');
{const before=await coins(bob);r=await call('welcome-greet',bob,{handle:'amy'});ok(r.ok&&r.coins===5,'welcome: greeting gives coins');
 ok((await call('welcome-greet',bob,{handle:'amy'})).coins===0,'welcome: only once per new member');ok(await coins(bob)>=before+5,'welcome: coins paid');}
r=await call('welcome',bob);ok(r.newcomers.find(n=>n.handle==='amy').greeted&&r.newcomers.find(n=>n.handle==='amy').greets===1,'welcome: greeted members are marked');
ok((await call('welcome-greet',bob,{handle:'bob'})).status===400,'welcome: not yourself');
r=await call('welcome-join',bob,{on:false});ok(!r.member,'welcome: left the squad');

// ----- sticker packs -----
r=await call('sticker-add',amy,{name:'cat',image:png});ok(/^st_[0-9a-f]{5}_cat$/.test(r.name||''),'stickers: added');const cat=r.name;
ok((await call('sticker-add',amy,{name:'Bad Name',image:png})).status===400,'stickers: simple names only');
ok((await call('sticker-add',amy,{name:'dog',image:'data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA'})).status===400,'stickers: real pictures only');
ok((await call('sticker-add',amy,{name:'fuck',image:png})).status===400,'stickers: the chat filter checks names');
ok((await call('emojis',bob)).emojis?.includes(cat),'stickers: work like emoji for everyone');
r=await call('stickers',amy);ok(r.mine?.length===1&&r.mine[0]===cat,'stickers: my pack');
r=await call('sticker-pack',bob,{handle:'amy'});ok(r.stickers?.[0]===cat&&r.saved===false,'stickers: look at someone’s pack');
r=await call('sticker-save',bob,{handle:'amy'});ok(r.saved,'stickers: save a pack');
r=await call('stickers',bob);ok(r.saved?.[0]?.handle==='amy'&&r.saved[0].stickers[0]===cat,'stickers: saved packs show in my picker');
ok((await call('sticker-remove',bob,{name:cat})).status===403,'stickers: only your own');
ok((await call('emoji-add',OWN,{name:'st_abc',image:png})).status===400,'stickers: staff emoji cannot use the sticker prefix');
r=await call('sticker-remove',amy,{name:cat});ok(r.ok&&!(await call('emojis',bob)).emojis.includes(cat),'stickers: removed');
r=await call('sticker-save',bob,{handle:'amy',on:false});ok(r.saved===false,'stickers: unsave a pack');

// ----- staff on duty -----
ok((await call('duty',amy,{on:true})).status===403,'duty: staff only');
r=await call('duty',OWN,{on:true});ok(r.me&&r.staff.some(s=>s.handle==='own'),'duty: staff go on duty');
r=await call('duty',amy);ok(r.staff.some(s=>s.handle==='own')&&!r.me,'duty: everyone sees who is on duty');
r=await call('duty',OWN,{on:false});ok(!r.me&&!r.staff.length,'duty: and off again');

// ----- voice soundboard -----
{const room=(await call('voice-rooms',amy,{name:'Hangout'})).id;
 const ja=await call('voice/join',amy,{room,sounds:true}),jb=await call('voice/join',bob,{room});
 ok(!!ja.ticket&&!!jb.ticket,'voice: two people join');
 ok((await call('voice/signal',bob,{ticket:jb.ticket,to:ja.ticket,signal:{type:'sound',name:'horn'}})).status===undefined,'voice: a soundboard sound');
 ok((await call('voice/signal',bob,{ticket:jb.ticket,to:ja.ticket,signal:{type:'sound',name:'nope'}})).status===400,'voice: only soundboard sounds');
 r=await call('voice/poll',amy,{ticket:ja.ticket,after:0});ok(r.signals?.some(s=>s.signal.type==='sound'&&s.signal.name==='horn'&&s.signal.label==='bob'),'voice: the sound arrives with who played it');
 await call('voice/signal',amy,{ticket:ja.ticket,to:jb.ticket,signal:{type:'sound',name:'clap'}});
 r=await call('voice/poll',bob,{ticket:jb.ticket,after:0});ok(!r.signals?.some(s=>s.signal.type==='sound'),'voice: older pages do not get sounds');
 await call('voice/leave',amy,{ticket:ja.ticket});await call('voice/leave',bob,{ticket:jb.ticket});}

// ----- animated profile backgrounds -----
r=await call('wallet',amy);ok(['anim-aurora','anim-lava','anim-stars','anim-waves','anim-goo','anim-rainbow'].every(id=>r.items.some(i=>i.id===id&&i.kind==='theme'&&/^animated:[a-z]+\|/.test(i.value)&&i.price>0)),'shop: animated profile backgrounds');

console.log(fails?'FAILURES: '+fails:'ALL PASSED');process.exit(fails?1:0);
