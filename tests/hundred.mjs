import http from 'node:http';
// Goop at 100 members: Founding 100, the celebration gift, member numbers, welcome messages, invites, double coins,
// coin history, the daily sale, item gifts, community goals, club wars, seasons, the level maker, Goop Plaza,
// the game show, game tags, the login calendar, synced lists, suggestion voting, big tournaments and Discord linking.
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const name of ['amy','bob','cat','dan','boss'])await call('signup',null,{name,password:pw});
await call('signup',null,{name:'eve',password:pw,ref:'amy'});
const T={};for(const name of ['amy','bob','cat','dan','eve'])T[name]=(await call('signin',null,{name,password:pw})).token;
const c=await call('signin',null,{name:'test-co-owner-key-0123456789'});const b=await call('signin',null,{name:'boss',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+b.token,'X-Goop-Visit':b.visit}},r=>r.once('data',res)));
const BOSS={token:b.token,visit:b.visit};const {amy,bob,cat,dan,eve}=T;
let r;
const coins=async t=>(await call('wallet',t)).coins;
// ----- welcome messages and member numbers -----
r=await call('messages/general',amy);
const welcomes=r.messages.filter(m=>m.uid==='goop-bot'&&/^Welcome @/.test(m.text));
ok(welcomes.length===6&&welcomes[0].text.includes('@amy')&&welcomes[0].text.includes('member #1'),'welcome message for each new member: '+welcomes.map(m=>m.text).join(' | ').slice(0,120));
r=await call('profile/bob',amy);ok(r.memberNumber===2,'member number on profile');
ok(r.badges.includes('Founding 100')&&!r.badges.includes('Early member'),'Founding 100 badge');
// ----- the celebration -----
r=await call('hundred',bob);ok(r.number===2&&r.founder&&!r.claimed&&r.gift===250&&r.members===6,'celebration info: '+JSON.stringify(r));
const before=await coins(bob);
r=await call('hundred-claim',bob,{});ok(r.coins===250&&r.items.includes('frame-founder'),'founders get 250 coins and the founder frame and badge');
ok((await coins(bob))===before+250,'coins added');
ok((await call('hundred-claim',bob,{})).already,'only once');
r=await call('wallet',bob);ok(r.items.some(i=>i.id==='badge-founder'&&i.owned)&&!(await call('wallet',amy)).items.some(i=>i.id==='badge-founder'),'founder items only show for founders');
ok((await call('equip',bob,{item:'frame-founder'})).equipped==='frame-founder','founder frame can be worn');
ok((await call('buy',amy,{item:'frame-founder'})).status===400,'founder items are not for sale');
// ----- coin history -----
r=await call('coin-history',bob);ok(r.history[0].delta===250&&r.history[0].reason==='100 members celebration','coin history shows the gift');
// ----- double coins -----
r=await call('double-coins',BOSS,{hours:2});ok(r.until>Date.now(),'staff turn on double coins');
ok((await call('double-coins',amy,{hours:2})).status===403,'members cannot');
r=await call('claim',cat,{kind:'login'});ok(r.got===10,'daily login pays double: '+r.got);
ok((await call('wallet',cat)).double===true,'wallet says double is on');
r=await call('coin-history',cat);ok(r.history.some(h=>h.reason==='Daily login'&&h.delta===10),'logged with a reason');
await call('double-coins',BOSS,{off:true});
r=await call('claim',dan,{kind:'login'});ok(r.got===5,'back to normal');
// ----- daily sale and item gifts -----
r=await call('wallet',amy);const sale=r.sale,saleItem=r.items.find(i=>i.id===sale.item);
ok(sale.price===Math.round(sale.was*0.7)&&saleItem.price===sale.price,'one item is 30% off today: '+sale.item);
await call('hundred-claim',amy,{});
const amyCoins=await coins(amy);
r=await call('gift-item',amy,{to:'cat',item:sale.item});
if(amyCoins>=sale.price){ok(r.sent&&r.coins===amyCoins-sale.price,'gift an item at the sale price');
  ok((await call('wallet',cat)).items.find(i=>i.id===sale.item).owned,'cat owns the gift');
  ok((await call('gift-item',amy,{to:'cat',item:sale.item})).status===409,'cannot gift something they have');}
else ok(r.status===400,'not enough coins to gift');
ok((await call('gift-item',amy,{to:'amy',item:'color-mint'})).status===400,'no gifts to yourself');
ok((await call('gift-item',amy,{to:'cat',item:'frame-founder'})).status===400,'founder items cannot be given');
// ----- invites -----
r=await call('invites',amy);ok(r.code==='amy'&&r.invited.length===1&&r.invited[0].handle==='eve'&&!r.invited[0].paid,'eve joined with amy invite');
r=await call('invites',eve);ok(r.invitedBy?.handle==='amy'&&!r.canClaim,'eve sees who invited her');
r=await call('invites',dan);ok(r.canClaim,'new members can say who invited them');
ok((await call('invite-claim',dan,{code:'eve'})).status===404,'only someone who joined earlier');
r=await call('invite-claim',dan,{code:'bob'});ok(r.inviter==='bob','dan names bob');
ok((await call('invite-claim',dan,{code:'amy'})).status===400,'only once');
// ----- community goal -----
ok((await call('goal-set',amy,{target:10,reward:40})).status===403,'only staff set goals');
r=await call('goal-set',BOSS,{target:3,reward:40});ok(r.target===3,'staff set the goal');
r=await call('goal',cat);ok(r.progress===0&&!r.done,'goal empty');
ok((await call('goal-claim',cat,{})).status===400,'not finished yet');
for(let i=0;i<3;i++)await fetch(G+'/api/plays/hit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:'ugs',name:'Game '+i})});
r=await call('goal',cat);ok(r.progress===3&&r.done&&r.active,'goal reached: '+JSON.stringify(r));
r=await call('goal-claim',cat,{});ok(r.coins===40,'reward claimed');
ok((await call('goal-claim',cat,{})).already,'once a week');
r=await (await fetch(B+'public-info')).json();ok(r.goal?.done&&r.members===6&&typeof r.onlineNow==='number'&&r.double&&typeof r.plaza==='number','public info: goal, members, online, double');
// ----- club wars -----
r=await call('club-create',amy,{name:'Speedsters',about:'fast'});const club=r.id||r.club?.id;
r=await call('club-wars',amy);ok(Array.isArray(r.clubs)&&r.endsAt>Date.now()&&'last' in r,'club wars standings');
if(club){const me=r.clubs.find(x=>x.id===club);ok(me&&me.score>=0&&me.members===1,'club listed with a score: '+JSON.stringify(me));}
// ----- seasons -----
r=await call('season',cat);ok(r.season>=1&&r.tiers.length===5&&r.xp>0,'season progress: '+r.xp);
ok((await call('season-claim',cat,{tier:4})).status===400,'top tier not reached');
await call('messages/general',cat,{text:'season points please',nonce:nonce()});
r=await call('season',cat);const reach=r.tiers.findIndex(t=>!t.reached);
if(r.tiers[0].reached){r=await call('season-claim',cat,{tier:0});ok(r.coins===50,'first tier claimed');ok((await call('season-claim',cat,{tier:0})).already,'only once');}
else ok(reach===0,'first tier needs '+60+' points');
// ----- level maker -----
const W=32,H=16;let tiles='.'.repeat(W*H).split('');for(let x=0;x<W;x++)tiles[(H-1)*W+x]='#';tiles[(H-2)*W+1]='S';tiles[(H-2)*W+30]='G';tiles=tiles.join('');
ok((await call('maker-save',amy,{name:'First',tiles:tiles.replace('S','.')})).status===400,'needs a start');
r=await call('maker-save',amy,{name:'First level',tiles});ok(r.id,'level shared');const lid=r.id;
r=await call('maker-level/'+lid,bob);ok(r.tiles===tiles&&r.w===32&&r.by==='amy','level loads');
ok((await call('maker-like',amy,{id:lid})).status===400,'no liking your own');
r=await call('maker-like',bob,{id:lid});ok(r.likes===1,'liked');
await call('maker-play',bob,{id:lid});
r=await call('maker-levels',cat);ok(r.newest[0].id===lid&&r.newest[0].plays===1&&r.featured?.id===lid,'level list and featured');
ok((await call('maker-delete',bob,{id:lid})).status===403,'others cannot delete');
ok((await call('maker-save',bob,{id:lid,name:'Mine now',tiles})).status===403,'others cannot change it');
// ----- Goop Plaza -----
r=await call('plaza',amy,{x:100,y:100});ok(r.people.length===0&&r.me.x===100,'alone in the plaza');
r=await call('plaza',bob,{x:5000,y:-5,say:'hi plaza'});ok(r.me.x===1200&&r.me.y===0&&r.people[0]?.label==='amy','positions kept inside the plaza');
r=await call('plaza',amy,{x:110,y:100});ok(r.people[0]?.say==='hi plaza','speech bubbles');
await call('plaza',bob,{leave:true});r=await call('plaza',amy,{x:110,y:100});ok(r.people.length===0,'leaving');
// ----- game show -----
ok((await call('show-start',amy,{})).status===403,'only staff host');
r=await call('show-start',BOSS,{count:5});ok(r.show.phase==='lobby'&&r.show.total===5,'show starts with a lobby');
r=await call('show-join',amy,{});ok(r.show.joined,'amy joins');
ok((await call('show-answer',amy,{choice:0})).status===409,'no answers in the lobby');
r=await call('show',amy);ok(!('answer' in r.show),'answer hidden');
r=await call('show-end',BOSS,{});ok(r.show.phase==='done','host ends it');
// ----- game tags -----
for(const t of [amy,bob])await call('game-tag',t,{game:'ugs:Game 1',tag:'quick'});
await call('game-tag',amy,{game:'ugs:Game 2',tag:'hard'});
ok((await call('game-tag',amy,{game:'x',tag:'bogus'})).status===400,'only known tags');
r=await (await fetch(B+'public-game-tags')).json();ok(r.tags['ugs:Game 1']?.includes('quick')&&!r.tags['ugs:Game 2'],'tags show after 2 votes');
// ----- login calendar -----
r=await call('activity-calendar',cat);ok(r.days.includes(r.today)&&r.streak===1,'calendar marks today');
// ----- synced lists -----
ok((await call('sync/watchlist',amy)).value===null,'nothing synced yet');
await call('sync',amy,{key:'watchlist',value:JSON.stringify([{id:603,type:'movie'}])});
r=await call('sync/watchlist',amy);ok(JSON.parse(r.value)[0].id===603,'watchlist synced');
ok((await call('sync',amy,{key:'passwords',value:'[]'})).status===400,'only known lists');
// ----- suggestion voting -----
await fetch(G+'/api/suggest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Add a racing game please',name:'amy'})});
r=await call('suggestions',BOSS);const sid=r.suggestions?.[0]?.id;ok(sid,'suggestion waiting for staff');
ok((await call('suggestion-share',amy,{id:sid})).status===403,'only staff share');
await call('suggestion-share',BOSS,{id:sid});
r=await call('suggestion-vote',bob,{id:sid,v:1});await call('suggestion-vote',cat,{id:sid,v:-1});await call('suggestion-vote',dan,{id:sid,v:1});
r=await call('suggestion-board',bob);const s=r.suggestions.find(x=>x.id===sid);ok(s&&s.up===2&&s.down===1&&s.mine===1,'votes counted');
// ----- big tournaments -----
r=await call('tournament-create',BOSS,{name:'Hundred Cup',game:'chess',size:4,big:true});const tid=r.id;
r=await call('tournaments',amy);ok(r.tournaments.find(t=>t.id===tid)?.big&&r.bigPrize[0]===500,'big tournament flagged');
for(const t of [amy,bob,cat])await call('tournament-join',t,{id:tid});
await call('tournament-start',BOSS,{id:tid});
let br=(await call('tournaments',amy)).tournaments.find(t=>t.id===tid).bracket;
const ids={};for(const nm of ['amy','bob','cat','dan'])ids[nm]=(await call('home',T[nm])).user.id;const bossId=(await call('home',BOSS)).user.id;
const tok={[ids.amy]:amy,[ids.bob]:bob,[ids.cat]:cat,[bossId]:BOSS};
for(const [mi,m] of br[0].entries())await call('tournament-report',tok[m.b],{id:tid,round:0,match:mi,winner:m.a});
br=(await call('tournaments',amy)).tournaments.find(t=>t.id===tid).bracket;const f=br[1][0];
const winnerBefore=(await call('coin-history',tok[f.a])).history.length;
r=await call('tournament-report',tok[f.b],{id:tid,round:1,match:0,winner:f.a});ok(r.done,'final reported');
r=await call('coin-history',tok[f.a]);ok(r.history.some(h=>h.delta===500&&h.reason==='Won a tournament'),'big prize paid');
r=await call('messages/general',amy);ok(r.messages.some(m=>m.uid==='goop-bot'&&m.text.startsWith('Tournament results:')),'results posted in chat');
// ----- Discord linking (no Discord connected in tests) -----
r=await call('discord-link',amy);ok(r.linked===false&&r.available===false,'not linked');
ok((await call('discord-link-code',amy,{})).status===503,'needs Discord on the server');
console.log('FAILURES: '+fails);process.exit(fails?1:0);
