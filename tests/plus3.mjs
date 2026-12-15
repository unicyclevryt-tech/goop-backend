import http from 'node:http';
// UPDATE 15: daily coin jobs, cosmetic trade-up, the reaction starboard, a shared watchlist,
// member of the week, and Goop Wrapped.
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
// Everyone claims the 100-member gift (coins) and posts a message (logs activity + earn 'message').
for(const[t,who]of[[amy,'amy'],[bob,'bob'],[cat,'cat']]){await call('hundred-claim',t,{});await call('messages/general',t,{text:'hi from '+who,nonce:nonce()});}
// amy plays a game (claim play -> earn_log 'play') so she leads the week and finishes the play job.
await call('claim',amy,{kind:'play'});
await call('messages/general',amy,{text:'second from amy',nonce:nonce()});

// ----- coin jobs -----
r=await call('jobs',amy);
ok(r.jobs.length===3&&r.jobs.find(j=>j.id==='checkin').done,'jobs list loads with check-in done');
ok(r.jobs.find(j=>j.id==='chat').done&&r.jobs.find(j=>j.id==='play').done,'chat and play jobs done for amy');
r=await call('job-claim',amy,{id:'checkin'});ok(r.paid===5,'check-in job pays 5');
r=await call('job-claim',amy,{id:'chat'});ok(r.paid===10,'chat job pays 10');
r=await call('job-claim',amy,{id:'play'});ok(r.paid===10&&r.bonusAwarded===15,'play job pays 10 and all-done bonus is 15');
ok((await call('jobs',amy)).bonus.claimed===true,'the daily bonus is marked claimed');
ok((await call('job-claim',amy,{id:'checkin'})).already===true,'a job can be claimed once a day');
ok((await call('jobs',bob)).jobs.find(j=>j.id==='play').done===false,'bob has not played, play job not done');
ok((await call('job-claim',bob,{id:'play'})).status===400,'cannot claim a job you have not finished');

// ----- trade-up -----
for(const id of ['color-mint','color-sky','color-rose'])await call('buy',bob,{item:id});
r=await call('trade-up',bob);ok(r.need===3&&r.owned.length>=3,'trade-up shows owned tradeable items');
ok((await call('trade-up',bob,{items:['color-mint','color-sky']})).status===400,'trade-up needs exactly three items');
ok((await call('trade-up',cat,{items:['color-mint','color-sky','color-rose']})).status===400,'cannot trade items you do not own');
r=await call('trade-up',bob,{items:['color-mint','color-sky','color-rose']});ok((r.item||r.coins)&&r.gave===3,'trade-up consumes 3 and returns a reward: '+(r.name||r.coins+' coins'));
ok(!(await call('trade-up',bob)).owned.some(o=>o.id==='color-mint'),'the traded items are gone');

// ----- starboard -----
r=await call('messages/general',amy,{text:'star this one',nonce:nonce()});const sid=r.id;
for(const t of [amy,bob,cat])await call('react',t,{room:'general',message:sid,emoji:'🔥'});
r=await call('starboard',amy);ok(Array.isArray(r.items)&&r.items.some(x=>x.id===sid&&x.reactions>=3),'starboard shows a message with 3+ reactions');

// ----- shared watchlist -----
r=await call('watchlist-add',amy,{title:'Inception',kind:'movie'});ok(r.items.length===1&&r.items[0].title==='Inception','amy adds to the watchlist');
const wid=r.items[0].id;
await call('watchlist-add',bob,{title:'Chess night',kind:'game'});
ok((await call('watchlist',cat)).items.length===2,'the watchlist is shared');
ok((await call('watchlist-done',cat,{id:wid})).items.find(i=>i.id===wid).done===true,'anyone can tick an item done');
ok((await call('watchlist-remove',cat,{id:wid})).status===403,'only who added it (or staff) can remove it');
ok((await call('watchlist-remove',amy,{id:wid})).items.every(i=>i.id!==wid),'the owner removes their item');

// ----- member of the week -----
r=await call('member-week',amy);ok(r.winner&&r.winner.handle==='amy','amy is member of the week');
ok(r.you===true&&r.claimable===true,'amy can claim the member-of-the-week reward');
ok((await call('member-week-claim',amy,{})).paid===50,'member of the week is paid 50');
ok((await call('member-week-claim',amy,{})).already===true,'the weekly reward is claimed once');
ok((await call('member-week-claim',bob,{})).status===403,'only the week\'s member can claim');
ok((await call('profile/amy',cat)).badges.includes('Member of the week'),'the badge shows on the profile');

// ----- Goop Wrapped -----
r=await call('wrapped',amy);
ok(r.year>=2026&&r.messages>=1&&r.games>=1,'wrapped shows messages and games this year');
ok(typeof r.coins==='number'&&typeof r.memberNumber==='number'&&r.daysActive>=1,'wrapped shows coins, member number and days active');

console.log('FAILURES: '+fails);process.exit(fails?1:0);
