import http from 'node:http';
// Part 7: space, news, ebooks, the daily chess puzzle, player lookup, weekly play hours, chapter comments and
// save codes. Start the gateway with the fake services on port 4597:
//   GOOP_NASA_API=GOOP_LAUNCH_API=GOOP_GUTENDEX_API=GOOP_GUTENBERG=GOOP_LICHESS_API=GOOP_ESPN_SEARCH=GOOP_FEED_BASE=http://127.0.0.1:4597
import { _test } from '../backend/plus7.mjs';
import { chessCore } from '../backend/duel-games.mjs';
const G=process.env.GOOP_TEST_URL||'http://localhost:4555',B=G+'/api/chat/';
const pw='correct horse battery staple';let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?'PASS ':'FAIL ')+m)};
async function call(path,token,data){const r=await fetch(B+path,{method:data===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,...await r.json().catch(()=>({}))};}
const content=async path=>{const r=await fetch(G+'/api/content/'+path);return {status:r.status,...await r.json().catch(()=>({}))};};

// ----- unit checks -----
for(const [fen,uci] of _test.SPARE){const s=_test.fromFen(fen);const m=chessCore.legalChess(s).find(x=>x.from===(8-Number(uci[1]))*8+'abcdefgh'.indexOf(uci[0])&&x.to===(8-Number(uci[3]))*8+'abcdefgh'.indexOf(uci[2]));
  const n=m&&chessCore.applyChess(s,m);const foe=n?.color;ok(!!n&&chessCore.legalChess(n).length===0&&chessCore.attacked(n.board,n.board.indexOf(foe+'K'),s.color),'spare puzzle is mate in one: '+fen);}
{let s=_test.fromFen('r3k2r/8/8/8/8/8/8/R3K2R w');s.castle={wK:true,wQ:true,bK:true,bQ:true};const n=_test.playSan(s,'O-O');ok(n.board[62]==='wK'&&n.board[61]==='wR','castling from notation');}
{const s=_test.fromFen('8/8/8/8/8/8/k7/1R4RK w');const n=_test.playSan(s,'Rbd1');ok(n.board[59]==='wR'&&n.board[62]==='wR','a disambiguated rook move');}
{const s=_test.fromFen('8/P6k/8/8/8/8/8/K7 w');const n=_test.playSan(s,'a8=N');ok(n.board[0]==='wN','promotion to a knight');}
ok(_test.parseNews('<rss><item><title>Puppy wins prize</title><link>https://n.test/1</link></item><item><title>Man killed in crash</title><link>https://n.test/2</link></item></rss>','T').length===1,'unsuitable headlines are left out');
{const pages=_test.splitBook('Header\n*** START OF THE PROJECT GUTENBERG EBOOK X ***\n'+('Para one.\n\n'.repeat(3000))+'*** END OF THE PROJECT GUTENBERG EBOOK X ***\nLicence');ok(pages.length>1&&!pages.join('').includes('Licence')&&!pages[0].includes('Header'),'books are trimmed and split into pages: '+pages.length);}

// ----- fake upstreams -----
const RSS=(...t)=>'<?xml version="1.0"?><rss><channel>'+t.map((x,i)=>'<item><title><![CDATA['+x+']]></title><link>https://news.test/'+i+'</link><pubDate>Mon, 0'+(i+1)+' Dec 2025 10:00:00 GMT</pubDate><description>About '+x+'</description></item>').join('')+'</channel></rss>';
let lichessDown=false;
const fake=http.createServer((req,res)=>{const u=new URL(req.url,'http://x');const j=b=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(b));};
  if(u.pathname==='/planetary/apod')return j([{date:'2026-12-18',title:'Old one',explanation:'x',media_type:'image',url:'https://apod.test/a.jpg',hdurl:'https://apod.test/a-hd.jpg'},{date:'2026-12-19',title:'Comet',explanation:'A comet.',media_type:'video',url:'https://www.youtube.com/embed/abcdefghijk?rel=0',thumbnail_url:'https://apod.test/t.jpg'},{date:'2026-12-20',title:'Bad',media_type:'other',url:'http://x'}]);
  if(u.pathname==='/2.2.0/launch/upcoming/')return j({results:[{name:'Falcon 9 | Test',net:'2026-12-21T10:00:00Z',launch_service_provider:{name:'SpaceX'},pad:{location:{name:'Cape Canaveral'}},status:{name:'Go'},image:'https://ll.test/i.jpg',mission:{description:'A test.'}}]});
  if(u.pathname.startsWith('/feed/')){res.writeHead(200,{'Content-Type':'application/rss+xml'});return res.end(RSS('Robot learns to paint','Shooting at a mall','Space station photo'));}
  if(u.pathname==='/books/')return j({results:[{id:1342,title:'Pride and Prejudice',authors:[{name:'Austen, Jane'}],download_count:5000},{id:'x',title:'bad'}]});
  if(u.pathname==='/books/1342')return j({id:1342,title:'Pride and Prejudice',authors:[{name:'Austen, Jane'}],formats:{'text/plain; charset=us-ascii':'https://evil.test/p.txt'}});
  if(u.pathname==='/cache/epub/1342/pg1342.txt'){res.writeHead(200);return res.end('Gutenberg header\n*** START OF THE PROJECT GUTENBERG EBOOK PRIDE ***\nChapter 1\n\nIt is a truth universally acknowledged.\n\n'+'More words here.\n\n'.repeat(2000)+'*** END OF THE PROJECT GUTENBERG EBOOK PRIDE ***\nLicence');}
  if(u.pathname==='/api/puzzle/daily'){if(lichessDown){res.writeHead(503);return res.end();}return j({game:{id:'g1',pgn:'e4 e5 Bc4 Nc6 Qh5 Nf6'},puzzle:{id:'abc12',rating:1500,initialPly:5,solution:['h5f7'],themes:['mateIn1','short']}});}
  if(u.pathname==='/apis/common/v3/search')return j({items:[{id:'1966',type:'player',displayName:'LeBron James',sport:'basketball',league:'nba',teamRelationships:[{displayName:'Los Angeles Lakers'}]},{id:'9',type:'team',displayName:'Lakers'}]});
  if(u.pathname==='/apis/common/v3/sports/basketball/nba/athletes/1966')return j({athlete:{displayName:'LeBron James',displayJersey:'#23',position:{displayName:'Forward'},team:{displayName:'Los Angeles Lakers',logos:[{href:'https://espn.test/l.png'}]},headshot:{href:'https://espn.test/h.png'},age:41,displayHeight:'6\' 9"',statsSummary:{displayName:'Season stats',statistics:[{displayName:'Points Per Game',abbreviation:'PTS',displayValue:'25.1',rankDisplayValue:'10th'}]}}});
  res.writeHead(404);res.end();});
await new Promise(r=>fake.listen(4597,'127.0.0.1',r));

// ----- public content -----
let r=await content('space');ok(r.apod?.length===2&&r.apod[0].title==='Comet'&&r.apod[0].video==='https://www.youtube.com/embed/abcdefghijk'&&r.apod[1].hd,'space: pictures newest first, videos kept as embeds, junk dropped');
ok(r.launches?.[0]?.provider==='SpaceX'&&r.launches[0].when>0,'space: upcoming launches');
r=await content('news?topic=science');ok(r.topic==='science'&&r.items?.length===2&&!r.items.some(x=>/Shooting/.test(x.title)),'news: suitable headlines only');
r=await content('news?topic=nope');ok(r.topic==='kids','news: unknown topics show kids news');
r=await content('ebooks?q=pride');ok(r.books?.length===1&&r.books[0].author==='Jane Austen','ebooks: search, author names the right way round');
r=await content('ebook?id=1342&page=0');ok(r.title==='Pride and Prejudice'&&r.pages>1&&r.text.startsWith('Chapter 1')&&!r.text.includes('Gutenberg header'),'ebook: first page from gutenberg.org (not the other host the listing named)');
const last=await content('ebook?id=1342&page=999');ok(last.page===r.pages-1&&!last.text.includes('Licence'),'ebook: last page, licence trimmed');
ok((await content('ebook?id=abc')).status===400,'ebook: bad id refused');
r=await content('chess');ok(r.id==='abc12'&&r.color==='w'&&r.solution?.[0]?.join()==='31,13,'&&r.board[31]==='wQ'&&r.boards[0][13]==='wQ','chess: Lichess puzzle turned into a board and moves');
r=await content('player?q=lebron');ok(r.players?.length===1&&r.players[0].league==='nba','player search');
r=await content('player?sport=basketball&league=nba&id=1966');ok(r.player?.name==='LeBron James'&&r.player.stats.list[0].value==='25.1','player details');
ok((await content('player?sport=../x&league=nba&id=1')).status===400,'player: bad sport refused');

// ----- accounts -----
for(const name of ['amy','ben'])await call('signup',null,{name,password:pw});
const amy=(await call('signin',null,{name:'amy',password:pw})).token,ben=(await call('signin',null,{name:'ben',password:pw})).token;
r=await call('play-minutes',amy,{minutes:5});ok(r.added===5,'first report counts');
r=await call('play-minutes',amy,{minutes:20});ok(r.added===1,'reports cannot run ahead of the clock: '+r.added);
ok((await call('play-minutes',amy,{minutes:500})).status===400,'too many minutes refused');
await call('play-minutes',ben,{minutes:3});
r=await call('play-hours',ben);ok(r.week?.[0]?.handle==='amy'&&r.week[0].minutes===6&&r.mine===3&&r.ends>Date.now(),'weekly play-hours board');
r=await call('chapter-comment',amy,{key:'mangadex:abc:ch1',text:'That ending!'});ok(r.comments?.length===1&&r.comments[0].mine,'chapter comment posted');
r=await call('chapter-comments',ben,{key:'mangadex:abc:ch1'});ok(r.comments?.length===1&&!r.comments[0].mine&&r.comments[0].handle==='amy','others read it');
ok((await call('chapter-comment-delete',ben,{id:r.comments[0].id})).status===403,'others cannot delete it');
ok((await call('chapter-comment',amy,{key:'bad key!',text:'x'})).status===400,'bad chapter key refused');
ok((await call('chapter-comment-delete',amy,{id:r.comments[0].id})).ok,'the writer deletes it');
ok((await call('save-share',amy,{game:'ugs|Mario',slot:1})).status===404,'cannot share an empty slot');
await call('cloud-save',amy,{game:'ugs|Mario',slot:1,kind:'state',data:'QUJD'});
r=await call('save-share',amy,{game:'ugs|Mario',slot:1});ok(/^[A-Z2-9]{8}$/.test(r.code||''),'save shared as a code: '+r.code);
const got=await call('save-code',ben,{code:r.code.toLowerCase()});ok(got.data==='QUJD'&&got.game==='ugs|Mario'&&got.from==='amy','a friend loads it from the code');
ok((await call('save-code',ben,{code:'AAAAAAAA'})).status===404,'unknown code');
// Lichess down: a spare puzzle (cached per day, so check the builder)
lichessDown=true;
fake.close();console.log(fails?'FAILURES: '+fails:'ALL PASSED');process.exit(fails?1:0);
