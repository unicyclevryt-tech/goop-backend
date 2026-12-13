import http from 'node:http';
// UPDATE 13: achievements, per-game high-score boards, game collections, the weekly raffle,
// staff coin bounties, kudos/karma, the member spotlight, the cosmetics marketplace and guestbook likes.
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

// ----- achievements -----
r=await call('achievements',amy);
ok(Array.isArray(r.list)&&r.list.length>=10,'achievement list loads');
ok(r.list.find(a=>a.key==='hello')&&!r.list.find(a=>a.key==='hello').earned,'hello not earned before messaging');
await call('messages/general',amy,{text:'hello everyone',nonce:nonce()});
r=await call('achievements',amy);ok(r.list.find(a=>a.key==='hello').earned,'hello earned after a message');
const before=await coins(amy);
r=await call('achievement-claim',amy,{key:'hello'});ok(r.coins===20,'claim hello pays 20: '+JSON.stringify(r));
ok((await coins(amy))===before+20,'coins added for achievement');
ok((await call('achievement-claim',amy,{key:'hello'})).already,'achievement claims once');
ok((await call('achievement-claim',amy,{key:'gamer'})).status===400,'cannot claim an unearned achievement');

// ----- high-score boards -----
ok((await call('score',amy,{game:'snake',score:500})).best===500,'submit a score');
await call('score',bob,{game:'snake',score:900});
await call('score',amy,{game:'snake',score:300}); // lower, should not replace
r=await call('scores/snake',amy);
ok(r.me===500,'board keeps the best score, not the latest');
ok(r.top[0].score===900&&r.top[1].score===500,'global board is sorted');
r=await call('public-scores/snake',null);ok(r.top.length===2,'board is public');
r=await call('achievements',amy);ok(r.list.find(a=>a.key==='highscore').earned,'posting a score earns an achievement');

// ----- collections -----
r=await call('collection',amy,{name:'My faves',games:['snake','2048','tetris']});
ok(r.code,'create a collection');const code=r.code;
r=await call('collection/'+code,bob);ok(r.collection.name==='My faves'&&r.collection.games.length===3,'open a shared collection by code');
r=await call('collections',amy);ok(r.mine.length===1,'my collections list');
await call('collection',amy,{id:code,name:'Best games',games:['snake']});
r=await call('collection/'+code,amy);ok(r.collection.name==='Best games'&&r.collection.games.length===1,'edit a collection');
ok((await call('collection',bob,{id:code,name:'x',games:['a']})).status===403,'cannot edit someone else\'s collection');
await call('collection-delete',amy,{id:code});
ok((await call('collection/'+code,amy)).status===404,'delete a collection');

// ----- the celebration gift funds the coin tests -----
for(const t of [amy,bob,cat])await call('hundred-claim',t,{});

// ----- raffle -----
r=await call('raffle',amy);ok(r.price===20&&r.tickets===0,'raffle starts empty');
const bAmy=await coins(amy);
r=await call('raffle-buy',amy,{n:2});ok(r.mine===2&&r.tickets===2&&r.pot===40,'buy raffle tickets');
ok((await coins(amy))===bAmy-40,'raffle tickets cost coins');
await call('raffle-buy',bob,{n:1});
r=await call('raffle',bob);ok(r.tickets===3&&r.mine===1,'tickets add up across members');
ok((await call('raffle-buy',amy,{n:99999})).status===400,'too many tickets rejected');

// ----- bounties -----
ok((await call('bounty',amy,{text:'x',reward:50})).status===403,'members cannot post bounties');
r=await call('bounty',BOSS,{text:'Find a bug in the snake game',reward:100});ok(r.id,'staff post a bounty');const bid=r.id;
r=await call('bounties',cat);ok(r.bounties.find(x=>x.id===bid&&x.status==='open'),'bounty shows as open');
const bCat=await coins(cat);
r=await call('bounty-award',BOSS,{id:bid,handle:'cat'});ok(r.reward===100,'staff award a bounty');
ok((await coins(cat))===bCat+100,'bounty pays the winner');
r=await call('bounties',cat);ok(r.bounties.find(x=>x.id===bid).status==='done','bounty marked done');
ok((await call('bounty-award',BOSS,{id:bid,handle:'cat'})).status===400,'cannot award a done bounty twice');

// ----- kudos / karma -----
r=await call('messages/general',bob);const amyMsg=r.messages.find(m=>m.text==='hello everyone');
ok((await call('kudos',amy,{message:amyMsg.id})).status===400,'cannot thank your own message');
r=await call('kudos',bob,{message:amyMsg.id});ok(r.karma===1,'kudos raises karma');
ok((await call('kudos',bob,{message:amyMsg.id})).already,'one kudos per member per message');
ok((await call('karma/amy',cat)).karma===1,'karma by handle');
ok((await call('profile/amy',cat)).karma===1,'karma shows on the profile');

// ----- marketplace -----
await call('buy',amy,{item:'color-mint'}); // 50 coins
ok((await call('wallet',amy)).items.some(i=>i.id==='color-mint'&&i.owned),'amy owns the item');
r=await call('market-list',amy,{item:'color-mint',price:80});ok(r.id,'list an item for sale');const lid=r.id;
ok((await call('market-list',amy,{item:'frame-founder',price:10})).status===400,'cannot sell special items');
r=await call('market',bob);ok(r.listings.find(x=>x.id===lid&&x.price===80),'listing shows to others');
const sAmy=await coins(amy),sBob=await coins(bob);
r=await call('market-buy',bob,{id:lid});ok(r.item==='color-mint','buy from the market');
ok((await call('wallet',bob)).items.some(i=>i.id==='color-mint'&&i.owned),'buyer gets the item');
ok(!(await call('wallet',amy)).items.some(i=>i.id==='color-mint'&&i.owned),'seller gives up the item');
ok((await coins(bob))===sBob-80&&(await coins(amy))===sAmy+80,'coins move from buyer to seller');
ok((await call('market-buy',cat,{id:lid})).status===404,'a sold listing is gone');

// ----- guestbook likes -----
await call('guestbook-sign',bob,{handle:'amy',text:'nice profile!'});
r=await call('guestbook/amy',bob);const gid=(r.entries||[])[0]?.id;
ok(gid,'guestbook entry exists');
r=await call('guestbook-like',cat,{id:gid});ok(r.likes===1&&r.liked,'like a guestbook entry');
ok((await call('guestbook/amy',cat)).entries[0].likes===1,'guestbook list shows the like');
ok((await call('guestbook/amy',cat)).entries[0].liked===true,'guestbook list shows my like state');
r=await call('guestbook-like',cat,{id:gid});ok(r.likes===0&&!r.liked,'unlike toggles off');

// ----- spotlight -----
r=await call('spotlight',amy);ok('spotlight' in r,'spotlight endpoint responds');
r=await call('public-info',null);ok('spotlight' in r,'spotlight is in public info');

console.log(fails?('FAILURES: '+fails):'ALL PASS');process.exit(fails?1:0);
