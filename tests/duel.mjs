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
console.log('FAILURES:',fails);process.exit(fails?1:0);
