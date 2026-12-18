import http from 'node:http';
// Chat upgrades: voice messages, group DMs, channel categories, pings for notifications, link previews and GIF search.
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';let n=0;const nonce=()=>('n-'+Date.now()+'-'+(n++)).padEnd(24,'x');
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const name of ['amy','bob','cat','dan','boss'])await call('signup',null,{name,password:pw});
const T={};for(const name of ['amy','bob','cat','dan'])T[name]=(await call('signin',null,{name,password:pw})).token;
const c=await call('signin',null,{name:'test-co-owner-key-0123456789'});const b=await call('signin',null,{name:'boss',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+b.token,'X-Goop-Visit':b.visit}},r=>r.once('data',res)));
const BOSS={token:b.token,visit:b.visit};const {amy,bob,cat,dan}=T;
let r;
// ----- voice messages -----
const webm=Buffer.concat([Buffer.from([0x1a,0x45,0xdf,0xa3]),Buffer.alloc(600,7)]).toString('base64');
r=await call('messages/general',amy,{voice:'data:audio/webm;codecs=opus;base64,'+webm,secs:4,nonce:nonce()});ok(r.status===200&&r.id,'send a voice message: '+r.status+' '+(r.error||''));
const voiceId=r.id;
r=await call('messages/general',bob);const vm=r.messages.find(m=>m.id===voiceId);ok(vm&&vm.voice===true&&vm.voiceSecs===4&&vm.text==='','voice message listed with its length');
r=await call('audio/'+voiceId,bob);ok(r.src?.startsWith('data:audio/webm;base64,')&&r.secs===4,'play it back');
r=await call('messages/general',amy,{voice:'data:audio/webm;base64,'+Buffer.alloc(800,1).toString('base64'),nonce:nonce()});ok(r.status===400,'not really audio is refused');
r=await call('messages/general',amy,{voice:'data:audio/webm;base64,'+Buffer.concat([Buffer.from([0x1a,0x45,0xdf,0xa3]),Buffer.alloc(440000)]).toString('base64'),nonce:nonce()});ok(r.status===413||r.status===400,'too long is refused: '+r.status);
// ----- group DMs -----
r=await call('group-create',amy,{name:'Study crew',members:['bob','@cat']});ok(r.id?.startsWith('grp-')&&r.name==='Study crew','create a group');
const grp=r.id;
r=await call('home',bob);ok(r.groups?.some(g=>g.id===grp&&g.members.length===3),'group shows up for members');
r=await call('home',dan);ok(!r.groups?.some(g=>g.id===grp),'not for others');
r=await call('messages/'+grp,bob,{text:'hi group @amy',nonce:nonce()});ok(r.id,'members can post');
r=await call('messages/'+grp,dan);ok(r.status===404,'others cannot read it');
r=await call('messages/'+grp,dan,{text:'let me in',nonce:nonce()});ok(r.status===404,'others cannot post');
r=await call('messages/'+grp,cat);ok(r.messages.some(m=>m.uid==='goop-bot'&&m.text.includes('started the group'))&&r.messages.some(m=>m.text==='hi group @amy'),'members see the history');
r=await call('group-add',cat,{id:grp,handle:'dan'});ok(r.ok,'members can add people');
r=await call('messages/'+grp,dan);ok(r.messages?.length>=3,'new member can read');
r=await call('group-rename',dan,{id:grp,name:'Homework help'});ok(r.ok,'rename');
r=await call('groups',amy);ok(r.groups[0].name==='Homework help','renamed');
r=await call('group-leave',dan,{id:grp});ok(r.ok,'leave');
r=await call('messages/'+grp,dan);ok(r.status===404,'gone after leaving');
r=await call('group-create',amy,{members:Array.from({length:10},(_,i)=>'x'+i)});ok(r.status===400,'at most 10 people');
r=await call('group-create',amy,{members:['nobody-here']});ok(r.status===404,'unknown member refused');
{const did=(await call('home',dan)).user.id;await call('block',cat,{target:did});}
r=await call('group-add',amy,{id:grp,handle:'dan'});ok(r.status===403,'cannot add someone a member blocked: '+r.status);
// ----- pings -----
r=await call('pings',amy);const gp=r.rooms?.find(x=>x.id===grp);ok(gp&&gp.kind==='group'&&gp.unread>=1&&gp.mentions===1&&gp.last?.text.includes('hi group'),'pings show the group message and the mention: '+JSON.stringify(gp));
await call('messages/general',bob,{text:'hey @cat look',nonce:nonce()});
r=await call('pings',cat);const gen=r.rooms?.find(x=>x.id==='general');ok(gen&&gen.mentions===1&&gen.last?.text==='hey @cat look','mentions in channels: '+JSON.stringify(gen));
await call('read',cat,{room:'general'});r=await call('pings',cat);ok(!r.rooms.some(x=>x.id==='general'),'reading clears it');
// ----- channel categories -----
r=await call('channel-category',amy,{room:'general',category:'Talk'});ok(r.status===403,'members cannot organize channels');
r=await call('channel-category',BOSS,{room:'general',category:'Talk',pos:1});ok(r.ok,'staff set a category');
r=await call('home',amy);ok(r.categories?.general?.name==='Talk','categories in home');
r=await call('channel-category',BOSS,{room:'general',category:''});r=await call('home',amy);ok(!r.categories?.general,'cleared');
// ----- link previews: never the server's own network -----
for(const u of ['http://localhost:4555/','http://127.0.0.1/','http://169.254.169.254/latest/meta-data/','http://[::1]/','http://10.0.0.1/','ftp://example.com/','http://example.com:8080/','http://intranet.local/'])
  {r=await call('link-preview',amy,{url:u});ok(r.status===400,'blocked '+u+' ('+r.status+')');}
r=await call('link-preview',amy,{url:'not a url'});ok(r.status===400,'invalid link');
// ----- GIFs are off until a key is set -----
r=await call('gif-status',amy);ok(r.enabled===false,'GIF search off without a key');
r=await call('gif-search',amy,{q:'cat'});ok(r.status===503,'and says so');
console.log(fails?fails+' FAILED':'ALL PASSED');process.exit(fails?1:0);
