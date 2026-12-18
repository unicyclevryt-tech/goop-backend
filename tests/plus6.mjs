import http from 'node:http';
// Owner tools and free media: feature switches, maintenance banner, error reports, live stats, the dead-game
// check and the media lookup. Start the gateway with the fake services on port 4598:
//   GOOP_RADIO_API=GOOP_LIBRIVOX_API=GOOP_ARCHIVE_API=GOOP_ITUNES_API=GOOP_RAW_BASE=http://127.0.0.1:4598 GOOP_FEED_ALLOW_LOCAL=1
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const visit=token?.visit;if(token?.token)token=token.token;const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(visit?{'X-Goop-Visit':visit}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const j=await r.json().catch(()=>({}));return r.ok?j:{...j,status:r.status};}
const site=async(path,data)=>{const r=await fetch(G+'/api/site/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});return {status:r.status,...await r.json().catch(()=>({}))};};
// ----- fake radio-browser, LibriVox, Internet Archive, iTunes, podcast feed and GitHub -----
const FEED='<?xml version="1.0"?><rss><channel><title>Test Cast</title><itunes:image href="https://img.test/c.jpg"/><item><title>Episode 1</title><pubDate>Mon, 01 Dec 2025 10:00:00 GMT</pubDate><enclosure url="https://audio.test/1.mp3" type="audio/mpeg"/></item><item><title>No audio</title></item></channel></rss>';
const fake=http.createServer((req,res)=>{const u=new URL(req.url,'http://x');const j=b=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(b));};
  if(u.pathname.startsWith('/json/stations'))return j([{stationuuid:'s1',name:'Jazz FM',country:'UK',tags:'jazz',url_resolved:'https://stream.test/jazz',favicon:'https://img.test/j.png'},{stationuuid:'s2',name:'Plain HTTP',url_resolved:'http://insecure.test/x'}]);
  if(u.pathname==='/api/feed/audiobooks'){if(u.searchParams.get('extended'))return j({books:[{title:'Moby Dick',sections:[{title:'Chapter 1',listen_url:'http://archive.org/download/moby/01.mp3',playtime:'600'}]}]});return j({books:[{id:'42',title:'Moby Dick',authors:[{first_name:'Herman',last_name:'Melville'}],totaltime:'20:00:00'}]});}
  if(u.pathname==='/advancedsearch.php')return j({response:{docs:[{identifier:'night_of_the_living_dead',title:'Night of the Living Dead',year:'1968'},{identifier:'bad id!',title:'x'}]}});
  if(u.pathname==='/search')return j({results:[{collectionName:'Test Cast',artistName:'Someone',feedUrl:'http://127.0.0.1:4598/feed.xml',artworkUrl100:'https://img.test/c.jpg'}]});
  if(u.pathname==='/feed.xml'){res.writeHead(200,{'Content-Type':'application/rss+xml'});return res.end(FEED);}
  if(u.pathname==='/gmshelf/ugs/main/ugs.json')return j([{name:'Alive Game',url:'alive.html'},{name:'Gone Game',url:'gone/index.html'}]);
  if(u.pathname==='/gmshelf/ugs/main/alive.html'){res.writeHead(200);return res.end();}
  res.writeHead(404);res.end();});
await new Promise(r=>fake.listen(4598,'127.0.0.1',r));

for(const name of ['amy','own'])await call('signup',null,{name,password:pw});
const amy=(await call('signin',null,{name:'amy',password:pw})).token;
const c=await call('signin',null,{name:'test-owner-key-01234567890123'});const o=await call('signin',null,{name:'own',password:pw,continuation:c.continuation});
await new Promise(res=>http.get(B+'visit-connection',{headers:{Authorization:'Bearer '+o.token,'X-Goop-Visit':o.visit}},r=>r.once('data',res)));
const OWN={token:o.token,visit:o.visit};let r;
// ----- feature switches and the banner -----
r=await site('config');ok(r.features?.chat===true&&r.features?.media===true&&r.banner===null,'everything is on and there is no banner at first');
ok((await call('site-config',amy,{features:{chat:false}})).status===403,'members cannot change switches');
r=await call('site-config',OWN,{features:{voice:false,nonsense:false},banner:{text:'Chat restarts at 9pm',tone:'warn',hours:2}});
ok(r.features?.voice===false&&!('nonsense' in r.features)&&r.banner?.text==='Chat restarts at 9pm'&&r.banner.tone==='warn','the owner turns voice off and posts a banner');
r=await site('config');ok(r.features.voice===false&&r.banner?.id,'visitors see the switch and the banner');
r=await call('site-config',OWN,{banner:null});ok(r.banner===null&&r.features.voice===false,'the banner can be taken down and switches stay');
r=await call('site-config',OWN);ok(r.names?.voice&&r.features.voice===false,'the owner sees each switch with its name');
// ----- error reports -----
await site('error',{message:'TypeError: x is undefined',source:'page',line:12,page:'chat',stack:'at y'});
await site('error',{message:'TypeError: x is undefined',source:'page',line:12,page:'chat'});
ok((await site('error',{message:''})).status===400,'an empty error report is refused');
r=await call('site-errors',OWN);ok(r.errors?.length===1&&r.errors[0].count===2&&r.errors[0].page==='chat','the same error is grouped with a count');
ok((await call('site-errors',amy)).status===403,'members cannot read error reports');
await call('site-errors-clear',OWN,{hash:r.errors[0].hash});ok((await call('site-errors',OWN)).errors.length===0,'staff can clear an error');
// ----- live stats -----
await site('ping',{visitor:'v-abcdef123456',game:'Snake'});await site('ping',{visitor:'v-zzzzzz999999'});
ok((await site('ping',{visitor:'bad'})).status===400,'a bad visitor id is refused');
await site('ad',{kind:'open'});await site('ad',{kind:'open'});
r=await call('live-stats',OWN);ok(r.online===2&&r.playingNow?.[0]?.name==='Snake','people online now and what they are playing');
ok(r.ads?.at(-1)?.open===2&&r.ads.length===14,'ad opens are counted per day');
// ----- media lookup -----
r=await site('media?kind=radio&q=jazz');ok(r.stations?.length===1&&r.stations[0].stream==='https://stream.test/jazz','radio stations, only ones that play over HTTPS');
r=await site('media?kind=books&q=moby');ok(r.books?.[0]?.author==='Herman Melville','LibriVox audiobooks');
r=await site('media?kind=book&id=42');ok(r.sections?.[0]?.audio==='https://archive.org/download/moby/01.mp3','audiobook chapters play over HTTPS');
r=await site('media?kind=films&q=night');ok(r.films?.length===1&&r.films[0].id==='night_of_the_living_dead','Internet Archive classic films');
r=await site('media?kind=podcasts&q=test');ok(r.podcasts?.[0]?.feed,'podcast search');
r=await site('media?kind=feed&url='+encodeURIComponent(r.podcasts[0].feed));ok(r.title==='Test Cast'&&r.items?.length===1&&r.items[0].audio==='https://audio.test/1.mp3','podcast episodes from the RSS feed');
ok((await site('media?kind=nope')).status===400,'unknown media kinds are refused');
// ----- dead-game check -----
const runCheck=async()=>{const before=(await call('broken',OWN)).lastCheck?.time||0;await call('dead-check-run',OWN,{});for(let i=0;i<40;i++){await new Promise(x=>setTimeout(x,250));const b=await call('broken',OWN);if((b.lastCheck?.time||0)>before)return b;}return null;};
ok((await call('dead-check-run',amy,{})).status===403,'only the owner can start the check');
let b=await runCheck();ok(b&&b.lastCheck.checked===2&&b.dead.length===0,'first night: a missing game is noted but not hidden yet');
b=await runCheck();ok(b&&b.dead.length===1&&b.dead[0].name==='Gone Game','second night in a row: it is hidden');
await new Promise(x=>setTimeout(x,300));
r=await(await fetch(G+'/api/plays/hidden')).json();ok(r.games.some(g=>g.source==='ugs'&&g.name==='Gone Game'),'hidden games include dead ones');
ok(b.features?.voice===false&&'ads' in b&&'services' in b,'the what’s-broken page has services, ads and switches');
fake.close();console.log(fails?'FAILURES: '+fails:'ALL PASSED');process.exit(fails?1:0);
