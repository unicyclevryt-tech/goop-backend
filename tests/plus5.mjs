import http from 'node:http';
// Cloud saves, tips, difficulty votes, paid game reports, showcase, song of the day, study rooms, pixel board,
// caption contest, friend suggestions and friends' movie ratings.
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const name of ['amy','bob','cat','own'])await call('signup',null,{name,password:pw});
const T={};for(const name of ['amy','bob','cat'])T[name]=(await call('signin',null,{name,password:pw})).token;
const c=await call('signin',null,{name:'test-owner-key-01234567890123'});const o=await call('signin',null,{name:'own',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+o.token,'X-Goop-Visit':o.visit}},r=>r.once('data',res)));
const OWN={token:o.token,visit:o.visit};const {amy,bob,cat}=T;let r;
const game='gn-math|Some Game';
// ----- cloud saves -----
r=await call('cloud-save',amy,{game,slot:0,kind:'storage',data:JSON.stringify({level:'7',coins:'120'})});ok(r.time>0,'save a game’s storage to the cloud');
r=await call('cloud-save',amy,{game,slot:1,kind:'state',data:Buffer.alloc(3000,9).toString('base64')});ok(r.time>0,'save an emulator state');
r=await call('cloud-list',amy,{game});ok(r.slots?.length===2&&r.used>0,'list cloud slots');
r=await call('cloud-load',amy,{game,slot:0});ok(JSON.parse(r.data).level==='7'&&r.kind==='storage','load it back');
r=await call('cloud-load',bob,{game,slot:0});ok(r.status===404,'other people cannot see your saves');
r=await call('cloud-save',amy,{game,slot:5,kind:'storage',data:'{}'});ok(r.status===400,'only 3 slots');
r=await call('cloud-save',amy,{game,slot:2,kind:'storage',data:'[1,2]'});ok(r.status===400,'storage must be an object');
r=await call('cloud-save',amy,{game,slot:2,kind:'state',data:'x'.repeat(1_600_000)});ok(r.status===413,'too big is refused: '+r.status);
r=await call('cloud-delete',amy,{game,slot:1});r=await call('cloud-list',amy,{game});ok(r.slots.length===1,'delete a slot');
// ----- tips -----
r=await call('tip-add',amy,{game,text:'Jump twice on the third level to find the secret door.'});ok(r.id,'post a tip');const tip=r.id;
r=await call('tip-add',bob,{game,text:'short'});ok(r.status===400,'too short tip refused');
r=await call('tip-vote',amy,{id:tip,v:1});ok(r.status===400,'cannot upvote your own tip');
await call('tip-vote',bob,{id:tip,v:1});await call('tip-vote',cat,{id:tip,v:1});
r=await call('game-tips',bob,{game});ok(r.tips?.[0]?.score===2&&r.tips[0].vote===1&&!r.tips[0].mine,'tips list with score and my vote');
r=await call('tip-delete',bob,{id:tip});ok(r.status===403,'cannot delete someone else’s tip');
r=await call('tip-delete',amy,{id:tip});ok(r.ok,'delete my tip');
// ----- difficulty -----
await call('difficulty-vote',amy,{game,v:5});r=await call('difficulty-vote',bob,{game,v:3});ok(r.avg===4&&r.n===2,'difficulty average');
r=await call('difficulty-all',cat);ok(r.games?.[game]?.[0]===4,'difficulty for every game');
r=await call('difficulty-vote',cat,{game,v:9});ok(r.status===400,'out of range refused');
// ----- paid game reports -----
await call('game-report',amy,{game:{source:'gnmath',name:'Broken One'},detail:'black screen'});
await call('game-report',bob,{game:{source:'gnmath',name:'Broken One'},detail:'does not load'});
r=await call('game-reports',OWN);const rep=r.reports?.find(x=>x.title==='Broken One');ok(rep,'reports listed for the owner '+(r.error||''));
const before=(await call('wallet',amy)).coins;
r=await call('game-report-confirm',amy,{id:rep?.id});ok(r.status===403,'members cannot confirm reports');
r=await call('game-report-confirm',OWN,{id:rep?.id});ok(r.paid===2,'confirming pays both reporters');
const after=(await call('wallet',amy)).coins;ok(after-before>=25,'reporter got coins: '+before+' -> '+after);
// ----- showcase -----
r=await call('showcase-plus',amy,{games:['Snake','2048'],movie:'Spirited Away',hours:{Snake:120},total:400});ok(r.ok,'save showcase extras');
r=await call('profile/amy',bob);ok(r.showcasePlus?.games?.[0]==='Snake'&&r.showcasePlus.movie==='Spirited Away'&&r.showcasePlus.total===400,'showcase extras on the profile');
// ----- song of the day -----
r=await call('song-today',amy,{});ok(r.song===null,'no song before anyone nominates');
await call('song-nominate',amy,{title:'Test Song',artist:'Test Artist',videoId:'abcdefghijk'});await call('song-nominate',bob,{title:'test song',artist:'test artist'});
r=await call('song-today',cat,{});ok(r.song?.title==='Test Song'&&r.song.videoId==='abcdefghijk','song of the day picked from nominations');
await call('song-rate',amy,{stars:5});await call('song-rate',bob,{stars:3});r=await call('song-today',amy,{});ok(r.avg===4&&r.n===2&&r.mine===5&&r.week.length===1,'ratings and weekly playlist');
// ----- study rooms -----
r=await call('study-create',amy,{name:'Bio test',focus:25,rest:5});ok(/^[A-Z0-9]{5}$/.test(r.code)&&r.phase==='focus'&&r.members.length===1,'create a study room');const code=r.code;
r=await call('study-join',bob,{code});ok(r.members.length===2,'join it');
r=await call('study-say',bob,{code,text:'hi'});ok(r.status===409,'chat is quiet during focus time');
r=await call('study-status',bob,{code,status:'break'});ok(r.members.find(m=>m.me).status==='break','set my status');
r=await call('study/'+code,amy);ok(r.name==='Bio test'&&r.left>0,'room view with timer');
await call('study-leave',bob,{code});r=await call('study/'+code,amy);ok(r.members.length===1,'leave');
// ----- pixel board -----
r=await call('pixels',amy);ok(r.size===64&&r.data.length===4096&&r.palette.length>8,'pixel board loads');const v0=r.version;
r=await call('pixel',amy,{x:3,y:4,c:6});ok(r.wait>0,'place a pixel');
r=await call('pixel',amy,{x:5,y:4,c:6});ok(r.status===429,'cooldown between pixels');
r=await call('pixels/'+v0,bob);ok(r.changes?.length===1&&r.changes[0][0]===4*64+3,'changes since a version');
r=await call('pixels',bob);ok(r.data[4*64+3]==='6','board shows the pixel');
// ----- caption contest (no picture without internet; staff can set one) -----
r=await call('caption-image',amy,{image:'data:image/png;base64,iVBORw0KGgo='});ok(r.status===403,'members cannot set the picture');
r=await call('caption-image',OWN,{image:'data:image/png;base64,iVBORw0KGgo='});ok(r.ok,'owner sets the picture');
await call('caption-add',amy,{text:'When the code finally compiles'});await call('caption-add',bob,{text:'Me on Monday'});
r=await call('caption',cat,{});const capA=r.captions.find(x=>x.label==='amy');ok(r.image&&r.captions.length===2,'captions listed');
r=await call('caption-vote',amy,{id:capA.id});ok(r.status===400,'cannot vote for yourself');
await call('caption-vote',cat,{id:capA.id});r=await call('caption',cat,{});ok(r.captions[0].votes===1&&r.myVote===capA.id,'vote counted');
// ----- friend suggestions -----
r=await call('club-create',amy,{name:'Chess Club'});const club=r.id;if(club)await call('club-join',cat,{club});
r=await call('friend-suggestions',cat);ok(r.people?.some(p=>p.handle==='amy'&&p.reasons[0].includes('Chess Club')),'friend suggestions from shared clubs: '+JSON.stringify(r.people||r.error).slice(0,160));
// ----- movie ratings -----
await call('friend',amy,{handle:'bob'});await call('friend',bob,{handle:'amy',op:'accept'});
await call('movie-rate',bob,{id:'550',kind:'movie',title:'Fight Club',stars:4});await call('movie-rate',cat,{id:'550',kind:'movie',title:'Fight Club',stars:2});
r=await call('movie-ratings',amy,{id:'550',kind:'movie'});ok(r.avg===3&&r.n===2,'movie average');
ok(r.friends?.length===1&&r.friends[0].handle==='bob'&&r.friends[0].stars===4,'only friends’ ratings listed: '+JSON.stringify(r.friends));
console.log(fails?'FAILURES: '+fails:'ALL PASSED');process.exit(fails?1:0);
