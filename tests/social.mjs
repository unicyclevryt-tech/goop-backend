const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,auth,data){const r=await fetch(B+path,{method:data?'POST':'GET',headers:{...(auth?.token?{Authorization:'Bearer '+auth.token}:{}),...(auth?.visit?{'X-Goop-Visit':auth.visit}:{}),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});return {status:r.status,...await r.json().catch(()=>({}))};}
const nonce=()=>('n-'+Date.now()+Math.random()).replace('.','').padEnd(24,'x').slice(0,40);
for(const n of ['amy','bob','boss'])await call('signup',null,{name:n,password:pw});
const amy={token:(await call('signin',null,{name:'amy',password:pw})).token},bob={token:(await call('signin',null,{name:'bob',password:pw})).token};
const c=await call('signin',null,{name:'test-co-owner-key-0123456789'});const a=await call('signin',null,{name:'boss',password:pw,continuation:c.continuation});
await new Promise(res=>require_get(B+'visit-connection',{Authorization:'Bearer '+a.token,'X-Goop-Visit':a.visit},res));const BOSS={token:a.token,visit:a.visit};
async function require_get(url,headers,done){const r=await fetch(url,{headers});const rd=r.body.getReader();await rd.read();done();}
let r;
// clubs
r=await call('club-create',bob,{name:'Chess Club',emoji:'♟️',about:'We play chess'});ok(r.id,'club created');const cid=r.id;
ok((await call('club-create',amy,{name:'chess club'})).status===409,'duplicate name refused');
ok((await call('club-post',amy,{club:cid,text:'hi'})).status===403,'must join to post');
await call('club-join',amy,{club:cid});r=await call('club-post',amy,{club:cid,text:'Hello club!'});ok(r.id,'member posts');
r=await call('club/'+cid,amy);ok(r.club.members===2&&r.posts[0].text==='Hello club!'&&r.posts[0].canDelete,'club page shows members and posts');
r=await call('clubs',amy);ok(r.clubs[0].name==='Chess Club'&&r.clubs[0].mine,'club list');
ok((await call('club-join',bob,{club:cid,leave:true})).status===400,'owner cannot leave');
// reminders
r=await call('remind',amy,{minutes:1,text:'drink water'});ok(r.at>Date.now(),'reminder set');
ok((await call('remind',amy,{minutes:0,text:'x'})).status===400,'bad time refused');
r=await call('reminders',amy);ok(r.upcoming.length===1&&r.due.length===0,'reminder upcoming, not due yet');
// guestbook
r=await call('guestbook-sign',bob,{handle:'amy',text:'Nice profile!'});ok(r.status===200,'signs a guestbook');
r=await call('guestbook/amy',amy);ok(r.entries[0].text==='Nice profile!'&&r.entries[0].canDelete,'owner sees entry and can delete it');
r=await call('guestbook/amy',BOSS);ok(r.entries[0].canDelete,'staff can delete');
// ban appeals
r=await call('moderate-member',BOSS,{action:'ban',handle:'bob',days:3});ok(r.status===200,'boss bans bob: '+(r.error||''));
ok((await call('signin',null,{name:'bob',password:pw})).status===403,'bob is banned');
ok((await call('appeal',null,{name:'bob',password:'wrong password here!!'})).status===401,'appeal needs the right password');
r=await call('appeal',null,{name:'bob',password:pw});ok(r.banned&&r.appeal===null,'bob sees he is banned');
r=await call('appeal',null,{name:'bob',password:pw,text:'Sorry, I will follow the rules.'});ok(r.sent,'appeal sent');
ok((await call('appeal',null,{name:'bob',password:pw,text:'again'})).status===409,'only one open appeal');
ok((await call('appeals',amy)).status===403,'members cannot see appeals');
r=await call('appeals',BOSS);ok(r.appeals[0].handle==='bob'&&r.appeals[0].status==='open','staff sees appeal');
await call('appeal-decide',BOSS,{id:r.appeals[0].id,accept:true,reply:'OK, welcome back.'});
ok((await call('signin',null,{name:'bob',password:pw})).token,'accepted appeal lifts the ban');
r=await call('appeal',null,{name:'bob',password:pw});ok(!r.banned&&r.appeal.status==='accepted'&&r.appeal.reply==='OK, welcome back.','bob sees the answer');
// spam shield
for(let i=0;i<3;i++)r=await call('messages/general',amy,{text:'buy cheap stuff',nonce:nonce()});
r=await call('messages/general',amy,{text:'buy cheap stuff',nonce:nonce()});ok(r.status===429&&/Spam shield/.test(r.error),'4th copy-paste blocked: '+r.error);
r=await call('messages/general',amy,{text:'something else',nonce:nonce()});ok(r.status===429,'cooldown applies to the next message too');
bob.token=(await call('signin',null,{name:'bob',password:pw})).token;r=await call('messages/general',bob,{text:'hey @a @b @c @d @e @f @g',nonce:nonce()});ok(r.status===400&&/mentions/.test(r.error),'mass mention blocked');
console.log('FAILURES:',fails);process.exit(fails?1:0);
