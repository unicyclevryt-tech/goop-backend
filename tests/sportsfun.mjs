// Pick'em, game chat, fantasy and sports trivia. Runs a fake ESPN on port 4599; start the gateway with
// GOOP_SPORTS_UPSTREAM=http://127.0.0.1:4599 and GOOP_SPORTS_SCOREBOARD_TTL=1 so score changes show at once.
import http from 'node:http';
const G=process.env.GOOP_TEST_URL||'http://localhost:4565',B=G+'/api/chat/';const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const ymd=t=>new Date(t).toISOString().slice(0,10).replace(/-/g,'');
const team=(n,a,score,ha,w)=>({homeAway:ha,score,winner:w,team:{displayName:n,name:n.split(' ').pop(),abbreviation:a}});
const state={g101:'pre'};
const fake=http.createServer((req,res)=>{const u=new URL(req.url,'http://x');let body;
  if(u.pathname.endsWith('/basketball/nba/scoreboard'))body={events:[
    {id:'101',date:new Date(Date.now()+2*3600e3).toISOString(),status:{type:{state:state.g101,shortDetail:''}},competitions:[{competitors:[team('Home Hawks','HH',state.g101==='post'?'90':'0','home',false),team('Away Owls','AO',state.g101==='post'?'99':'0','away',state.g101==='post')]}]},
    {id:'102',date:new Date(Date.now()-5*3600e3).toISOString(),status:{type:{state:'post',shortDetail:'Final'}},competitions:[{competitors:[team('Big Bears','BB','110','home',true),team('Little Lions','LL','100','away',false)]}]}]};
  else if(u.pathname.endsWith('/basketball/nba/summary')&&u.searchParams.get('event')==='102')body={boxscore:{players:[{team:{abbreviation:'BB'},statistics:[{names:['MIN','PTS','REB','AST','TO','STL','BLK'],athletes:[
    {athlete:{id:'7',displayName:'Star Player',headshot:{href:'https://a.espncdn.com/7.png'}},stats:['36','30','10','5','2','1','1']},
    {athlete:{id:'8',displayName:'Bench Guy'},stats:['10','4','2','1','0','0','0']},{athlete:{id:'9',displayName:'Hurt Guy'},didNotPlay:true,stats:[]}]}]}]}};
  if(!body){res.writeHead(404);res.end('{}');return;}
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(body));});
await new Promise(r=>fake.listen(4599,'127.0.0.1',r));
async function call(path,auth,data){const r=await fetch(B+path,{method:data?'POST':'GET',headers:{...(auth?{Authorization:'Bearer '+auth.token}:{}),'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});return {status:r.status,...await r.json().catch(()=>({}))};}
for(const n of ['amy','bob'])await call('signup',null,{name:n,password:pw});
const amy={token:(await call('signin',null,{name:'amy',password:pw})).token},bob={token:(await call('signin',null,{name:'bob',password:pw})).token};
const today=ymd(Date.now());
ok((await call('sports/pickem/nba/'+today,null)).status===401,'sign-in needed');
// pick'em
let r=await call('sports/pick',amy,{league:'nba',date:today,game:'101',side:'away'});ok(r.side==='away','amy picks the away team');
await call('sports/pick',bob,{league:'nba',date:today,game:'101',side:'home'});
r=await call('sports/pick',amy,{league:'nba',date:today,game:'102',side:'home'});ok(r.status===409,'cannot pick a finished game');
ok((await call('sports/pick',amy,{league:'nba',date:today,game:'999',side:'home'})).status===404,'unknown game');
ok((await call('sports/pick',amy,{league:'xfl',date:today,game:'101',side:'home'})).status===400,'unknown league');
r=await call('sports/pickem/nba/'+today,amy);ok(r.picks?.['101']?.side==='away'&&r.crowd?.['101']?.home===1&&r.crowd['101'].away===1,'my pick and the crowd split');
const before=(await call('wallet',amy)).coins;
state.g101='post';
r=await call('sports/pickem/nba/'+today,amy);ok(r.picks['101'].result===1,'pick graded right after the game ends');
ok((await call('wallet',amy)).coins===before+10,'10 coins for a correct pick');
ok((await call('sports/pickem/nba/'+today,bob)).picks['101'].result===0,'wrong pick graded');
r=await call('sports/pickem-board',bob);ok(r.top?.[0]?.handle==='amy'&&r.top[0].won===1&&r.me.lost===1,'weekly pick’em leaderboard');
// game chat
r=await call('sports/chat',amy,{league:'nba',game:'101',text:'What a game!'});ok(r.id&&r.label,'game chat message sent');
r=await call('sports/chat/nba/101',bob);ok(r.messages?.length===1&&r.messages[0].text==='What a game!','game chat messages');
ok((await call('sports/chat',amy,{league:'nba',game:'101',text:''})).status===400,'empty message refused');
// fantasy
r=await call('sports/fantasy',amy);ok(r.players?.[0]?.id==='7'&&!r.players.some(p=>p.id==='9'),'player pool from box scores (players who sat out are left out)');
ok((await call('sports/fantasy',amy,{add:'7'})).ok,'add a player');
for(const id of ['8'])await call('sports/fantasy',amy,{add:id});
r=await call('sports/fantasy',amy);ok(r.lineup.length===2&&r.points===0,'lineup saved; old games don’t count for new picks');
ok((await call('sports/fantasy',amy,{add:'404'})).status===404,'unknown player refused');
await call('sports/fantasy',amy,{drop:'8'});r=await call('sports/fantasy',amy);ok(r.lineup.length===1,'drop a player');
// trivia
r=await call('sports/trivia',amy);ok(r.questions?.length>=1&&r.done===null&&!('answer' in r.questions[0]),'trivia questions without answers: '+r.questions?.[0]?.q);
const w=(await call('wallet',amy)).coins;
const q0=(await call('sports/trivia',amy)).questions[0],right=/Owls/.test(q0.q)?'Away Owls':'Big Bears';
r=await call('sports/trivia',amy,{answers:[right]});ok(r.score===1&&r.answers[0]===right,'trivia graded');
ok((await call('wallet',amy)).coins===w+5,'5 coins per right answer');
ok((await call('sports/trivia',amy,{answers:[right]})).status===409,'once a day');
ok((await call('sports/trivia',amy)).done===1,'result remembered');
fake.close();
console.log(fails?fails+' failed':'all passed');process.exit(fails?1:0);
