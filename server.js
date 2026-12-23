const express=require("express");const path=require("path");const {createProxyMiddleware}=require("http-proxy-middleware");const app=express();const PORT=process.env.PORT||8080;const BACKEND_API_URL=(process.env.BACKEND_API_URL||"https://crypto-management-production-5e04.up.railway.app").replace(/\/+$/,"");const publicDir=path.join(__dirname,"public");
const qrLoginRouter=require("./qr-login");
app.use("/api/qr-login",qrLoginRouter);

const cgCache=new Map();
app.get("/market-data/coingecko/*",async(req,res)=>{
  const apiPath=String(req.params[0]||"");
  if(!/^(simple\/price|coins\/markets|search|coins\/[a-z0-9-]+(?:\/market_chart)?)$/i.test(apiPath)){
    return res.status(404).json({ok:false,error:"unsupported-market-data-path"});
  }
  const query=req.originalUrl.includes("?")?req.originalUrl.slice(req.originalUrl.indexOf("?")):"";
  const cacheKey=apiPath+query;
  const cached=cgCache.get(cacheKey);
  const now=Date.now();
  if(cached&&now-cached.time<15000){
    res.set("Cache-Control","public, max-age=10");
    return res.json(cached.data);
  }
  try{
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8000);
    let upstream;
    try{
      upstream=await fetch("https://api.coingecko.com/api/v3/"+apiPath+query,{
        method:"GET",
        headers:{"accept":"application/json","user-agent":"XWalletMarketProxy/1.0"},
        signal:controller.signal
      });
    }finally{clearTimeout(timeout);}
    if(!upstream.ok){
      if(cached&&now-cached.time<300000){
        res.set("X-Market-Data-Cache","stale");
        return res.json(cached.data);
      }
      return res.status(upstream.status).json({ok:false,error:"market-data-upstream-"+upstream.status});
    }
    const data=await upstream.json();
    cgCache.set(cacheKey,{time:now,data});
    res.set("Cache-Control","public, max-age=10");
    res.set("X-Market-Data-Cache","fresh");
    return res.json(data);
  }catch(err){
    if(cached&&now-cached.time<300000){
      res.set("X-Market-Data-Cache","stale");
      return res.json(cached.data);
    }
    console.error("[market-data-proxy]",apiPath,err.message);
    return res.status(502).json({ok:false,error:"market-data-unavailable"});
  }
});
const proxy=createProxyMiddleware({target:BACKEND_API_URL,changeOrigin:true,ws:true,xfwd:true,logLevel:"warn",on:{error(err,req,res){console.error("[backend-proxy]",req.method,req.originalUrl,err.message);if(!res.headersSent)res.status(502).json({ok:false,error:"Backend service unavailable"})}}});
const backendPrefixes=["/api/","/wallet/","/proxy/","/admin/","/uploads/","/firebase/","/telegram/","/ws/"];
app.use((req,res,next)=>{if(req.path==="/app"||req.path.startsWith("/app/")||/\.html?$/i.test(req.path)){res.setHeader("Cache-Control","no-cache, must-revalidate");res.setHeader("Pragma","no-cache");}next()});
app.use((req,res,next)=>{if(backendPrefixes.some(p=>req.path.startsWith(p)))return proxy(req,res,next);next()});
app.use(express.static(publicDir,{extensions:["html"],etag:true,lastModified:true,setHeaders(res,filePath){if(/\.html?$/i.test(filePath)){res.setHeader("Cache-Control","no-cache, must-revalidate");res.setHeader("Pragma","no-cache");}}}));/* XW single-app shell routes: one Express app serves the shell and all module assets. */
app.get(["/app","/app/*"],(req,res)=>res.sendFile(path.join(publicDir,"wallet.html")));
app.get("/health",(_req,res)=>res.json({ok:true,service:"xwallet-frontend-v2",backend:BACKEND_API_URL}));
app.get("/qr-health",(_req,res)=>res.redirect(307,"/api/qr-login/health"));app.get("*",(req,res,next)=>{const candidate=path.join(publicDir,decodeURIComponent(req.path));if(candidate.startsWith(publicDir)&&require("fs").existsSync(candidate)&&require("fs").statSync(candidate).isFile())return res.sendFile(candidate);res.set("Cache-Control","no-cache, must-revalidate");res.sendFile(path.join(publicDir,"index.html"))});app.listen(PORT,"0.0.0.0",()=>console.log(`X-Wallet full frontend listening on ${PORT}; backend=${BACKEND_API_URL}`));