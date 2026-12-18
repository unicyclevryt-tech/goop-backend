// Reversi, Word chain, Spy words, Liar's dice, Mini golf and 8-ball pool in "Play a friend".
const G=(process.env.GOOP_TEST_URL||'http://localhost:4555')+'/api/duel';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
const post=async(p,d)=>{const r=await fetch(G+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});return {status:r.status,...await r.json()};};
const get=async(id,key)=>(await fetch(G+'/'+id+'?key='+key)).json();
// Reversi
let a=await post('',{game:'reversi',name:'amy'}),b=await post('/'+a.id+'/join',{name:'bob'});
ok(b.started&&b.board.filter(x=>x>=0).length===4,'reversi starts with 4 pieces');
let v=await get(a.id,a.key);ok(v.moves.length===4,'dark has 4 opening moves');
ok((await post('/'+a.id+'/move',{key:a.key,move:0})).status===400,'a move that flips nothing is refused');
let r=await post('/'+a.id+'/move',{key:a.key,move:v.moves[0]});ok(r.board.filter(x=>x===0).length===4&&r.turn===1,'a legal move flips a piece and passes the turn');
// Word chain
a=await post('',{game:'words',name:'amy'});b=await post('/'+a.id+'/join',{name:'bob'});r=await post('/'+a.id+'/start',{key:a.key});
ok(r.started&&r.lives.every(l=>l===3)&&/^[a-z]$/.test(r.letter),'word chain starts with a letter and 3 lives each');
const first={a:'apple',b:'bread',c:'chair',d:'dream',e:'eagle',f:'flame',g:'grape',h:'house',i:'image',l:'lemon',m:'magic',n:'night',o:'ocean',p:'piano',r:'river',s:'stone',t:'table',w:'water'};
const who=r.turn===0?a:b,other=r.turn===0?b:a;
ok((await post('/'+a.id+'/move',{key:who.key,word:'zzzqx'})).status===400,'a word with the wrong letter or not in the list is refused');
r=await post('/'+a.id+'/move',{key:who.key,word:first[r.letter]});ok(r.words?.length===1&&r.letter===first[r.words[0].word[0]].at(-1),'a real word moves the chain on');
ok((await post('/'+a.id+'/move',{key:other.key,word:r.words[0].word})).status===400,'repeating a word is refused');
// Spy words (4 players)
a=await post('',{game:'spy',name:'p0'});const ps=[a];for(const n of ['p1','p2','p3'])ps.push(await post('/'+a.id+'/join',{name:n}));
r=await post('/'+a.id+'/start',{key:a.key});
ok(r.cards.length===25&&r.cards.every(c=>c.k!==null),'spymaster sees every card colour');
const g2=await get(a.id,ps[2].key);ok(g2.cards.every(c=>c.k===null),'guessers do not see the colours');
const team=r.team;const master=ps[team];
ok((await post('/'+a.id+'/move',{key:master.key,clue:r.cards[0].w,n:1})).status===400,'a clue that is on the board is refused');
r=await post('/'+a.id+'/move',{key:master.key,clue:'zebra',n:1});ok(r.phase==='guess'&&r.left===2,'clue given, team gets n+1 guesses');
const mine=r.cards.findIndex(c=>c.k===team);r=await post('/'+a.id+'/move',{key:ps[team+2].key,guess:mine});ok(r.shown[mine]&&r.left===1,'a right guess keeps the turn');
// Liar's dice
a=await post('',{game:'liars',name:'amy'});b=await post('/'+a.id+'/join',{name:'bob'});r=await post('/'+a.id+'/start',{key:a.key});
ok(r.mine.length===5&&r.counts.join()==='5,5','each player has 5 hidden dice');
const t0=r.turn===0?a:b,t1=r.turn===0?b:a;
ok((await post('/'+a.id+'/move',{key:t0.key,liar:true})).status===400,'cannot call liar before a bid');
await post('/'+a.id+'/move',{key:t0.key,qty:2,face:3});
ok((await post('/'+a.id+'/move',{key:t1.key,qty:2,face:2})).status===400,'a lower bid is refused');
r=await post('/'+a.id+'/move',{key:t1.key,liar:true});ok(r.reveal&&r.counts.reduce((x,y)=>x+y)===9,'calling liar reveals the dice and someone loses one');
// Mini golf
a=await post('',{game:'golf',name:'amy'});b=await post('/'+a.id+'/join',{name:'bob'});r=await post('/'+a.id+'/start',{key:a.key});
ok(r.hole===0&&r.course.cup&&r.balls.length===2,'golf starts on hole 1');
const g0=r.turn===0?a:b;r=await post('/'+a.id+'/move',{key:g0.key,angle:0,power:0.75});
ok(r.shot&&r.shot.path.length>5&&r.shot.in,'a straight putt at the right speed drops on hole 1');
// 8-ball pool
a=await post('',{game:'pool',name:'amy'});b=await post('/'+a.id+'/join',{name:'bob'});
ok(b.balls.length===16&&b.turn===0,'pool racks 15 balls plus the cue');
r=await post('/'+a.id+'/move',{key:a.key,angle:0,power:1});ok(r.shot&&r.shot.frames.length>5&&r.balls.length>=10,'the break moves the balls');
ok((await post('/'+a.id+'/move',{key:a.key,angle:0,power:2,place:{x:-5,y:9999}})).status!==500,'odd shot values do not crash the server');
// ---- host a quiz ----
ok((await post('',{game:'quiz',name:'host',questions:[{q:'x',answers:['a'],right:0}]})).status===400,'a quiz question with one answer is refused');
const qs=[{q:'2+2?',answers:['3','4','5'],right:1,secs:5},{q:'Sky colour?',answers:['blue','green'],right:0,secs:5}];
let h=await post('',{game:'quiz',name:'host',title:'Maths',questions:qs});let p1=await post('/'+h.id+'/join',{name:'pam'}),p2=await post('/'+h.id+'/join',{name:'pat'});
r=await post('/'+h.id+'/start',{key:h.key});ok(r.phase==='question'&&r.question==='2+2?'&&r.options.length===3&&r.host&&r.title==='Maths','the host sees the first question and the quiz title');
ok((await post('/'+h.id+'/move',{key:h.key,answer:1})).status===400,'the host cannot answer');
await post('/'+h.id+'/move',{key:p1.key,answer:1});r=await post('/'+h.id+'/move',{key:p2.key,answer:0});
ok(r.phase==='reveal'&&r.reveal.answer===1&&r.reveal.counts[1]===1&&r.reveal.counts[0]===1,'once everyone answers the right answer and counts are shown');
ok(r.points[1]>=500&&r.points[2]===0&&r.points[0]===0,'a right answer scores 500 or more, a wrong one scores nothing');
ok((await post('/'+h.id+'/switch',{key:h.key,game:'quiz'})).status!==200,'a room cannot be switched to a quiz without questions');

console.log(fails?'FAILURES: '+fails:'ALL PASSED');process.exit(fails?1:0);
