// Sports: the gateway trims and caches ESPN data. Runs against a fake ESPN on port 4599
// (start the gateway with GOOP_SPORTS_UPSTREAM=http://127.0.0.1:4599).
import http from 'node:http';
const G=process.env.GOOP_TEST_URL||'http://localhost:4564';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const hits={};let down=false;const queries=[];
const team=(n,a,score,ha,w)=>({homeAway:ha,score,winner:w,team:{displayName:n,abbreviation:a,logo:'https://a.espncdn.com/'+a+'.png',color:'112233'},records:[{summary:'10-2'}]});
const fake=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x');hits[u.pathname]=(hits[u.pathname]||0)+1;
  if(down){res.writeHead(500);res.end();return;}
  let body;
  if(u.pathname==='/youtubei/v1/search'){let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{const q=JSON.parse(raw);queries.push(q);
    const vr=(id,title,channel,channelId,{live=false,verified=true,ago='2 hours ago'}={})=>({videoRenderer:{videoId:id,title:{runs:[{text:title}]},
      ownerText:{runs:[{text:channel,navigationEndpoint:{browseEndpoint:{browseId:channelId}}}]},ownerBadges:verified?[{metadataBadgeRenderer:{style:'BADGE_STYLE_TYPE_VERIFIED'}}]:[],
      badges:live?[{metadataBadgeRenderer:{style:'BADGE_STYLE_TYPE_LIVE_NOW'}}]:[],publishedTimeText:live?undefined:{simpleText:ago}}});
    let items=[];
    if(/Ants vs Bees highlights/.test(q.query))items=[vr('reupload001','Ants vs Bees HIGHLIGHTS','Random Reuploads','UCrandom0000000000000000',{verified:false}),
      vr('oldoldold01','Ants vs Bees Highlights','NBA','UCWJ2lWNubArHWmf3FIHbfcQ',{ago:'2 years ago'}),vr('nbahigh0001','ANTS at BEES | FULL GAME HIGHLIGHTS','NBA','UCWJ2lWNubArHWmf3FIHbfcQ')];
    if(/Cats vs Dogs live/.test(q.query))items=[vr('fanwatch001','Cats vs Dogs LIVE watch along','Hoops Fans','UCfan00000000000000000000',{live:true}),vr('dogslive001','Cats vs Dogs LIVE','Dogs','UCdogs0000000000000000000',{live:true})];
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({contents:{sectionListRenderer:{contents:[{itemSectionRenderer:{contents:items}}]}}}));});return;}
  if(u.pathname.endsWith('/basketball/nba/scoreboard'))body={day:{date:'2026-12-06'},events:[
    {id:'1',date:new Date(Date.now()-3*3600e3).toISOString(),name:'A at B',status:{type:{state:'post',shortDetail:'Final'}},competitions:[{competitors:[team('Bees','BEE','101','home',true),team('Ants','ANT','99','away',false)],venue:{fullName:'Hive'},broadcasts:[{names:['ESPN']}]}],links:[{rel:['summary'],href:'https://www.espn.com/g/1'}]},
    {id:'2',date:'2026-12-06T20:00Z',name:'C at D',status:{type:{state:'in',shortDetail:'Q3 4:00'}},competitions:[{competitors:[team('Dogs','DOG','50','home'),team('Cats','CAT','48','away')]}],links:[{href:'javascript:alert(1)'}]},
    {id:'3',date:'2026-12-07T01:00Z',name:'E at F',status:{type:{state:'pre',shortDetail:'8:00 PM'}},competitions:[{competitors:[team('Elk','ELK','0','home'),team('Fox','FOX','0','away')]}]}]};
  else if(u.pathname.endsWith('/basketball/nba/news'))body={articles:[{headline:'Big win',description:'They won.',published:'2026-12-06T10:00Z',links:{web:{href:'https://www.espn.com/a'}},images:[{url:'https://a.espncdn.com/i.jpg'}]},{description:'no headline'}]};
  else if(u.pathname.endsWith('/basketball/nba/standings'))body={children:[{name:'East',standings:{entries:[
    {team:{displayName:'Second'},stats:[{name:'wins',displayValue:'5'},{name:'losses',displayValue:'5'},{name:'winPercent',value:.5,displayValue:'.500'},{name:'playoffSeed',value:2}]},
    {team:{displayName:'First'},stats:[{name:'wins',displayValue:'9'},{name:'losses',displayValue:'1'},{name:'winPercent',value:.9,displayValue:'.900'},{name:'playoffSeed',value:1},{name:'points',value:999}]}]}},
    {name:'West',children:[{name:'Pacific',standings:{entries:[{team:{displayName:'Solo'},stats:[{name:'wins',displayValue:'1'}]}]}}]}]};
  else if(u.pathname.endsWith('/soccer/eng.1/standings'))body={children:[{name:'EPL',standings:{entries:[
    {team:{displayName:'Low'},stats:[{name:'points',value:10,displayValue:'10'},{name:'gamesPlayed',displayValue:'5'}]},
    {team:{displayName:'High'},stats:[{name:'points',value:30,displayValue:'30'},{name:'gamesPlayed',displayValue:'5'}]}]}}]};
  if(!body){res.writeHead(404);res.end('{}');return;}
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(body));
});
await new Promise(r=>fake.listen(4599,'127.0.0.1',r));
const j=async p=>{const r=await fetch(G+p);return {status:r.status,cc:r.headers.get('cache-control'),...await r.json().catch(()=>({}))};};
let r=await j('/api/sports/leagues');ok(r.leagues?.length>=10&&r.leagues.some(l=>l.id==='nba'&&l.name==='NBA'),'league list');
r=await j('/api/sports/nba/scoreboard');
ok(r.games?.length===3,'three games');
ok(r.games[0].state==='in'&&r.games[1].state==='pre'&&r.games[2].state==='post','live first, then upcoming, then final');
const fin=r.games[2];const nowIso=new Date().toISOString();ok(fin.home.name==='Bees'&&fin.home.score==='101'&&fin.home.winner&&fin.away.abbr==='ANT'&&fin.home.record==='10-2','teams, scores, records');
ok(fin.tv==='ESPN'&&fin.venue==='Hive'&&fin.link==='https://www.espn.com/g/1','tv, venue, link');
ok(r.games[0].link==='','non-https links dropped');
ok(/max-age=15/.test(r.cc),'scoreboard cached 15 s in browsers: '+r.cc);
await j('/api/sports/nba/scoreboard');ok(hits['/apis/site/v2/sports/basketball/nba/scoreboard']===1,'second request served from cache');
await j('/api/sports/nba/scoreboard?dates=20261205');ok(hits['/apis/site/v2/sports/basketball/nba/scoreboard']===2,'a date is a separate request');
ok((await j('/api/sports/nba/scoreboard?dates=yesterday')).status===400,'bad date refused');
r=await j('/api/sports/nba/news');ok(r.articles?.length===1&&r.articles[0].headline==='Big win'&&r.articles[0].image.startsWith('https://'),'news trimmed');
r=await j('/api/sports/nba/standings');
ok(r.groups?.length===2&&r.groups[0].rows[0].team==='First'&&r.groups[0].cols.join()==='W,L,PCT','standings sorted by seed, basketball columns: '+r.groups?.[0]?.cols);
ok(r.groups[1].name.includes('Pacific'),'nested groups found: '+r.groups[1].name);
r=await j('/api/sports/epl/standings');ok(r.groups[0].rows[0].team==='High'&&r.groups[0].cols.join()==='GP,PTS','soccer sorted by points');
ok((await j('/api/sports/xfl/scoreboard')).status===404,'unknown league');
ok((await j('/api/sports/nba/boxscore')).status===404,'unknown kind');
r=await j('/api/sports/nhl/news');ok(r.status===502&&/unavailable/.test(r.error),'upstream 404 gives 502');
ok((await fetch(G+'/api/sports/nba/news',{method:'POST'})).status===405,'POST refused');
// watch: official live streams and highlights only
r=await j('/api/sports/nba/watch');
ok(r.videos?.['1']?.highlights?.id==='nbahigh0001','highlights from the official NBA channel, skipping re-uploads and old videos: '+JSON.stringify(r.videos?.['1']));
ok(r.videos?.['2']?.live?.id==='dogslive001','live stream from the team’s own channel, not a fan watch-along: '+JSON.stringify(r.videos?.['2']));
ok(!r.videos?.['3'],'nothing for a game that has not started');
ok(queries.some(q=>q.params==='EgJAAQ%3D%3D'&&/live/.test(q.query)),'live search uses the Live filter');
const n=queries.length;await j('/api/sports/nba/watch');ok(queries.length===n,'watch results cached');
ok((await j('/api/sports/nba/watch?dates=bad')).status===400,'watch: bad date refused');
fake.close();
console.log(fails?fails+' failed':'all passed');process.exit(fails?1:0);
