const B=(process.env.GOOP_TEST_URL||'http://localhost:4555')+'/api/chat/';const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const r=await fetch(B+path,{method:data?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const n of ['amy','bob'])await call('signup',null,{name:n,password:pw});
const amy=(await call('signin',null,{name:'amy',password:pw})).token,bob=(await call('signin',null,{name:'bob',password:pw})).token;
let r=await call('style',amy,{pronouns:'she/her',statusText:'playing Slope all day',statusEmoji:'🎮',presence:'dnd',bannerColor:'#ff8800',emoji:'🦊'});ok(r.status===200,'save profile extras '+JSON.stringify(r));
await call('profile',amy,{bio:'Hi I am amy'});
r=await call('profile/amy',bob);ok(r.pronouns==='she/her'&&r.status?.emoji==='🎮'&&r.presence==='dnd'&&r.bannerColor==='#ff8800','profile shows extras: '+JSON.stringify({p:r.pronouns,s:r.status,pr:r.presence,b:r.bannerColor}));
r=await call('my-style',amy);ok(r.statusText==='playing Slope all day'&&r.presence==='dnd','my-style has extras');
await call('style',amy,{presence:'invisible'});r=await call('profile/amy',bob);ok(r.presence==='offline'&&!r.online,'invisible looks offline');
r=await (await fetch(B+'public-profile/amy')).json();ok(r.label==='amy'&&r.bio==='Hi I am amy'&&r.pronouns==='she/her'&&r.friend===undefined,'public profile without sign-in');
r=await fetch(B+'public-profile/nobodyhere');ok(r.status===404,'unknown public profile 404');
r=await call('style',amy,{pronouns:'fuck/off'});ok(r.status===400,'pronouns filtered');
r=await call('style',amy,{bannerPicture:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='});ok(r.status===403,'banner picture needs permission');
r=await fetch((process.env.GOOP_TEST_URL||'http://localhost:4555')+'/u/amy');ok(r.status===200&&/Goop/.test(await r.text()),'/u/amy serves Goop');
console.log('FAILURES:',fails);process.exit(fails?1:0);
