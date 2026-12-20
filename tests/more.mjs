import http from 'node:http';
// Save backups, read-receipt switch, tournaments with brackets, the daily wheel, profile themes, trades between friends,
// the coin leaderboard, club emoji, scheduled messages, movie nights, the radio, manga reading lists and staff analytics.
// Start the gateway with GOOP_SCHEDULE_SWEEP=500 GOOP_SCHEDULE_MIN=1000.
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const name of ['amy','bob','cat','dan','boss'])await call('signup',null,{name,password:pw});
const T={};for(const name of ['amy','bob','cat','dan'])T[name]=(await call('signin',null,{name,password:pw})).token;
const ids={};for(const name of ['amy','bob','cat','dan'])ids[name]=(await call('home',T[name])).user.id;
const c=await call('signin',null,{name:'test-co-owner-key-0123456789'});const b=await call('signin',null,{name:'boss',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+b.token,'X-Goop-Visit':b.visit}},r=>r.once('data',res)));
const BOSS={token:b.token,visit:b.visit};const {amy,bob,cat,dan}=T;
let r;
// ----- save backups -----
ok((await call('save-backup',amy)).data===null,'no backup yet');
r=await call('save-backup',amy,{data:JSON.stringify({'goop-2048-best':'2048',stats:{plays:3}})});ok(r.time>0,'backup saved');
r=await call('save-backup',amy);ok(JSON.parse(r.data)['goop-2048-best']==='2048','backup restored');
ok((await call('save-backup',amy,{data:'not json'})).status===400,'backup must be JSON');
ok((await call('save-backup',amy,{data:JSON.stringify({x:'y'.repeat(410000)})})).status===413,'backup size limit');
// ----- read receipts switch -----
await call('messages/general',amy,{text:'anyone here?',nonce:nonce()});await call('read',bob,{room:'general'});
ok((await call('messages/general',amy)).seenBy?.includes('bob'),'seen by shows');
ok((await call('prefs',bob,{receipts:'off'})).receipts==='off','bob turns receipts off');
ok(!(await call('messages/general',amy)).seenBy?.includes('bob'),'bob no longer shows as seen');
ok((await call('prefs',bob)).receipts==='off','preference saved');
await call('prefs',bob,{receipts:'on'});await call('prefs',amy,{receipts:'off'});
ok(!(await call('messages/general',amy)).seenBy?.length,'with receipts off you do not see who saw yours');
await call('prefs',amy,{receipts:'on'});
// ----- tournaments -----
ok((await call('tournament-create',amy,{name:'Chess cup',game:'golf',size:4})).status===400,'unknown game refused');
r=await call('tournament-create',amy,{name:'Chess cup',game:'chess',size:4});ok(r.id,'tournament created');const tid=r.id;
ok((await call('tournament-create',amy,{name:'Another',game:'chess',size:4})).status===409,'one open tournament each');
ok((await call('tournament-start',bob,{id:tid})).status===403,'only the host starts it');
for(const t of [bob,cat,dan])await call('tournament-join',t,{id:tid});
ok((await call('tournament-join',BOSS,{id:tid})).status===409,'full at 4');
ok((await call('tournament-start',amy,{id:tid})).ok,'started');
let list=(await call('tournaments',bob)).tournaments.find(x=>x.id===tid);
ok(list.status==='running'&&list.bracket.length===2&&list.bracket[0].length===2&&list.players.length===4,'bracket built: 2 rounds');
const tok={[ids.amy]:amy,[ids.bob]:bob,[ids.cat]:cat,[ids.dan]:dan};
// round 1: the loser (b) says the winner is a
for(const [i,m] of list.bracket[0].entries()){r=await call('tournament-report',tok[m.b],{id:tid,round:0,match:i,winner:m.a});ok(r.ok,'loser reports match '+(i+1));}
ok((await call('tournament-report',tok[list.bracket[0][0].a],{id:tid,round:0,match:0,winner:list.bracket[0][0].a})).status===409,'cannot report twice');
list=(await call('tournaments',bob)).tournaments.find(x=>x.id===tid);const fin=list.bracket[1][0];
ok(fin.a===list.bracket[0][0].a&&fin.b===list.bracket[0][1].a,'winners move to the final');
const champ=fin.a,runner=fin.b,before=(await call('wallet',tok[champ])).coins,beforeR=(await call('wallet',tok[runner])).coins;
r=await call('tournament-report',tok[champ],{id:tid,round:1,match:0,winner:champ});ok(r.pending,'a winner claiming needs the other player to agree');
r=await call('tournament-report',tok[runner],{id:tid,round:1,match:0,winner:champ});ok(r.done&&r.winner===champ,'final decided');
list=(await call('tournaments',bob)).tournaments.find(x=>x.id===tid);ok(list.status==='done'&&list.winner,'tournament finished: '+list.winner);
ok((await call('wallet',tok[champ])).coins===before+150&&(await call('wallet',tok[runner])).coins===beforeR+50,'prizes paid: 150 and 50');
// ----- daily wheel -----
r=await call('wheel',cat);ok(r.spunToday===false&&r.segments.length===7,'wheel ready');
r=await call('wheel',cat,{});ok(r.prize&&(r.prize.coins>0||r.prize.item)&&r.index>=0,'spun: '+JSON.stringify(r.prize));
ok((await call('wheel',cat,{})).status===409,'one spin a day');
ok((await call('wheel',cat)).spunToday===true,'spin remembered');
// ----- profile themes -----
const wallet=await call('wallet',tok[champ]);ok(wallet.items.filter(i=>i.kind==='theme'&&!i.id.startsWith('anim-')).length===7&&wallet.items.filter(i=>i.id.startsWith('anim-')).length===6,'themes in the shop (still and animated)');
ok((await call('equip',tok[champ],{item:'theme-gold'})).status===403,'level theme locked');
ok((await call('buy',tok[champ],{item:'theme-forest'})).owned,'theme bought');
ok((await call('equip',tok[champ],{item:'theme-forest'})).equipped==='theme-forest','theme on');
await call('messages/general',tok[champ],{text:'nice theme huh',nonce:nonce()});
r=await call('messages/general',amy);ok(r.looks?.[champ]?.cosmetic?.theme?.includes('gradient'),'theme sent with chat looks');
ok((await call('wallet',tok[champ])).items.find(i=>i.id==='theme-forest').equipped,'shown as equipped');
// ----- trades between friends -----
const other=[ids.amy,ids.bob,ids.cat,ids.dan].find(x=>x!==champ&&x!==runner),runnerName=Object.keys(ids).find(k=>ids[k]===runner),otherName=Object.keys(ids).find(k=>ids[k]===other);
ok((await call('buy',tok[runner],{item:'color-mint'})).owned,'runner-up buys an item');
ok((await call('trade-offer',tok[runner],{to:otherName,give:'color-mint'})).status===403,'only friends can trade');
await call('friend',tok[runner],{handle:otherName});await call('friend',tok[other],{handle:runnerName,op:'accept'});
ok((await call('trade-offer',tok[runner],{to:otherName,give:'badge-goop'})).status===400,'level rewards cannot be traded');
ok((await call('trade-offer',tok[runner],{to:otherName,give:'color-gold'})).status===400,'cannot trade what you do not own');
await call('equip',tok[runner],{item:'color-mint'});
r=await call('trade-offer',tok[runner],{to:otherName,give:'color-mint'});ok(r.id,'offer sent');const offer=r.id;
r=await call('trades',tok[other]);ok(r.incoming[0]?.give.name==='Mint name'&&r.incoming[0].status==='open','offer shown to friend');
ok((await call('trade-answer',tok[runner],{id:offer,accept:true})).status===403,'sender cannot accept their own');
ok((await call('trade-answer',tok[other],{id:offer,accept:true})).ok,'offer accepted');
let w=await call('wallet',tok[other]);ok(w.items.find(i=>i.id==='color-mint').owned,'friend owns it now');
w=await call('wallet',tok[runner]);ok(!w.items.find(i=>i.id==='color-mint').owned&&!w.items.find(i=>i.id==='color-mint').equipped,'and it left the sender, unequipped');
r=await call('trade-offer',tok[other],{to:runnerName,give:'color-mint',coins:999999});ok(r.status===400,'cannot add coins you do not have');
// ----- coin leaderboard and richest badge -----
r=await call('coin-leaderboard',amy);ok(r.top[0]&&r.top[0].coins>=r.top.at(-1).coins&&r.me.rank>=1,'coin leaderboard');
const richest=r.top[0];ok(richest.richest&&r.richest===richest.label,'richest player marked: '+r.richest);
r=await call('profile/'+richest.handle,amy);ok(r.badges?.includes('Richest player this week'),'richest badge on the profile');
// ----- club emoji -----
r=await call('club-create',bob,{name:'Chess Club',about:'We play chess'});const cid=r.id;
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
ok((await call('club-emoji',amy,{club:cid,name:'knight',image:png})).status===403,'only the club owner adds emoji');
r=await call('club-emoji',bob,{club:cid,name:'knight',image:png});ok(r.name==='chessclu_knight','club emoji added: '+r.name);
ok((await call('emojis',amy)).emojis.includes('chessclu_knight'),'everyone sees club emoji');
ok((await call('club-emoji/'+cid,amy)).emojis.includes('chessclu_knight'),'club emoji list');
ok((await call('club-emoji',bob,{club:cid,name:'knight',remove:true})).name,'removed');ok(!(await call('emojis',amy)).emojis.includes('chessclu_knight'),'gone after removal');
// ----- scheduled messages -----
ok((await call('schedule-message',amy,{room:'general',text:'too soon',at:Date.now()})).status===400,'must be in the future');
r=await call('schedule-message',amy,{room:'general',text:'sent later!',at:Date.now()+1500});ok(r.id,'message scheduled');
ok((await call('scheduled',amy)).scheduled[0]?.where==='#general','listed with where it goes');
const gone=await call('schedule-message',amy,{room:'general',text:'never',at:Date.now()+60000});await call('schedule-cancel',amy,{id:gone.id});
await wait(3000);
r=await call('messages/general',bob);ok(r.messages.some(m=>m.text==='sent later!'&&m.label==='amy'),'scheduled message sent by the server');
ok(!r.messages.some(m=>m.text==='never'),'cancelled one not sent');ok(!(await call('scheduled',amy)).scheduled.length,'nothing left scheduled');
// ----- movie nights -----
ok((await call('movie-night',amy,{title:'Shrek',starts:Date.now()+3600000})).status===403,'members cannot schedule movie nights');
r=await call('movie-night',BOSS,{title:'Shrek',details:'Bring snacks',starts:Date.now()+3600000,link:'Shrek (2001)'});ok(r.id,'movie night scheduled');const mn=r.id;
r=await call('movie-night-rsvp',amy,{event:mn});ok(r.going&&r.reminder>Date.now(),'RSVP sets a reminder');
r=await call('reminders',amy);ok(r.upcoming.some(x=>x.text==='Movie night: Shrek starts in 10 minutes'),'reminder waiting');
r=await call('movie-nights',amy);ok(r.nights[0]?.going===2&&r.nights[0].mine&&r.nights[0].link==='Shrek (2001)','movie night calendar');
ok((await call('events',amy)).events.some(e=>e.id===mn),'also shown with events');
await call('movie-night-rsvp',amy,{event:mn,going:false});ok(!(await call('reminders',amy)).upcoming.some(x=>x.text.includes('Shrek')),'reminder removed on cancel');
// ----- radio -----
r=await call('radio',amy);ok(r.now===null&&Array.isArray(r.queue),'radio quiet at first');
ok((await call('radio-request',amy,{videoId:'nope',title:'x'})).status===400,'needs a real video');
r=await call('radio-request',amy,{videoId:'dQw4w9WgXcQ',title:'Song one',artist:'Someone'});ok(r.now?.title==='Song one'&&r.now.startedAt>0,'first request plays right away');
r=await call('radio-request',bob,{videoId:'9bZkp7q19f0',title:'Song two'});ok(r.queue.length===1&&r.queue[0].title==='Song two','second waits in the queue');
ok((await call('radio-request',cat,{videoId:'dQw4w9WgXcQ',title:'dupe'})).status===409,'no duplicates');
await call('radio-duration',cat,{id:r.now.id,duration:212});ok((await call('radio',cat)).now.duration===212,'song length learned from listeners');
r=await call('radio-skip',cat,{id:r.now.id});ok(r.now.title==='Song one'&&r.skipVotes===1,'one listener vote does not skip');
r=await call('radio-skip',amy,{id:r.now.id});ok(r.now.title==='Song two'&&r.history[0].title==='Song one','requester can skip their own song');
// ----- manga reading lists -----
r=await call('manga-list-share',amy,{name:'Starter pack',items:[{id:'one-piece',title:'One Piece',bad:{x:1}},{id:'naruto',title:'Naruto'}]});ok(/^[a-f0-9]{8}$/.test(r.code),'reading list shared');
const ml=await (await fetch(G+'/api/manga-list/'+r.code)).json();ok(ml.name==='Starter pack'&&ml.items.length===2&&!('bad' in ml.items[0])&&ml.by==='amy','anyone can open a reading list');
ok((await fetch(G+'/api/manga-list/00000000')).status===404,'unknown reading list code');
// ----- staff analytics -----
ok((await call('analytics',amy)).status===403,'members cannot see analytics');
r=await call('analytics',BOSS);ok(r.hours?.length===24&&r.days?.length===14,'analytics shape');
const td=r.days.at(-1);ok(td.msgs>=3&&td.joins>=5&&r.members>=5&&r.activeToday>=1,'counts today: '+JSON.stringify(td));
console.log('FAILURES: '+fails);process.exit(fails?1:0);
