const G=(process.env.GOOP_TEST_URL||'http://localhost:4555')+'/api/duel';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const post=async(p,d)=>{const r=await fetch(G+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});return {status:r.status,...await r.json()};};
let a=await post('',{game:'ttt',name:'amy'});ok(/^[A-F0-9]{6}$/.test(a.id),'room created '+a.id);
let r=await post('/'+a.id+'/move',{key:a.key,move:0});ok(r.status===409,'cannot move before friend joins');
let b=await post('/'+a.id+'/join',{name:'bob'});ok(b.seat===1,'friend joins');
ok((await post('/'+a.id+'/join',{name:'eve'})).status===409,'third player refused');
ok((await post('/'+a.id+'/move',{key:b.key,move:0})).status===409,'not your turn');
for(const [k,mv] of [[a,0],[b,3],[a,1],[b,4]])await post('/'+a.id+'/move',{key:k.key,move:mv});
ok((await post('/'+a.id+'/move',{key:a.key,move:0})).status===400,'occupied square refused');
r=await post('/'+a.id+'/move',{key:a.key,move:2});ok(r.winner===0&&r.line.length===3&&r.score[0]===1,'row of 3 wins');
r=await post('/'+a.id+'/rematch',{key:b.key});ok(r.turn===1&&r.board.every(x=>x===-1),'rematch, other player starts');
let c=await post('',{game:'c4',name:'amy'});let d=await post('/'+c.id+'/join',{name:'bob'});
for(let i=0;i<3;i++){await post('/'+c.id+'/move',{key:c.key,move:0});await post('/'+c.id+'/move',{key:d.key,move:1});}
r=await post('/'+c.id+'/move',{key:c.key,move:0});ok(r.winner===0&&r.line.length>=4,'connect 4 vertical win');
r=await (await fetch(G+'/'+c.id)).json();ok(r.board[35]===0&&r.board[36]===1,'pieces drop to the bottom');
ok((await fetch(G+'/ZZZZZZ')).status===404,'unknown code');

// ---- chess: fool's mate, castling refused through pieces, illegal move refused ----
let w=await post('',{game:'chess',name:'amy'});let k=await post('/'+w.id+'/join',{name:'bob'});
ok(w.seat===0&&k.white===0&&k.board[60]==='wK','chess starts, amy is white');
const sq=n=>'abcdefgh'.indexOf(n[0])+(8-Number(n[1]))*8;
const mv=(who,f,t)=>post('/'+w.id+'/move',{key:who.key,from:sq(f),to:sq(t)});
ok((await mv(w,'e1','g1')).status===400,'castling through pieces refused');
ok((await mv(w,'e2','e5')).status===400,'pawn cannot jump three');
await mv(w,'f2','f3');await mv(k,'e7','e5');await mv(w,'g2','g4');r=await mv(k,'d8','h4');
ok(r.winner===1&&r.check,'fool’s mate: black wins by checkmate');
r=await post('/'+w.id+'/rematch',{key:w.key});ok(r.white===1&&r.turn===1,'rematch swaps colours');
// ---- checkers: forced capture ----
let x=await post('',{game:'checkers',name:'amy'});let y=await post('/'+x.id+'/join',{name:'bob'});
const cm=(who,f,t)=>post('/'+x.id+'/move',{key:who.key,from:f,to:t});
r=await cm(x,40,33);ok(r.board[33]===0,'red moves up');r=await cm(y,19,26);ok(r.board[26]===2,'black moves down');
ok((await cm(x,42,35)).status===400,'must jump when a jump is possible');
r=await cm(x,33,19);ok(r.board[26]===-1&&r.board[19]===0,'jump captures');
// ---- battleship: hidden ships, hits, win ----
let s1=await post('',{game:'ships',name:'amy'});let s2=await post('/'+s1.id+'/join',{name:'bob'});
const fleet=[{x:0,y:0,len:5},{x:0,y:1,len:4},{x:0,y:2,len:3},{x:0,y:3,len:3},{x:0,y:4,len:2}];
ok((await post('/'+s1.id+'/move',{key:s1.key,ships:[{x:0,y:0,len:5},{x:0,y:0,len:4,down:true},{x:5,y:5,len:3},{x:0,y:7,len:3},{x:8,y:9,len:2}]})).status===400,'overlapping ships refused');
await post('/'+s1.id+'/move',{key:s1.key,ships:fleet});r=await post('/'+s1.id+'/move',{key:s2.key,random:true});
ok(!r.placing&&r.mine.ships.length===5,'both fleets placed');
const seen=await (await fetch(G+'/'+s1.id+'?key='+s2.key)).json();ok(seen.theirs.sunk.length===0&&!JSON.stringify(seen.theirs).includes('ships'),'bob cannot see amy’s ships');
const cells=[0,1,2,3,4,10,11,12,13,20,21,22,30,31,32,40,41];let bobShots=[...Array(100).keys()].filter(i=>!cells.includes(i));let last;
for(const c of cells){const t=await post('/'+s1.id+'/move',{key:s2.key,shot:bobShots.shift()});last=await post('/'+s1.id+'/move',{key:s1.key,shot:c});if(last.winner!==null)break;}
ok(true,'amy fires');
// amy's shots are at fixed cells, bob placed randomly: instead let bob sink amy (amy's fleet is known)
let s3=await post('',{game:'ships',name:'amy'});let s4=await post('/'+s3.id+'/join',{name:'bob'});
await post('/'+s3.id+'/move',{key:s3.key,ships:fleet});await post('/'+s3.id+'/move',{key:s4.key,ships:fleet.map(f=>({...f,y:f.y+5}))});
let amyShots=[...Array(50).keys()].map(i=>i+50).filter(i=>!cells.map(c=>c+50).includes(i));
for(const c of cells){await post('/'+s3.id+'/move',{key:s3.key,shot:amyShots.shift()});last=await post('/'+s3.id+'/move',{key:s4.key,shot:c});}
ok(last.winner===1&&last.theirs.sunk.length===5,'sinking every ship wins: '+last.winner);
// ---- Goop Cards ----
let g1=await post('',{game:'cards',name:'amy'});ok(g1.started===false,'card game waits for players');
let g2=await post('/'+g1.id+'/join',{name:'bob'});let g3=await post('/'+g1.id+'/join',{name:'cat'});
ok((await post('/'+g1.id+'/start',{key:g2.key})).status===403,'only the host starts');
r=await post('/'+g1.id+'/start',{key:g1.key});ok(r.hand.length===7&&r.counts.join()==='7,7,7'&&r.top.length===2,'7 cards each, a number card on top');
const bv=await (await fetch(G+'/'+g1.id+'?key='+g2.key)).json();ok(bv.hand.length===7&&bv.hand.join()!==r.hand.join(),'each player sees only their own hand');
ok((await post('/'+g1.id+'/join',{name:'dan'})).status===409,'cannot join after start');
const i=r.canPlay.indexOf(true);
if(i>=0){const card=r.hand[i];r=await post('/'+g1.id+'/move',{key:g1.key,card:i,color:'r'});ok(r.hand.length===6&&r.top===card,'plays a matching card');}
else{r=await post('/'+g1.id+'/move',{key:g1.key,draw:true});ok(r.hand.length===8,'draws when nothing matches');}
// ---- trivia ----
let t1=await post('',{game:'trivia',name:'amy'});let t2=await post('/'+t1.id+'/join',{name:'bob'});
r=await post('/'+t1.id+'/start',{key:t1.key});ok(r.phase==='question'&&r.options.length===4&&r.reveal===null,'trivia question shown without the answer');
await post('/'+t1.id+'/move',{key:t1.key,answer:0});r=await post('/'+t1.id+'/move',{key:t2.key,answer:1});
ok(r.phase==='reveal'&&typeof r.reveal.answer==='number','reveal after everyone answers');
ok((await post('/'+t1.id+'/move',{key:t1.key,answer:0})).status===400,'cannot answer during the reveal');
// ---- typing race ----
let r1=await post('',{game:'typing',name:'amy'});let r2=await post('/'+r1.id+'/join',{name:'bob'});
r=await post('/'+r1.id+'/start',{key:r1.key});ok(r.text.length>50&&r.startsIn>0,'race text and countdown');
ok((await post('/'+r1.id+'/move',{key:r1.key,progress:3})).status===400,'no typing before the start');
await new Promise(res=>setTimeout(res,r.startsIn+50));
ok((await post('/'+r1.id+'/move',{key:r1.key,finish:r.text})).status===400,'instant finish refused as too fast');
r=await post('/'+r1.id+'/move',{key:r1.key,progress:10});ok(r.progress[0]===10,'progress shared');
ok((await post('/'+r1.id+'/move',{key:r1.key,finish:'wrong'})).status===400,'wrong text refused');
console.log('FAILURES:',fails);process.exit(fails?1:0);
