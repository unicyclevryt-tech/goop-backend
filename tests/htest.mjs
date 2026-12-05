import http from 'node:http';
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,a={},data){const r=await fetch(B+path,{method:data?'POST':'GET',headers:{...(a.token?{Authorization:'Bearer '+a.token}:{}),...(a.visit?{'X-Goop-Visit':a.visit}:{}),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const n of ['amy','boss'])await call('signup',{},{name:n,password:pw});
const amy={token:(await call('signin',{},{name:'amy',password:pw})).token};
const c=await call('signin',{},{name:'test-co-owner-key-0123456789'});const a=await call('signin',{},{name:'boss',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+a.token,'X-Goop-Visit':a.visit}},r=>r.once('data',res)));const BOSS={token:a.token,visit:a.visit};
let r=await call('event',amy,{title:'x',starts:Date.now()+3600000});ok(r.status===403,'members cannot create events');
r=await call('event',BOSS,{title:'Movie night',details:'Watching a classic',starts:Date.now()+86400000});ok(r.id,'staff creates event');const ev=r.id;
await call('event-rsvp',amy,{event:ev});r=await call('events',amy);ok(r.events[0]?.going===1&&r.events[0].mine===true,'RSVP counted');
r=await call('collections',BOSS,{collections:[{name:'Best for 2 players',games:[{name:'Basketball Stars'},{source:'ugs',name:'Slope'}]}]});ok(r.collections?.[0]?.games.length===2,'collections saved');
r=await (await fetch(B+'public-info')).json();ok(r.events?.[0]?.title==='Movie night'&&r.collections?.[0]?.name==='Best for 2 players','public info has events and collections');
r=await fetch(G+'/api/game-request',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({name:'Retro Bowl College',link:'https://example.com/game'})});ok(r.status===200,'anyone can request a game');
r=await fetch(G+'/api/game-request',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({name:'fuck this'})});ok(r.status===400,'request filtered');
r=await call('game-requests',BOSS);ok(r.requests?.[0]?.name==='Retro Bowl College','staff sees requests');
await call('game-request',BOSS,{id:r.requests[0].id,status:'done'});r=await call('game-requests',BOSS);ok(r.requests[0].status==='done','mark done');
r=await call('game-requests',amy);ok(r.status===403,'members cannot see requests');
// parties
let pr=await (await fetch(G+'/api/party',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({media:{type:'movie',id:603,title:'The Matrix'},listed:true,host:'amy'})})).json();
await fetch(G+'/api/party',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({media:{type:'movie',id:604,title:'Secret'}})});
r=await (await fetch(G+'/api/party')).json();ok(r.parties.length===1&&r.parties[0].title==='The Matrix'&&r.parties[0].host==='amy','only listed parties shown');
r=await call('goop-command',amy,{args:'events'});ok(/Movie night/.test(r.answer||''),'/goop events answers: '+String(r.answer).slice(0,60));
r=await call('goop-command',{},{args:'link'});ok(r.status===401,'/goop needs sign-in');
console.log('FAILURES:',fails);process.exit(fails?1:0);
