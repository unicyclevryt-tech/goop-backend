import http from 'node:http';
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
async function call(path,{token,visit,data}={}){const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),...(data===undefined?{}:{'Content-Type':'application/json'})},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
const post=(path,data)=>fetch(G+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
for(const name of ['amy','bob','moddy'])await call('signup',{data:{name,password:pw}});
const amy=(await call('signin',{data:{name:'amy',password:pw}})).token,bob=(await call('signin',{data:{name:'bob',password:pw}})).token;
const c=await call('signin',{data:{name:'test-moderator-key-0123456789'}});const a=await call('signin',{data:{name:'moddy',password:pw,continuation:c.continuation}});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+a.token,'X-Goop-Visit':a.visit}},r=>r.once('data',res)));const MOD={token:a.token,visit:a.visit};
// polls
let r=await call('messages/general',{token:amy,data:{poll:{question:'What should we play?',options:['Slope','Retro Bowl','2048']},nonce:nonce()}});ok(r.id,'poll posted');const pid=r.id;
r=await call('messages/general',{token:amy,data:{poll:{question:'One answer?',options:['only']},nonce:nonce()}});ok(r.status===400,'poll needs 2+ answers');
await call('vote',{token:bob,data:{room:'general',message:pid,choice:1}});await call('vote',{token:amy,data:{room:'general',message:pid,choice:1}});
let m=(await call('messages/general',{token:bob})).messages.find(x=>x.id===pid);ok(m.text==='Poll: What should we play?'&&m.poll.options[1].votes===2&&m.poll.mine===1,'votes counted: '+JSON.stringify(m.poll));
await call('vote',{token:bob,data:{room:'general',message:pid,choice:2}});m=(await call('messages/general',{token:bob})).messages.find(x=>x.id===pid);ok(m.poll.options[1].votes===1&&m.poll.options[2].votes===1&&m.poll.mine===2,'changing vote moves it');
await call('vote',{token:bob,data:{room:'general',message:pid,choice:2}});m=(await call('messages/general',{token:bob})).messages.find(x=>x.id===pid);ok(m.poll.mine===null,'voting again takes it back');
// pins
r=await call('messages/general',{token:bob,data:{text:'Rules: be nice',nonce:nonce()}});const rid=r.id;
r=await call('pin',{token:amy,data:{room:'general',message:rid}});ok(r.status===403,'regular member cannot pin');
r=await call('pin',{...MOD,data:{room:'general',message:rid}});ok(r.pinned===true,'moderator pins');
r=await call('pins/general',{token:bob});ok(r.pins?.[0]?.text==='Rules: be nice'&&r.pins[0].pinnedBy==='moddy','pinned list');
m=(await call('messages/general',{token:bob})).messages.find(x=>x.id===rid);ok(m.pinned===true,'message marked pinned');
await call('pin',{...MOD,data:{room:'general',message:rid,pinned:false}});r=await call('pins/general',{token:bob});ok(r.pins.length===0,'unpinned');
// profiles
r=await call('profile',{token:amy,data:{bio:'I like Slope 🎮'}});ok(r.user,'bio saved');
r=await call('profile/amy',{token:bob});ok(r.bio==='I like Slope 🎮'&&r.joined>0&&r.handle==='amy','profile card: '+JSON.stringify(r));
r=await call('profile',{token:amy,data:{bio:'fuk'}});ok(r.status===400,'bio filtered');
// unread
await call('read',{token:bob,data:{room:'general'}});
let h=await call('home',{token:bob});ok(!h.unread.general,'nothing unread after reading');
await call('read',{token:amy,data:{room:'general'}});await call('messages/general',{token:amy,data:{text:'new one',nonce:nonce()}});await call('messages/general',{token:amy,data:{text:'new two',nonce:nonce()}});
h=await call('home',{token:bob});ok(h.unread.general===2,'two unread: '+JSON.stringify(h.unread));
h=await call('home',{token:amy});ok(!h.unread.general||h.unread.general<3,'own messages do not count');
// ratings + broken + hidden
const g={source:'ugs',name:'Slope'};
r=await (await post('/api/plays/rate',{...g,voter:'visitor-aaaaaaa1',vote:1})).json();ok(r.up===1,'thumbs up');
await post('/api/plays/rate',{...g,voter:'visitor-aaaaaaa2',vote:-1});r=await (await fetch(G+'/api/plays/rating?source=ugs&name=Slope&voter=visitor-aaaaaaa1')).json();ok(r.up===1&&r.down===1&&r.mine===1,'rating with mine: '+JSON.stringify(r));
await post('/api/plays/rate',{...g,voter:'visitor-aaaaaaa1',vote:1});r=await (await fetch(G+'/api/plays/rating?source=ugs&name=Slope')).json();ok(r.up===1,'same visitor counts once');
for(const v of ['b1','b2'])await post('/api/plays/broken',{source:'ugs',name:'Dead Game',voter:'visitor-broken-'+v});
r=await (await fetch(G+'/api/plays/hidden')).json();ok(!r.games.length,'2 reports: not hidden yet');
await post('/api/plays/broken',{source:'ugs',name:'Dead Game',voter:'visitor-broken-b3'});await new Promise(r=>setTimeout(r,50));
r=await (await fetch(G+'/api/plays/hidden')).json();ok(r.games.some(x=>x.name==='Dead Game'),'3 reports: hidden');
// party
r=await (await post('/api/party',{media:{type:'tv',id:1396,season:1,episode:2,title:'Breaking Bad'}})).json();ok(r.id&&r.hostKey,'party created');const P=r;
let s=await post('/api/party/'+P.id,{hostKey:'wrong',t:5,playing:true});ok(s.status===403,'only host updates');
s=await post('/api/party/'+P.id,{hostKey:P.hostKey,t:42.5,playing:true});ok(s.status===204,'host updates');
r=await (await fetch(G+'/api/party/'+P.id)).json();ok(r.t===42.5&&r.playing&&r.media.episode===2,'follower reads state');
r=await fetch(G+'/api/party/zzzzzzzz');ok(r.status===404,'unknown party');
// status (movies points at a dead port, so a request through it fails)
await fetch(G+'/movies/api/x').catch(()=>{});r=await (await fetch(G+'/api/public-status')).json();ok(r.services.movies.state==='down'&&r.services.music.state==='unknown','status: '+JSON.stringify(r.services.movies)+' music '+r.services.music.state);
console.log("FAILURES:",fails);process.exit(fails?1:0);
