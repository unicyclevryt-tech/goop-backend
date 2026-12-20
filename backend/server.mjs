import {startDiscordBridge} from './discord-bridge.mjs';
import {startHundred} from './hundred.mjs';
import {chat} from './chat.mjs';
import http from 'node:http';
import https from 'node:https';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plays } from './plays.mjs';
import { party } from './party.mjs';
import { lookup } from 'node:dns/promises';
import { track, trackSocket, isBlocked, gatewayList } from './usage.mjs';
import { requestGame, setStatusInfo } from './community.mjs';
import { suggest, sharedPlaylist } from './hangout.mjs';
import { sharedMangaList } from './more.mjs';
import { duel } from './duel.mjs';
import { site, setSiteStatus, startSite } from './plus6.mjs';
import { startPlus8 } from './plus8.mjs';
import { startPlus9, uptimeRoute } from './plus9.mjs';
import { content } from './plus7.mjs';
import { sports } from './sports.mjs';
import { handleGoopWisp, wispPath } from './goop-wisp.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const webRoot=path.resolve(here,'../site');
const HOST=process.env.HOST||'0.0.0.0';
const PORT=Number(process.env.PORT||4000);
const ORIGINS=(process.env.CORS_ORIGINS||'https://mathscholar.s3.amazonaws.com,https://mathscholar.s3.us-east-1.amazonaws.com,https://mathscholar.s3.us-east-2.amazonaws.com').split(',').map(s=>s.trim()).filter(Boolean);
const targets={
  movies:process.env.MOVIES_URL||'http://movies:3000',
  music:process.env.MUSIC_URL||'http://music:2010',
  manga:process.env.MANGA_URL||'http://manga:3000',
  blox:process.env.BLOX_URL||'http://blox:8080',
};

// Each service's address: a public https:// origin, or an internal one like http://movies:3000.
const probePaths={movies:'/api/sources',music:'/api/music/source',manga:'/healthz',blox:'/blox/'};
async function inspectUpstream(service){
 const raw=targets[service];
 // Internal addresses such as http://movies:3000 (Docker Compose on one server) are real services too.
 if(!raw){
  return {status:'not_configured',message:`Set ${service.toUpperCase()}_URL to the service's address`};
 }
 let dest;
 try{dest=new URL(raw);if(!['https:','http:'].includes(dest.protocol))throw Error('Invalid protocol');}
 catch{return {status:'invalid_url',message:`Invalid ${service.toUpperCase()}_URL`};}
 const checkUrl=new URL(probePaths[service],dest.origin);
 const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),9000);
 try{
  const response=await fetch(checkUrl,{signal:ctrl.signal,redirect:'manual'});
  const ok=response.ok;
  await response.body?.cancel().catch(()=>{});
  return {status:ok?'online':'http_error',httpStatus:response.status,
    configuredHost:dest.host,checkedPath:probePaths[service],
    message:ok?'Service responded':`Upstream returned HTTP ${response.status}. Verify the service, route, and Render configuration.`};
 }catch(err){return {status:'unreachable',configuredHost:dest.host,checkedPath:probePaths[service],message:err.name==='AbortError'?'Timed out (possibly Render waking up)':err.message};}
 finally{clearTimeout(timer)}
}
const ghOwners=new Set((process.env.GOOP_GH_PROXY_OWNERS||'genizy,6xgungmaster,andreajnrcm4,co6cohad,comt7xc6,gn-math,oz-53-b,r3tq6l1,tty67hlt6jf6')
  .toLowerCase().split(',').map(s=>s.trim()).filter(Boolean));
const ghTypes={'.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.cjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.json':'application/json; charset=utf-8',
  '.wasm':'application/wasm','.svg':'image/svg+xml','.xml':'application/xml; charset=utf-8'};
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.wasm':'application/wasm','.webmanifest':'application/manifest+json'};
function cors(req,res){const origin=req.headers.origin;if(origin && (ORIGINS.includes(origin)||ORIGINS.includes('*'))){res.setHeader('Access-Control-Allow-Origin',ORIGINS.includes('*')?'*':origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Methods','GET,HEAD,OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type,Range');} }
// A CDN in front of the gateway (for example CloudFront) can add the header X-Goop-Host: <its address>,
// so the addresses handed to the page use the CDN's address and not this server's own one.
function apiOrigin(req){
  const cdn=String(req.headers['x-goop-host']||'').trim().toLowerCase();
  if(/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(cdn))return 'https://'+cdn;
  const proto=(req.headers['x-forwarded-proto']||'http').toString().split(',')[0];return `${proto}://${req.headers.host}`;}
function reply(res,code,data){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
async function staticFile(p,res){const resolved=path.resolve(webRoot,p.replace(/^\/+/,''));if(!resolved.startsWith(webRoot+path.sep)) {res.writeHead(403);res.end();return;}try{let info=await stat(resolved);if(!info.isFile())throw new Error('not file');res.writeHead(200,{'Content-Type':types[path.extname(resolved)]||'application/octet-stream','Cache-Control':'no-cache'});res.end(await readFile(resolved));}catch{res.writeHead(404);res.end('Not found');}}
// When each service last answered a visitor's request properly, or failed to. Shown on the status page.
const seen={movies:{},music:{},manga:{},blox:{}};const startedAt=Date.now();
function forward(req,res,service,rest){
 let dest=new URL(targets[service]);let requestPath=rest||'/';
 if(!requestPath.startsWith('/'))requestPath='/'+requestPath;
 const scheme=dest.protocol==='https:'?https:http;
 const headers={...req.headers,host:dest.host};
 delete headers.origin;delete headers['content-length'];delete headers['connection'];
 // A playlist is text that needs gateway-relative URLs. Request uncompressed text.
 const mayBeMoviePlaylist=service==='movies' && requestPath.startsWith('/api/proxy?');
 if(mayBeMoviePlaylist)headers['accept-encoding']='identity';
 const upstream=scheme.request({protocol:dest.protocol,hostname:dest.hostname,
   port:dest.port||undefined,method:req.method,path:requestPath,headers,timeout:90000},r=>{
   const responseHeaders={...r.headers};
   delete responseHeaders['access-control-allow-origin'];
   delete responseHeaders['access-control-allow-credentials'];
   delete responseHeaders['transfer-encoding'];delete responseHeaders['connection'];
   if(r.statusCode===404)responseHeaders['x-goop-upstream-404']=service;
   const contentType=String(r.headers['content-type']||'').toLowerCase();
   const isHls=mayBeMoviePlaylist && (contentType.includes('mpegurl') || contentType.includes('vnd.apple.mpegurl')) && r.statusCode===200;
   if(isHls && !r.headers['content-encoding']){
     // x8rr/movies emits root-relative /api/proxy? in its HLS manifest.
     // On Goop Gateway, those requests must pass through /movies/api/proxy?.
     // Applies to media segments, nested manifests, encryption key URIs.
     const chunks=[];let bytes=0;const max=2*1024*1024;
     r.on('data',chunk=>{
       bytes+=chunk.length;
       if(bytes>max){upstream.destroy(new Error('HLS manifest exceeds 2 MB'));return;}
       chunks.push(chunk);
     });
     r.on('end',()=>{
       if(res.destroyed)return;
       const original=Buffer.concat(chunks).toString('utf8');
       const corrected=original.replace(/(^|["'=])\/api\/proxy\?/gm,'$1/movies/api/proxy?');
       delete responseHeaders['content-length'];
       delete responseHeaders['content-encoding'];
       responseHeaders['content-type']='application/vnd.apple.mpegurl; charset=utf-8';
       responseHeaders['cache-control']='no-store';
       res.writeHead(200,responseHeaders);res.end(corrected);
     });
     r.on('error',e=>{if(!res.headersSent){res.writeHead(502);res.end('Playlist response failed: '+e.message)}});
     return;
   }
   res.writeHead(r.statusCode||502,responseHeaders);
   r.pipe(res);
 });
 upstream.on('timeout',()=>upstream.destroy(new Error('Upstream timeout')));
 upstream.on('response',r=>{if(seen[service])seen[service][r.statusCode>=500?'fail':'ok']=Date.now();});
 upstream.on('error',e=>{if(seen[service])seen[service].fail=Date.now();
   if(!res.headersSent){res.writeHead(502,{'Content-Type':'application/json'});
      res.end(JSON.stringify({error:'Backend unavailable',service,detail:e.message}));}
   else res.destroy(e);
 });
 req.pipe(upstream);
}
const server=http.createServer(async(req,res)=>{
 let pathname;try{pathname=new URL(req.url||'/', 'http://local').pathname;}catch{res.writeHead(400);res.end();return;}
 // Staff can block a domain that points at this server (Staff dashboard > Domains).
 if(pathname!=='/api/allow-domain' && await isBlocked(req.headers.host)){res.writeHead(403,{'Content-Type':'text/plain; charset=utf-8'});res.end('This domain is not allowed on this Goop server.');return;}
 track(req,res,pathname);
 if(pathname.startsWith('/api/chat/'))return chat(req,res,pathname,ORIGINS);
 cors(req,res);if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
 if (pathname.startsWith('/api/plays/')) return plays(req, res, pathname);
 if (pathname==='/api/party'||pathname.startsWith('/api/party/')) return party(req, res, pathname);
 if (pathname==='/api/duel'||pathname.startsWith('/api/duel/')) return duel(req, res, pathname);
 if (pathname === '/api/site/uptime' && req.method === 'GET') return uptimeRoute(req, res);
 if (pathname.startsWith('/api/site/')) return site(req, res, pathname);
 if (pathname.startsWith('/api/content/')) return content(req, res, pathname);
 if (pathname==='/api/sports'||pathname.startsWith('/api/sports/')) return sports(req, res, pathname);
 // "Request a game" from the Games page. Plain text body, so browsers send it without a preflight.
 // Suggestions for Goop, from anyone (same plain-text JSON as game requests).
 if (pathname==='/api/suggest' && req.method==='POST'){
  try{
   let size=0;const parts=[];for await(const c of req){size+=c.length;if(size>4096)throw Object.assign(Error('Request too large.'),{status:413});parts.push(c);}
   let body;try{body=JSON.parse(Buffer.concat(parts).toString());}catch{throw Object.assign(Error('Use JSON.'),{status:400});}
   const ip=String(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress||'';
   return reply(res,200,await suggest(body||{},ip));
  }catch(e){return reply(res,e.status||500,{error:e.status?e.message:'Could not save the suggestion.'});}
 }
 // A shared manga reading list, by its code.
 if (/^\/api\/manga-list\/[a-f0-9]{8}$/.test(pathname) && req.method==='GET'){
  try{return reply(res,200,await sharedMangaList(pathname.slice(16)));}catch(e){return reply(res,e.status||500,{error:e.status?e.message:'Could not load the reading list.'});}
 }
 // A shared music playlist, by its code.
 if (/^\/api\/playlist\/[a-f0-9]{8}$/.test(pathname) && req.method==='GET'){
  try{return reply(res,200,await sharedPlaylist(pathname.slice(14)));}catch(e){return reply(res,e.status||500,{error:e.status?e.message:'Could not load the playlist.'});}
 }
 if (pathname==='/api/game-request' && req.method==='POST'){
  try{
   let size=0;const parts=[];for await(const c of req){size+=c.length;if(size>4096)throw Object.assign(Error('Request too large.'),{status:413});parts.push(c);}
   let body;try{body=JSON.parse(Buffer.concat(parts).toString());}catch{throw Object.assign(Error('Use JSON.'),{status:400});}
   const ip=String(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress||'';
   return reply(res,200,await requestGame(body||{},ip));
  }catch(e){return reply(res,e.status||500,{error:e.status?e.message:'Could not save the request.'});}
 }
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end('Read-only gateway');return;}
 if(pathname==='/health')return reply(res,200,{status:'ok',service:'goop-gateway'});
 if(pathname==='/api/gateways')return reply(res,200,{gateways:await gatewayList()});
 // For Goop's "Use your own domain" page: the records that point a domain at this server.
 if(pathname==='/api/server-info'){
  const ip=String(process.env.GOOP_PUBLIC_IP||'').trim();
  // Ads (optional): GOOP_AD_LINK is an ad network's link (for example an Adsterra Smartlink), opened in a new tab
  // on a click at most once every GOOP_AD_MINUTES minutes. Leave GOOP_AD_LINK empty for no ads.
  let adLink=null;try{const u=new URL(String(process.env.GOOP_AD_LINK||'').trim());if(u.protocol==='https:')adLink=u.href;}catch{}
  const adMinutes=Math.min(240,Math.max(1,Number(process.env.GOOP_AD_MINUTES)||2));
  // Ad network scripts (for example Adsterra's Social Bar and Popunder): the src address from the ad code.
  // Paste either the address or the whole <script ...></script> code; "//host/..." becomes https://host/...
  // Quotes around the whole value are fine too. Any https address is accepted: some ad codes don't end in .js.
  const adScript=name=>{const raw=String(process.env[name]||'').trim().replace(/^(["'])([\s\S]*)\1$/,'$2');const src=(raw.match(/src\s*=\s*["']?([^"'\s>]+)/i)||[,raw])[1].trim();
    try{const u=new URL(src.startsWith('//')?'https:'+src:src);return u.protocol==='https:'?u.href:null;}catch{return null;}};
  const adScripts=['GOOP_AD_SOCIAL_BAR','GOOP_AD_POPUNDER'].map(adScript).filter(Boolean);
  // A Smartlink given as code (for example with Adsterra's anti-adblock on) is loaded like the scripts above.
  if(!adLink&&/<script|\.js(\?|$|['"\s])/i.test(String(process.env.GOOP_AD_LINK||''))){const s=adScript('GOOP_AD_LINK');if(s)adScripts.unshift(s);}
  // Per-domain codes, for ad networks that only count each code on its own website:
  //   GOOP_AD_SITES=goop.example.com social=CODE pop=CODE; other.example.org social=CODE pop=CODE
  // Each CODE is the script address or the whole <script> code. Domains not listed use the codes above.
  const sites={};
  for(const entry of String(process.env.GOOP_AD_SITES||'').split(';')){
    const [host,...parts]=entry.trim().split(/\s+(?=(?:social|pop)=)/);
    if(!host||!/^[a-z0-9.-]{3,253}$/i.test(host))continue;
    const list=parts.map(part=>{const m=part.match(/^(social|pop)=([\s\S]+)$/);if(!m)return null;process.env.__GOOP_AD_TMP=m[2];const src=adScript('__GOOP_AD_TMP');delete process.env.__GOOP_AD_TMP;return src;}).filter(Boolean);
    if(list.length)sites[host.toLowerCase().replace(/^www\./,'')]=list;
  }
  const ads=adLink||adScripts.length||Object.keys(sites).length?{link:adLink,minutes:adMinutes,scripts:adScripts,sites}:null;
  return reply(res,200,{ip:ip||null,cname:String(process.env.GOOP_CNAME_TARGET||'').trim()||(ip?ip.replace(/\./g,'-')+'.sslip.io':null),ads});
 }
 // What visitors have seen recently, without contacting (and so waking) any service.
 if(pathname==='/api/public-status'){
  const services=Object.fromEntries(['movies','music','manga'].map(name=>{
    const s=seen[name];const state=!s.ok&&!s.fail?'unknown':(s.ok||0)>=(s.fail||0)?'ok':'down';
    return [name,{state,lastOk:s.ok||null,lastProblem:s.fail||null}];
  }));
  return reply(res,200,{gateway:'ok',since:startedAt,services});
 }
 // Caddy asks this before getting an HTTPS certificate for a new domain ("on-demand TLS").
 // Only domains whose DNS points at this server are allowed, so nobody else can use it for theirs.
 if(pathname==='/api/allow-domain'){
  const domain=String(new URL(req.url,'http://local').searchParams.get('domain')||'').toLowerCase();
  const own=String(process.env.GOOP_PUBLIC_IP||'').trim();
  if(!own||!/^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(domain)||await isBlocked(domain))return reply(res,403,{ok:false});
  let ok=false;
  try{ok=(await lookup(domain,{all:true,family:4})).some(a=>a.address===own);}catch{}
  return reply(res,ok?200:403,{ok});
 }
 if(pathname==='/api/ready'){
  const service=new URL(req.url,'http://local').searchParams.get('service');
  if(!Object.hasOwn(targets,service||''))return reply(res,400,{error:'Unknown service'});
  const result=await inspectUpstream(service);
  return reply(res,result.status==='online'?200:503,{service,...result});
 }
 if(pathname==='/api/status'){
  const entries=await Promise.all(['movies','music','manga'].map(async name=>[name,await inspectUpstream(name)]));
  return reply(res,200,{gateway:'ok',services:Object.fromEntries(entries),note:'HTTP reachability does not confirm playback or login.'});
 }
 if(pathname==='/goop-backend-config.json'){
  const root=apiOrigin(req);
  return reply(res,200,{moviesBase:`${root}/movies/`,musicBase:`${root}/music/`,mangaBase:`${root}/manga/`,bloxBase:targets.blox.startsWith('https://')?new URL('/',targets.blox).href:'',gameHost:'',notes:'Blox requires optional service and must launch as a top-level page'});
 }
 // Game files from GitHub accounts that jsDelivr refuses ("User ... is blocked"). Only these accounts,
 // only scripts, styles, pages and data files, labelled so browsers run them. Goop sends other files
 // (pictures, sounds, game data) straight to GitHub, so they do not use the gateway's bandwidth.
 const gh=pathname.match(/^\/gh\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/([A-Za-z0-9._-]{1,100})\/(.+)$/);
 if(gh){
   const [,owner,repo,ref,rest]=gh;
   let file;try{file=decodeURIComponent(rest);}catch{return reply(res,400,{error:'Invalid path'});}
   if(!ghOwners.has(owner.toLowerCase()))return reply(res,403,{error:'This account is not served here.'});
   if(file.split('/').some(v=>v===''||v==='.'||v==='..')||file.includes('\\'))return reply(res,400,{error:'Unsafe path'});
   const raw=`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${file.split('/').map(encodeURIComponent).join('/')}`;
   const type=ghTypes[path.extname(file).toLowerCase()];
   // Pictures, sounds and other files (often linked from a relayed stylesheet) go straight to GitHub.
   if(!type){res.writeHead(302,{Location:raw,'Cache-Control':'public, max-age=86400','Access-Control-Allow-Origin':'*'});res.end();return;}
   try{
     const r=await fetch(raw,{signal:AbortSignal.timeout(20000)});
     if(!r.ok){res.writeHead(r.status===404?404:502);res.end();return;}
     if(Number(r.headers.get('content-length')||0)>40e6){res.writeHead(413);res.end();return;}
     const headers={'Content-Type':type,'Cache-Control':'public, max-age=86400','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'};
     if(type.startsWith('text/html'))headers['Content-Security-Policy']='sandbox allow-scripts allow-forms allow-pointer-lock';
     res.writeHead(200,headers);
     if(r.body)Readable.fromWeb(r.body).on('error',()=>res.destroy()).pipe(res);else res.end();
   }catch{reply(res,502,{error:'GitHub is unavailable.'});}
   return;
 }
 // Fixed GitHub game collections. This is a content proxy, not an arbitrary URL proxy.
 const g=pathname.match(/^\/games\/(ugs|seraph|truffled|ckv)\/(.*)$/);
 if(g){
   const full=new URL(req.url||'/', 'http://local');
   let relative;
   try{relative=decodeURIComponent(g[2]);}catch{return reply(res,400,{error:'Invalid path'});}
   if(relative.split('/').some(v=>v==='..'||v==='.')||relative.includes('\\'))return reply(res,400,{error:'Unsafe path'});
   const url=`https://raw.githubusercontent.com/gmshelf/${g[1]}/main/${relative}`;
   try{
     const r=await fetch(url,{signal:AbortSignal.timeout(18000)});
     if(!r.ok){res.writeHead(r.status);res.end('Game file unavailable');return;}
     const ext=path.extname(relative);
     res.writeHead(200,{'Content-Type':types[ext]||r.headers.get('content-type')||'application/octet-stream','Cache-Control':'public, max-age=600'});
     if(r.body)Readable.fromWeb(r.body).pipe(res);else res.end();
   }catch(e){reply(res,502,{error:'Game source unavailable',detail:e.message});}
   return;
 }
 const match=pathname.match(/^\/(movies|music|manga|blox)(\/.*)?$/);
 if(match)return forward(req,res,match[1],(match[2]||'/')+new URL(req.url,'http://local').search);
 // Profile links like /u/amy open Goop, which then shows that profile.
 await staticFile(pathname==='/'||/^\/u\/[\w-]{1,40}\/?$/.test(pathname)?'index.html':pathname,res);
});
// A dedicated websocket relay for webblox, forwarded only to the configured Blox server.
server.on('upgrade',(req,socket,head)=>{
 if(req.url?.split('?')[0]===wispPath){trackSocket('browser (Wisp)',req,socket);return handleGoopWisp(req,socket,head);}
 if(!req.url?.startsWith('/wisp/'))return socket.destroy();
 const to=new URL(targets.blox),up=http.request({hostname:to.hostname,port:to.port||80,path:req.url,headers:req.headers});
 up.on('upgrade',(response,upSocket,upHead)=>{
  socket.write('HTTP/1.1 101 Switching Protocols\r\n'+Object.entries(response.headers).map(([k,v])=>`${k}: ${v}`).join('\r\n')+'\r\n\r\n');
  if(head?.length)upSocket.write(head);if(upHead?.length)socket.write(upHead);
  socket.pipe(upSocket);upSocket.pipe(socket);
 });
 up.on('error',()=>socket.destroy());up.end();
});
server.listen(PORT,HOST,()=>console.log(`Goop gateway listening at http://localhost:${PORT}`));

setStatusInfo(()=>({services:Object.fromEntries(['movies','music','manga'].map(name=>{const s=seen[name];return [name,{state:!s.ok&&!s.fail?'unknown':(s.ok||0)>=(s.fail||0)?'ok':'down'}];}))}));
setSiteStatus(()=>({services:Object.fromEntries(['movies','music','manga'].map(name=>{const s=seen[name];return [name,{state:!s.ok&&!s.fail?'unknown':(s.ok||0)>=(s.fail||0)?'ok':'down',lastOk:s.ok||null,lastProblem:s.fail||null}];}))}));
startSite();
startPlus8();
startPlus9();
startDiscordBridge();
startHundred();
