// Poggle's private Spaces view. Admetos authorizes every read.
// Expose only /app/spaces and its named child routes on the Poggle domain.
const host="https://www.poggle.xyz",root="/app/spaces",app=host+root,issuer="https://admetos.si",resource=issuer+"/mcp",callback=app+"/callback";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const random=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
const key="__Secure-poggle_spaces",flow=key+"_flow";
const cookie=(k,v,ttl)=>k+"="+encodeURIComponent(v)+"; Max-Age="+ttl+"; Path="+root+"; Secure; HttpOnly; SameSite=Lax";
function value(req,k){
 const pair=(req.headers.get("Cookie")||"").split(/;\s*/).filter(s=>s.startsWith(k+"="));
 return pair.length===1?decodeURIComponent(pair[0].slice(k.length+1)):"";
}
const base={"cache-control":"private, no-store, max-age=0","cdn-cache-control":"no-store","vercel-cdn-cache-control":"no-store","referrer-policy":"no-referrer","x-content-type-options":"nosniff","x-frame-options":"DENY","x-robots-tag":"noindex, nofollow","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
function go(url,cookies=[]){const h=new Headers({...base,location:url});for(const c of cookies)h.append("set-cookie",c);return new Response(null,{status:303,headers:h})}
const Mark='<svg viewBox="0 0 256 208" width="36" height="30" aria-hidden="true"><mask id="eyes"><rect width="256" height="208" fill="black"/><circle cx="90" cy="104" r="62" fill="white"/><circle cx="166" cy="104" r="62" fill="white"/><circle cx="76" cy="104" r="27" fill="black"/><circle cx="152" cy="104" r="27" fill="black"/></mask><rect width="256" height="208" fill="currentColor" mask="url(#eyes)"/></svg>';
const brand='<a class="brand" href="'+root+'">'+Mark+'Poggle</a>';
const css=`*{box-sizing:border-box}body{--bg:#f6f6f5;--paper:#fff;--ink:#171819;--sub:#626368;--rule:#e3e4e5;--tint:#f1f2f2;margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}button,input{font:inherit;color:inherit}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #6985db;outline-offset:2px}header,nav,.item,.action,.brand,.meta,.search{display:flex;align-items:center;gap:12px}header,.item,.meta{justify-content:space-between}header{padding:16px clamp(16px,4vw,64px);height:68px}.brand{font-size:19px;font-weight:650;letter-spacing:-.9px;gap:2px}header .brand{margin-left:-4px}nav{font-size:13px;color:var(--sub)}nav a:hover{text-decoration:underline}
main{width:calc(100% - 32px);max-width:1040px;padding:clamp(20px,4.8vw,64px);border:1px solid var(--rule);border-radius:18px;background:var(--paper);margin:16px auto 80px;min-height:calc(100dvh - 100px)}main.login{min-height:0;max-width:440px;margin:clamp(36px,14vh,160px) auto 56px;padding:clamp(24px,4vw,40px)}.login .brand{margin-left:-5px;margin-bottom:36px}h1{font-size:clamp(28px,3.5vw,38px);line-height:1.12;font-weight:580;letter-spacing:-.05em;margin:14px 0;overflow-wrap:anywhere}.login h1{font-size:30px}.login p,small,.meta,.sub{color:var(--sub)}.meta,small{font-size:13px}.action,button{cursor:pointer;border:none;background:var(--ink);color:var(--paper);padding:11px 17px;border-radius:10px;font-weight:550;justify-content:center}.action{margin:28px 0 18px}.quiet{padding:6px 8px;background:transparent;font-size:13px;color:var(--sub);font-weight:450}.quiet:hover{background:var(--tint)}.search{margin:28px 0}.search input{padding:11px 14px;flex:1;min-width:0;border-radius:10px;border:1px solid var(--rule);background:var(--paper)}.search button{font-size:14px}
.item{padding:15px 4px;border-bottom:1px solid var(--rule);gap:18px}.item:hover{background:var(--tint)}.item span{font-weight:510;overflow-wrap:anywhere;letter-spacing:-.02em}.item small{flex-shrink:0;max-width:38%;text-align:right;overflow-wrap:anywhere}.columns{display:grid;grid-template-columns:1fr 1fr;column-gap:40px}.columns .item{min-width:0}h2{font-weight:590;font-size:19px;letter-spacing:-.04em;margin:34px 0 6px}.lead{font-size:16px;margin-top:4px}.reader{max-width:825px}.content{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.72;font-size:16px;padding:26px 0;border-top:1px solid var(--rule);margin-top:30px}.content h2{margin:20px 0 0}.rec{border-left:2px solid var(--rule);padding-left:16px;overflow-wrap:anywhere;white-space:pre-wrap}.back{display:inline-block;color:var(--sub);font-size:14px;padding:4px 0}.back:hover{color:var(--ink)}.foot{margin:34px 0 0}
@media(max-width:700px){.columns{display:block}main{margin-top:0;width:calc(100% - 16px)}header{height:60px;padding:12px 20px}nav{gap:6px}main.login{width:calc(100% - 32px)}.search{gap:8px}.item small{font-size:12px}.content{font-size:15px}}
@media(prefers-color-scheme:dark){body{--bg:#141415;--paper:#1d1d1f;--ink:#f3f3f3;--sub:#acadb1;--rule:#363639;--tint:#29292c}}`;
function page(title,body,cls="",status=200){
 return new Response('<!doctype html><html lang="en"><head><title>'+esc(title)+' · Poggle</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><style>'+css+'</style></head><body>'+(cls==="login"?"":'<header>'+brand+'<nav><a href="'+root+'">Spaces</a><form action="'+root+'/logout" method="post"><button class="quiet">Sign out</button></form></nav></header>')+'<main class="'+cls+'">'+body+'</main></body></html>',{status,headers:{...base,"content-type":"text/html; charset=utf-8"}});
}
function login(message="",status=200){
 return page("Sign in",brand+'<h1>Open your Spaces</h1><p>'+esc(message||"Search build notes, review decisions and pick up from your latest checkpoint.")+'</p><a class="action" href="'+root+'/login">Continue with Admetos <span>→</span></a><small>Choose your personal workspace when you sign in.</small>',"login",status)
}
const pageURL=id=>root+"?page="+encodeURIComponent(id),spaceURL=name=>root+"?space="+encodeURIComponent(name);
function item(h,t,s){return '<a class="item" href="'+esc(h)+'"><span>'+esc(t)+'</span><small>'+esc(s)+' &nbsp;›</small></a>'}
function link(h,t){return '<a class="back" href="'+esc(h)+'">‹ &nbsp;'+esc(t)+'</a>'}
function search(q,space){return '<form class="search" method="get" action="'+root+'"><input name="q" type="search" aria-label="Search" maxlength="100" placeholder="Search pages and decisions" value="'+esc(q)+'"><input type="hidden" name="space" value="'+esc(space)+'"><button>Search</button></form>'}
const group=n=>["Admetos","Poggle","Portfolio Command"].includes(n)||n.startsWith("Admetos ")||n.endsWith("| Admetos")?"Platform":n==="Pro"||n==="Shark"||n.endsWith(" Pro")?"Pro":"Products";
async function display(api,params){
 const q=(params.get("q")||"").trim().slice(0,100),space=(params.get("space")||"").slice(0,160),id=params.get("page");
 const offset=Math.min(2000000,Math.max(0,Number.parseInt(params.get("offset")||"0",10)||0));
 if(id){
  const doc=await api("poggle_read",{id,offset});
  const recent=offset?[]:await api("poggle_recent",{page:id});
  const text=esc(doc.body).replace(/^#{1,5} (.+)$/gm,"<h2>$1</h2>");
  return page(doc.title,link(id==="start"?root:spaceURL(doc.space),id==="start"?"Spaces":doc.space)+'<h1>'+esc(doc.title)+'</h1><small>Revision '+esc(doc.version)+' &nbsp; · &nbsp; '+esc(doc.updated.slice(0,10))+'</small>'+
   (doc.parent?item(pageURL(doc.parent),"Parent page","Open"):"")+
   recent.map(c=>'<div class="rec"><h2>'+esc(c.title)+'</h2>'+esc(c.body)+'</div>').join("")+
   '<article class="content">'+text+'</article>'+(offset?link(pageURL(id),"Beginning"):"")+
   (doc.nextOffset?item(pageURL(id)+"&offset="+doc.nextOffset,"Continue reading","Next section"):""),"reader")
 }
 if(q||space){
  const data=await api("poggle_search",{query:q,space,offset});
  return page(space||"Search",link(root,"All Spaces")+'<h1>'+esc(space||"Search results")+'</h1>'+search(q,space)+
    (data.items.map(p=>item(pageURL(p.id),p.title,space?p.updated.slice(0,10):p.space)).join("")||'<p class="sub">No matching pages.</p>')+
    (data.nextOffset?item(spaceURL(space)+"&q="+encodeURIComponent(q)+"&offset="+data.nextOffset,"More results","Next"):""))
 }
 const {spaces}=await api("poggle_spaces",{}),recent=await api("poggle_recent",{});
 let body='<h1>Spaces</h1><p class="sub lead">'+spaces.length+' Spaces · '+spaces.reduce((n,s)=>n+s.pages,0)+' pages · Private snapshot</p>'+search("","")+
  '<h2>Continue</h2>'+item(pageURL("start"),"Start here","Guide")+recent.slice(0,4).map(c=>item(pageURL(c.page),c.title,c.updated.slice(0,10))).join("");
 for(const name of ["Platform","Products","Pro"]){
   const a=spaces.filter(s=>group(s.space)===name);
   if(a.length)body+='<h2>'+name+' &nbsp;<small>'+a.length+'</small></h2><div class="columns">'+a.map(s=>item(spaceURL(s.space),s.space,s.pages+(s.pages===1?" page":" pages"))).join("")+'</div>';
 }
 return page("Spaces",body+'<p class="foot"><small>Private build records supplied by Admetos.</small></p>')
}
async function serve(req,env){
 const u=new URL(req.url),path=u.pathname;
 if(path===root+"/logout"&&req.method==="POST"){
  if(req.headers.get("origin")!==host)return new Response(null,{status:403,headers:base});
  return go(app,[cookie(key,"",0),cookie(flow,"",0)])
 }
 if(!["GET","HEAD"].includes(req.method))return new Response(null,{status:405,headers:base});
 if(path===root+"/login"){
  const verifier=random(),state=random();
  const challenge=b64(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(verifier)));
  const args=new URLSearchParams({response_type:"code",client_id:env.CLIENT_ID,redirect_uri:callback,scope:"openid poggle:read",resource,state,code_challenge:challenge,code_challenge_method:"S256"});
  return go(issuer+"/oauth2/authorize?"+args,[cookie(flow,state+"."+verifier,600)])
 }
 const auth=(path,headers,body)=>env.ACCOUNTS.fetch(new Request(issuer+path,{method:"POST",redirect:"manual",headers,body}));
 if(path===root+"/callback"){
  const [state,code_verifier]=value(req,flow).split("."),code=u.searchParams.get("code");
  if(!state||!code_verifier||state!==u.searchParams.get("state")||!code)return login("Sign in was interrupted. Start again to open your private workspace.",400);
  const r=await auth("/oauth2/token",{"content-type":"application/x-www-form-urlencoded"},new URLSearchParams({grant_type:"authorization_code",client_id:env.CLIENT_ID,code,redirect_uri:callback,resource,code_verifier}).toString());
  const grant=r.ok?await r.json():null;
  if(!grant?.access_token||grant.access_token.length>3650)return login("The session could not be confirmed. Sign in again.",401);
  return go(app,[cookie(flow,"",0),cookie(key,grant.access_token,Math.min(3600,Number(grant.expires_in)||900))])
 }
 if(path!==root&&path!==root+"/")return new Response(null,{status:404,headers:base});
 const token=value(req,key);if(!token)return login();
 const api=async(name,args)=>{
  const r=await auth("/mcp",{"content-type":"application/json",accept:"application/json, text/event-stream",authorization:"Bearer "+token},JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}));
  if(!r.ok)throw new Error(String(r.status));
  const {result}=await r.json();
  if(result?.isError)throw Error("404");
  return JSON.parse(result.content[0].text)
 };
 try{return await display(api,u.searchParams)}
 catch(e){
  if(e.message==="401")return login("Your session ended. Sign in again to continue.",401);
  if(e.message==="403")return login("This collection is private. Sign in with the owner account and select your personal workspace.",403);
  if(e.message==="404")return page("Page unavailable",link(root,"All Spaces")+"<h1>Page unavailable</h1>","",404);
  throw e;
 }
}
export default {async fetch(req,env){
 try{const response=await serve(req,env);return req.method==="HEAD"?new Response(null,{status:response.status,headers:response.headers}):response}
 catch{return page("Unavailable",brand+"<h1>Spaces are temporarily unavailable</h1><p>Try again in a moment.</p>","login",503)}
}};
