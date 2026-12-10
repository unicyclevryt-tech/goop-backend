const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const r=await fetch(B+path,{method:data?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});return {status:r.status,...await r.json().catch(()=>({}))};}
await call('signup',null,{name:'amy',password:pw});const amy=(await call('signin',null,{name:'amy',password:pw})).token;
let w=await call('wallet',amy);ok(w.coins===0&&w.items.length>=15,'starts with 0 coins and a shop: '+w.items.length+' items');
for(let i=0;i<5;i++)await call('messages/general',amy,{text:'hi '+i,nonce:('n-'+Date.now()+i).padEnd(24,'x')});
w=await call('wallet',amy);ok(w.coins===5+50,'5 messages = 5 coins, plus level 2 bonus 50: '+w.coins);
let r=await call('claim',amy,{kind:'challenge'});ok(r.got===20,'daily challenge +20');r=await call('claim',amy,{kind:'challenge'});ok(r.got===0,'only once a day');
for(let i=0;i<12;i++)await call('claim',amy,{kind:'play'});w=await call('wallet',amy);ok(w.earnedToday.play===10&&w.coins===55+20+20,'plays capped at 10 a day: '+w.coins);
r=await call('buy',amy,{item:'badge-gem'});ok(r.status===400&&/more coins/.test(r.error),'cannot afford: '+r.error);
r=await call('buy',amy,{item:'color-mint'});ok(r.owned,'buys a name colour');w=await call('wallet',amy);ok(w.coins===95-50,'price taken: '+w.coins);
r=await call('equip',amy,{item:'color-mint'});ok(r.equipped==='color-mint','equips it');
r=await call('equip',amy,{item:'frame-gold'});ok(r.status===403,'level-locked frame refused');
r=await call('equip',amy,{item:'badge-goop'});ok(r.status===403,'level 3 badge locked at level 2');
let m=await call('messages/general',amy);ok(m.looks[m.messages.find(x=>x.uid!=='goop-bot').uid]?.cosmetic?.color==='#6ee7b7','name colour shows in chat');
let p=await call('profile/amy',amy);ok(p.cosmetic?.color==='#6ee7b7','and on the profile');
// tournaments
await call('link-visitor',amy,{visitor:'v-amyvisitor1'});
let s=await (await fetch(G+'/api/plays/score',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({board:'snake',name:'amy',score:30,voter:'v-amyvisitor1'})})).json();
ok(s.week?.top?.[0]?.name==='amy'&&s.week.endsAt>Date.now(),'weekly leaderboard: '+JSON.stringify(s.week?.top));
r=await call('claim',amy,{kind:'study'});ok(r.got===15,'study session +15');await call('claim',amy,{kind:'study'});ok((await call('claim',amy,{kind:'study'})).got===0,'study coins twice a day');
w=await call('wallet',amy);ok(w.streak?.streak===1&&w.streak.playedToday&&w.streak.best===1,'play streak started: '+JSON.stringify(w.streak));
const gw=await (await fetch(B.replace('/api/chat/','/api/plays/gotw'))).json();ok(gw.gotw&&gw.prizes?.[0]===300&&typeof gw.board==='string'&&gw.week,'game of the week board: '+gw.board);
console.log('FAILURES:',fails);process.exit(fails?1:0);
