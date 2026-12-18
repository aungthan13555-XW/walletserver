const express=require("express");
const path=require("path");
const fs=require("fs");
const {createProxyMiddleware}=require("http-proxy-middleware");
const app=express();
const PORT=Number(process.env.PORT)||8080;
const BACKEND_API_URL=(process.env.BACKEND_API_URL||"https://crypto-management-production-5e04.up.railway.app").replace(/\/+$/ ,"");
const publicDir=path.join(__dirname,"public");

// Health must be served locally and must never wait for the API proxy.
app.get("/health",(_req,res)=>res.status(200).json({ok:true,service:"xwallet-frontend",backend:BACKEND_API_URL,uptime:Math.round(process.uptime())}));
app.get("/healthz",(_req,res)=>res.status(200).send("ok"));

const proxy=createProxyMiddleware({target:BACKEND_API_URL,changeOrigin:true,ws:true,xfwd:true,logLevel:"warn",proxyTimeout:15000,timeout:20000,on:{error(err,req,res){console.error("[backend-proxy]",req.method,req.originalUrl,err.message);if(res&&!res.headersSent)res.status(502).json({ok:false,error:"Backend service unavailable"});}}});
const backendPrefixes=["/api/","/wallet/","/proxy/","/admin/","/uploads/","/firebase/","/telegram/","/ws/"];
app.use((req,res,next)=>{if(backendPrefixes.some(p=>req.path.startsWith(p)))return proxy(req,res,next);next();});
app.use(express.static(publicDir,{extensions:["html"],maxAge:"1h",etag:true,fallthrough:true}));
app.get("*",(req,res)=>{const candidate=path.resolve(publicDir,"."+decodeURIComponent(req.path));if(candidate.startsWith(publicDir+path.sep)&&fs.existsSync(candidate)&&fs.statSync(candidate).isFile())return res.sendFile(candidate);res.sendFile(path.join(publicDir,"index.html"));});
const server=app.listen(PORT,"0.0.0.0",()=>console.log(`X-Wallet frontend listening on ${PORT}; backend=${BACKEND_API_URL}`));
server.keepAliveTimeout=65000;server.headersTimeout=66000;
process.on("uncaughtException",err=>{console.error("[uncaughtException]",err);});
process.on("unhandledRejection",reason=>{console.error("[unhandledRejection]",reason);});
