const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const j=async(url,data)=>{const r=await fetch(url,data?{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(data)}:{});return {status:r.status,...await r.json().catch(()=>({}))};};
async function call(path,auth,data){const r=await fetch(B+path,{method:data?'POST':'GET',headers:{...(auth?.token?{Authorization:'Bearer '+auth.token}:{}),...(auth?.visit?{'X-Goop-Visit':auth.visit}:{}),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});return {status:r.status,...await r.json().catch(()=>({}))};}
// reviews
const game={source:'offline',name:'Snake'};
let r=await j(G+'/api/plays/review',{...game,voter:'v-reviewer0001',stars:5,text:'Great game!',label:'amy'});ok(r.average===5&&r.count===1&&r.mine.stars===5,'review saved');
await j(G+'/api/plays/review',{...game,voter:'v-reviewer0002',stars:2,text:'',label:'bob'});
r=await j(G+'/api/plays/reviews?source=offline&name=Snake&voter=v-reviewer0002');ok(r.average===3.5&&r.count===2&&r.reviews.length===1&&r.mine.stars===2,'average of 2, stars-only review not listed: '+r.average);
ok((await j(G+'/api/plays/review',{...game,voter:'v-reviewer0003',stars:9})).status===400,'bad stars refused');
ok((await j(G+'/api/plays/review',{...game,voter:'v-reviewer0003',stars:3,text:'this is shit'})).status===400,'word filter on review text');
r=await j(G+'/api/plays/review',{...game,voter:'v-reviewer0002',stars:0});ok(r.count===1,'removing a review');
// listening party
r=await j(G+'/api/party',{media:{type:'music',id:'dQw4w9WgXcQ',title:'A song',artist:'Someone'}});ok(r.id&&r.hostKey,'music listening party created');
r=await j(G+'/api/party/'+r.id);ok(r.media?.type==='music'&&r.media.id==='dQw4w9WgXcQ','follower gets the song');
ok((await j(G+'/api/party',{media:{type:'music',id:'bad'}})).status===400,'bad video id refused');
// listening presence
for(const n of ['amy','bob'])await call('signup',null,{name:n,password:pw});
const amy={token:(await call('signin',null,{name:'amy',password:pw})).token},bob={token:(await call('signin',null,{name:'bob',password:pw})).token};
await call('presence',amy,{playing:'',listening:'Song Title — Artist'});
r=await call('profile/amy',bob);ok(r.listening==='Song Title — Artist','profile shows Listening to: '+r.listening);
// ad earnings: members refused, not configured in tests
ok((await call('ad-earnings',amy)).status===403,'members cannot see ad earnings');
await call('signup',null,{name:'boss',password:pw});
const c=await call('signin',null,{name:'test-co-owner-key-0123456789'});const a=await call('signin',null,{name:'boss',password:pw,continuation:c.continuation});
{const res=await fetch(B+'visit-connection',{headers:{Authorization:'Bearer '+a.token,'X-Goop-Visit':a.visit}});await res.body.getReader().read();}
r=await call('ad-earnings',{token:a.token,visit:a.visit});ok(r.configured===false,'co-owner sees that ad earnings are not set up');
console.log('FAILURES:',fails);process.exit(fails?1:0);
