import http from 'node:http';
// UPDATE 14: score duels, the daily staff ghost, mystery crates, pinned profile badge, Secret Santa,
// the compliment wall, birthdays, tonight's movie vote and the staff giveaway.
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const name of ['amy','bob','cat','boss'])await call('signup',null,{name,password:pw});
const T={};for(const name of ['amy','bob','cat'])T[name]=(await call('signin',null,{name,password:pw})).token;
const c=await call('signin',null,{name:'test-co-owner-key-0123456789'});const b=await call('signin',null,{name:'boss',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+b.token,'X-Goop-Visit':b.visit}},r=>r.once('data',res)));
const BOSS={token:b.token,visit:b.visit};const {amy,bob,cat}=T;
const coins=async t=>(await call('wallet',t)).coins;
let r;
// Give everyone some coins and an earn_log entry (posting a message logs activity).
for(const[t,who]of[[amy,'amy'],[bob,'bob'],[cat,'cat']]){await call('messages/general',t,{text:'hi from '+who,nonce:nonce()});await call('hundred-claim',t,{});}

// ----- score duels -----
ok((await call('score',amy,{game:'snake',score:500})).best===500,'amy sets a score to duel on');
ok((await call('duel-challenge',cat,{game:'tetris',handle:'bob'})).status===400,'cannot challenge without a score of your own');
ok((await call('duel-challenge',amy,{game:'snake',handle:'amy'})).status===400,'cannot duel yourself');
r=await call('duel-challenge',amy,{game:'snake',handle:'bob'});ok(r.id,'amy challenges bob');const did=r.id;
ok((await call('duel-challenge',amy,{game:'snake',handle:'bob'})).status===409,'no duplicate open duel');
r=await call('duels',bob);ok(r.incoming.length===1&&r.incoming[0].yourScore===500&&r.incoming[0].id===did,'bob sees the incoming duel');
ok((await call('duel-play',cat,{id:did,score:10})).status===403,'only the challenged member can play');
const bBob=await coins(bob);
r=await call('duel-play',bob,{id:did,score:800});ok(r.won===true&&r.coins===25,'bob beats the score and wins 25 coins');
ok((await coins(bob))===bBob+25,'duel winnings paid');
ok((await call('duel-play',bob,{id:did,score:900})).status===404,'a finished duel cannot be replayed');
r=await call('duels',amy);ok(r.done.length===0&&r.outgoing.find(x=>x.id===did)?.won===false,'amy sees she lost the duel');

// ----- daily ghost -----
ok((await call('ghost',amy)).none===true,'no ghost before staff sets one');
ok((await call('ghost-set',amy,{game:'snake',score:100})).status===403,'only staff set the ghost');
ok((await call('ghost-set',BOSS,{game:'snake',score:100})).ok,'staff set the ghost');
r=await call('ghost',amy);ok(r.game==='snake'&&r.score===100&&r.beaten===false,'ghost shows the target');
ok((await call('ghost-beat',amy,{score:50})).tooLow===true,'too low does not pay');
const bgAmy=await coins(amy);
ok((await call('ghost-beat',amy,{score:150})).coins===40,'beating the ghost pays 40');
ok((await coins(amy))===bgAmy+40,'ghost bonus paid');
ok((await call('ghost-beat',amy,{score:200})).already===true,'ghost bonus is once a day');

// ----- mystery crates -----
r=await call('crates',amy);ok(r.price===50&&r.pool>0,'crate shop loads');
const bcAmy=await coins(amy);
r=await call('crate-open',amy,{});ok(r.item&&typeof r.name==='string','opening a crate gives an item');
ok((await coins(amy))<=bcAmy-50+Math.round(50*0.6),'a crate costs coins (dup refunds some)');

// ----- pinned badge -----
ok((await call('pin-badge',amy,{badge:'Founding 100'})).badge==='Founding 100','pin a badge');
ok((await call('pin-badge',amy)).badge==='Founding 100','pinned badge saved');
ok((await call('profile/amy',cat)).pinnedBadge==='Founding 100','pinned badge shows on the profile');
ok((await call('pin-badge',amy,{badge:''})).badge===null,'unpin a badge');

// ----- Secret Santa -----
ok((await call('santa-join',amy,{})).joined===true,'amy joins Secret Santa');
await call('santa-join',bob,{});
r=await call('santa',amy);ok(r.joined&&!r.drawn&&r.count===2,'santa signups counted');
ok((await call('santa-draw',amy,{})).status===403,'only staff draw names');
ok((await call('santa-draw',BOSS,{})).count===2,'staff draws names');
r=await call('santa',amy);ok(r.drawn&&r.match&&r.match.handle,'amy gets a match after the draw');
const bsAmy=await coins(amy);
r=await call('santa-gift',amy,{coins:10});ok(r.sent==='coins'&&r.coins===10,'amy sends a Secret Santa gift');
ok((await coins(amy))===bsAmy-10,'santa gift costs coins');
ok((await call('santa-gift',amy,{coins:10})).status===400,'santa gift sends once');

// ----- compliment wall -----
ok((await call('compliment',amy,{handle:'amy',text:'me'})).status===400,'cannot compliment yourself');
ok((await call('compliment',amy,{handle:'bob',text:'great teammate'})).ok,'amy compliments bob');
ok((await call('compliments-of/bob',cat)).compliments.length===0,'compliments hidden until approved');
ok((await call('compliments',amy)).status===403,'only staff see the queue');
r=await call('compliments',BOSS);ok(r.pending.length===1&&r.pending[0].to,'staff see the pending compliment');
const cid=r.pending[0].id;
ok((await call('compliment-moderate',BOSS,{id:cid,approve:true})).ok,'staff approve it');
r=await call('compliments-of/bob',cat);ok(r.compliments.length===1&&r.compliments[0].text==='great teammate','approved compliment shows on the profile');
ok((await call('compliment-remove',bob,{id:cid})).ok,'bob removes a compliment from his wall');
ok((await call('compliments-of/bob',cat)).compliments.length===0,'removed compliment is gone');

// ----- birthdays -----
const now=new Date(),M=now.getUTCMonth()+1,D=now.getUTCDate();
ok((await call('birthday',cat)).set===false,'no birthday set yet');
ok((await call('birthday-set',cat,{month:M,day:D})).set===true,'set a birthday (today)');
const bbCat=await coins(cat);
r=await call('birthday-claim',cat,{});ok(r.happy===true&&r.coins===100,'birthday gift pays 100 on the day');
ok((await coins(cat))===bbCat+100,'birthday coins paid');
ok((await call('birthday-claim',cat,{})).already===true,'birthday gift is once a year');

// ----- tonight's movie vote -----
r=await call('movie-nominate',amy,{title:'The Goop Movie'});ok(r.noms.length===1,'nominate a movie');const mid=r.noms[0].id;
r=await call('movie-vote',bob,{id:mid});ok(r.myVote===mid&&r.noms[0].votes===1,'vote for a movie');
await call('movie-vote',cat,{id:mid});
ok((await call('movie-vote',amy)).noms[0].votes===2,'votes add up');
ok((await call('public-info',null)).tonightMovie?.title==='The Goop Movie',"tonight's movie shows publicly");

// ----- staff giveaway -----
ok((await call('giveaway',amy,{reward:10,n:1})).status===403,'only staff run a giveaway');
const bgBob=await coins(bob);
r=await call('giveaway',BOSS,{reward:10,n:3});ok(Array.isArray(r.winners)&&r.winners.length>=1,'staff giveaway picks winners: '+JSON.stringify(r.winners));
ok((await call('giveaway',BOSS,{reward:0,n:1})).status===400,'a giveaway needs coins or an item');

console.log('FAILURES: '+fails);process.exit(fails?1:0);
