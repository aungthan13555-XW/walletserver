require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const admin = require('firebase-admin');
const path = require('path');
const axios = require('axios'); 
const speakeasy = require('speakeasy');
const qrcode = require('qrcode');
const multer = require('multer');
const FormData = require('form-data');
const upload = multer({ limits: { fileSize: 10 * 1024 * 1024, files: 3 } });

// Validate uploaded image bytes (not only the filename or client-supplied MIME type).
// Existing upload endpoints in this server accept image evidence/photos only.
function isAllowedImageFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) return false;
  const name = String(file.originalname || '').toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : '';
  if (!['jpg', 'jpeg', 'png'].includes(ext)) return false;
  const b = file.buffer;
  const isJpeg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const isPng = b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (ext === 'png') return isPng && (!file.mimetype || file.mimetype === 'image/png');
  return isJpeg && (!file.mimetype || file.mimetype === 'image/jpeg' || file.mimetype === 'image/jpg');
}
function withImageUpload(parser) {
  return (req, res, next) => parser(req, res, err => {
    if (err) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FILE_COUNT';
      return res.status(tooLarge ? 413 : 400).json({ ok: false, error: tooLarge ? 'file-too-large-or-too-many-files' : 'invalid-upload' });
    }
    const files = req.file ? [req.file] : Object.values(req.files || {}).flat();
    if (files.some(file => file.size > 10 * 1024 * 1024 || !isAllowedImageFile(file))) {
      return res.status(400).json({ ok: false, error: 'only-valid-jpg-jpeg-png-images-up-to-10mb-are-allowed' });
    }
    return next();
  });
}
  

const app = express();
app.disable('etag');
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const PORT = process.env.PORT || 8080;

/* ---------------------------------------------------------
   Telegram Loan Notify Function
--------------------------------------------------------- */
async function sendLoanToTelegram(text, photos = []) {
  const token = process.env.LOAN_TELEGRAM_BOT_TOKEN;
  const chats = (process.env.LOAN_TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean);

  if (!token || chats.length === 0) {
    console.error('❌ Loan Telegram bot not configured');
    return;
  }

  for (const chatId of chats) {
    try {
      // 先发文字
      await axios.post(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          chat_id: chatId,
          text,
          parse_mode: 'HTML'
        },
        { timeout: 10000 }
      );

      // 再发图片
      for (const photo of photos) {
        if (!photo) continue;

        const fd = new FormData();
        fd.append('chat_id', chatId);
        fd.append('photo', photo.buffer, {
          filename: photo.originalname || 'loan.jpg'
        });

        await axios.post(
          `https://api.telegram.org/bot${token}/sendPhoto`,
          fd,
          { headers: fd.getHeaders(), timeout: 15000 }
        );
      }

    } catch (err) {
      console.error(`Telegram loan send error for chat ${chatId}:`, err.response?.data || err.message);
    }
  }
}

/* ---------------------------------------------------------
   Multi-Platform Telegram Config Cache
--------------------------------------------------------- */
const platformConfigCache = {};

function getPlatformConfig(name) {
  try {
    const key = String(name || 'default').trim();
    if (platformConfigCache[key]) return platformConfigCache[key];

    const tokenEnv = `PLATFORM_${key.toUpperCase()}_BOT_TOKEN`;
    const chatIdsEnv = `PLATFORM_${key.toUpperCase()}_CHAT_IDS`;

    const token = process.env[tokenEnv] || (key === 'default' ? process.env.TELEGRAM_BOT_TOKEN || '' : '');
    const chatIds = (process.env[chatIdsEnv] || (key === 'default' ? process.env.TELEGRAM_CHAT_IDS || '' : '')).split(',').filter(Boolean);

    // Recharge-specific
    const rechargeToken = key === 'default'
      ? (process.env.RECHARGE_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '')
      : '';
    const rechargeChats = key === 'default'
      ? (process.env.RECHARGE_TELEGRAM_CHAT_IDS || process.env.TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean)
      : [];
    // Withdraw-specific
    const withdrawToken = key === 'default'
      ? (process.env.WITHDRAW_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '')
      : '';
    const withdrawChats = key === 'default'
      ? (process.env.WITHDRAW_TELEGRAM_CHAT_IDS || process.env.TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean)
      : [];
    // Trade-specific
    const tradeToken = key === 'default'
      ? (process.env.TRADE_TELEGRAM_BOT_TOKEN || process.env.TRADE_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '')
      : '';
    const tradeChats = key === 'default'
      ? (process.env.TRADE_TELEGRAM_CHAT_IDS || process.env.TRADE_CHAT_IDS || process.env.TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean)
      : [];
    // PLAN-specific
    const planToken = key === 'default'
      ? (process.env.PLAN_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '')
      : '';
    const planChats = key === 'default'
      ? (process.env.PLAN_TELEGRAM_CHAT_IDS || process.env.TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean)
      : [];
    // Loan-specific
    const loanToken = key === 'default'
      ? (process.env.LOAN_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '')
      : '';
    const loanChats = key === 'default'
      ? (process.env.LOAN_TELEGRAM_CHAT_IDS || process.env.TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean)
      : [];

    const config = {
      platform_id: key,
      bot_token: token,
      chat_ids: chatIds,
      recharge_bot_token: rechargeToken,
      recharge_chat_ids: rechargeChats,
      withdraw_bot_token: withdrawToken,
      withdraw_chat_ids: withdrawChats,
      trade_bot_token: tradeToken,
      trade_chat_ids: tradeChats,
      plan_bot_token: planToken,
      plan_chat_ids: planChats,
      loan_bot_token: loanToken,
      loan_chat_ids: loanChats
    };

    // Also resolve a display name: look for PLATFORM_<NAME>_NAME or capitalize key
    const nameEnv = `PLATFORM_${key.toUpperCase()}_NAME`;
    config.platform_name = process.env[nameEnv] || (key === 'default' ? 'Default' : key.toUpperCase());

    platformConfigCache[key] = config;
    console.log('[PLATFORM] Loaded config for:', key, 'token:', token ? '***' : 'MISSING', 'chats:', chatIds.length);
    return config;
  } catch (e) {
    console.error('[PLATFORM] getPlatformConfig error:', e.message);
    return { platform_id: String(name || 'default'), bot_token: '', chat_ids: [], recharge_bot_token: '', recharge_chat_ids: [], withdraw_bot_token: '', withdraw_chat_ids: [], trade_bot_token: '', trade_chat_ids: [], plan_bot_token: '', plan_chat_ids: [], loan_bot_token: '', loan_chat_ids: [], platform_name: String(name || 'Default') };
  }
}

async function sendPlatformTelegram(platformId, message, photoData, type = '') {
  try {
    // 1. 先从内存 cache 查
    let cfg = getPlatformConfig(platformId);

    // 2. 如果 cache 没有 token，从 Firebase platforms 表查
    if ((!cfg.bot_token || cfg.chat_ids.length === 0) && db && platformId !== 'default') {
      try {
        const snap = await db.ref(`platforms/${platformId}`).once('value');
        if (snap.exists()) {
          const p = snap.val();
          const fbToken = String(p.bot_token || '').trim();
          const fbChats = String(p.chat_ids || '').split(',').map(s => s.trim()).filter(Boolean);
          const fbRechargeToken = String(p.recharge_bot_token || '').trim();
          const fbRechargeChats = String(p.recharge_chat_ids || '').split(',').map(s => s.trim()).filter(Boolean);
          const fbWithdrawToken = String(p.withdraw_bot_token || '').trim();
          const fbWithdrawChats = String(p.withdraw_chat_ids || '').split(',').map(s => s.trim()).filter(Boolean);
          const fbTradeToken = String(p.trade_bot_token || '').trim();
          const fbTradeChats = String(p.trade_chat_ids || '').split(',').map(s => s.trim()).filter(Boolean);
          const fbPlanToken = String(p.plan_bot_token || '').trim();
          const fbPlanChats = String(p.plan_chat_ids || '').split(',').map(s => s.trim()).filter(Boolean);
          const fbLoanToken = String(p.loan_bot_token || '').trim();
          const fbLoanChats = String(p.loan_chat_ids || '').split(',').map(s => s.trim()).filter(Boolean);
          if (fbToken && fbChats.length > 0) {
            cfg = {
              platform_id: platformId,
              bot_token: fbToken,
              chat_ids: fbChats,
              recharge_bot_token: fbRechargeToken,
              recharge_chat_ids: fbRechargeChats,
              withdraw_bot_token: fbWithdrawToken,
              withdraw_chat_ids: fbWithdrawChats,
              trade_bot_token: fbTradeToken,
              trade_chat_ids: fbTradeChats,
              plan_bot_token: fbPlanToken,
              plan_chat_ids: fbPlanChats,
              loan_bot_token: fbLoanToken,
              loan_chat_ids: fbLoanChats,
              platform_name: p.name || platformId
            };
            // 回写内存 cache，后续调用直接命中
            platformConfigCache[platformId] = cfg;
            console.log('[PLATFORM] Loaded config from Firebase for:', platformId, 'token:', cfg.bot_token ? '***' : 'MISSING', 'chats:', fbChats.length);
          }
        }
      } catch (e) {
        console.error('[PLATFORM] Firebase lookup error for', platformId, ':', e.message);
      }
    }

    // Select type-specific or fallback token/chat_ids
    let activeToken = cfg.bot_token;
    let activeChatIds = cfg.chat_ids;
    if (type === 'recharge') {
      activeToken = cfg.recharge_bot_token || cfg.bot_token;
      activeChatIds = (cfg.recharge_chat_ids && cfg.recharge_chat_ids.length > 0) ? cfg.recharge_chat_ids : cfg.chat_ids;
    } else if (type === 'withdraw') {
      activeToken = cfg.withdraw_bot_token || cfg.bot_token;
      activeChatIds = (cfg.withdraw_chat_ids && cfg.withdraw_chat_ids.length > 0) ? cfg.withdraw_chat_ids : cfg.chat_ids;
    } else if (type === 'trade') {
      activeToken = cfg.trade_bot_token || cfg.bot_token;
      activeChatIds = (cfg.trade_chat_ids && cfg.trade_chat_ids.length > 0) ? cfg.trade_chat_ids : cfg.chat_ids;
    } else if (type === 'plan') {
      activeToken = cfg.plan_bot_token || cfg.bot_token;
      activeChatIds = (cfg.plan_chat_ids && cfg.plan_chat_ids.length > 0) ? cfg.plan_chat_ids : cfg.chat_ids;
    } else if (type === 'loan') {
      activeToken = cfg.loan_bot_token || cfg.bot_token;
      activeChatIds = (cfg.loan_chat_ids && cfg.loan_chat_ids.length > 0) ? cfg.loan_chat_ids : cfg.chat_ids;
    }

    if (!activeToken || activeChatIds.length === 0) {
      // 3. 最终 fallback 到 default
      if (platformId !== 'default') {
        console.log('[PLATFORM] No config for', platformId, 'falling back to default');
        return sendPlatformTelegram('default', message, photoData, type);
      }
      return;
    }
    const text = String(message || '').slice(0, 4096);
    for (const chatId of activeChatIds) {
      try {
        await axios.post(
          `https://api.telegram.org/bot${activeToken}/sendMessage`,
          { chat_id: chatId, text, parse_mode: 'HTML' },
          { timeout: 10000 }
        );
      } catch (err) {
        console.error(`[PLATFORM] TG send error for ${cfg.platform_id} chat ${chatId}:`, err.response?.data || err.message);
      }
      // 发送图片（如果有）
      if (photoData && photoData.buffer) {
        try {
          const fd = new FormData();
          fd.append('chat_id', chatId);
          fd.append('photo', photoData.buffer, {
            filename: photoData.filename || 'proof.jpg'
          });
          await axios.post(
            `https://api.telegram.org/bot${activeToken}/sendPhoto`,
            fd,
            { headers: fd.getHeaders ? fd.getHeaders() : { 'Content-Type': 'multipart/form-data' }, timeout: 15000 }
          );
        } catch (err) {
          console.error(`[PLATFORM] TG sendPhoto error for ${cfg.platform_id} chat ${chatId}:`, err.response?.data || err.message);
        }
      }
    }
  } catch (e) {
    console.error('[PLATFORM] sendPlatformTelegram error:', e.message);
  }
}

/* --------------------- Global safety handlers --------------------- */
process.on('unhandledRejection', (reason, p) => {
  console.error('UNHANDLED REJECTION at: Promise', p, 'reason:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION', err);
});
// 生成 2FA 密钥和二维码
app.post('/api/admin/generate-2fa', async (req, res) => {
  const { adminId } = req.body;

  if (!adminId) {
    return res.status(400).json({ ok: false, message: '管理员账号不能为空' });
  }

  try {
    // 查询管理员昵称
    let nickname = '';
    const adminSnap = await db.ref(`admins/${adminId}`).once('value');
    if (adminSnap.exists()) {
      nickname = adminSnap.val().nickname || adminId;
    }

    const name = nickname ? `管理后台-${nickname}` : '管理后台';
    const secret = speakeasy.generateSecret({ name });

    // 写入待验证密钥
    await db.ref(`admins/${adminId}/2fa_pending_secret`).set(secret.base32);

    qrcode.toDataURL(secret.otpauth_url, function (err, qr_code) {
      if (err) {
        return res.status(500).json({ ok: false, message: '二维码生成失败' });
      }
      res.json({
        ok: true,
        qr_code: qr_code,
        secret: secret.base32
      });
    });
  } catch (e) {
    console.error('generate-2fa error', e);
    return res.status(500).json({ ok: false, message: '服务器错误' });
  }
});

// 验证 2FA 验证码
app.post('/api/admin/verify-2fa', async (req, res) => {
  const { adminId, code } = req.body;

  if (!adminId || !code) {
    return res.status(400).json({ ok: false, message: '管理员账号和验证码不能为空' });
  }

  try {
    const secretSnap = await db.ref(`admins/${adminId}/2fa_pending_secret`).once('value');
    if (!secretSnap.exists()) {
      return res.status(400).json({ ok: false, message: '请先生成2FA密钥' });
    }

    const secret = secretSnap.val();
    const verified = speakeasy.totp.verify({
      secret: secret,
      encoding: 'base32',
      token: code
    });

    if (verified) {
      await db.ref(`admins/${adminId}/_2fa_secret`).set(secret);
      await db.ref(`admins/${adminId}/_2fa_bound`).set(true);
      await db.ref(`admins/${adminId}/2fa_pending_secret`).remove();
      return res.json({ ok: true, message: '2FA绑定成功' });
    } else {
      return res.status(400).json({ ok: false, message: '验证码错误' });
    }
  } catch (e) {
    console.error('verify-2fa error', e);
    return res.status(500).json({ ok: false, message: '服务器错误' });
  }
});
/* ---------------------------------------------------------
   Middleware
--------------------------------------------------------- */
app.use(cors({
  origin: '*',
  methods: ['GET','POST','OPTIONS'],
  allowedHeaders: ['Content-Type','x-user-id','x-userid','Authorization','X-User-Id']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static(path.join(__dirname,'public')));

/* ---------------------------------------------------------
   Firebase RTDB init (optional)
--------------------------------------------------------- */
let db = null;
try {
  const admin = require('firebase-admin');
  if (process.env.FIREBASE_SERVICE_ACCOUNT && process.env.FIREBASE_DATABASE_URL) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: process.env.FIREBASE_DATABASE_URL
    });
    db = admin.database();
    console.log('✅ Firebase RTDB connected');
  } else {
    console.warn('⚠️ Firebase ENV missing');
  }
} catch (e) {
  console.warn('❌ Firebase init failed:', e.message);
}

/* ---------------------------------------------------------
   Helpers
--------------------------------------------------------- */
function now(){ return Date.now(); }
function usTime(ts){ return new Date(ts).toLocaleString('en-US',{ timeZone:'America/New_York' }); }
function genOrderId(prefix){ return `${prefix || 'ORD'}-${now()}-${Math.floor(1000+Math.random()*9000)}`; }
function safeNumber(v, fallback=0){
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function isSafeUid(uid){
  if(!uid || typeof uid !== 'string') return false;
  if(/[.#$\[\]]/.test(uid)) return false;
  if(uid.indexOf('{{') !== -1 || uid.indexOf('}}') !== -1) return false;
  if(uid.length < 2 || uid.length > 512) return false;
  return true;
}
function hashPhrase(phrase) {
  return crypto.createHash('sha256').update(String(phrase).trim().toLowerCase()).digest('hex');
}
async function ensureUserExists(uid){
  if(!db) return;
  if(!isSafeUid(uid)) return;

  const ref = db.ref(`users/${uid}`);
  const snap = await ref.once('value');

  if(snap.exists()) return;

  const ts = now();
  await ref.update({
  userid: uid,
  wallet: "",
  balance: 0,

  created: ts,        // 注册时间
  loginTime: ts,      // 上线时间
  lastOnline: ts,     // 最后在线

  updated: ts
 });
}

// ================================
// USDT 价格缓存（CoinGecko）
// ================================
const PRICE_CACHE = {
  USDT: 1
};

// CoinGecko 币种映射（常用 + 可无限扩展）
const COINGECKO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  BNB: 'binancecoin',
  SOL: 'solana',
  XRP: 'ripple',
  ADA: 'cardano',
  DOGE: 'dogecoin',
  TRX: 'tron',
  AVAX: 'avalanche-2',
  DOT: 'polkadot',
  MATIC: 'matic-network',
  LTC: 'litecoin',
  BCH: 'bitcoin-cash',
  LINK: 'chainlink',
  ATOM: 'cosmos',
  ETC: 'ethereum-classic',
  FIL: 'filecoin',
  ICP: 'internet-computer',
  APT: 'aptos',
  ARB: 'arbitrum',
  OP: 'optimism',
  NEAR: 'near',
  EOS: 'eos',
  XTZ: 'tezos',
  XLM: 'stellar',
  SAND: 'the-sandbox',
  MANA: 'decentraland',
  APE: 'apecoin',
  AXS: 'axie-infinity',
  GALA: 'gala',
  FTM: 'fantom',
  RUNE: 'thorchain',
  KAVA: 'kava',
  CRV: 'curve-dao-token',
  UNI: 'uniswap',
  AAVE: 'aave',
  CAKE: 'pancakeswap-token',
  DYDX: 'dydx',
  INJ: 'injective-protocol',
  SUI: 'sui'
};

// 拉取 CoinGecko 行情（稳定，不封云）
async function fetchCoinGeckoPrices(){
  try{
    const ids = Object.values(COINGECKO_IDS).join(',');
    const res = await axios.get(
      'https://api.coingecko.com/api/v3/simple/price',
      {
        params: {
          ids,
          vs_currencies: 'usd'
        },
        timeout: 10000
      }
    );

    for(const [symbol, id] of Object.entries(COINGECKO_IDS)){
      const price = res.data[id]?.usd;
      if(price && price > 0){
        PRICE_CACHE[symbol] = price;
      }
    }

    PRICE_CACHE.USDT = 1;
    console.log('[PRICE] CoinGecko updated:', Object.keys(PRICE_CACHE).length);

  }catch(e){
    console.log('[PRICE] CoinGecko error:', e.message);
  }
}

// 启动 & 定时刷新（10 秒一次，后台足够）
fetchCoinGeckoPrices();
setInterval(fetchCoinGeckoPrices, 10000);

// ================================
// USDT 估算工具（统一）
// ================================
function getUSDTPrice(coin){
  if(!coin) return null;
  return PRICE_CACHE[String(coin).toUpperCase()] || null;
}

function calcEstimateUSDT(amount, coin){
  const p = getUSDTPrice(coin);
  if(!p) return null;
  return Number((safeNumber(amount, 0) * p).toFixed(4));
}
/* ---------------------------------------------------------
   SSE utilities
   - Used by: recharge page, withdraw page, buy/sell, and
     🔔 notification bell (main page listens for update events
     with typeName 'recharge'/'withdraw' to show notifications)
--------------------------------------------------------- */
global.__sseClients = global.__sseClients || [];

function sendSSE(res, payloadStr, eventName){
  try {
    if (res.finished || (res.connection && res.connection.destroyed)) return false;
    if (eventName) res.write(`event: ${eventName}\n`);
    res.write(`data: ${payloadStr}\n\n`);
    return true;
  } catch(e){
    return false;
  }
}

function broadcastSSE(payloadObj){
  const payload = JSON.stringify(payloadObj);
  const toKeep = [];
  global.__sseClients.forEach(client => {
    try {
      const { res, uid } = client;
      if (!res || (res.finished || (res.connection && res.connection.destroyed))) {
        return;
      }
      const eventName = payloadObj && payloadObj.type ? String(payloadObj.type) : null;

      if (payloadObj && payloadObj.order && payloadObj.order.userId) {
        if (uid === null || uid === undefined || String(uid) === String(payloadObj.order.userId)) {
          const ok = sendSSE(res, payload, eventName);
          if (ok) toKeep.push(client);
        } else {
          toKeep.push(client);
        }
      } else if (payloadObj && payloadObj.userId) {
        if (uid === null || uid === undefined || String(uid) === String(payloadObj.userId)) {
          const ok = sendSSE(res, payload, eventName);
          if (ok) toKeep.push(client);
        } else {
          toKeep.push(client);
        }
      } else {
        const ok = sendSSE(res, payload, eventName);
        if (ok) toKeep.push(client);
      }
    } catch(e){}
  });
  global.__sseClients = toKeep;
}

async function calcPortfolio(uid){
  const port = {};
  const orderTypes = ['buysell', 'swap', 'transfers'];
  for (const t of orderTypes) {
    const osnap = await db.ref(`orders/${t}`).once('value');
    const orders = osnap.val() || {};
    for (const [, o] of Object.entries(orders)) {
      const belongsToUser = t === 'transfers'
        ? (String(o.fromUid || '') === uid || String(o.toUid || '') === uid)
        : String(o.userId || o.user || o.uid || '') === uid;
      if (!belongsToUser) continue;
      if (t === 'buysell') {
        const coin = o.coin || '';
        const qty = Number(o.coinQty || o.qty || o.quantity || 0);
        const isBuy = String(o.side || o.tradeType || o.type || '').toLowerCase() === 'buy';
        if (coin && qty > 0) port[coin] = (port[coin] || 0) + (isBuy ? qty : -qty);
      }
      if (t === 'swap') {
        const scoin = o.coin || '';
        const samt = Number(o.amount || 0);
        const uamt = Number(o.usdtAmount || 0);
        if (scoin && samt > 0) port[scoin] = (port[scoin] || 0) - samt;
        if (uamt > 0) port['USDT'] = (port['USDT'] || 0) + uamt;
      }
      if (t === 'transfers') {
        const coin = String(o.coin || '').toUpperCase();
        const amount = Number(o.amount || 0);
        const fee = Number(o.fee || 0);
        if (coin && coin !== 'USDT' && amount > 0) {
          if (String(o.fromUid || '') === uid) port[coin] = (port[coin] || 0) - amount - fee;
          if (String(o.toUid || '') === uid) port[coin] = (port[coin] || 0) + amount;
        }
      }
    }
  }
  const filtered = {};
  for (const [coin, qty] of Object.entries(port)) {
    if (qty > 0.0000001) filtered[coin] = Number(qty.toFixed(6));
  }
  return filtered;
}

function objToSortedArray(objOrNull){
  if(!objOrNull) return [];
  try {
    const arr = Object.values(objOrNull);
    return arr.sort((a,b)=> (b.timestamp||b.time||0) - (a.timestamp||a.time||0));
  } catch(e){
    return [];
  }
}

/* ---------------------------------------------------------
   Root
--------------------------------------------------------- */
app.get('/', (_,res)=> res.send('✅ NEXBIT Backend (RTDB) Running'));

/* ---------------------------------------------------------
   Basic user sync
--------------------------------------------------------- */
app.post('/api/users/sync', async (req, res) => {
  try {
    const { userid, userId, invitedBy } = req.body;
    const uid = userid || userId;
    if(!uid) return res.status(400).json({ ok:false, message:'no uid' });
    if(!db) {
      if (req.body && req.body.qrLogin === true) return res.status(503).json({ ok:false, error:'firebase-database-unavailable', uid, userExists:false });
      return res.json({ ok:true, message:'no-db' });
    }

    const userRef = db.ref('users/' + uid);
    const initialUserSnap = await userRef.once('value');
    if (req.body && req.body.qrLogin === true && !initialUserSnap.exists()) {
      return res.status(404).json({ ok:false, error:'qr-approved-user-not-found-in-business-database', uid, userExists:false });
    }
    const createdSnap = await userRef.child('created').once('value');
    const createdVal = createdSnap.exists() ? createdSnap.val() : null;
    const created = (createdVal !== null && createdVal !== undefined) ? createdVal : now();
    const balanceSnap = await userRef.child('balance').once('value');

    const balance = safeNumber(balanceSnap.exists() ? balanceSnap.val() : 0, 0);

const userSnap = await userRef.once('value');
const oldData = userSnap.val() || {};

// ===================================
// ✅ 防止覆盖上级关系
// ===================================

const updateData = {

  userid: uid,

  created,
  updated: now(),
  balance,

  loginTime: now(),
  lastOnline: now()

};

// 只有第一次才允许绑定上级
if (
    invitedBy &&
    !oldData.invitedBy &&
    invitedBy !== uid
) {

    updateData.invitedBy = invitedBy;

    console.log(
      '推荐关系绑定成功:',
      uid,
      '->',
      invitedBy
    );
}

await userRef.update(updateData);
    // =====================================
// ✅ 自动创建下级列表
// =====================================
if (
    invitedBy &&
    !oldData.invitedBy &&
    invitedBy !== uid
) {

    await db.ref(`referrals/${invitedBy}/${uid}`).set({

        uid,
        createdAt: Date.now()

    });

    console.log(
        '下级列表创建成功:',
        invitedBy,
        '->',
        uid
    );
}

    return res.json({ ok:true, uid, userExists:true });
  } catch(e){
    console.error('users sync error', e);
    return res.status(500).json({ ok:false, error:'users-sync-failed' });
  }
});
app.post('/api/users/online', async (req,res)=>{
  try{

    const { userid, userId } = req.body;
    const uid = userid || userId;

    if(!uid){
      return res.json({ok:false,message:'no uid'});
    }

    if(!db){
      return res.json({ok:true,message:'no-db'});
    }

    const ref = db.ref('users/' + uid);

    await ref.update({
      lastOnline: now()
    });

    res.json({ok:true});

  }catch(e){
    console.error('online error',e);
    res.json({ok:false});
  }
});
// ===== Recovery phrase backup =====
app.post('/api/recovery/backup', async (req, res) => {
  try {
    if (!db) return res.json({ ok: false, error: 'no-db' });
    const { userId, phrase } = req.body;
    if (!userId || !phrase) return res.status(400).json({ ok: false, error: 'missing fields' });
    if (!isSafeUid(userId)) return res.status(400).json({ ok: false, error: 'invalid uid' });

    const phraseHash = hashPhrase(phrase);
    await db.ref(`recovery/${phraseHash}`).set({
      userId,
      created: now()
    });

    await db.ref(`users/${userId}/recoveryHash`).set(phraseHash);

    return res.json({ ok: true });
  } catch(e) {
    console.error('recovery backup error', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ===== Recovery phrase restore =====
app.post('/api/recovery/restore', async (req, res) => {
  try {
    if (!db) return res.json({ ok: false, error: 'no-db' });
    const { phrase } = req.body;
    if (!phrase) return res.status(400).json({ ok: false, error: 'missing phrase' });

    const phraseHash = hashPhrase(phrase);
    const snap = await db.ref(`recovery/${phraseHash}`).once('value');

    if (!snap.exists()) {
      return res.json({ ok: false, error: 'phrase not found' });
    }

    const data = snap.val();
    const uid = data.userId;

    const [balSnap, userSnap] = await Promise.all([
      db.ref(`users/${uid}/balance`).once('value'),
      db.ref(`users/${uid}`).once('value')
    ]);

    const balance = safeNumber(balSnap.val(), 0);
    const userData = userSnap.val() || {};

    return res.json({
      ok: true,
      userId: uid,
      balance,
      created: userData.created
    });
  } catch(e) {
    console.error('recovery restore error', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// ===== 全量快照备份（恢复词 → 完整钱包快照） =====
// 接受 phraseHash（前端已有 SHA256 哈希），汇聚用户全部数据存入 recovery 路径
app.get('/api/recovery/snapshot/status/:uid', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'no-db' });
    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    const snap = await db.ref(`users/${uid}/recoveryHash`).once('value');
    return res.json({ ok:true, hasBackup:!!snap.val() });
  } catch (e) {
    console.error('recovery snapshot status error', e);
    return res.status(500).json({ ok:false, error:'recovery-status-failed' });
  }
});

app.post('/api/recovery/snapshot/backup', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'database-unavailable' });
    const { userId, phraseHash, password } = req.body || {};
    if (!userId || !/^[a-f0-9]{64}$/i.test(String(phraseHash || '')) || !password) {
      return res.status(400).json({ ok:false, error:'missing-or-invalid-fields' });
    }
    if (!isSafeUid(userId)) return res.status(400).json({ ok:false, error:'invalid uid' });

    const userRef = db.ref(`users/${userId}`);
    const userSnap = await userRef.once('value');
    if (!userSnap.exists()) return res.status(404).json({ ok:false, error:'wallet-not-found' });
    const user = userSnap.val() || {};
    let passwordOK = false;
    if (user.passwordHash) passwordOK = await bcrypt.compare(String(password), String(user.passwordHash));
    else if (user.settings && user.settings.loginPassword) {
      const a = Buffer.from(String(password)), b = Buffer.from(String(user.settings.loginPassword));
      passwordOK = a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (!passwordOK) return res.status(401).json({ ok:false, error:'incorrect-password' });

    const orderTypes = ['recharge','withdraw','buysell','swap','plan','loans','transfers'];
    const snaps = await Promise.all(orderTypes.map(t => db.ref(`orders/${t}`).once('value')));
    const orders = {};
    const portfolioMap = {};
    for (let i=0;i<orderTypes.length;i++) {
      const type = orderTypes[i];
      const raw = snaps[i].val() || {};
      const rows = Object.values(raw).filter(o =>
        String(o.userId || o.user || o.uid || '') === String(userId) ||
        (type === 'transfers' && (String(o.fromUid || '') === String(userId) || String(o.toUid || '') === String(userId)))
      ).map(o => ({...o, orderType:type}));
      orders[type] = sortByTimeDesc(rows);
      if (type === 'buysell') {
        for (const o of rows) {
          const coin = String(o.coin || '').toUpperCase();
          const qty = Number(o.coinQty || o.qty || o.quantity || 0);
          const side = String(o.side || o.tradeType || o.type || '').toLowerCase();
          if (coin && qty > 0 && (o.status === 'completed' || o.processed === true || side === 'buy')) {
            portfolioMap[coin] = (portfolioMap[coin] || 0) + (side === 'buy' ? qty : -qty);
          }
        }
      }
    }
    const portfolio = {};
    for (const [coin, qty] of Object.entries(portfolioMap)) if (qty > 0.0000001) portfolio[coin] = Number(qty.toFixed(8));
    const userData = {...user};
    delete userData.passwordHash;
    delete userData.deviceSessions;
    delete userData.recoveryHash;
    if (userData.settings) {
      userData.settings = {...userData.settings};
      delete userData.settings.loginPassword;
    }
    const snapshot = {
      balance:safeNumber(user.balance,0), portfolio, orders,
      transfers:orders.transfers || [],
      rewardState:user.rewardState || user.rewards || {},
      userData,
      updatedAt:now(), version:2
    };
    const recoveryRef = db.ref(`recovery/${phraseHash}`);
    await recoveryRef.set({userId:String(userId),created:now(),snapshot});
    await userRef.child('recoveryHash').set(String(phraseHash));
    return res.json({ok:true,balance:snapshot.balance,coinCount:Object.keys(portfolio).length,snapshotVersion:2});
  } catch(e) {
    console.error('recovery snapshot backup error',e);
    return res.status(500).json({ok:false,error:'recovery-backup-failed'});
  }
});

app.post('/api/recovery/snapshot/restore', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ok:false,error:'database-unavailable'});
    const body = req.body || {};
    const phraseHash = /^[a-f0-9]{64}$/i.test(String(body.phraseHash || ''))
      ? String(body.phraseHash).toLowerCase()
      : (body.phrase ? hashPhrase(body.phrase) : '');
    if (!phraseHash) return res.status(400).json({ok:false,error:'missing-or-invalid-recovery-phrase'});
    const snap = await db.ref(`recovery/${phraseHash}`).once('value');
    if (!snap.exists()) return res.status(404).json({ok:false,error:'phrase-not-found'});
    const record = snap.val() || {};
    const uid = String(record.userId || '');
    if (!isSafeUid(uid)) return res.status(404).json({ok:false,error:'wallet-not-found'});
    const liveUserSnap = await db.ref(`users/${uid}`).once('value');
    if (!liveUserSnap.exists()) return res.status(404).json({ok:false,error:'wallet-not-found'});
    const snapshot = record.snapshot || {};
    const sessionId = crypto.randomBytes(16).toString('hex');
    const sessionToken = crypto.randomBytes(32).toString('hex');
    await db.ref(`users/${uid}/deviceSessions/${sessionId}`).set({
      status:'active', tokenHash:xwQrHash(sessionToken), createdAt:Date.now(),
      label:String(body.deviceLabel || 'Recovery device').slice(0,100),
      userAgent:String(req.headers['user-agent'] || '').slice(0,240)
    });
    return res.json({
      ok:true,userExists:true,uid,userId:uid,
      balance:safeNumber(snapshot.balance,0),
      portfolio:snapshot.portfolio || {},
      orders:snapshot.orders || {recharge:[],withdraw:[],buysell:[],swap:[],plan:[],loans:[],transfers:[]},
      transfers:snapshot.transfers || [],
      rewardState:snapshot.rewardState || {},
      userData:snapshot.userData || {},
      deviceSession:{sessionId,sessionToken},
      updatedAt:snapshot.updatedAt || record.created || now()
    });
  } catch(e) {
    console.error('recovery snapshot restore error',e);
    return res.status(500).json({ok:false,error:'recovery-restore-failed'});
  }
});

app.get('/api/device-sync/:uid', async (req,res) => {
  try {
    if (!db) return res.status(503).json({ok:false,error:'database-unavailable'});
    const uid=String(req.params.uid || '');
    const sessionId=String(req.headers['x-xw-device-session'] || '');
    const token=String(req.headers['x-xw-device-token'] || '');
    if (!isSafeUid(uid) || !/^[a-f0-9]{32}$/i.test(sessionId) || !/^[a-f0-9]{64}$/i.test(token))
      return res.status(401).json({ok:false,error:'invalid-device-session'});
    const sessionSnap=await db.ref(`users/${uid}/deviceSessions/${sessionId}`).once('value');
    const session=sessionSnap.val() || {};
    if (session.status!=='active' || !xwQrSafeEqual(xwQrHash(token),String(session.tokenHash || '')))
      return res.status(401).json({ok:false,error:'invalid-device-session'});
    const userSnap=await db.ref(`users/${uid}`).once('value');
    if (!userSnap.exists()) return res.status(404).json({ok:false,error:'wallet-not-found'});
    const user=userSnap.val() || {};
    const types=['recharge','withdraw','buysell','swap','plan','loans','transfers'];
    const snaps=await Promise.all(types.map(t=>db.ref(`orders/${t}`).once('value')));
    const orders={};
    for(let i=0;i<types.length;i++){
      const t=types[i], raw=snaps[i].val() || {};
      orders[t]=sortByTimeDesc(Object.values(raw).filter(o =>
        String(o.userId || o.user || o.uid || '')===uid ||
        (t==='transfers' && (String(o.fromUid || '')===uid || String(o.toUid || '')===uid))
      ));
    }
    const portfolio=await calcPortfolio(uid);
    const userData={...user};
    delete userData.passwordHash; delete userData.deviceSessions; delete userData.recoveryHash;
    if(userData.settings){userData.settings={...userData.settings};delete userData.settings.loginPassword;}
    await db.ref(`users/${uid}/deviceSessions/${sessionId}/lastSeenAt`).set(Date.now());
    return res.json({ok:true,userExists:true,uid,balance:safeNumber(user.balance,0),portfolio,orders,
      userData,transfers:orders.transfers || [],rewardState:user.rewardState || user.rewards || {}});
  } catch(e) {
    console.error('device sync error',e);
    return res.status(500).json({ok:false,error:'device-sync-failed'});
  }
});

// ===== X-WALLET internal transfer: QR receive + atomic/idempotent ledger transfer =====
app.get('/api/internal-transfer/qr', async (req, res) => {
  try {
    const uid = String(req.query.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid-uid' });
    res.set('Cache-Control', 'private, max-age=300, stale-while-revalidate=60');
    const amountRaw = req.query.amount;
    const amount = amountRaw === undefined || amountRaw === '' ? null : Number(amountRaw);
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 1000000000)) return res.status(400).json({ ok:false, error:'invalid-amount' });
    const payload = JSON.stringify({ type:'xwallet-transfer', uid, ...(amount !== null ? { amount:Number(amount.toFixed(8)) } : {}) });
    const qrDataUrl = await qrcode.toDataURL(payload, { errorCorrectionLevel:'M', margin:2, width:320, color:{ dark:'#071226', light:'#FFFFFF' } });
    return res.json({ ok:true, uid, qrDataUrl });
  } catch (e) {
    console.error('/api/internal-transfer/qr error', e);
    return res.status(500).json({ ok:false, error:'qr-generation-failed' });
  }
});

app.post('/api/internal-transfer', async (req, res) => {
  let debitApplied = false;
  let creditApplied = false;
  let senderBalanceRef = null;
  let receiverBalanceRef = null;
  let senderLockRef = null;
  let lockToken = '';
  let requestRef = null;
  let requestId = '';
  let transferId = '';
  let senderUid = '';
  let receiverUid = '';
  let coin = '';
  let totalDebit = 0;
  let amount = 0;
  try {
    if (!db) return res.status(503).json({ok:false,error:'database-unavailable'});
    senderUid = String(req.body.fromUid || '').trim();
    receiverUid = String(req.body.toUid || '').trim();
    coin = String(req.body.coin || '').trim().toUpperCase();
    amount = Number(req.body.amount);
    requestId = String(req.body.requestId || '').trim();
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return res.status(400).json({ok:false,error:'Invalid transfer request. Please retry.'});
    if (!isSafeUid(senderUid) || !isSafeUid(receiverUid) || !/^[A-Za-z0-9_-]{4,128}$/.test(senderUid) || !/^[A-Za-z0-9_-]{4,128}$/.test(receiverUid) || senderUid === receiverUid) return res.status(400).json({ok:false,error:'Invalid recipient UID'});
    if (!/^[A-Z0-9]{2,12}$/.test(coin)) return res.status(400).json({ok:false,error:'Invalid asset'});
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ok:false,error:'Enter a valid amount'});

    requestRef = db.ref(`internal_transfer_requests/${requestId}`);
    const [fromSnap,toSnap] = await Promise.all([db.ref(`users/${senderUid}`).once('value'),db.ref(`users/${receiverUid}`).once('value')]);
    if (!fromSnap.exists()) return res.status(404).json({ok:false,error:'Sender account not found'});
    if (!toSnap.exists()) return res.status(404).json({ok:false,error:'Recipient account not found'});
    const fromUser = fromSnap.val() || {};

    // A request ID is reserved once. A retry of a completed request returns the original receipt.
    const reservation = await requestRef.transaction(current => {
      if (current && current.status === 'success') return;
      if (current && current.status === 'processing' && Number(current.updatedAt || 0) > Date.now()-120000) return;
      return { status:'processing', fromUid:senderUid, toUid:receiverUid, coin, amount, updatedAt:Date.now() };
    });
    if (!reservation.committed) {
      const existing = (await requestRef.once('value')).val() || {};
      if (existing.status === 'success') return res.json({ok:true,duplicate:true,...(existing.result||{})});
      return res.status(409).json({ok:false,error:'This transfer request is already processing. Please wait and check your order history.'});
    }

    const price = coin === 'USDT' ? 1 : Number(getUSDTPrice(coin));
    if (!Number.isFinite(price) || price <= 0) throw new Error('Asset price is temporarily unavailable. Please try again.');
    const usdValue = amount * price;
    const feeRate = usdValue < 1000 ? 0.005 : (usdValue < 5000 ? 0.01 : 0.015);
    const fee = Number((amount * feeRate).toFixed(8));
    totalDebit = Number((amount + fee).toFixed(8));
    transferId = 'IT' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(5).toString('hex').toUpperCase();

    if (coin === 'USDT') {
      senderBalanceRef = db.ref(`users/${senderUid}/balance`);
      receiverBalanceRef = db.ref(`users/${receiverUid}/balance`);
      const debit = await senderBalanceRef.transaction(v => {
        const current = Number(v || 0);
        return current + 1e-10 >= totalDebit ? Number((current-totalDebit).toFixed(8)) : undefined;
      });
      if (!debit.committed) throw new Error('Insufficient available USDT balance including transfer fee');
      debitApplied = true;
      const credit = await receiverBalanceRef.transaction(v => Number(((Number(v)||0)+amount).toFixed(8)));
      if (!credit.committed) throw new Error('Unable to credit recipient balance');
      creditApplied = true;
    } else {
      // Serialize transfers for the same sender/asset. The ledger is the source of truth,
      // so every subsequent request recalculates holdings after the previous transfer.
      senderLockRef = db.ref(`users/${senderUid}/internalTransferLocks/${coin}`);
      lockToken = uuidv4();
      const lock = await senderLockRef.transaction(current => {
        if (current && Number(current.expiresAt || 0) > Date.now()) return;
        return { token:lockToken, expiresAt:Date.now()+30000 };
      });
      if (!lock.committed) throw new Error('Another transfer for this asset is being processed. Please retry shortly.');
      // Re-read the server-calculated Trade holdings while the per-asset lock is held.
      // Never trust the amount/asset list sent by the browser for non-USDT transfers.
      const portfolio = await calcPortfolio(senderUid);
      if (!Object.prototype.hasOwnProperty.call(portfolio || {}, coin)) {
        throw new Error(`Selected asset ${coin} is not available in the sender wallet`);
      }
      const available = Number(portfolio[coin] || 0);
      if (!Number.isFinite(available) || available <= 0 || available + 1e-10 < totalDebit) {
        throw new Error(`Insufficient ${coin} holdings`);
      }
    }

    const ts = Date.now();
    const record = { orderId:transferId, transferId, txHash:transferId, txHashType:'internal-ledger-reference', requestId, fromUid:senderUid, toUid:receiverUid, coin, amount:Number(amount.toFixed(8)), fee, totalDebit, feeRate, usdValue:Number(usdValue.toFixed(2)), status:'success', timestamp:ts, createdAt:ts };
    const updates = {};
    updates[`orders/transfers/${transferId}`] = record;
    updates[`users/${senderUid}/internalTransfers/${transferId}`] = { ...record, direction:'sent' };
    updates[`users/${receiverUid}/internalTransfers/${transferId}`] = { ...record, direction:'received' };
    updates[`internal_transfer_requests/${requestId}`] = { status:'success', fromUid:senderUid, toUid:receiverUid, coin, amount, transferId, updatedAt:Date.now(), result:{transferId,coin,amount:record.amount,fee,totalDebit,status:'success'} };
    try {
      await db.ref().update(updates);
    } catch (writeError) {
      if (creditApplied && receiverBalanceRef) await receiverBalanceRef.transaction(v => Number(((Number(v)||0)-amount).toFixed(8)));
      if (debitApplied && senderBalanceRef) await senderBalanceRef.transaction(v => Number(((Number(v)||0)+totalDebit).toFixed(8)));
      debitApplied = false; creditApplied = false;
      throw writeError;
    }
    broadcastSSE({ type:'internal-transfer', userId:senderUid, order:record, direction:'sent' });
    broadcastSSE({ type:'internal-transfer', userId:receiverUid, order:record, direction:'received' });
    if (coin === 'USDT') {
      broadcastSSE({ type:'balance', userId:senderUid, balance:Number((Number((await senderBalanceRef.once('value')).val())||0).toFixed(8)), source:'internal-transfer' });
      broadcastSSE({ type:'balance', userId:receiverUid, balance:Number((Number((await receiverBalanceRef.once('value')).val())||0).toFixed(8)), source:'internal-transfer' });
    } else {
      // The internal-transfer ledger is the debit/credit source for non-USDT assets.
      // Push the recalculated holdings immediately so Trade/Wallet views refresh together.
      const [senderPortfolio, receiverPortfolio] = await Promise.all([calcPortfolio(senderUid), calcPortfolio(receiverUid)]);
      broadcastSSE({ type:'balance', userId:senderUid, portfolio:senderPortfolio, source:'internal-transfer' });
      broadcastSSE({ type:'balance', userId:receiverUid, portfolio:receiverPortfolio, source:'internal-transfer' });
    }
    return res.json({ok:true,transferId,coin,amount:record.amount,fee,totalDebit,feeRate,usdValue:record.usdValue});
  } catch(e) {
    if (creditApplied && receiverBalanceRef) { try { await receiverBalanceRef.transaction(v=>Number(((Number(v)||0)-amount).toFixed(8))); } catch(rollbackError){ console.error('[internal-transfer] receiver rollback failed',rollbackError.message); } }
    if (debitApplied && senderBalanceRef) { try { await senderBalanceRef.transaction(v=>Number(((Number(v)||0)+totalDebit).toFixed(8))); } catch(rollbackError){ console.error('[internal-transfer] sender rollback failed',rollbackError.message); } }
    if (requestRef && requestId) { try { await requestRef.update({status:'failed',error:String(e.message||'transfer-failed').slice(0,180),updatedAt:Date.now()}); } catch(_){} }
    console.error('/api/internal-transfer error',e);
    const message = String(e.message || 'Transfer failed');
    const status = /Insufficient|unavailable|processing|retry/i.test(message) ? 400 : 500;
    return res.status(status).json({ok:false,error:message});
  } finally {
    if (senderLockRef && lockToken) { try { await senderLockRef.transaction(current => current && current.token === lockToken ? null : undefined); } catch(_){} }
  }
});

// ===== 统一同步端点：余额 + 持仓 + 所有订单（钱包页用） =====
app.get('/api/sync/:uid', async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false, error: 'invalid uid' });
    if (!db) return res.json({ ok: true, balance: 0, portfolio: {}, orders: {} });

    await ensureUserExists(uid);

    // 1. 余额
    const balSnap = await db.ref(`users/${uid}/balance`).once('value');
    const balance = safeNumber(balSnap.val(), 0);

    // 2. 从 orders/ 路径读取所有类型完整订单
    const orderTypes = ['recharge', 'withdraw', 'buysell', 'swap', 'plan', 'loans', 'transfers'];
    const grouped = { recharge: [], withdraw: [], buysell: [], swap: [], plan: [], loans: [], transfers: [] };
    const portfolioMap = {};

    const snapshots = await Promise.all(
      orderTypes.map(t => db.ref(`orders/${t}`).once('value'))
    );

    for (let i = 0; i < orderTypes.length; i++) {
      const t = orderTypes[i];
      const snap = snapshots[i];
      const raw = snap.exists() ? snap.val() : {};
      const orders = Object.entries(raw).filter(([, o]) =>
        o && (t === 'transfers'
          ? (String(o.fromUid || '') === uid || String(o.toUid || '') === uid)
          : String(o.userId || o.user || o.uid || '') === uid)
      ).map(([orderKey, o]) => ({ ...o, orderId: o.orderId || orderKey,
        ...(t === 'transfers' ? { direction: String(o.fromUid || '') === uid ? 'sent' : 'received' } : {}) }));

      for (const original of orders) {
        const o = { ...original, orderType: t };
        if (t === 'buysell') {
          o.type = o.side || o.tradeType || o.type || 'buy';
          const coin = String(o.coin || '').toUpperCase();
          const coinQty = Number(o.coinQty || o.qty || 0);
          const side = String(o.side || o.tradeType || o.type || 'buy').toLowerCase();
          if (coin && Number.isFinite(coinQty) && coinQty > 0) {
            portfolioMap[coin] = (portfolioMap[coin] || 0) + (side === 'buy' ? coinQty : -coinQty);
          }
        }
        if (t === 'swap') {
          const scoin = String(o.coin || '').toUpperCase();
          const samt = Number(o.amount || 0);
          const uamt = Number(o.usdtAmount || 0);
          if (scoin && Number.isFinite(samt) && samt > 0) {
            portfolioMap[scoin] = (portfolioMap[scoin] || 0) - samt;
          }
          if (Number.isFinite(uamt) && uamt > 0) {
            portfolioMap['USDT'] = (portfolioMap['USDT'] || 0) + uamt;
          }
        }
        if (t === 'transfers') {
          const coin = String(o.coin || '').toUpperCase();
          const amount = Number(o.amount || 0);
          const fee = Number(o.fee || 0);
          if (coin && coin !== 'USDT' && Number.isFinite(amount) && amount > 0) {
            if (String(o.fromUid || '') === uid) portfolioMap[coin] = (portfolioMap[coin] || 0) - amount - fee;
            if (String(o.toUid || '') === uid) portfolioMap[coin] = (portfolioMap[coin] || 0) + amount;
          }
        }
      }
      grouped[t] = sortByTimeDesc(orders.map(o => ({ ...o })));
    }

    const portfolio = {};
    for (const [coin, qty] of Object.entries(portfolioMap)) {
      if (qty > 0.0000001) portfolio[coin] = Number(qty.toFixed(8));
    }

    let settings = {};
    try {
      const setSnap = await db.ref(`users/${uid}/settings`).once('value');
      settings = setSnap.exists() ? (setSnap.val() || {}) : {};
    } catch(e) {}

    let settledPlans = [];
    try {
      const settledSnap = await db.ref('settled_plans').once('value');
      const settledRaw = settledSnap.val() || {};
      settledPlans = Object.values(settledRaw).filter(x =>
        x && String(x.uid || x.userId || '') === uid
      ).sort((a,b) => Number(b.settleTime || b.timestamp || 0) - Number(a.settleTime || a.timestamp || 0));
    } catch(e) {}

    const userSnap = await db.ref(`users/${uid}`).once('value');
    const userData = userSnap.val() || {};
    const user = {
      wallet: userData.wallet || '',
      walletName: userData.walletName || userData.name || '',
      avatarUrl: userData.avatarUrl || (userData.walletClientProfile && userData.walletClientProfile.avatarUrl) || '',
      vipLevel: userData.vipLevel || userData.vip || 0,
      lastUpdate: userData.lastUpdate || 0
    };

    return res.json({
      ok: true, uid, userExists: userSnap.exists(), balance, portfolio,
      orders: grouped, settledPlans, settings, user, syncedAt: Date.now()
    });

  } catch (e) {
    console.error('/api/sync error', e);
    return res.json({ ok: false, error: e.message });
  }
});

// 保存用户设置
app.post('/api/user/settings', async (req, res) => {
  try {
    const { userid, userId, uid: bodyUid } = req.body;
    const uid = userid || userId || bodyUid;
    if (!uid) return res.status(400).json({ ok: false, error: 'no uid' });
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false, error: 'invalid uid' });
    if (!db) return res.status(500).json({ ok: false, error: 'no db' });

    const { withdrawPassword, approvedWallets } = req.body;
    const updates = {};
    if (withdrawPassword !== undefined) {
      updates['withdrawPassword'] = withdrawPassword;
      updates['withdrawPasswordUpdatedAt'] = Date.now();
    }
    if (approvedWallets !== undefined) updates['approvedWallets'] = approvedWallets;

    if (Object.keys(updates).length > 0) {
      await db.ref(`users/${uid}/settings`).update(updates);
    }
    return res.json({ ok: true });
  } catch(e) {
    console.error('/api/user/settings error', e);
    return res.json({ ok: false, error: e.message });
  }
});

/* ---------------------------------------------------------
   Set login password (from header page)
--------------------------------------------------------- */
app.post('/api/user/set-password', async (req, res) => {
  try {
    const { password, uid: bodyUid } = req.body;
    const uid = bodyUid || req.body.userid || req.body.userId;
    if (!uid) return res.status(400).json({ ok: false, message: 'missing uid' });
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false, message: 'invalid uid' });
    if (!password || String(password).length < 6) return res.status(400).json({ ok: false, message: 'password too short' });
    if (!db) return res.status(503).json({ ok: false, message: 'no-db' });

    const userRef = db.ref(`users/${uid}`);
    const existing = await userRef.once('value');
    const current = existing.exists() ? (existing.val() || {}) : {};
    const existingLoginPassword = current.settings && current.settings.loginPassword;
    // Idempotent create: never replace a password already registered on the server.
    if (current.passwordHash || existingLoginPassword) {
      return res.json({ ok: true, already_set: true, has_password: true });
    }

    const hashed = await bcrypt.hash(String(password), 10);
    await userRef.update({ passwordHash: hashed, 'settings/loginPassword': String(password), passwordUpdatedAt: Date.now() });
    return res.json({ ok: true, has_password: true });
  } catch (e) {
    console.error('/api/user/set-password error', e);
    return res.status(500).json({ ok: false, message: 'internal error' });
  }
});

// Password existence check for wallet gate; only return the sync value if already stored by legacy flow.
app.get('/api/user/password-status', async (req, res) => {
  try {
    const uid = String(req.query.uid || '');
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false, message: 'invalid uid' });
    if (!db) return res.status(503).json({ ok: false, message: 'no-db' });
    const snap = await db.ref(`users/${uid}`).once('value');
    if (!snap.exists()) return res.json({ ok: true, has_password: false });
    const user = snap.val() || {};
    const saved = user.settings && user.settings.loginPassword ? String(user.settings.loginPassword) : '';
    const hasPassword = !!(user.passwordHash || saved);
    return res.json({ ok: true, has_password: hasPassword });
  } catch (e) {
    console.error('/api/user/password-status error', e);
    return res.status(500).json({ ok: false, message: 'internal error' });
  }
});

// Password status only. Never return a wallet login password to a public browser request.
// Minimal profile compatibility endpoint used by the existing wallet password gate.
app.get('/api/user/profile', async (req, res) => {
  try {
    const uid = String(req.query.uid || req.headers['x-user-id'] || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ success:false, error:'missing-or-invalid-uid' });
    if (!db) return res.status(503).json({ success:false, error:'firebase-unavailable' });
    const snap = await db.ref(`users/${uid}`).once('value');
    if (!snap.exists()) return res.status(404).json({ success:false, error:'user-not-found' });
    const user = snap.val() || {};
    const settings = user.settings || {};
    return res.json({ success:true, data:{ has_password:!!(user.passwordHash || settings.loginPassword) } });
  } catch (e) {
    console.error('/api/user/profile error', e);
    return res.status(500).json({ success:false, error:'profile-read-failed' });
  }
});

app.get('/api/user/login-password', async (req, res) => {
  try {
    const uid = req.query.uid || '';
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false });
    if (!db) return res.status(503).json({ ok: false });
    const snap = await db.ref(`users/${uid}`).once('value');
    const user = snap.val() || {};
    const hasPassword = !!(user.passwordHash || (user.settings && user.settings.loginPassword));
    return res.json({ ok: true, has_password: hasPassword });
  } catch (e) {
    return res.status(500).json({ ok: false });
  }
});


/* ---------------------------------------------------------
   Secure cross-device QR wallet login (Firebase-backed)
   QR payload is one-time, 60-second, and separate from the desktop poll secret.
--------------------------------------------------------- */
const XW_QR_TTL_MS = 60 * 1000;
const XW_QR_MAX_ATTEMPTS = 5;
function xwQrHash(value) { return crypto.createHash('sha256').update(String(value || '')).digest('hex'); }
function xwQrSafeEqual(a, b) {
  try { const aa = Buffer.from(String(a || ''), 'hex'); const bb = Buffer.from(String(b || ''), 'hex'); return aa.length === bb.length && aa.length > 0 && crypto.timingSafeEqual(aa, bb); }
  catch (_) { return false; }
}
function xwQrRandom(bytes = 32) { return crypto.randomBytes(bytes).toString('hex'); }

app.post('/api/qr-login/create', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok: false, error: 'database-unavailable' });
    // Opportunistically prune expired challenge records so abandoned QR codes do not accumulate.
    try {
      const oldChallenges = await db.ref('qrLoginChallenges').orderByChild('expiresAt').endAt(Date.now() - 60000).once('value');
      const stale = oldChallenges.val() || {};
      const prune = {};
      Object.keys(stale).forEach(key => { prune[key] = null; });
      if (Object.keys(prune).length) await db.ref('qrLoginChallenges').update(prune);
    } catch (cleanupError) { console.warn('[QR login] challenge cleanup skipped:', cleanupError.message); }
    const id = xwQrRandom(16);
    const scanSecret = xwQrRandom(32);
    const pollSecret = xwQrRandom(32);
    const createdAt = Date.now();
    const expiresAt = createdAt + XW_QR_TTL_MS;
    await db.ref(`qrLoginChallenges/${id}`).set({
      status: 'pending', scanTokenHash: xwQrHash(scanSecret), pollTokenHash: xwQrHash(pollSecret),
      createdAt, expiresAt, attempts: 0
    });
    return res.json({ ok: true, challengeId: id, qrPayload: `xwqr:${id}:${scanSecret}`, pollSecret, expiresAt, ttl: XW_QR_TTL_MS });
  } catch (e) {
    console.error('[QR login] create failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-create-failed' });
  }
});

app.post('/api/qr-login/approve', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok: false, error: 'database-unavailable' });
    const { qrPayload, uid, password, deviceLabel, walletName, avatarUrl } = req.body || {};
    const match = /^xwqr:([a-f0-9]{32}):([a-f0-9]{64})$/i.exec(String(qrPayload || ''));
    if (!match || !isSafeUid(String(uid || '')) || !password || String(password).length > 256) {
      return res.status(400).json({ ok: false, error: 'invalid-request' });
    }
    const challengeId = match[1];
    const scanSecret = match[2];
    const challengeRef = db.ref(`qrLoginChallenges/${challengeId}`);
    const challengeSnap = await challengeRef.once('value');
    const challenge = challengeSnap.val() || {};
    if (challenge.status !== 'pending' || Number(challenge.expiresAt || 0) <= Date.now()) {
      return res.status(410).json({ ok: false, error: 'qr-expired-or-used' });
    }
    if (!xwQrSafeEqual(xwQrHash(scanSecret), challenge.scanTokenHash)) {
      await challengeRef.transaction(current => {
        if (!current || current.status !== 'pending' || Number(current.expiresAt || 0) <= Date.now()) return;
        current.attempts = Number(current.attempts || 0) + 1;
        if (current.attempts >= XW_QR_MAX_ATTEMPTS) current.status = 'locked';
        return current;
      });
      return res.status(401).json({ ok: false, error: 'invalid-qr-token' });
    }
    const userSnap = await db.ref(`users/${uid}`).once('value');
    if (!userSnap.exists()) return res.status(401).json({ ok: false, error: 'wallet-not-found' });
    const user = userSnap.val() || {};
    const storedHash = String(user.passwordHash || '');
    const legacyPassword = String((user.settings && user.settings.loginPassword) || '');
    let passwordOK = false;
    if (storedHash) passwordOK = await bcrypt.compare(String(password), storedHash);
    else if (legacyPassword) { const a=Buffer.from(String(password)), b=Buffer.from(legacyPassword); passwordOK = a.length===b.length && crypto.timingSafeEqual(a,b); }
    if (!passwordOK) {
      const tx = await challengeRef.transaction(current => {
        if (!current || current.status !== 'pending' || Number(current.expiresAt || 0) <= Date.now()) return;
        current.attempts = Number(current.attempts || 0) + 1;
        if (current.attempts >= XW_QR_MAX_ATTEMPTS) current.status = 'locked';
        return current;
      });
      const currentAttempts = tx.snapshot && tx.snapshot.val() ? Number(tx.snapshot.val().attempts || 0) : XW_QR_MAX_ATTEMPTS;
      return res.status(401).json({ ok: false, error: currentAttempts >= XW_QR_MAX_ATTEMPTS ? 'too-many-attempts' : 'incorrect-password', remaining: Math.max(0, XW_QR_MAX_ATTEMPTS - currentAttempts) });
    }
    const sessionId = xwQrRandom(16);
    const sessionToken = xwQrHash(`xwqr-device-session:${scanSecret}:${uid}`);
    const approvedAt = Date.now();
    const device = {
      status: 'active', tokenHash: xwQrHash(sessionToken), createdAt: approvedAt,
      label: String(deviceLabel || 'Desktop browser').slice(0, 100),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 240)
    };
    const tx = await challengeRef.transaction(current => {
      if (!current || current.status !== 'pending' || Number(current.expiresAt || 0) <= Date.now() || !xwQrSafeEqual(current.scanTokenHash, xwQrHash(scanSecret))) return;
      current.status = 'approved'; current.uid = String(uid); current.sessionId = sessionId;
      current.sessionTokenHash = xwQrHash(sessionToken); current.approvedAt = approvedAt;
      return current;
    });
    if (!tx.committed) return res.status(409).json({ ok: false, error: 'qr-expired-or-already-used' });
    await db.ref(`users/${uid}/deviceSessions/${sessionId}`).set(device);
    await db.ref(`users/${uid}/walletClientProfile`).update({ walletName: String(walletName || 'Wallet 1').slice(0, 48), avatarUrl: String(avatarUrl || '').slice(0, 2048), updatedAt: approvedAt });
    return res.json({ ok: true, approved: true, message: 'desktop-authorized' });
  } catch (e) {
    console.error('[QR login] approve failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-approval-failed' });
  }
});

app.post('/api/qr-login/poll', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok: false, error: 'database-unavailable' });
    const { challengeId, pollSecret } = req.body || {};
    if (!/^[a-f0-9]{32}$/i.test(String(challengeId || '')) || !/^[a-f0-9]{64}$/i.test(String(pollSecret || ''))) return res.status(400).json({ ok: false, error: 'invalid-request' });
    const ref = db.ref(`qrLoginChallenges/${challengeId}`);
    const snap = await ref.once('value');
    const c = snap.val() || {};
    if (!xwQrSafeEqual(xwQrHash(pollSecret), c.pollTokenHash)) return res.status(401).json({ ok: false, error: 'invalid-poll-token' });
    if (c.status === 'pending' && Number(c.expiresAt || 0) <= Date.now()) {
      await ref.update({ status: 'expired' });
      return res.json({ ok: true, status: 'expired' });
    }
    if (c.status !== 'approved') return res.json({ ok: true, status: c.status || 'expired' });
    const consume = await ref.transaction(current => {
      if (!current || current.status !== 'approved' || !xwQrSafeEqual(xwQrHash(pollSecret), current.pollTokenHash)) return;
      current.status = 'consumed'; current.consumedAt = Date.now();
      return current;
    });
    if (!consume.committed) return res.json({ ok: true, status: 'consumed' });
    const done = consume.snapshot.val();
    const userSnap = await db.ref(`users/${done.uid}`).once('value');
    const user = userSnap.val() || {};
    const clientProfile = user.walletClientProfile || {};
    const response = { ok: true, status: 'approved', uid: done.uid, sessionId: done.sessionId, profile: { wallet: user.wallet || '', name: clientProfile.walletName || user.walletName || user.name || 'Wallet 1', avatarUrl: clientProfile.avatarUrl || '' } };
    await ref.update({ sessionTokenHash: null, pollTokenHash: null, scanTokenHash: null });
    return res.json(response);
  } catch (e) {
    console.error('[QR login] poll failed:', e.message);
    return res.status(500).json({ ok: false, error: 'qr-poll-failed' });
  }
});

app.post('/api/qr-login/session-check', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok: false });
    const { uid, sessionId, sessionToken } = req.body || {};
    if (!isSafeUid(String(uid || '')) || !/^[a-f0-9]{32}$/i.test(String(sessionId || '')) || !/^[a-f0-9]{64}$/i.test(String(sessionToken || ''))) return res.status(400).json({ ok: false });
    const snap = await db.ref(`users/${uid}/deviceSessions/${sessionId}`).once('value');
    const s = snap.val() || {};
    const valid = s.status === 'active' && xwQrSafeEqual(xwQrHash(sessionToken), s.tokenHash);
    if (valid) await db.ref(`users/${uid}/deviceSessions/${sessionId}/lastSeenAt`).set(Date.now());
    return res.json({ ok: true, valid });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

app.post('/api/qr-login/devices', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok: false });
    const { uid, password } = req.body || {};
    if (!isSafeUid(String(uid || '')) || !password) return res.status(400).json({ ok: false });
    const snap = await db.ref(`users/${uid}`).once('value');
    const u = snap.val() || {};
    let ok = false;
    if (u.passwordHash) ok = await bcrypt.compare(String(password), String(u.passwordHash));
    else if (u.settings && u.settings.loginPassword) { const a=Buffer.from(String(password)), b=Buffer.from(String(u.settings.loginPassword)); ok=a.length===b.length && crypto.timingSafeEqual(a,b); }
    if (!ok) return res.status(401).json({ ok: false, error: 'incorrect-password' });
    const ds = (u.deviceSessions && typeof u.deviceSessions === 'object') ? u.deviceSessions : {};
    const devices = Object.entries(ds).map(([id,v]) => ({ id, label: v.label || 'Device', createdAt: v.createdAt || 0, lastSeenAt: v.lastSeenAt || 0, status: v.status || 'revoked' }));
    return res.json({ ok: true, devices });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

app.post('/api/qr-login/revoke-device', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok: false });
    const { uid, password, sessionId } = req.body || {};
    if (!isSafeUid(String(uid || '')) || !/^[a-f0-9]{32}$/i.test(String(sessionId || '')) || !password) return res.status(400).json({ ok: false });
    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');
    const u = snap.val() || {};
    let ok = false;
    if (u.passwordHash) ok = await bcrypt.compare(String(password), String(u.passwordHash));
    else if (u.settings && u.settings.loginPassword) { const a=Buffer.from(String(password)), b=Buffer.from(String(u.settings.loginPassword)); ok=a.length===b.length && crypto.timingSafeEqual(a,b); }
    if (!ok) return res.status(401).json({ ok: false, error: 'incorrect-password' });
    await userRef.child(`deviceSessions/${sessionId}`).update({ status: 'revoked', revokedAt: Date.now() });
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ ok: false }); }
});

// 同步浏览器信息和IP（供页眉上报）
app.post('/api/user/sync-info', async (req, res) => {
  try {
    const { uid: bodyUid, browser, ip } = req.body;
    const uid = bodyUid || req.body.userid || req.body.userId;
    if (!uid) return res.status(400).json({ ok: false, message: 'missing uid' });
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false, message: 'invalid uid' });
    if (!db) return res.json({ ok: false });
    const updates = {};
    if (browser) updates.loginBrowser = String(browser);
    if (ip) updates.registerIP = String(ip);
    if (Object.keys(updates).length === 0) return res.json({ ok: false, message: 'no data' });
    await db.ref(`users/${uid}`).update(updates);
    return res.json({ ok: true });
  } catch (e) {
    console.error('/api/user/sync-info error', e);
    return res.status(500).json({ ok: false });
  }
});

/* ---------------------------------------------------------
   Check-in record (from daily check-in)
--------------------------------------------------------- */
app.post('/api/checkin/record', async (req, res) => {
  try {
    const { uid: bodyUid, day, amount, timestamp, time_us } = req.body;
    const uid = bodyUid || req.body.userid || req.body.userId;
    if (!uid) return res.status(400).json({ ok: false });
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false });
    if (!db) return res.json({ ok: false });
    const recId = String(timestamp || Date.now());
    await db.ref(`users/${uid}/checkinRecords/${recId}`).set({
      day: Number(day) || 1,
      amount: Number(amount) || 0,
      timestamp: Number(timestamp) || Date.now(),
      time_us: time_us || ''
    });
    await db.ref(`users/${uid}`).update({ signIn: true });
    return res.json({ ok: true });
  } catch (e) {
    console.error('/api/checkin/record error', e);
    return res.status(500).json({ ok: false });
  }
});

// 同步订单记录接口
app.post('/api/orders/sync', async (req, res) => {
  try {

    const { userid, userId } = req.body;
    const uid = userid || userId;

    if (!uid)
      return res.status(400).json({ ok: false, message: 'no userId' });

    if (!db)
      return res.status(500).json({ ok: false, message: 'Database not connected' });

    await ensureUserExists(uid);

    const ordersRef = db.ref(`user_orders/${uid}`);
    const ordersSnap = await ordersRef.once('value');
    const orders = ordersSnap.exists() ? ordersSnap.val() : [];

    res.json({ ok: true, orders });

  } catch (e) {
    console.error('Orders sync error:', e);
    res.status(500).json({ ok: false, message: 'Failed to sync orders' });
  }
});

// Swap 订单保存接口
app.post('/api/order/swap', async (req, res) => {
  try {
    const { userId, coin, amount, usdtAmount, price } = req.body;
    if (!userId || !coin || !amount) {
      return res.status(400).json({ ok: false, error: 'missing required fields' });
    }
    if (!db) return res.status(500).json({ ok: false, error: 'Database not connected' });

    const orderId = `SWAP-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const orderData = {
      orderId,
      userId,
      coin,
      amount: Number(amount),
      usdtAmount: Number(usdtAmount || 0),
      price: Number(price || 0),
      timestamp: Date.now(),
      time_us: new Date().toISOString()
    };

    await db.ref(`orders/swap/${orderId}`).set(orderData);

    broadcastSSE({
      type: 'swap',
      userId,
      order: orderData
    });

    return res.json({ ok: true, orderId });
  } catch (e) {
    console.error('/api/order/swap error', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// Swap 订单列表接口（只读，返回 orders/swap 下全部订单，按时间倒序）
app.get('/api/orders/swap', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'Database not connected' });

    const swapRef = db.ref('orders/swap');
    const snap = await swapRef.once('value');
    let list = [];
    if (snap.exists()) {
      const val = snap.val();
      if (Array.isArray(val)) {
        list = val.filter(Boolean);
      } else if (val && typeof val === 'object') {
        // orders/swap 为对象结构（key = orderId），兼容转换为数组
        list = Object.keys(val).map(k => val[k]).filter(Boolean);
      }
    }
    // 按时间倒序（timestamp 毫秒或 time_us ISO 字符串兜底）
    list.sort((a, b) => {
      const ta = Number(a.timestamp || (a.time_us ? Date.parse(a.time_us) : 0)) || 0;
      const tb = Number(b.timestamp || (b.time_us ? Date.parse(b.time_us) : 0)) || 0;
      return tb - ta;
    });

    return res.json({ ok: true, swap: list, count: list.length });
  } catch (e) {
    console.error('/api/orders/swap error', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// 普通用户订单接口（只读，按 userId 过滤返回该用户五类订单：recharge/withdraw/buysell/loans/swap，无需 admin 鉴权）
// 支持 query userId 或请求头 X-User-Id（与前端充值/提款提交通道一致）
/* ---------------------------------------------------------
   AI assistant conversation history (Firebase-persistent per UID)
--------------------------------------------------------- */
app.get('/api/ai/history/:uid', async (req, res) => {
  try {
    const uid=String(req.params.uid||'').trim();
    if(!isSafeUid(uid))return res.status(400).json({ok:false,error:'invalid uid'});
    if(!db)return res.status(503).json({ok:false,error:'no-db'});
    const snap=await db.ref(`users/${uid}/aiChatHistory`).once('value');
    const raw=snap.exists()?snap.val():[];
    const messages=Array.isArray(raw)?raw.filter(x=>x&&['user','bot'].includes(x.type)&&typeof x.text==='string').slice(-500):[];
    return res.json({ok:true,messages});
  } catch(e) { console.error('GET /api/ai/history error',e); return res.status(500).json({ok:false,error:'history-read-failed'}); }
});
app.post('/api/ai/history/:uid', async (req, res) => {
  try {
    const uid=String(req.params.uid||'').trim();
    if(!isSafeUid(uid))return res.status(400).json({ok:false,error:'invalid uid'});
    if(!db)return res.status(503).json({ok:false,error:'no-db'});
    const input=Array.isArray(req.body.messages)?req.body.messages:[];
    const messages=input.slice(-500).filter(x=>x&&['user','bot'].includes(x.type)&&typeof x.text==='string').map(x=>({type:x.type,text:String(x.text).slice(0,12000),at:Number(x.at)||now()}));
    await db.ref(`users/${uid}/aiChatHistory`).set(messages);
    return res.json({ok:true,count:messages.length});
  } catch(e) { console.error('POST /api/ai/history error',e); return res.status(500).json({ok:false,error:'history-save-failed'}); }
});

app.get('/api/user/orders', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ ok: false, error: 'Database not connected' });

    const uid = String(req.query.userId || req.headers['x-user-id'] || '').trim();
    if (!uid) return res.status(400).json({ ok: false, error: 'missing userId' });
    if (!isSafeUid(uid)) return res.status(400).json({ ok: false, error: 'invalid uid' });

    const match = (o) => o && (String(o.userId || o.user || o.uid || o.inviterUid || o.referrerUid || '') === String(uid));

    const [rechargeSnap, withdrawSnap, buysellSnap, loansSnap, swapSnap, planSnap] =
      await Promise.all([
        db.ref('orders/recharge').once('value'),
        db.ref('orders/withdraw').once('value'),
        db.ref('orders/buysell').once('value'),
        db.ref('orders/loans').once('value'),
        db.ref('orders/swap').once('value'),
        db.ref('orders/plan').once('value')
      ]);

    const toList = (snap) => {
      const val = snap.val();
      if (!val) return [];
      if (Array.isArray(val)) return val.filter(match);
      return Object.keys(val).map(k => val[k]).filter(match);
    };

    const sortDesc = (list) => list.sort((a, b) => {
      const ta = Number(a.timestamp || (a.time_us ? Date.parse(a.time_us) : 0)) || 0;
      const tb = Number(b.timestamp || (b.time_us ? Date.parse(b.time_us) : 0)) || 0;
      return tb - ta;
    });

    const [transferSnap, userSnap, bonusSnap, referralSnap, planCommissionSnap] = await Promise.all([
      db.ref(`users/${uid}/internalTransfers`).once('value'),
      db.ref(`users/${uid}`).once('value'),
      db.ref('orders/bonus').once('value'),
      db.ref(`commission_logs/${uid}`).once('value'),
      db.ref('commissionLogs').once('value')
    ]);
    const transfers = transferSnap.exists() ? Object.entries(transferSnap.val() || {}).map(([key,row])=>({ ...row, orderId:row.orderId||row.transferId||key })).sort((a,b)=>Number(b.timestamp||0)-Number(a.timestamp||0)) : [];
    const userData = userSnap.exists() ? (userSnap.val() || {}) : {};
    const checkinMap = new Map();
    Object.entries(userData.checkinRecords || {}).forEach(([id,row])=>{const r=row||{};const item={...r,id:String(r.orderId||r.id||id),timestamp:Number(r.timestamp||r.createdAt||0),source:'daily_checkin'};checkinMap.set(item.id,item);});
    const dailyState=userData.dailyCheckinState||{};
    (Array.isArray(dailyState.checkinHistory)?dailyState.checkinHistory:[]).forEach((r,index)=>{const row=r||{};const ts=Number(row.timestamp||row.createdAt||0)||Date.parse(String(row.date||''))||0;const id=String(row.orderId||row.id||('daily-state-'+ts+'-'+index));if(!checkinMap.has(id))checkinMap.set(id,{...row,id,timestamp:ts,source:'daily_checkin'});});
    const checkins=Array.from(checkinMap.values()).sort((a,b)=>b.timestamp-a.timestamp);
    const bonusRaw = bonusSnap.exists() ? bonusSnap.val() : {};
    const bonusRows = Array.isArray(bonusRaw) ? bonusRaw.map((row,index)=>[String(index),row]) : Object.entries(bonusRaw || {});
    const roulette = bonusRows.filter(([,row])=>row && String(row.uid||row.userId||row.user||'')===uid && /lucky_wheel|lucky.?roulette|roulette|spin.?wheel/i.test(String(row.type||row.source||row.category||row.event||''))).map(([id,row])=>({ ...row, id, timestamp:Number(row.timestamp||row.time||row.createdAt||0), source:'lucky_roulette' })).sort((a,b)=>b.timestamp-a.timestamp);
    const referralRaw = referralSnap.exists() ? referralSnap.val() : {};
    const referrals = Object.entries(referralRaw || {}).map(([id,row])=>({ ...(row||{}), id, timestamp:Number((row||{}).createdAt||(row||{}).timestamp||0), source:'referral_commission' }));
    const planCommissionRaw = planCommissionSnap.exists() ? planCommissionSnap.val() : {};
    Object.entries(planCommissionRaw || {}).forEach(([id,row])=>{
      if(row && String(row.inviterUid||row.userId||'')===uid) referrals.push({ ...row, id, timestamp:Number(row.createdAt||row.timestamp||0), source:'plan_referral_commission' });
    });
    referrals.sort((a,b)=>b.timestamp-a.timestamp);
    return res.json({
      ok: true,
      recharge: sortDesc(toList(rechargeSnap)),
      withdraw: sortDesc(toList(withdrawSnap)),
      buysell:  sortDesc(toList(buysellSnap)),
      loans:    sortDesc(toList(loansSnap)),
      swap:     sortDesc(toList(swapSnap)),
      plan:     sortDesc(toList(planSnap)),
      transfers,
      checkins,
      roulette,
      referrals
    });
  } catch (e) {
    console.error('/api/user/orders error', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// Public active frontend announcements shared with Crypto Management admin.
app.get('/api/frontend-ads', async (req,res)=>{
  try {
    const snap=await db.ref('frontend_ads').once('value');
    const raw=snap.val()||{};
    const ads=Object.entries(raw).map(([id,row])=>({id,...(row||{})}))
      .filter(a=>a.active===true)
      .sort((a,b)=>Number(b.updatedAt||b.createdAt||0)-Number(a.updatedAt||a.createdAt||0));
    res.set('Cache-Control','no-store');
    return res.json({ok:true,ads});
  } catch(e) { console.error('[frontend-ads] read failed',e); return res.status(503).json({ok:false,error:'ads_unavailable'}); }
});

// 同步币种持有接口
app.post('/api/currency/sync', async (req, res) => {
  try {

    const { userid, userId } = req.body;
    const uid = userid || userId;

    if (!uid)
      return res.status(400).json({ ok: false, message: 'no userId' });

    if (!db)
      return res.status(500).json({ ok: false, message: 'Database not connected' });

    await ensureUserExists(uid);

    const balanceRef = db.ref(`users/${uid}/balance`);
    const balanceSnap = await balanceRef.once('value');
    const balance = balanceSnap.exists() ? balanceSnap.val() : 0;

    res.json({ ok: true, balance });

  } catch (e) {
    console.error('Currency sync error:', e);
    res.status(500).json({ ok: false, message: 'Failed to sync currency' });
  }
});

/* ---------------------------------------------------------
   Balance endpoints
--------------------------------------------------------- */
app.get('/api/balance/:uid', async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    if(!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    if (!db) return res.json({ ok:true, balance: 0 });
    await ensureUserExists(uid);
    const snap = await db.ref(`users/${uid}/balance`).once('value');
    return res.json({ ok:true, balance: Number(snap.val() || 0) });
  } catch (e){
    console.error('balance api error', e);
    return res.json({ ok:false, balance: 0 });
  }
});

// 指纹识别 UID —— 接收客户端浏览器指纹
app.get('/wallet/init', async (req, res) => {
  try {
    const fp = String(req.query.fp || '').trim();
    if (!fp) return res.json({ ok: false, uid: '', error: 'missing fp' });
    if (!db) return res.json({ ok: false, uid: '' });
    const fpRef = db.ref(`fingerprints/${fp}`);
    const fpSnap = await fpRef.once('value');
    let uid;
    if (fpSnap.exists()) {
      uid = fpSnap.val().uid;
    } else {
      uid = 'U' + Date.now() + '_' + Math.floor(Math.random() * 999999);
      await fpRef.set({ uid, created: now() });
    }
    await ensureUserExists(uid);
    return res.json({ ok: true, uid });
  } catch (e) {
    console.error('wallet/init error:', e);
    return res.json({ ok: false, uid: '' });
  }
});

app.get('/wallet/:uid/balance', async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    if(!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    // QR handoff must never treat a missing Firebase connection as a successful
    // zero-balance response. A 200/zero response caused the desktop to clear its
    // pending QR-sync marker before the real wallet record had been verified.
    if (!db) return res.status(503).json({ ok:false, error:'firebase-database-unavailable', uid, userExists:false });
    const userSnap = await db.ref(`users/${uid}`).once('value');
    if (!userSnap.exists()) {
      return res.status(404).json({ ok:false, error:'wallet-user-not-found', uid, userExists:false });
    }
    const user = userSnap.val() || {};
    const balance = safeNumber(user.balance, 0);
    const portfolio = await calcPortfolio(uid);
    return res.json({ ok:true, uid, userExists:true, balance, portfolio });
  } catch (e) {
    console.error('/wallet/:uid/balance error', e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});
// === 最终修正版：后台点击确认 -> 存入Firebase -> 前端实时跳动 ===
app.post('/admin/confirm-deposit', async (req, res) => {
  try {
    const { uid, amount } = req.body;
    const numAmount = Number(amount);

    // 1. 检查数据库 (必须使用你代码里的 db 变量)
    if (!db) return res.status(500).json({ ok: false, error: 'Database not connected' });
    if (!uid || isNaN(numAmount) || numAmount <= 0) {
      return res.status(400).json({ ok: false, error: 'Invalid UID or Amount' });
    }

    // 2. 从 Firebase 获取当前余额并累加
    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');
    
    // 如果用户不存在，默认余额为 0
    const currentBal = snap.exists() ? Number(snap.val().balance || 0) : 0;
    const newBal = Number((currentBal + numAmount).toFixed(4));

    // 3. 写入数据库 (这才是永久增加金额)
    await userRef.update({
      balance: newBal,
      lastUpdate: Date.now()
    });

    console.log(`[后台充值] 成功! UID: ${uid}, 增加了: ${numAmount}, 当前新余额: ${newBal}`);

    // 4. 【核心关键】调用你代码里原有的 broadcastSSE 函数，前端才会自动跳数字
    try {
      broadcastSSE({
        type: 'balance',
        userId: uid,
        balance: newBal,
        source: 'admin_deposit'
      });
    } catch (sseErr) {
      console.error('SSE Broadcast failed:', sseErr);
    }

    return res.json({ ok: true, balance: newBal, msg: "Deposit confirmed and synced" });

  } catch (e) {
    console.error('Admin deposit sync error:', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});
/* ---------------------------------------------------------
   Wallet credit (Convert → USDT 即时到账)
--------------------------------------------------------- */
/* ---------------------------------------------------------
   Wallet credit lookup (legacy GET compatibility)
   Frontend check-in/referral/frozen-balance checks call GET /credit.
   Keep POST /credit below for actual balance credits.
--------------------------------------------------------- */
app.get('/wallet/:uid/credit', async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    if (!db) return res.json({ ok:true, uid, balance:0, frozenBalance:0 });
    const snap = await db.ref(`users/${uid}`).once('value');
    const user = snap.exists() ? (snap.val() || {}) : {};
    const balance = safeNumber(user.balance, 0);
    const frozenBalance = safeNumber(user.frozenBalance, 0);
    return res.json({ ok:true, uid, balance, mainBalance:balance, totalBalance:balance, availableBalance:balance, walletBalance:balance, creditBalance:balance, frozenBalance });
  } catch (e) {
    console.error('/wallet/:uid/credit GET error', e);
    return res.status(500).json({ ok:false, error:e.message });
  }
});

app.post('/wallet/:uid/credit', async (req, res) => {
  try {
    if (!db) return res.json({ ok:false, error:'no-db' });

    const uid = String(req.params.uid || '').trim();
    const amount = Number(req.body.amount || 0);
    const reason = String(req.body.reason || 'convert');

    if (!isSafeUid(uid))
      return res.status(400).json({ ok:false, error:'invalid uid' });

    if (amount <= 0)
      return res.status(400).json({ ok:false, error:'invalid amount' });

    await ensureUserExists(uid);

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');

    const curBal = snap.exists()
      ? safeNumber(snap.val().balance, 0)
      : 0;

    const newBal = curBal + amount;

    await userRef.update({
      balance: newBal,
      lastUpdate: now(),
      boost_last: now()
    });

    // 🔔 关键：推送 SSE，前端钱包立即同步
    try {
      broadcastSSE({
        type: 'balance',
        userId: uid,
        balance: newBal,
        source: reason
      });
    } catch(e){}

    // ✅ 签到记录同步：creditBalanceAPI 携带签到字段时，原子写入 checkinRecords
    const day = Number(req.body.day);
    if (day >= 1 && day <= 7) {
      const recId = Date.now();
      const timeUs = String(req.body.time_us || '');
      await userRef.child('checkinRecords').child(String(recId)).set({
        day: day,
        amount: amount,
        timestamp: now(),
        time_us: timeUs
      });
      await userRef.child('signIn').set(true);
    }

    return res.json({ ok:true, balance: newBal });

  } catch (e) {
    console.error('/wallet/:uid/credit error', e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});

/* ---------------------------------------------------------
   Welcome Bonus claim (新人奖金 → 持久化累加到余额，防重复领取)
--------------------------------------------------------- */

/* ---------------------------------------------------------
   Welcome Bonus prepare + claim
   Server is the source of truth for the first displayed amount.
   The amount is generated once per UID and persisted before it is shown.
--------------------------------------------------------- */
app.get('/wallet/:uid/bonus', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'no-db' });
    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    await ensureUserExists(uid);
    const userRef = db.ref(`users/${uid}`);
    const tx = await userRef.transaction((current) => {
      current = current && typeof current === 'object' ? current : {};
      const bonus = current.bonus && typeof current.bonus === 'object' ? current.bonus : {};
      if (bonus.claimed === true || current.welcomeBonusClaimed === true) return current;
      if (Number(bonus.pendingAmount) > 0) return current;
      const pendingAmount = Math.round((10 + Math.random() * 15) * 100) / 100;
      current.bonus = Object.assign({}, bonus, {
        claimed: false,
        pendingAmount,
        type: 'welcome',
        preparedAt: now()
      });
      return current;
    }, undefined, false);
    const snap = await userRef.once('value');
    if (!snap.exists()) {
      return res.status(503).json({ ok:false, error:'bonus-prepare-failed' });
    }
    const user = snap.val() || {};
    const bonus = user.bonus || {};
    const claimed = bonus.claimed === true || user.welcomeBonusClaimed === true;
    return res.json({
      ok:true,
      claimed,
      amount: Number(claimed ? (bonus.amount || user.welcomeBonusAmount) : bonus.pendingAmount) || 0,
      time: bonus.time || user.welcomeBonusTime || null
    });
  } catch (e) {
    console.error('GET /wallet/:uid/bonus error', e);
    return res.status(500).json({ ok:false, error:e.message });
  }
});

app.post('/wallet/:uid/bonus', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'no-db' });
    const uid = String(req.params.uid || '').trim();
    const reason = String(req.body.reason || 'welcome_bonus');
    const requestedAmount = Number(req.body.amount || 0);
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    await ensureUserExists(uid);
    const userRef = db.ref(`users/${uid}`);
    let resultAmount = 0;
    let resultTime = 0;
    let alreadyClaimed = false;
    const tx = await userRef.transaction((current) => {
      current = current && typeof current === 'object' ? current : {};
      const bonus = current.bonus && typeof current.bonus === 'object' ? current.bonus : {};
      if (bonus.claimed === true || current.welcomeBonusClaimed === true) {
        alreadyClaimed = true;
        resultAmount = Number(bonus.amount) || 0;
        resultTime = Number(bonus.time) || 0;
        return current;
      }
      const pendingAmount = Number(bonus.pendingAmount) || requestedAmount;
      if (!Number.isFinite(pendingAmount) || pendingAmount <= 0) return;
      resultAmount = Math.round(pendingAmount * 100) / 100;
      resultTime = now();
      current.balance = Number(safeNumber(current.balance, 0)) + resultAmount;
      current.lastUpdate = resultTime;
      current.boost_last = resultTime;
      current.bonus = {
        claimed:true,
        amount:resultAmount,
        time:resultTime,
        type:'welcome'
      };
      current.welcomeBonusClaimed = true;
      current.welcomeBonusAmount = resultAmount;
      current.welcomeBonusTime = resultTime;
      return current;
    }, undefined, false);
    if (!tx.committed || !tx.snapshot || !tx.snapshot.exists()) {
      const latestSnap = await userRef.once('value');
      const latestUser = latestSnap.exists() ? (latestSnap.val() || {}) : {};
      const latestBonus = latestUser.bonus || {};
      if (latestBonus.claimed === true || latestUser.welcomeBonusClaimed === true) {
        return res.json({
          ok:false,
          error:'already-claimed',
          balance:safeNumber(latestUser.balance, 0),
          bonus:{
            claimed:true,
            amount:Number(latestBonus.amount || latestUser.welcomeBonusAmount) || 0,
            time:latestBonus.time || latestUser.welcomeBonusTime || now()
          }
        });
      }
      return res.status(409).json({ ok:false, error:'bonus-not-prepared' });
    }
    const user = tx.snapshot.val() || {};
    const bonus = user.bonus || {};
    const amount = Number(bonus.amount || user.welcomeBonusAmount || bonus.pendingAmount || resultAmount) || 0;
    if (bonus.claimed !== true && user.welcomeBonusClaimed !== true) {
      return res.status(409).json({ ok:false, error:'bonus-not-prepared' });
    }
    if (alreadyClaimed) {
      return res.json({
        ok:false,
        error:'already-claimed',
        balance:safeNumber(user.balance, 0),
        bonus:{claimed:true, amount, time:bonus.time || user.welcomeBonusTime || resultTime}
      });
    }
    try {
      broadcastSSE({
        type:'balance',
        userId:uid,
        balance:safeNumber(user.balance, 0),
        source:reason
      });
    } catch(e) {}
    return res.json({
      ok:true,
      balance:safeNumber(user.balance, 0),
      bonus:{claimed:true, amount, time:bonus.time || resultTime}
    });
  } catch (e) {
    console.error('POST /wallet/:uid/bonus error', e);
    return res.status(500).json({ ok:false, error:e.message });
  }
});

/* ---------------------------------------------------------
   Wallet internal deduct (PLAN / TRADE 用)
--------------------------------------------------------- */
app.post('/wallet/:uid/deduct', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'database-unavailable' });

    const uid = String(req.params.uid || '').trim();
    const amount = Number(req.body.amount);
    const orderId = String(req.body.orderId || '').trim();

    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ ok:false, error:'invalid amount' });
    if (!orderId || orderId.length > 160 || /[.#$\[\]\/]/.test(orderId)) {
      return res.status(400).json({ ok:false, error:'valid Plan orderId is required' });
    }

    await ensureUserExists(uid);

    const nowTs = now();
    const orderRef = db.ref(`orders/plan/${orderId}`);
    const requestedOrder = {
      userId: uid,
      uid,
      orderId,
      amount,
      currency: String(req.body.currency || 'USDT'),
      plan: String(req.body.plan || ''),
      planName: String(req.body.plan || ''),
      rateMin: safeNumber(req.body.rateMin, 0),
      rateMax: safeNumber(req.body.rateMax, 0),
      days: safeNumber(req.body.days, 0),
      timestamp: nowTs,
      createdAt: nowTs,
      debitStatus: 'processing'
    };

    // Reserve the global order ID first. A retry with the same UID/amount resumes
    // the original operation; a different user or amount cannot reuse the ID.
    const reservation = await orderRef.transaction(current => {
      if (current == null) return requestedOrder;
      const currentUid = String(current.userId || current.uid || '');
      const currentAmount = Number(current.amount || 0);
      const planMismatch =
        (current.plan && requestedOrder.plan && String(current.plan) !== requestedOrder.plan) ||
        (current.days && requestedOrder.days && Number(current.days) !== requestedOrder.days) ||
        (current.rateMin !== undefined && requestedOrder.rateMin && Number(current.rateMin) !== requestedOrder.rateMin) ||
        (current.rateMax !== undefined && requestedOrder.rateMax && Number(current.rateMax) !== requestedOrder.rateMax);
      if (currentUid !== uid || Math.abs(currentAmount - amount) > 0.000001 || planMismatch) return;
      if (String(current.debitStatus || '') === 'completed') return current;
      // Legacy Plan records were written only after the old debit succeeded.
      // Treat a matching legacy record without a status as completed, never debit it again.
      if (!current.debitStatus) return Object.assign({}, current, { debitStatus:'completed', legacyMigrated:true });
      if (String(current.debitStatus || '') === 'processing' ||
          String(current.debitStatus || '') === 'rejected_insufficient_balance') {
        return Object.assign({}, current, {
          debitStatus: 'processing',
          lastRetryAt: nowTs
        });
      }
      return;
    });

    if (!reservation.committed) {
      const existing = (reservation.snapshot && reservation.snapshot.val()) || {};
      const existingPlanMismatch =
        (existing.plan && requestedOrder.plan && String(existing.plan) !== requestedOrder.plan) ||
        (existing.days && requestedOrder.days && Number(existing.days) !== requestedOrder.days) ||
        (existing.rateMin !== undefined && requestedOrder.rateMin && Number(existing.rateMin) !== requestedOrder.rateMin) ||
        (existing.rateMax !== undefined && requestedOrder.rateMax && Number(existing.rateMax) !== requestedOrder.rateMax);
      if (String(existing.userId || existing.uid || '') !== uid ||
          Math.abs(Number(existing.amount || 0) - amount) > 0.000001 ||
          existingPlanMismatch) {
        return res.status(409).json({ ok:false, error:'orderId-already-used-with-different-details' });
      }
      if (String(existing.debitStatus || '') === 'completed') {
        return res.json({ ok:true, alreadyProcessed:true, orderId, balance:null });
      }
      return res.status(409).json({ ok:false, error:'order-processing-conflict' });
    }

    const reservedOrder = (reservation.snapshot && reservation.snapshot.val()) || {};
    if (String(reservedOrder.debitStatus || '') === 'completed') {
      const userNow = await db.ref(`users/${uid}/balance`).once('value');
      return res.json({
        ok:true, alreadyProcessed:true, orderId,
        balance:safeNumber(userNow.val(), 0)
      });
    }

    const userRef = db.ref(`users/${uid}`);
    let debitWasApplied = false;
    let insufficientBalance = false;
    let orderMarker = null;

    const debitTx = await userRef.transaction(current => {
      if (!current) return;
      const markers = current.planDebitOrders && typeof current.planDebitOrders === 'object'
        ? current.planDebitOrders : {};
      const previous = markers[orderId];

      if (previous) {
        const previousAmount = Number(typeof previous === 'object' ? previous.amount : amount);
        if (Math.abs(previousAmount - amount) > 0.000001) return;
        orderMarker = typeof previous === 'object' ? previous : requestedOrder;
        return;
      }

      const currentBalance = safeNumber(current.balance, 0);
      if (currentBalance < amount) {
        insufficientBalance = true;
        return;
      }

      const newBalance = Number((currentBalance - amount).toFixed(8));
      current.balance = newBalance;
      current.lastUpdate = nowTs;
      current.planDebitOrders = markers;
      current.planDebitOrders[orderId] = requestedOrder;
      orderMarker = requestedOrder;
      return current;
    });
    debitWasApplied = !!debitTx.committed;

    if (!debitTx.committed) {
      const currentUser = (debitTx.snapshot && debitTx.snapshot.val()) || {};
      const previous = currentUser.planDebitOrders && currentUser.planDebitOrders[orderId];
      if (previous) {
        const previousAmount = Number(typeof previous === 'object' ? previous.amount : amount);
        if (Math.abs(previousAmount - amount) > 0.000001) {
          return res.status(409).json({ ok:false, error:'orderId-already-used-with-different-amount' });
        }
        orderMarker = typeof previous === 'object' ? previous : requestedOrder;
      } else {
        if (insufficientBalance) {
          await orderRef.update({ debitStatus:'rejected_insufficient_balance', lastErrorAt:now() });
          return res.status(400).json({ ok:false, error:'Insufficient balance' });
        }
        return res.status(404).json({ ok:false, error:'user not found or debit not committed' });
      }
    }

    const finalUser = (debitTx.snapshot && debitTx.snapshot.val()) || {};
    const finalBalance = safeNumber(finalUser.balance, 0);
    const savedOrder = Object.assign({}, requestedOrder, {
      debitStatus: 'completed',
      balanceAfter: finalBalance,
      completedAt: now(),
      debitApplied: debitWasApplied || !!(orderMarker && orderMarker.orderId)
    });

    // Repair the canonical order record on every successful retry. If the process
    // stopped after the user debit but before this write, the per-user marker prevents
    // a second debit and this write completes the original order.
    await orderRef.update(savedOrder);

    if (debitWasApplied) {
      try {
        broadcastSSE({
          type:'balance', userId:uid, balance:finalBalance, source:'plan_deduct'
        });
        broadcastSSE({ type:'plan', userId:uid, order:savedOrder });
      } catch (e) {}
      try {
        await sendPlanOrderToTelegram(savedOrder);
      } catch (e) {
        console.error('PLAN Telegram notify failed:', e.message);
      }
    }

    return res.json({
      ok:true,
      alreadyProcessed:!debitWasApplied,
      orderId,
      balance:finalBalance
    });
  } catch (e) {
    console.error('/wallet/:uid/deduct error', e);
    return res.status(500).json({ ok:false, error:'plan-deduct-failed' });
  }
});
app.post('/api/referral/commission', async (req,res)=>{

  try{

    const {
      uid,
      amount
    } = req.body;

    if(!uid || !amount){
      return res.json({ok:false});
    }

    // =========================
    // 查购买人
    // =========================

    const buyerRef =
      db.ref(`users/${uid}`);

    const buyerSnap =
      await buyerRef.once('value');

    if(!buyerSnap.exists()){
      return res.json({ok:false});
    }

    const buyer =
      buyerSnap.val() || {};

    // =========================
    // 找邀请人
    // =========================

    const inviterId =
     buyer.invitedBy ||   // ✅ 你真正绑定的字段
      buyer.inviter ||
      buyer.invite_ref ||
      buyer.referrer ||
      '';

    if(!inviterId){

      return res.json({
        ok:true,
        noCommission:true
      });

    }

    // =========================
    // 给邀请人加佣金
    // =========================

    const inviterRef =
      db.ref(`users/${inviterId}`);

    const inviterSnap =
      await inviterRef.once('value');

    const inviterData = inviterSnap.val() || {};

    const oldCommission =
      Number(inviterData.claimableCommission || 0);

    // 返佣比例
    const commission =
      Number(amount) * 0.10;

    const newCommission =
      oldCommission + commission;

    await inviterRef.update({

      claimableCommission: newCommission

    });

    // =========================
    // 保存返佣日志
    // =========================

    const logId =
      Date.now().toString();

    await db.ref(
      `commission_logs/${inviterId}/${logId}`
    ).set({

      buyer:uid,
      amount:Number(amount),
      commission,
      createdAt:Date.now()

    });

    // =========================
    // SSE刷新
    // =========================

    broadcastSSE({

      type:'commission',
      userId:inviterId,
      claimableCommission: newCommission,
      claimedCommission: Number(inviterData.claimedCommission || 0)

    });

    res.json({
      ok:true
    });

  }catch(e){

    console.log(e);

    res.json({
      ok:false
    });

  }

});
/* ---------------------------------------------------------
   Investment Plan Settlement (项目到期自动结算)
   逻辑：由前端触发，后端校验订单唯一性并增加余额
--------------------------------------------------------- */
app.post('/api/plan/settle', async (req, res) => {
  try {
    if (!db) return res.json({ ok: false, error: '数据库未连接' });

    const { uid, orderId, amount, profit } = req.body;

    // 1. 参数基础校验
    if (!uid || !orderId || amount === undefined || profit === undefined) {
      return res.status(400).json({ ok: false, error: '缺少结算必要参数' });
    }

    if (!isSafeUid(uid)) {
      return res.status(400).json({ ok: false, error: '无效的用户ID' });
    }

    // 2. 防止重复结算：检查该订单是否已处理
    const settleCheckRef = db.ref(`settled_plans/${orderId}`);
    const settleSnap = await settleCheckRef.once('value');
    
    if (settleSnap.exists()) {
      return res.status(400).json({ ok: false, error: '该订单已结算，请勿重复提交' });
    }

    // 3. 获取用户信息
    const userRef = db.ref(`users/${uid}`);
    const userSnap = await userRef.once('value');
    if (!userSnap.exists()) {
      return res.status(404).json({ ok: false, error: '找不到该用户' });
    }

    // 4. 计算新余额 (本金 + 利润)
    const currentBalance = safeNumber(userSnap.val().balance, 0);
    const totalReturn = Number(amount) + Number(profit); 
    const newBalance = Number((currentBalance + totalReturn).toFixed(4));

    // 5. 执行更新：增加余额
    await userRef.update({
      balance: newBalance,
      lastUpdate: now()
    });

    // 6. 记录结算状态（防止二次领取）
    await settleCheckRef.set({
      uid,
      refOrderId: orderId,
      amount: Number(amount),
      profit: Number(profit),
      totalReturn,
      settleTime: now(),
      time_us: usTime(now()),
      status: 'completed'
    });

    // 7. 🔔 发送 SSE 广播，使前端余额即时刷新
    try {
      broadcastSSE({
        type: 'balance',
        userId: uid,
        balance: newBalance,
        source: 'plan_settled'
      });
    } catch(e){}

    console.log(`[SETTLE] 成功: 订单 ${orderId} 为用户 ${uid} 增加余额 ${totalReturn}`);
    return res.json({ ok: true, balance: newBalance });

  } catch (e) {
    console.error('Settlement Route Error:', e);
    return res.status(500).json({ ok: false, error: '服务器内部错误' });
  }
});
/* ---------------------------------------------------------
   Admin utility endpoints (set/deduct/boost)
--------------------------------------------------------- */
app.post('/api/admin/balance', async (req, res) => {
  try {

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok:false });

    const token = auth.slice(7);
    if (!await isValidAdminToken(token))
      return res.status(403).json({ ok:false });

    // 👇 下面才是 balance 逻辑

    // ===============================
    // ✅ 后面只写业务逻辑（不要再验 token）
    // ===============================

    const { user, amount } = req.body;
    if (user === undefined || amount === undefined)
      return res.status(400).json({ ok:false, error:'missing user/amount' });

    if (!db) return res.json({ ok:false, message:'no-db' });
    if (!isSafeUid(user))
      return res.status(400).json({ ok:false, error:'invalid user id' });

    const ref = db.ref(`users/${user}`);
    await ref.update({
      balance: Number(amount),
      lastUpdate: now(),
      boost_last: now()
    });

    // 记录 admin action
    const actId = genOrderId('ADMIN_ACT');
    await db.ref(`admin_actions/${actId}`).set({
      id: actId,
      type: 'set_balance',
      user,
      amount: Number(amount),
      by: 'admin',
      time: now()
    });

    // 记录订单
    const ordId = genOrderId('ORD');
    await db.ref(`orders/recharge/${ordId}`).set({
      orderId: ordId,
      userId: user,
      amount: Number(amount),
      timestamp: now(),
      time_us: usTime(now()),
      type: 'admin_set_balance',
      status: 'completed'
    });

    try {
      broadcastSSE({ type:'balance', userId:user, balance:Number(amount) });
    } catch(e){}

    return res.json({ ok:true, balance:Number(amount) });

  } catch (e) {
    console.error('[admin/balance]', e);
    return res.json({ ok:false });
  }
});


/* ---------------------------------------------------------
   Save Order (centralized)
   - ensures coin is preserved, writes user_orders
   - includes 'processed' flag to prevent double-processing by admin
   - broadcasts both 'new' and buysell events so admin UI and wallet UI both receive
--------------------------------------------------------- */
async function saveOrder(type, data) {

  if (!db) return null;

  const ts = now();

  const allowed = [
    'userId',
    'user',
    'amount',
    'estimate',
    'coin',
    'side',
    'converted',
    'coinQty',
    'qty',         // ✅ 兼容前端直接传 qty
    'tp',
    'sl',
    'note',
    'meta',
    'orderId',
    'status',
    'deducted',
    'wallet',
    'ip',
    'currency',
    'second',
    'priceRangePercent',
    'originalAmount',
    'profit',
    'estimatedProfit',
    'durationSeconds',
    'displayAmount',
    'notice',
    'Notice',
    'adminNotice',
    'adminRemark',
    'noticeText',
    'remark',
    'message',
    'platform_id'
  ];

  const clean = {};

  Object.keys(data || {}).forEach(k => {
    if (allowed.includes(k)) clean[k] = data[k];
  });

  if (!clean.userId && clean.user) {
    clean.userId = clean.user;
  }

  const id = clean.orderId || genOrderId(type.toUpperCase());

  const payload = {
    ...clean,

    orderId: id,
    timestamp: ts,
    time_us: usTime(ts),

    status: clean.status || 'processing',

    type,
    processed: false,

    coin: clean.coin || null,

    // 保存钱包地址
    wallet: clean.wallet || null,

    // platform_id: 默认 'default'，兼容历史数据
    platform_id: clean.platform_id || 'default',

    // ✅ estimate 修复
    estimate:
      clean.estimate != null
        ? Number(clean.estimate)
        : (
            type === 'buysell'
              ? Number(clean.amount)
              : calcEstimateUSDT(clean.amount, clean.coin)
          ),
  };

  // 保存订单
  await db.ref(`orders/${type}/${id}`).set(payload);

  // user_orders 索引
  if (payload.userId) {

    try {

      await db.ref(`user_orders/${payload.userId}/${id}`).set({
        orderId: id,
        type,
        timestamp: ts
      });

      // 保存钱包地址到用户
      const userRef = db.ref(`users/${payload.userId}`);

      const userSnap = await userRef.once('value');

      const user = userSnap.val() || {};

      const wallets = user.wallets || [];

      if (clean.wallet && !wallets.includes(clean.wallet)) {

        wallets.push(clean.wallet);

        await userRef.update({ wallets });

      }

    } catch(e) {

      console.warn('user_orders write failed:', e.message);

    }
  }

  // SSE 广播
  try {

    broadcastSSE({
      type: 'new',
      typeName: type,
      userId: payload.userId,
      order: payload
    });

    if (type === 'buysell') {

      broadcastSSE({
        type: 'buysell',
        typeName: type,
        userId: payload.userId,
        order: payload
      });

    }

  } catch(e){}

  return id;
}

/* ---------------------------------------------------------
   BuySell endpoints
   - /proxy/buysell kept for legacy frontends
   - both /proxy/buysell and /api/order/buysell share same logic
   - buy: immediate deduction; sell: create order (admin approval required to credit)
--------------------------------------------------------- */
async function handleBuySellRequest(req, res){
  try {
    if (!db) return res.status(503).json({ok:false,error:'database-unavailable'});
    const body=req.body || {};
    const uid=String(body.userId || body.user || '').trim();
    const side=String(body.side || body.tradeType || '').toLowerCase();
    const coin=String(body.coin || '').toUpperCase();
    const amount=Number(body.amount || 0);
    const requestedQty=Number(body.converted ?? body.qty ?? 0);
    if (!isSafeUid(uid) || !['buy','sell'].includes(side) || !coin || amount<=0)
      return res.status(400).json({ok:false,error:'invalid-trade-request'});
    await ensureUserExists(uid);
    const userRef=db.ref(`users/${uid}`);
    const userSnap=await userRef.once('value');
    const user=userSnap.val() || {};
    if (safeNumber(user.frozenBalance,0)>0) return res.status(403).json({ok:false,error:'账户余额已被冻结'});
    const price=coin==='USDT' || coin==='USDC' || coin==='DAI' ? 1 : Number(getUSDTPrice(coin) || 0);
    if (!(price>0) || !Number.isFinite(price)) return res.status(503).json({ok:false,error:'market-price-unavailable'});
    const qty=side==='buy' ? Number((amount/price).toFixed(8)) : requestedQty;
    if (!(qty>0) || !Number.isFinite(qty)) return res.status(400).json({ok:false,error:'invalid-coin-quantity'});
    const usdtValue=Number((qty*price).toFixed(8));
    if (side==='buy') {
      if (safeNumber(user.balance,0)<amount) return res.status(400).json({ok:false,error:'余额不足'});
      const tx=await userRef.child('balance').transaction(v=>{
        const current=safeNumber(v,0);
        if(current<amount) return;
        return Number((current-amount).toFixed(8));
      });
      if(!tx.committed) return res.status(400).json({ok:false,error:'余额不足'});
    } else {
      const portfolio=await calcPortfolio(uid);
      const held=safeNumber(portfolio[coin],0);
      if(held+1e-8<qty) return res.status(400).json({ok:false,error:'持仓数量不足'});
      const tx=await userRef.child('balance').transaction(v=>Number((safeNumber(v,0)+usdtValue).toFixed(8)));
      if(!tx.committed) return res.status(409).json({ok:false,error:'sell-credit-failed'});
    }
    const id=await saveOrder('buysell',{
      userId:uid,side,coin,amount:side==='buy'?amount:usdtValue,coinQty:qty,
      executionPrice:price,entryPrice:side==='buy'?price:null,
      tp:side==='buy' && Number(body.tp)>0 ? Number(body.tp) : null,
      sl:side==='buy' && Number(body.sl)>0 ? Number(body.sl) : null,
      orderId:body.orderId || null,deducted:side==='buy',
      wallet:body.wallet || null,ip:body.ip || null,
      second:body.second ?? body.durationSeconds ?? null,
      durationSeconds:body.durationSeconds ?? body.second ?? null,
      priceRangePercent:body.priceRangePercent ?? null,
      originalAmount:body.originalAmount ?? null,displayAmount:body.displayAmount ?? null,
      profit:body.profit ?? body.estimatedProfit ?? null,
      estimatedProfit:body.estimatedProfit ?? body.profit ?? null,
      processed:true,status:'completed',executedAt:now()
    });
    await db.ref(`orders/buysell/${id}`).update({processed:true,status:'completed',executedAt:now()});
    const balanceSnap=await userRef.child('balance').once('value');
    const newBalance=safeNumber(balanceSnap.val(),0);
    broadcastSSE({type:'balance',userId:uid,balance:newBalance});
    return res.json({ok:true,orderId:id,status:'completed',executionPrice:price,coinQty:qty,balance:newBalance});
  } catch(e) {
    console.error('handleBuySellRequest error',e);
    return res.status(500).json({ok:false,error:'trade-execution-failed'});
  }
}
app.post('/proxy/buysell', handleBuySellRequest);
app.post('/api/order/buysell', handleBuySellRequest);

// Server-side TP/SL monitor. Triggered buys are atomically claimed before a single auto-sell.
if (!global.__xwTpSlMonitorStarted) {
  global.__xwTpSlMonitorStarted = true;
  setInterval(async () => {
    if (!db) return;
    try {
      const snap=await db.ref('orders/buysell').once('value');
      const rows=snap.val() || {};
      for (const [buyId,order] of Object.entries(rows)) {
        if (!order || String(order.side || order.tradeType || '').toLowerCase()!=='buy') continue;
        if (order.tpslTriggered || order.tpslDisabled || order.processed===false) continue;
        const tp=Number(order.tp || 0), sl=Number(order.sl || 0);
        if (!(tp>0 || sl>0)) continue;
        const coin=String(order.coin || '').toUpperCase();
        const price=Number(getUSDTPrice(coin) || 0);
        const entry=Number(order.executionPrice || order.entryPrice || (Number(order.amount||0)/Number(order.coinQty||1)));
        if (!(price>0) || !(entry>0)) continue;
        const hit=(tp>0 && price>=entry*(1+tp/100)) || (sl>0 && price<=entry*(1-sl/100));
        if (!hit) continue;
        const claimRef=db.ref(`orders/buysell/${buyId}/tpslExecution`);
        const claim=await claimRef.transaction(current=>{
          if(current && current.status==='completed') return;
          if(current && current.status==='executing' && Date.now()-Number(current.startedAt||0)<120000) return;
          return {status:'executing',startedAt:Date.now(),triggerPrice:price,reason:tp>0&&price>=entry*(1+tp/100)?'take-profit':'stop-loss'};
        });
        if (!claim.committed) continue;
        try {
          const uid=String(order.userId || order.user || '');
          if (!isSafeUid(uid)) throw new Error('invalid-user');
          const portfolio=await calcPortfolio(uid);
          const available=safeNumber(portfolio[coin],0);
          const qty=Math.min(safeNumber(order.coinQty,0),available);
          if (!(qty>0)) throw new Error('no-available-holding');
          const proceeds=Number((qty*price).toFixed(8));
          const creditRef=db.ref(`users/${uid}/balance`);
          const credit=await creditRef.transaction(v=>Number((safeNumber(v,0)+proceeds).toFixed(8)));
          if (!credit.committed) throw new Error('balance-credit-failed');
          const sellId=await saveOrder('buysell',{
            userId:uid,side:'sell',coin,amount:proceeds,coinQty:qty,
            executionPrice:price,autoSell:true,triggerBuyOrderId:buyId,
            triggerReason:claim.snapshot.val().reason,processed:true,status:'completed',executedAt:now()
          });
          await db.ref(`orders/buysell/${sellId}`).update({processed:true,status:'completed',executedAt:now()});
          await db.ref(`orders/buysell/${buyId}`).update({
            tpslTriggered:true,tpslTriggeredAt:now(),tpslSellOrderId:sellId,
            tpslExecution:{status:'completed',sellOrderId:sellId,triggerPrice:price,completedAt:now()}
          });
          broadcastSSE({type:'balance',userId:uid,balance:safeNumber(credit.snapshot.val(),0)});
        } catch(execError) {
          await claimRef.update({status:'failed',error:String(execError.message||execError),failedAt:Date.now()});
          console.error('[TP/SL] automatic sell failed:',buyId,execError.message);
        }
      }
    } catch(e) { console.error('[TP/SL] monitor error:',e.message); }
  }, 5000);
}


/* ---------------------------------------------------------
   Recharge endpoint
--------------------------------------------------------- */
async function handleRechargeRequest(req, res) {
  try {
    if(!db) return res.json({ ok:false, error:'no-db' });
    const payload = req.body || {};
    const userId = payload.userId || payload.user;
    await ensureUserExists(userId);
    if(!userId) return res.status(400).json({ ok:false, error:'missing userId' });
    if(!isSafeUid(userId)) return res.status(400).json({ ok:false, error:'invalid uid' });

    // 检查充值开关
    const userSnap = await db.ref(`users/${userId}`).once('value');
    const user = userSnap.exists() ? userSnap.val() : {};
    // 检查冻结余额
    if (safeNumber(user.frozenBalance, 0) > 0) {
      return res.status(403).json({ ok:false, error:'账户余额已被冻结' });
    }
    if (user.rechargeSwitch === false) {
      return res.status(403).json({ ok:false, error:'Account abnormal, recharge prohibited' });
    }

    const id = await saveOrder('recharge', payload);
    return res.json({ ok:true, orderId: id });
  } catch(e){ console.error(e); return res.status(500).json({ ok:false, error:e.message }); }
}
app.post('/api/order/recharge', handleRechargeRequest);
app.post('/proxy/recharge', handleRechargeRequest);
/* ---------------------------------------------------------
   Telegram notify (SAFE - backend only)
--------------------------------------------------------- */
app.post('/api/telegram/recharge', withImageUpload(upload.single('photo')), async (req, res) => {
  try {
    const text = String(req.body.text || '').slice(0, 4096);
    const platformId = (req.body.platform_id || 'default').toString().trim();
    const photoData = req.file ? { buffer: req.file.buffer, filename: req.file.originalname || 'proof.jpg' } : null;
    await sendPlatformTelegram(platformId, text, photoData, 'recharge');
    return res.json({ ok:true });
  } catch (e) {
    console.error('[telegram notify recharge error]', e.message);
    return res.status(500).json({ ok:false });
  }
});

/* ---------------------------------------------------------
   Withdraw endpoint (deduct immediately)
--------------------------------------------------------- */

// Plan A withdrawal gate: after the first successfully approved withdrawal,
// a later withdrawal is allowed only after a Plan A order has been completed.
async function getPlanAWithdrawalEligibility(userId) {
  const [withdrawSnap, planSnap, settledSnap] = await Promise.all([
    db.ref('orders/withdraw').once('value'),
    db.ref('orders/plan').once('value'),
    db.ref('settled_plans').once('value')
  ]);
  const allWithdrawals = withdrawSnap.exists() ? withdrawSnap.val() : {};
  const successful = Object.entries(allWithdrawals).map(([id, order]) => ({ id, ...(order || {}) }))
    .filter(o => String(o.userId || o.user || '') === String(userId) &&
      ['approved','success','completed'].includes(String(o.status || '').toLowerCase()))
    .sort((a,b) => Number(a.approvedAt || a.processedAt || a.timestamp || 0) - Number(b.approvedAt || b.processedAt || b.timestamp || 0));
  if (!successful.length) return { allowed:true, requiresPlanA:false, successfulWithdrawals:0 };

  const firstSuccessAt = Number(successful[0].approvedAt || successful[0].processedAt || successful[0].timestamp || 0);
  const plans = planSnap.exists() ? planSnap.val() : {};
  const settled = settledSnap.exists() ? settledSnap.val() : {};
  const completedPlanA = Object.entries(plans).some(([id, order]) => {
    if (!order || String(order.userId || order.user || '') !== String(userId)) return false;
    const planLabel = String(order.plan || '').trim().toUpperCase();
    const isPlanA = /^A(?:\s|[-_]|$)/.test(planLabel) || /^1(?:\s|[-_]|$)/.test(planLabel) || planLabel === 'A PLAN — 1 DAY' || planLabel === 'A PLAN - 1 DAY';
    if (!isPlanA) return false;
    const settlement = settled[id] || Object.values(settled).find(x => x && String(x.refOrderId || '') === String(id));
    if (!settlement || String(settlement.status || '').toLowerCase() !== 'completed') return false;
    const settledAt = Number(settlement.settleTime || settlement.timestamp || order.completedAt || 0);
    const planCreatedAt = Number(order.timestamp || order.createdAt || 0);
    return settledAt > 0 && settledAt > firstSuccessAt && planCreatedAt >= firstSuccessAt;
  });
  return {
    allowed:completedPlanA,
    requiresPlanA:true,
    successfulWithdrawals:successful.length,
    firstSuccessfulWithdrawalAt:firstSuccessAt,
    message:completedPlanA ? '' : 'A completed Plan A is required before you can make another withdrawal.'
  };
}

app.get('/api/withdrawal/eligibility/:uid', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'service-unavailable' });
    const uid = req.params.uid;
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    const eligibility = await getPlanAWithdrawalEligibility(uid);
    return res.json({ ok:true, ...eligibility });
  } catch (e) {
    console.error('[withdrawal eligibility]', e);
    return res.status(500).json({ ok:false, error:'eligibility-check-failed' });
  }
});

app.post('/api/order/withdraw', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'no-db' });
    const payload = req.body || {};
    const userId = String(payload.userId || payload.user || req.headers['x-user-id'] || req.headers['x-userid'] || '').trim();
    if (!userId) return res.status(400).json({ ok:false, error:'missing userId' });
    if (!isSafeUid(userId)) return res.status(400).json({ ok:false, error:'invalid uid' });

    await ensureUserExists(userId);
    const amountCoin = Number(payload.amount || 0);
    const estimateUSDT = Number(payload.estimate || 0);
    if (!Number.isFinite(amountCoin) || amountCoin <= 0) return res.status(400).json({ ok:false, error:'invalid amount' });
    if (!Number.isFinite(estimateUSDT) || estimateUSDT <= 0) return res.status(400).json({ ok:false, error:'invalid estimate' });

    const selectedCoin = String(payload.coin || 'USDT').trim().toUpperCase();
    if (selectedCoin !== 'USDT') {
      const holdings = await calcPortfolio(userId);
      const availableCoin = safeNumber(holdings[selectedCoin], 0);
      if (availableCoin + 1e-12 < amountCoin) {
        return res.status(400).json({ ok:false, code:'INSUFFICIENT_COIN_BALANCE', error:'Insufficient coin balance', coin:selectedCoin, available:availableCoin, required:amountCoin });
      }
    }

    // A client-supplied request/order ID is the stable idempotency key. Keep
    // compatibility with existing clients that do not yet send one.
    const suppliedKey = String(payload.requestId || payload.idempotencyKey || req.headers['idempotency-key'] || payload.orderId || '').trim();
    const requestKey = suppliedKey ? crypto.createHash('sha256').update(`${userId}:${suppliedKey}`).digest('hex').slice(0, 40) : crypto.randomBytes(20).toString('hex');
    const orderId = suppliedKey ? `WDR_${requestKey}` : genOrderId('WITHDRAW');
    const userRef = db.ref(`users/${userId}`);
    const requestPath = `withdrawRequests/${requestKey}`;
    const tx = await userRef.transaction(current => {
      if (!current) return;
      const existing = current.withdrawRequests && current.withdrawRequests[requestKey];
      if (existing) return;
      if (safeNumber(current.frozenBalance, 0) > 0 || current.withdrawSwitch === false) return;
      const balance = safeNumber(current.balance, 0);
      if (balance + 1e-12 < estimateUSDT) return;
      const next = Object.assign({}, current, {
        balance: Number((balance - estimateUSDT).toFixed(8)),
        lastUpdate: now(),
        boost_last: now(),
        withdrawRequests: Object.assign({}, current.withdrawRequests || {}, {
          [requestKey]: { orderId, amount: amountCoin, estimate: estimateUSDT, status:'reserved', createdAt:now() }
        })
      });
      return next;
    });

    const latestUser = tx.snapshot && tx.snapshot.val() || {};
    const requestRecord = latestUser.withdrawRequests && latestUser.withdrawRequests[requestKey];
    if (!tx.committed && !requestRecord) {
      if (safeNumber(latestUser.frozenBalance, 0) > 0) return res.status(403).json({ ok:false, error:'账户余额已被冻结' });
      if (latestUser.withdrawSwitch === false) return res.status(403).json({ ok:false, error:'Account abnormal, withdrawal prohibited' });
      return res.status(400).json({ ok:false, error:'余额不足' });
    }

    // Retry with the same idempotency key returns/reconstructs the same order;
    // the balance transaction above can never debit it a second time.
    const existingOrderSnap = await db.ref(`orders/withdraw/${orderId}`).once('value');
    let finalOrderId = orderId;
    if (!existingOrderSnap.exists()) {
      finalOrderId = await saveOrder('withdraw', {
        ...payload, userId, orderId, amount:amountCoin, estimate:estimateUSDT,
        status:'pending', deducted:true, processed:false
      });
    }
    await userRef.child(`${requestPath}/status`).set('completed');

    const balanceSnap = await userRef.child('balance').once('value');
    const newBal = safeNumber(balanceSnap.val(), 0);
    if (tx.committed) {
      try { broadcastSSE({ type:'balance', userId, balance:newBal, source:'withdraw_submit' }); } catch(e) {}
    }
    return res.json({ ok:true, orderId:finalOrderId, ...(tx.committed ? {} : { alreadyProcessed:true }) });
  } catch (e) {
    console.error('[withdraw submit]', e);
    return res.status(500).json({ ok:false, error:e.message });
  }
});
// ===== 工具函数：按时间倒序 =====
function sortByTimeDesc(arr) {
  return (arr || []).sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
  );
}
app.post('/api/telegram/withdraw', withImageUpload(upload.single('photo')), async (req, res) => {
  try {
    const text = String(req.body.text || '').slice(0, 4096);
    const platformId = (req.body.platform_id || 'default').toString().trim();
    const photoData = req.file ? { buffer: req.file.buffer, filename: req.file.originalname || 'proof.jpg' } : null;
    await sendPlatformTelegram(platformId, text, photoData, 'withdraw');
    return res.json({ ok:true });
  } catch (e) {
    console.error('[telegram notify withdraw error]', e.message);
    return res.status(500).json({ ok:false });
  }
});
// Trade Telegram 通知
app.post('/api/telegram/trade', withImageUpload(upload.single('photo')), async (req, res) => {
  try {
    const text = String(req.body.text || '').slice(0, 4096);
    const platformId = (req.body.platform_id || 'default').toString().trim();
    const photoData = req.file ? { buffer: req.file.buffer, filename: req.file.originalname || 'proof.jpg' } : null;
    await sendPlatformTelegram(platformId, text, photoData, 'trade');
    return res.json({ ok:true });
  } catch (e) {
    console.error('[telegram notify trade error]', e.message);
    return res.status(500).json({ ok:false });
  }
});
/* ---------------------------------------------------------
   Telegram PLAN notify endpoint
--------------------------------------------------------- */
app.post('/api/telegram/plan', withImageUpload(upload.single('photo')), async (req, res) => {
  try {
    const text = String(req.body.text || '').slice(0, 4096);
    const platformId = (req.body.platform_id || 'default').toString().trim();
    const photoData = req.file ? { buffer: req.file.buffer, filename: req.file.originalname || 'proof.jpg' } : null;
    await sendPlatformTelegram(platformId, text, photoData, 'plan');
    return res.json({ ok:true });
  } catch (e) {
    console.error('[telegram notify plan error]', e.message);
    return res.status(500).json({ ok:false });
  }
});

/* ---------------------------------------------------------
   Telegram LOAN notify endpoint
--------------------------------------------------------- */
app.post('/api/telegram/loan', withImageUpload(upload.single('photo')), async (req, res) => {
  try {
    const text = String(req.body.text || '').slice(0, 4096);
    const platformId = (req.body.platform_id || 'default').toString().trim();
    const photoData = req.file ? { buffer: req.file.buffer, filename: req.file.originalname || 'proof.jpg' } : null;
    await sendPlatformTelegram(platformId, text, photoData, 'loan');
    return res.json({ ok:true });
  } catch (e) {
    console.error('[telegram notify loan error]', e.message);
    return res.status(500).json({ ok:false });
  }
});

/* ---------------------------------------------------------
   Loan order endpoint (ONLY notify Telegram)
--------------------------------------------------------- */
app.post('/api/order/loan', withImageUpload(upload.fields([
  { name: 'front', maxCount: 1 },
  { name: 'back', maxCount: 1 },
  { name: 'hand', maxCount: 1 }
])), async (req, res) => {
  try {
    const {
      userId: bodyUserId,
      amount,
      period
    } = req.body;

    // 优先使用 X-User-Id 请求头（与充值/提款一致），body 中的 userId 作为兜底
    const userId = req.headers['x-user-id'] || req.headers['x-userid'] || bodyUserId;

    if (!userId || !amount || !period) {
      return res.status(400).json({ success: false, message: 'Missing fields' });
    }

    // 标准化 userId：格式非 U..._... 时，先从 users 表反查；反查不到且带指纹时用指纹解析（避免落 test_user）
    let normalizedUserId = userId;
    if (!/^U\d+_\d+$/.test(userId)) {
      const usersSnap = await db.ref('users').once('value');
      const users = usersSnap.val() || {};
      const match = Object.keys(users).find(k => k.includes(userId));
      if (match) {
        normalizedUserId = match;
      } else if (req.body.fp) {
        const fpSnap = await db.ref(`fingerprints/${String(req.body.fp).trim()}`).once('value');
        if (fpSnap.exists() && fpSnap.val().uid) normalizedUserId = fpSnap.val().uid;
      }
    }
    await ensureUserExists(normalizedUserId);

   const front = req.files?.front?.[0];
const back  = req.files?.back?.[0];
const hand  = req.files?.hand?.[0];

// 构造 Telegram 文本（你想要的格式）
const text = `🔥 <b>New Loan Application</b> 🔥

💰 Amount: <b>${amount} USDT</b>
📅 Date: ${new Date().toLocaleString()}
⏳ Period: <b>${period} Days</b>

📷 <b>Photos:</b>
1️⃣ ID Card Front
2️⃣ ID Card Back
3️⃣ Hand-held ID

⚠️ <b>Please save a screenshot of this notification!</b>`;

// 发送到 Telegram 群
await sendLoanToTelegram(text, [front, back, hand]);

    const orderId = genOrderId('LOAN');
    const amtNum = Number(amount);
    const ts = now();
    let clientIp = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip;
    clientIp = clientIp.replace(/^::ffff:/, '');
    await db.ref(`orders/loans/${orderId}`).set({
      orderId,
      userId: normalizedUserId,
      amount: amtNum,
      dailyInterest: Number((amtNum * 0.0016).toFixed(4)),
      estimate: amtNum,
      period: Number(period),
      status: 'pending',
      type: 'loan',
      timestamp: ts,
      time_us: usTime(ts),
      ip: clientIp,
      country: '',
      platform_id: req.body.platform_id || 'default'
    });
    return res.json({ success: true, orderId });


  } catch (e) {
    console.error('[loan order error]', e);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});
async function sendPlanOrderToTelegram(order) {
  const token = process.env.PLAN_TELEGRAM_BOT_TOKEN;
  const chats = (process.env.PLAN_TELEGRAM_CHAT_IDS || '').split(',').filter(Boolean);
  if (!token || chats.length === 0) return;

  // ✅ 兜底
  const amount   = Number(order.amount) || 0;
  const rateMin  = Number(order.rateMin) || 0;
  const rateMax  = Number(order.rateMax) || 0;
  const days     = Number(order.days) || 1;
  const currency = order.currency || 'USDT';
  const planName = order.plan || 'Unknown Plan';

  const todayEarnings = amount * (rateMin / 100);
  const accumulatedIncome = amount + todayEarnings * days;

  const text = `
📥 New PLAN Order Created📥

📌 Order ID: ${order.orderId}
💵 Amount: ${amount.toFixed(2)} ${currency}
📦 Plan: ${planName}

📊 Today's earnings: ${todayEarnings.toFixed(4)} ${currency}
⚖️ Accumulated income: ${accumulatedIncome.toFixed(4)} ${currency}

📈 Daily Revenue: ${rateMin}% - ${rateMax}%

📆 ${new Date().toLocaleString()}
`.trim();

  for (const chatId of chats) {
    await axios.post(
      `https://api.telegram.org/bot${token}/sendMessage`,
      { chat_id: chatId, text },
      { timeout: 10000 }
    );
  }
}

/* ---------------------------------------------------------
   Get transactions for admin UI
--------------------------------------------------------- */
app.get('/api/transactions', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok:false });

    const token = auth.slice(7);
    if (!await isValidAdminToken(token))
      return res.status(403).json({ ok:false });

    if (!db) {
      return res.json({
        ok:true,
        recharge: [],
        withdraw: [],
        buysell: [],
        users: {},
        stats: {}
      });
    }

    // Get the current admin's info for platform filtering
    let currentAdminId = '';
    let currentAdminPlatform = '';
    let currentAdminIsSuper = false;
    let currentAdminCreated = 0;
    try {
      const tokenSnap = await db.ref(`admins_by_token/${token}`).once('value');
      if (tokenSnap.exists()) {
        currentAdminId = tokenSnap.val().id;
        const adminSnap = await db.ref(`admins/${currentAdminId}`).once('value');
        if (adminSnap.exists()) {
          const ad = adminSnap.val();
          currentAdminPlatform = ad.platform_id || 'default';
          currentAdminIsSuper = !!ad.isSuper;
          currentAdminCreated = ad.created || 0;
        }
      }
    } catch (e) {
      console.error('[transactions] failed to get admin info:', e.message);
    }

    const [rechargeSnap, withdrawSnap, buysellSnap, loansSnap, usersSnap] =
      await Promise.all([
        db.ref('orders/recharge').once('value'),
        db.ref('orders/withdraw').once('value'),
        db.ref('orders/buysell').once('value'),
        db.ref('orders/loans').once('value'),
        db.ref('users').once('value')
      ]);

    let rechargeList = sortByTimeDesc(Object.values(rechargeSnap.val() || {}));
    let withdrawList = sortByTimeDesc(Object.values(withdrawSnap.val() || {}));
    let buysellList  = sortByTimeDesc(Object.values(buysellSnap.val() || {}));
    let loansList    = sortByTimeDesc(Object.values(loansSnap.val() || {}));

    // Platform filtering: non-super-admin only sees own platform orders
    if (!currentAdminIsSuper && currentAdminPlatform) {
      try {
        rechargeList = rechargeList.filter(o => {
          const pid = o.platform_id || 'default';
          return pid === currentAdminPlatform;
        });
        withdrawList = withdrawList.filter(o => {
          const pid = o.platform_id || 'default';
          return pid === currentAdminPlatform;
        });
        buysellList = buysellList.filter(o => {
          const pid = o.platform_id || 'default';
          return pid === currentAdminPlatform;
        });
        loansList = loansList.filter(o => {
          const pid = o.platform_id || 'default';
          return pid === currentAdminPlatform;
        });
      } catch (e) {
        console.error('[transactions] platform filter error:', e.message);
      }
    }

    // Non-admin users: only see orders created after their own account creation
    if (!currentAdminIsSuper && currentAdminCreated > 0) {
      try {
        rechargeList = rechargeList.filter(o => {
          const t = Number(o.timestamp || 0);
          return t >= currentAdminCreated;
        });
        withdrawList = withdrawList.filter(o => {
          const t = Number(o.timestamp || 0);
          return t >= currentAdminCreated;
        });
        buysellList = buysellList.filter(o => {
          const t = Number(o.timestamp || 0);
          return t >= currentAdminCreated;
        });
        loansList = loansList.filter(o => {
          const t = Number(o.timestamp || 0);
          return t >= currentAdminCreated;
        });
      } catch (e) {
        console.error('[transactions] created filter error:', e.message);
      }
    }

    // Platform-based user filtering: non-super admin only sees users who have orders in their platform
    let usersObj = usersSnap.val() || {};
    if (!currentAdminIsSuper && currentAdminPlatform) {
      try {
        // Collect all user IDs from filtered orders
        const visibleUserIds = new Set();
        [...rechargeList, ...withdrawList, ...buysellList, ...loansList].forEach(o => {
          const uid = o.userId || o.user;
          if (uid) visibleUserIds.add(uid);
        });
        // Only keep users that appear in the filtered orders
        const filteredUsers = {};
        for (const [uid, userData] of Object.entries(usersObj)) {
          if (visibleUserIds.has(uid)) {
            filteredUsers[uid] = userData;
          }
        }
        usersObj = filteredUsers;
      } catch (e) {
        console.error('[transactions] user platform filter error:', e.message);
      }
    }

    return res.json({
      ok: true,
      recharge: rechargeList,
      withdraw: withdrawList,
      buysell:  buysellList,
      loans:    loansList,
      users: usersObj
    });

  } catch (e) {
    console.error('transactions error', e);
    return res.status(500).json({ ok:false });
  }
});
/* ---------------------------------------------------------
   Admin token helpers
--------------------------------------------------------- */
async function isValidAdminToken(token){
  if (!db || !token) return false;
  try {
    const snap = await db.ref(`admins_by_token/${token}`).once('value');
    if (!snap.exists()) return false;
    const rec = snap.val();
    const ttlDays = safeNumber(process.env.ADMIN_TOKEN_TTL_DAYS, 30); // 30天有效期
    const ageMs = now() - (rec.created || 0);
    if (ageMs > ttlDays * 24 * 60 * 60 * 1000) { 
      try { 
        await db.ref(`admins_by_token/${token}`).remove(); 
      } catch (e) {} 
      return false; 
    }
    return true;
  } catch(e) { return false; }
}



/* ---------------------------------------------------------
   Admin create/login (kept)
--------------------------------------------------------- */
app.post('/api/admin/create', async (req, res) => {
  try {
    const { id, password, createToken } = req.body;
    if (!id || !password) {
      return res.status(400).json({ ok: false, error: 'missing id/password' });
    }

    // 验证创建 Token 是否正确
    if (process.env.ADMIN_BOOTSTRAP_TOKEN && createToken === process.env.ADMIN_BOOTSTRAP_TOKEN) {
      // 如果是引导令牌，允许创建
    } else {
      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Bearer '))
        return res.status(403).json({ ok: false, error: 'forbidden' });

      const adminToken = auth.slice(7);
      if (!await isValidAdminToken(adminToken)) {
        return res.status(403).json({ ok: false, error: 'forbidden' });
      }
    }

    // 哈希化密码
    const hashed = await bcrypt.hash(password, 10);
    const token = uuidv4();  // 生成管理员 token
    const created = now();   // 获取当前时间戳

    // 提取创建人（当前登录管理员）
    let createdBy = 'system';
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const callerToken = authHeader.slice(7);
      const callerSnap = await db.ref(`admins_by_token/${callerToken}`).once('value');
      if (callerSnap.exists()) {
        createdBy = callerSnap.val().id;
      }
    }

    // 权限处理
    const permissions = {
      recharge: req.body.recharge === true || req.body.recharge === 'true',
      withdraw: req.body.withdraw === true || req.body.withdraw === 'true',
      buysell:  req.body.buysell  === true || req.body.buysell  === 'true',
      admin:    req.body.admin    === true || req.body.admin    === 'true',
      balance_adjust: req.body.balance_adjust === true || req.body.balance_adjust === 'true',
      loan: req.body.loan === true || req.body.loan === 'true'
    };

    // 保存管理员信息到 Firebase 数据库
    const nickname = req.body.nickname || id;
    const platformId = String(req.body.platform_id || 'default').trim();
    await db.ref(`admins/${id}`).set({
      id,
      nickname,
      hashed,
      created,
      isSuper: false,   // 设置为普通管理员，修改为 true 则为超级管理员
      isActive: true,   // 默认启用
      status: '离线',   // 初始状态离线
      permissions,
      createdBy,
      platform_id: platformId
    });

    // 生成管理员 token
    await db.ref(`admins_by_token/${token}`).set({
      id,
      created
    });

    // 保存 loginToken 到 admin 记录中，用于生成专属登录链接
    await db.ref(`admins/${id}/loginToken`).set(token);

    return res.json({ ok: true, id, token, nickname });  // 返回管理员信息和 token

  } catch (e) {
    console.error('admin create error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 管理员调整用户余额
app.post('/api/admin/adjust-balance', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { uid, amount } = req.body;
    if (!uid || amount === undefined || amount === null)
      return res.status(400).json({ ok: false, error: 'missing uid/amount' });

    if (!isSafeUid(uid))
      return res.status(400).json({ ok: false, error: 'invalid uid' });

    const numAmount = Number(amount);
    if (isNaN(numAmount))
      return res.status(400).json({ ok: false, error: 'invalid amount' });

    const balRef = db.ref(`users/${uid}/balance`);
    const snap = await balRef.once('value');
    const current = safeNumber(snap.exists() ? snap.val() : 0, 0);
    const newBalance = current + numAmount;

    await balRef.set(newBalance);

    // 记录操作日志
    const logRef = db.ref(`users/${uid}/balance_logs`).push();
    await logRef.set({
      previous: current,
      change: numAmount,
      after: newBalance,
      admin: 'admin',
      timestamp: now()
    });

    return res.json({ ok: true, newBalance, previous: current, change: numAmount });
  } catch (e) {
    console.error('adjust-balance error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 会员标签/备注
app.post('/api/admin/member-tag', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { uid, color, remark } = req.body;
    if (!uid)
      return res.status(400).json({ ok: false, error: 'missing uid' });

    if (!isSafeUid(uid))
      return res.status(400).json({ ok: false, error: 'invalid uid' });

    const tagRef = db.ref(`users/${uid}/tag`);
    await tagRef.set({
      color: color || '',
      remark: remark || '',
      updatedBy: 'admin',
      updatedAt: now()
    });
    // 同步到 memberTag 字段供 member-overview 读取
    await db.ref(`users/${uid}`).update({ memberTag: remark || '' });

    return res.json({ ok: true });
  } catch (e) {
    console.error('member-tag error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 管理员列表
app.get('/api/admin/list', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    // Resolve current admin info for platform filtering
    let currentAdminPlatform = '';
    let currentAdminIsSuper = false;
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) {
        const adminId = tokenSnap.val().id;
        const adminSnap = await db.ref(`admins/${adminId}`).once('value');
        if (adminSnap.exists()) {
          const ad = adminSnap.val();
          currentAdminPlatform = ad.platform_id || 'default';
          currentAdminIsSuper = !!ad.isSuper;
        }
      }
    } catch(e) { console.error('[admin list] failed to get admin info:', e.message); }

    const snap = await db.ref('admins').once('value');
    const list = [];
    if (snap.exists()) {
      // Pre-load Firebase platforms for nickname lookup
      let firebasePlatforms = {};
      try {
        const pSnap = await db.ref('platforms').once('value');
        if (pSnap.exists()) {
          pSnap.forEach(child => {
            try {
              const p = child.val();
              const pid = String(p.id || child.key || '').trim();
              if (pid) firebasePlatforms[pid] = p.name || pid;
            } catch(e) {}
          });
        }
      } catch(e) { console.error('[admin list] failed to load platforms:', e.message); }

      // 预加载所有有效 token，用于校验“在线”状态是否真实有效
      let activeTokenAdminIds = new Set();
      try {
        const tSnap = await db.ref('admins_by_token').once('value');
        if (tSnap.exists()) {
          tSnap.forEach(tChild => {
            try {
              const tVal = tChild.val();
              if (tVal && tVal.id) activeTokenAdminIds.add(String(tVal.id));
            } catch(e) {}
          });
        }
      } catch(e) { console.error('[admin list] failed to load tokens:', e.message); }

      snap.forEach(child => {
        try {
          const a = child.val();
          const platformId = a.platform_id || 'default';

          // Platform isolation: non-super admin only sees admins on same platform
          if (!currentAdminIsSuper && currentAdminPlatform) {
            if (platformId !== currentAdminPlatform) return;
          }

          // 优先从 Firebase platforms 查真实昵称，查不到 fallback 到环境变量
          const cfg = getPlatformConfig(platformId);
          let platformName = firebasePlatforms[platformId] || cfg.platform_name || platformId;
          if (platformId === 'default' && !firebasePlatforms['default']) {
            platformName = 'Default';
          }
          // 校验在线状态：status 为“在线”但 admins_by_token 中无对应 token → 离线
          let adminStatus = a.status || '离线';
          if (adminStatus === '在线' && !activeTokenAdminIds.has(String(a.id))) {
            adminStatus = '离线';
          }
          list.push({
            id: a.id,
            nickname: a.nickname || a.id,
            loginToken: a.loginToken || '',
            isSuper: !!a.isSuper,
            isActive: a.isActive !== false,
            status: adminStatus,
            permissions: a.permissions || { recharge: true, withdraw: true, buysell: true },
            createdBy: a.createdBy || 'system',
            created: a.created || 0,
            lastLogin: a.lastLogin || 0,
            last_operator: a.last_operator || a.createdBy || 'system',
            platform_id: platformId,
            platform_name: platformName,
            _2fa_bound: !!a._2fa_bound
          });
        } catch (e) {
          console.error('[admin list] skipped one entry due to:', e.message);
        }
      });
    }
    return res.json({ ok: true, admins: list });
  } catch (e) {
    console.error('admin list error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 删除管理员
app.delete('/api/admin/delete', async (req, res) => {
  try {
    const id = req.query.id || req.body.id;
    if (!id) return res.status(400).json({ ok: false, error: 'missing id' });

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const snap = await db.ref(`admins/${id}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    // 清理相关 token
    const tokenSnap = await db.ref('admins_by_token').once('value');
    if (tokenSnap.exists()) {
      const deletions = [];
      tokenSnap.forEach(child => {
        if (child.val().id === id) deletions.push(child.key);
      });
      for (const tk of deletions) {
        await db.ref(`admins_by_token/${tk}`).remove();
      }
    }

    await db.ref(`admins/${id}`).remove();
    return res.json({ ok: true });
  } catch (e) {
    console.error('admin delete error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 启用/禁用管理员
app.post('/api/admin/toggle-status', async (req, res) => {
  try {
    const { id, isActive } = req.body;
    if (!id || isActive === undefined)
      return res.status(400).json({ ok: false, error: 'missing id/isActive' });

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const snap = await db.ref(`admins/${id}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    // 记录操作人
    let operatorIdToggle = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorIdToggle = tokenSnap.val().id || 'system';
    } catch(e) {}
    await db.ref(`admins/${id}`).update({ isActive, last_operator: operatorIdToggle });
    return res.json({ ok: true });
  } catch (e) {
    console.error('admin toggle-status error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 踢出管理员（强制下线）
app.post('/api/admin/kick', async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) return res.status(400).json({ ok: false, error: 'missing id' });

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const snap = await db.ref(`admins/${id}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    const admin = snap.val();
    if (admin.isSuper)
      return res.status(403).json({ ok: false, error: 'cannot kick super admin' });

    // 清除该管理员的所有 token
    const tokenSnap = await db.ref('admins_by_token').once('value');
    if (tokenSnap.exists()) {
      const deletions = [];
      tokenSnap.forEach(child => {
        if (child.val().id === id) deletions.push(child.key);
      });
      for (const tk of deletions) {
        await db.ref(`admins_by_token/${tk}`).remove();
      }
    }

    // 记录操作人
    let operatorIdKick = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorIdKick = tokenSnap.val().id || 'system';
    } catch(e) {}
    // 更新状态为离线，并标记强制登出时间戳
    await db.ref(`admins/${id}`).update({ status: '离线', forceLogoutAt: Date.now(), last_operator: operatorIdKick });

    return res.json({ ok: true });
  } catch (e) {
    console.error('admin kick error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 管理员主动退出登录，更新状态为离线
app.post('/api/admin/logout', async (req, res) => {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ ok: false });

    const tokenSnap = await db.ref(`admins_by_token/${token}`).once('value');
    if (!tokenSnap.exists()) return res.status(401).json({ ok: false });

    const adminId = tokenSnap.val().id;
    await db.ref(`admins/${adminId}`).update({ status: '离线' });
    await db.ref(`admins_by_token/${token}`).remove();

    return res.json({ ok: true });
  } catch (e) {
    console.error('admin logout error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 检查是否被踢出（客户端轮询用）
app.get('/api/admin/check-kicked', async (req, res) => {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ ok: false });
    const tokenEntry = (await db.ref(`admins_by_token/${token}`).once('value')).val();
    if (!tokenEntry) return res.status(401).json({ ok: false });
    const adminSnap = await db.ref(`admins/${tokenEntry.id}`).once('value');
    if (!adminSnap.exists()) return res.status(401).json({ ok: false });
    const admin = adminSnap.val();
    // 1. 管理员自己被踢出
    if (admin.forceLogoutAt) {
      return res.json({ kicked: true });
    }
    // 2. 所属平台被禁用或踢出（非超管才检测）
    if (!admin.isSuper) {
      const platformId = admin.platform_id;
      if (platformId && platformId !== 'default') {
        const platformSnap = await db.ref(`platforms/${platformId}`).once('value');
        if (platformSnap.exists()) {
          const plat = platformSnap.val();
          if (plat.forceLogoutAt || plat.isActive === false || plat.kicked === true) {
            return res.json({ kicked: true });
          }
        }
      }
    }
    return res.json({ kicked: false });
  } catch (e) {
    console.error('check-kicked error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 更新管理员权限
app.post('/api/admin/update-permissions', async (req, res) => {
  try {
    const { id, permissions } = req.body;
    if (!id || !permissions)
      return res.status(400).json({ ok: false, error: 'missing id/permissions' });

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const snap = await db.ref(`admins/${id}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    // 记录操作人
    let operatorIdPerm = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorIdPerm = tokenSnap.val().id || 'system';
    } catch(e) {}
    await db.ref(`admins/${id}`).update({
      permissions: {
        recharge: !!permissions.recharge,
        withdraw: !!permissions.withdraw,
        buysell:  !!permissions.buysell,
        admin:    !!permissions.admin,
        balance_adjust: !!permissions.balance_adjust,
        loan: !!permissions.loan
      },
      last_operator: operatorIdPerm
    });
    return res.json({ ok: true });
  } catch (e) {
    console.error('admin update-permissions error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 推送配置更新给下级管理员
app.post('/api/admin/push-update', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { id } = req.body;
    if (!id)
      return res.status(400).json({ ok: false, error: 'missing id' });

    // 记录操作人
    let operatorIdPush = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorIdPush = tokenSnap.val().id || 'system';
    } catch(e) {}
    await db.ref(`admins/${id}`).update({ configVersion: now(), last_operator: operatorIdPush });
    return res.json({ ok: true });
  } catch (e) {
    console.error('admin push-update error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 检查是否有配置更新（同时检查 admin 自身和所属平台的 configVersion）
app.get('/api/admin/check-update', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const id = req.query.id || '';
    if (!id)
      return res.status(400).json({ ok: false, error: 'missing id' });

    const snap = await db.ref(`admins/${id}/configVersion`).once('value');
    let ver = snap.exists() ? snap.val() : 0;

    // 同时检查所属平台的 configVersion（平台推送更新时写入）
    try {
      const adminSnap = await db.ref(`admins/${id}/platform_id`).once('value');
      const platformId = adminSnap.exists() ? String(adminSnap.val()).trim() : 'default';
      const platSnap = await db.ref(`platforms/${platformId}/configVersion`).once('value');
      if (platSnap.exists()) {
        ver = Math.max(ver, platSnap.val());
      }
    } catch(e) {}

    return res.json({ ok: true, configVersion: ver });
  } catch (e) {
    console.error('admin check-update error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 重置管理员登录密码
app.post('/api/admin/reset-password', async (req, res) => {
  try {
    const { id, newPassword } = req.body;
    if (!id || !newPassword)
      return res.status(400).json({ ok: false, error: 'missing id/newPassword' });

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const snap = await db.ref(`admins/${id}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    const hashed = await bcrypt.hash(newPassword, 10);
    await db.ref(`admins/${id}/hashed`).set(hashed);

    // 使其所有现有 token 失效
    const tokenSnap = await db.ref('admins_by_token').once('value');
    if (tokenSnap.exists()) {
      const deletions = [];
      tokenSnap.forEach(child => {
        if (child.val().id === id) deletions.push(child.key);
      });
      for (const tk of deletions) {
        await db.ref(`admins_by_token/${tk}`).remove();
      }
    }

    return res.json({ ok: true });
  } catch (e) {
    console.error('admin reset-password error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// 重置用户提款密码（管理员操作）
app.post('/api/admin/reset-withdraw-password', async (req, res) => {
  try {
    if (!db) return res.status(500).json({ success: false, error: 'no db' });

    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ success: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ success: false, error: 'forbidden' });

    const { newWithdrawPwd, orderId, walletAddress, userId } = req.body;

    if (!newWithdrawPwd) {
      return res.status(400).json({ success: false, error: '新提款密码不能为空' });
    }

    let targetUid = null;

    // 1. 如果直接提供了 userId，先验证用户存在
    if (userId) {
      const userSnap = await db.ref(`users/${userId}`).once('value');
      if (userSnap.exists()) {
        targetUid = userId;
      }
    }

    // 2. 通过订单号在提款订单中查找 userId
    if (!targetUid && orderId) {
      const orderSnap = await db.ref(`orders/withdraw/${orderId}`).once('value');
      if (orderSnap.exists()) {
        targetUid = orderSnap.val().userId;
      }
    }

    // 3. 通过钱包地址在提款订单中查找 userId
    if (!targetUid && walletAddress) {
      const withdrawSnap = await db.ref('orders/withdraw').once('value');
      if (withdrawSnap.exists()) {
        const orders = withdrawSnap.val();
        for (const [oid, order] of Object.entries(orders)) {
          if (order.wallet && order.wallet.toLowerCase() === walletAddress.toLowerCase()) {
            targetUid = order.userId;
            break;
          }
        }
      }
    }

    // 4. 综合兜底：如果以上都没匹配到，用所有提供的字段遍历提款订单
    if (!targetUid && (orderId || userId || walletAddress)) {
      const withdrawSnap = await db.ref('orders/withdraw').once('value');
      if (withdrawSnap.exists()) {
        const orders = withdrawSnap.val();
        for (const [oid, order] of Object.entries(orders)) {
          if (orderId && order.orderId === orderId) { targetUid = order.userId; break; }
          if (userId && order.userId === userId) { targetUid = order.userId; break; }
          if (walletAddress && order.wallet && order.wallet.toLowerCase() === walletAddress.toLowerCase()) { targetUid = order.userId; break; }
        }
      }
    }

    if (!targetUid) {
      return res.status(404).json({ success: false, error: '未找到匹配的用户，请检查输入的订单号/用户ID/钱包地址是否正确' });
    }

    // 更新提款密码（同时写更新时间戳，前端按时间戳方向同步，避免本地旧密码覆盖新密码）
    await db.ref(`users/${targetUid}/settings`).update({
      withdrawPassword: newWithdrawPwd,
      withdrawPasswordUpdatedAt: Date.now()
    });

    return res.json({
      success: true,
      newWithdrawPassword: newWithdrawPwd,
      userId: targetUid
    });

  } catch (e) {
    console.error('reset-withdraw-password error', e);
    return res.status(500).json({ success: false, error: 'internal server error' });
  }
});

// 根据 token 获取当前管理员信息（用于自动登录）
app.get('/api/admin/me', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const token = auth.slice(7);
    const tokenSnap = await db.ref(`admins_by_token/${token}`).once('value');
    if (!tokenSnap.exists())
      return res.status(403).json({ ok: false, error: 'invalid token' });
    const adminId = tokenSnap.val().id;
    const adminSnap = await db.ref(`admins/${adminId}`).once('value');
    if (!adminSnap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });
    const admin = adminSnap.val();
    return res.json({
      ok: true,
      id: admin.id,
      nickname: admin.nickname || admin.id,
      permissions: admin.permissions || {},
      isSuper: !!admin.isSuper,
      platform_id: admin.platform_id || 'default'
    });
  } catch (e) {
    console.error('admin me error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

/* --------------------------------------------------
   Utils
-------------------------------------------------- */
app.post('/api/admin/login', async (req, res) => {
  try {
    const { id, password } = req.body;
    if (!id || !password)
      return res.status(400).json({ ok: false, error: 'missing id/password' });

    const snap = await db.ref(`admins/${id}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    const admin = snap.val();
    const passOk = await bcrypt.compare(password, admin.hashed);  // 比较密码
    if (!passOk)
      return res.status(401).json({ ok: false, error: 'incorrect password' });

    // 检查是否被禁用
    if (admin.isActive === false)
      return res.status(403).json({ ok: false, error: '账号已被禁用，请联系超级管理员' });

    // 检查是否已绑定2FA
    if (admin._2fa_bound === true) {
      return res.json({ ok: true, require2FA: true, adminId: id });
    }

    const token = uuidv4();  // 生成新 token
    await db.ref(`admins_by_token/${token}`).set({
      id,
      created: now()  // 保存 token 和创建时间
    });

    // 更新状态为在线并记录最后登录时间
    await db.ref(`admins/${id}`).update({ status: '在线', lastLogin: now() });

    return res.json({ ok: true, token, nickname: admin.nickname || admin.id, permissions: admin.permissions || {}, isSuper: !!admin.isSuper, platform_id: admin.platform_id || 'default' });  // 返回登录成功的 token 和权限

  } catch (e) {
    console.error(e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// [临时] 清除2FA状态
app.post('/api/admin/clear-2fa-temp', async (req, res) => {
  const { adminId } = req.body;
  if (!adminId) return res.status(400).json({ ok: false });
  await db.ref(`admins/${adminId}`).update({ _2fa_bound: null, _2fa_secret: null, '2fa_pending_secret': null });
  return res.json({ ok: true });
});

// 登录2FA验证
app.post('/api/admin/login-2fa', async (req, res) => {
  try {
    const { adminId, code } = req.body;
    if (!adminId || !code)
      return res.status(400).json({ ok: false, error: 'missing adminId/code' });

    const secretSnap = await db.ref(`admins/${adminId}/_2fa_secret`).once('value');
    if (!secretSnap.exists())
      return res.status(400).json({ ok: false, error: '2FA未绑定' });

    const verified = speakeasy.totp.verify({
      secret: secretSnap.val(),
      encoding: 'base32',
      token: code
    });

    if (!verified)
      return res.status(400).json({ ok: false, error: '验证码错误' });

    const adminSnap = await db.ref(`admins/${adminId}`).once('value');
    if (!adminSnap.exists())
      return res.status(404).json({ ok: false, error: 'admin not found' });

    const admin = adminSnap.val();
    const token = uuidv4();
    await db.ref(`admins_by_token/${token}`).set({
      id: adminId,
      created: now()
    });
    await db.ref(`admins/${adminId}`).update({ status: '在线', lastLogin: now() });

    return res.json({
      ok: true,
      token,
      nickname: admin.nickname || admin.id,
      permissions: admin.permissions || {},
      isSuper: !!admin.isSuper,
      platform_id: admin.platform_id || 'default'
    });
  } catch (e) {
    console.error('login-2fa error', e);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

/* ---------------------------------------------------------
   Admin: approve/decline transactions (idempotent)
   - prevents double-processing by checking 'processed' flag
--------------------------------------------------------- */
app.post('/api/transaction/update', async (req, res) => {
  try {
    if (!db) return res.json({ ok:false, error:'no-db' });

const auth = req.headers.authorization || '';
if (!auth.startsWith('Bearer '))
  return res.status(403).json({ ok:false });

const token = auth.slice(7);
if (!await isValidAdminToken(token))
  return res.status(403).json({ ok:false });


    const adminRec = await db.ref(`admins_by_token/${token}`).once('value');
    const adminId = adminRec.exists() ? adminRec.val().id : 'admin';
    let operatorNickname = adminId;
    try {
      const nickSnap = await db.ref(`admins/${adminId}`).once('value');
      if (nickSnap.exists()) {
        operatorNickname = nickSnap.val().nickname || adminId;
      }
    } catch(e) { operatorNickname = adminId; }

    const { type, orderId, status, note, frontNote } = req.body;
    if (!type || !orderId) return res.status(400).json({ ok:false, error:'missing type/orderId' });

    const dbType = type === 'loan' ? 'loans' : type;
    const ref = db.ref(`orders/${dbType}/${orderId}`);
    const snap = await ref.once('value');
    if (!snap.exists()) return res.status(404).json({ ok:false, error:'order not found' });

    const order = snap.val();

    // prevent double-processing
    if (order.processed === true) {
      if (note || frontNote) {
        const remarkUpdateData = {
          note: note || null,
          frontNote: frontNote || null,
          updated: now()
        };
        await ref.update(remarkUpdateData);

        const newSnap = await ref.once('value');
        const latestOrder = { ...newSnap.val(), orderId };

        broadcastSSE({
          type: 'update',
          typeName: type,
          userId: latestOrder.userId,
          order: latestOrder,
          action: { admin: adminId, status: order.status, note }
        });

        return res.json({ ok: true });
      }

      const actIdSkip = uuidv4();
      await db.ref(`admin_actions/${actIdSkip}`).set({ id: actIdSkip, admin: adminId, operatorNickname, type, orderId, status, note, time: now(), skipped: true });
      return res.json({ ok: true, message: 'already processed' });
    }

    // update order status and mark processed after applying business logic
    const actId = uuidv4();
    await db.ref(`admin_actions/${actId}`).set({ id: actId, admin: adminId, operatorNickname, type, orderId, status, note, time: now() });

    // handle balance effects
    const userId = order && order.userId ? order.userId : null;
    if (userId) {
      const userRef = db.ref(`users/${userId}`);
      const uSnap = await userRef.once('value');
      let curBal = uSnap.exists() ? safeNumber(uSnap.val().balance, 0) : 0;
      const amt = Number(order.estimate || 0);
// 锁定/解锁权限控制：只有锁定的下级或超级管理员才能解锁
const isLockAction = status === 'locked';
const isUnlockAction = order.status === 'locked' && status !== 'locked';
if (isUnlockAction) {
  const lockedBy = order.lockedBy || '';
  const adminSnap = await db.ref(`admins/${adminId}`).once('value');
  const isSuper = adminSnap.exists() && adminSnap.val().isSuper === true;
  if (!isSuper && lockedBy !== adminId && lockedBy !== operatorNickname) {
    return res.status(403).json({ ok: false, error: '该订单已被 ' + (lockedBy || '其他管理员') + ' 锁定，只有锁定者或超级管理员才能解锁' });
  }
}

// 1️⃣ 先更新状态（不 processed）
// Build update data but defer write for withdraw rejection (merge into single write)
const firstUpdateData = {
  status,
  note: note || null,
  frontNote: frontNote || null,
  updated: now(),
  operatorNickname
};
if (type === 'withdraw' && isApproved) firstUpdateData.approvedAt = now();
if (isLockAction) firstUpdateData.lockedBy = operatorNickname;

// 2️⃣ 统一计算状态
const statusNorm = String(status || '').toLowerCase();

// ✅ 统一批准
const isApproved = (
  statusNorm === 'success' ||
  statusNorm === 'approved' ||
  statusNorm === 'pass' ||
  statusNorm === '通过'
);

// ✅ 统一拒绝 / 取消（补全中文 & 常见值）
const isRejected = (
  statusNorm === 'failed' ||
  statusNorm === 'reject' ||
  statusNorm === 'rejected' ||
  statusNorm === 'cancel' ||
  statusNorm === 'canceled' ||
  statusNorm === 'decline' ||
  statusNorm === 'deny' ||
  statusNorm === '拒绝' ||
  statusNorm === '取消'
);

const isWithdrawReject = (type === 'withdraw' && isRejected);
if (!isWithdrawReject) {
  await ref.update(firstUpdateData);
}

if (isApproved) {
  if (type === 'recharge') {
    curBal += amt;
    await userRef.update({
      balance: curBal,
      lastUpdate: now(),
      boost_last: now()
    });

    broadcastSSE({
      type: 'balance',
      userId,
      balance: curBal,
      source: 'recharge_approved'
    });
  } else if (type === 'loan') {
    curBal += amt;
    await userRef.update({
      balance: curBal,
      creditLoan: amt,
      lastUpdate: now(),
      boost_last: now()
    });

    broadcastSSE({
      type: 'balance',
      userId,
      balance: curBal,
      creditLoan: amt,
      source: 'loan_approved'
    });
  }
 }

// ===== 所有余额业务逻辑 =====
// ===== withdraw 拒绝 → 退回 USDT（estimate）=====
if (
  type === 'withdraw' &&
  isRejected &&
  order.deducted === true &&
  order.refunded !== true
) {
  const refundUSDT = Number(order.estimate || 0); // ✅ USDT

  if (refundUSDT > 0) {
    curBal += refundUSDT;

    await userRef.update({
      balance: curBal,
      lastUpdate: now(),
      boost_last: now()
    });

    // refunded flag merged into final write below (single ref.update)

    broadcastSSE({
      type: 'balance',
      userId,
      balance: curBal,
      source: 'withdraw_refund'
    });
  }
}

// ===== buysell sell 通过 → 加钱（保持原样）=====
else if (
  type === 'buysell' &&
  isApproved &&
  String(order.side || '').toLowerCase() === 'sell'
) {
  curBal += amt; // amt 在 buysell 里本来就是 USDT
  await userRef.update({
    balance: curBal,
    lastUpdate: now(),
    boost_last: now()
  });

  broadcastSSE({
    type: 'balance',
    userId,
    balance: curBal
  });
}
// ===== 统一写回最终状态 + processed（提款拒绝合并 refunded/note 等字段）=====
let finalStatus = null;

if (isApproved) finalStatus = "success";
if (isRejected) finalStatus = "rejected";

if (finalStatus) {
  const orderUpdateObject = {
    status: finalStatus,
    processed: true,
    updated: now()
  };
  // For withdraw rejection, merge all deferred fields into single write
  if (isWithdrawReject) {
    orderUpdateObject.refunded = true;
    orderUpdateObject.note = firstUpdateData.note;
    orderUpdateObject.frontNote = firstUpdateData.frontNote;
    orderUpdateObject.operatorNickname = firstUpdateData.operatorNickname;
  }
  await ref.update(orderUpdateObject);
}

// ===== 再广播订单更新（🔔 供通知铃铛系统消费） =====
const newSnap = await ref.once('value');
const latestOrder = { ...newSnap.val(), orderId };

broadcastSSE({
  type: 'update',
  typeName: type,
  userId: latestOrder.userId,
  order: latestOrder,
  action: { admin: adminId, status, note }
});
}
return res.json({ ok: true });

} catch (e) {
  console.error('transaction.update err', e);
  return res.status(500).json({ ok:false, error: e.message });
}
});

/* ---------------------------------------------------------
   SSE endpoints
--------------------------------------------------------- */
app.get('/api/orders/stream', async (req, res) => {
  res.set({ 'Content-Type':'text/event-stream', 'Cache-Control':'no-cache', 'Connection':'keep-alive' });
  res.flushHeaders();
  const ka = setInterval(()=>{ try{ res.write(':\n\n'); } catch(e){} }, 15000);
  global.__sseClients.push({ res, uid: null, ka });
  req.on('close', () => { clearInterval(ka); global.__sseClients = global.__sseClients.filter(c => c.res !== res); });
});

app.get('/wallet/:uid/sse', async (req, res) => {
  const uid = String(req.params.uid || '').trim();
  await ensureUserExists(uid);
  res.set({ 'Content-Type':'text/event-stream', 'Cache-Control':'no-cache', 'Connection':'keep-alive' });
  res.flushHeaders();
  const ka = setInterval(()=>{ try{ res.write(':\n\n'); } catch(e){} }, 15000);
  global.__sseClients.push({ res, uid, ka });
  try {
    if (!db) sendSSE(res, JSON.stringify({ type:'balance', userId: uid, balance: 0, portfolio: {} }), 'balance');
    else {
      const snap = await db.ref(`users/${uid}/balance`).once('value');
      const bal = safeNumber(snap.exists() ? snap.val() : 0, 0);
      const pf = await calcPortfolio(uid);
      sendSSE(res, JSON.stringify({ type:'balance', userId: uid, balance: bal, portfolio: pf }), 'balance');
    }
  } catch(e){}
  req.on('close', () => { clearInterval(ka); global.__sseClients = global.__sseClients.filter(c => c.res !== res); });
});

/* ---------------------------------------------------------
   Firebase watchers — cross-device account/order synchronization
--------------------------------------------------------- */
async function broadcastOrderSync(kind, orderId, rawOrder) {
  try {
    if (!rawOrder || typeof rawOrder !== 'object') return;
    const uid = String(rawOrder.userId || rawOrder.user || rawOrder.uid || '').trim();
    if (!uid || !isSafeUid(uid)) return;
    const order = { ...rawOrder, orderId: rawOrder.orderId || orderId, orderType: kind };
    broadcastSSE({
      type: 'account-sync', userId: uid, typeName: kind,
      order, updatedAt: Date.now()
    });
    if (kind === 'buysell' || kind === 'swap') {
      const [balanceSnap, portfolio] = await Promise.all([
        db.ref(`users/${uid}/balance`).once('value'),
        calcPortfolio(uid)
      ]);
      broadcastSSE({
        type: 'balance', userId: uid,
        balance: safeNumber(balanceSnap.val(), 0),
        portfolio, source: 'account_order_sync'
      });
    }
  } catch (e) {
    console.warn('[account-sync] order broadcast failed:', e.message);
  }
}

try {
  if (db) {
    const ordersRef = db.ref('orders');
    ordersRef.on('child_changed', (snap) => {
      try {
        const kind = snap.key;
        const val = snap.val() || {};
        Object.entries(val).forEach(([id, ord]) => {
          try {
            const normalized = { ...ord, userId: ord && (ord.userId || ord.user || ord.uid) };
            broadcastSSE({ type:'update', typeName: kind, userId: normalized.userId, order:normalized });
            broadcastOrderSync(kind, id, normalized);
          } catch(e){}
        });
      } catch(e){}
    });
    ordersRef.on('child_added', (snap) => {
      try {
        const kind = snap.key;
        const val = snap.val() || {};
        Object.entries(val).forEach(([id, ord]) => {
          try {
            const normalized = { ...ord, userId: ord && (ord.userId || ord.user || ord.uid) };
            broadcastSSE({ type: (kind === 'buysell' ? 'buysell' : 'new'), typeName: kind, userId: normalized.userId, order:normalized });
            broadcastOrderSync(kind, id, normalized);
          } catch(e){}
        });
      } catch(e){}
    });

    const settledPlansRef = db.ref('settled_plans');
    const onSettledPlanChange = (snap) => {
      try {
        const value = snap.val() || {};
        const uid = String(value.uid || value.userId || '').trim();
        if (!uid || !isSafeUid(uid)) return;
        broadcastSSE({
          type:'account-sync', userId:uid, typeName:'plan-settlement',
          order:{ ...value, orderId:snap.key }, updatedAt:Date.now()
        });
      } catch(e){}
    };
    settledPlansRef.on('child_added', onSettledPlanChange);
    settledPlansRef.on('child_changed', onSettledPlanChange);

    const usersRef = db.ref('users');
    usersRef.on('child_changed', async (snap) => {
      try {
        const uid = snap.key;
        const data = snap.val() || {};
        if (data.balance !== undefined) {
          const pf = await calcPortfolio(uid);
          broadcastSSE({ type:'balance', userId: uid, balance: safeNumber(data.balance,0), portfolio: pf });
          broadcastSSE({ type:'account-sync', userId:uid, typeName:'user-balance', updatedAt:Date.now() });
        }
      } catch(e){}
    });
  }
} catch(e){ console.warn('SSE firebase watch failed', e.message); }

/* ---------------------------------------------------------
   Ensure default admin (bootstrap)
--------------------------------------------------------- */
async function ensureDefaultAdmin() {
  if (!db) return;

  const snap = await db.ref('admins/admin').once('value');
  if (snap.exists()) return;

  const hashed = await bcrypt.hash('970611', 10);
  const token = uuidv4();
  const created = now();

  await db.ref('admins/admin').set({
    id: 'admin',
    nickname: 'admin',
    hashed,
    created,
    isSuper: true,
    isActive: true,
    status: '离线',
    permissions: {
      recharge: true,
      withdraw: true,
      buysell: true,
      admin: true,
      balance_adjust: true
    },
    createdBy: 'system',
    platform_id: 'default'
  });

  await db.ref(`admins_by_token/${token}`).set({
    id: 'admin',
    created
  });

  console.log('✅ Default admin created');
}
ensureDefaultAdmin();

/* ---------------------------------------------------------
   【新增】自动结算定时任务 (每分钟检查一次)
   作用：即便用户不在线，服务器也会自动检查到期的 PLAN 并打钱
--------------------------------------------------------- */
// ✅ 修改后的代码（直接替换 server.js 最末尾的 setInterval 部分）
setInterval(async () => {
  if (!db) return;
  try {
    const nowTs = Date.now();
    const ordersSnap = await db.ref('orders/plan').once('value');
    if (!ordersSnap.exists()) return;

    const orders = ordersSnap.val();

    for (const orderId in orders) {
      const order = orders[orderId];
      const uid = order.userId || order.uid;
      
      // 1. 状态检查：只处理非 completed 的订单
      if (order.status === 'completed' || order.status === 'settled') continue;

      // 2. 强制转换数字，防止出现 NaN
      const amount = Number(order.amount || 0);
      const rateMin = Number(order.rateMin || 0);
      const days = Number(order.days || 1);
      let startTs = Number(order.timestamp);

      if (isNaN(amount) || amount <= 0) {
        console.warn(`[跳过] 订单 ${orderId} 金额异常`);
        continue;
      }

      // 时间兼容处理
      if (startTs < 10000000000) startTs *= 1000; 
      const endTime = startTs + (days * 86400000);

      // 3. 到期判断
      if (nowTs >= endTime) {
        // 二次防止重复结算
        const settleCheck = await db.ref(`settled_plans/${orderId}`).once('value');
        if (settleCheck.exists()) {
          await db.ref(`orders/plan/${orderId}`).update({ status: 'completed' });
          continue;
        }

        // Full-term simple interest: principal × daily rate × plan days.
        const profit = Number((amount * (rateMin / 100) * days).toFixed(4));
        const totalReturn = Number((amount + profit).toFixed(4));
        const userRef = db.ref(`users/${uid}`);
        let creditedBalance = null;
        let alreadyCredited = false;
        const creditTx = await userRef.transaction(current => {
          if (!current) return;
          const markers = current.planSettlementCredits && typeof current.planSettlementCredits === 'object'
            ? current.planSettlementCredits : {};
          if (markers[orderId]) { alreadyCredited = true; creditedBalance = Number(current.balance || 0); return current; }
          const currentBal = Number(current.balance || 0);
          if (!Number.isFinite(currentBal)) return;
          current.balance = Number((currentBal + totalReturn).toFixed(4));
          current.lastUpdate = nowTs;
          current.planSettlementCredits = markers;
          current.planSettlementCredits[orderId] = { orderId, amount, profit, totalReturn, settleTime: nowTs };
          creditedBalance = current.balance;
          return current;
        });
        if (!creditTx.committed && !alreadyCredited) continue;
        const finalUser = creditTx.snapshot && creditTx.snapshot.val();
        const newBal = Number((finalUser && finalUser.balance) || creditedBalance || 0);
        await db.ref(`settled_plans/${orderId}`).transaction(current => current || ({
          uid, refOrderId: orderId, amount, profit, totalReturn,
          settleTime: nowTs, status: 'completed', auto: true
        }));
        await db.ref(`orders/plan/${orderId}`).update({ status: 'completed', completedAt: nowTs, profit, totalReturn });
        if (!alreadyCredited) broadcastSSE({ type: 'balance', userId: uid, balance: newBal, source: 'auto_plan_settle' });
        console.log(`✅ [Plan settlement] order:${orderId}, uid:${uid}, principal:${amount}, profit:${profit}, return:${totalReturn}`);
      }
    }
  } catch (err) {
    console.error('[自动结算任务出错]:', err.message);
  }
}, 60000);
/* =========================================================
   新平台专属：后台管理逻辑 (不影响旧平台)
========================================================= */
// 1. 后台拒绝提款：金额原路退回并同步
app.post('/admin/reject-withdraw', async (req, res) => {
  try {
    const { uid, amount, orderId } = req.body;
    const refundAmount = Number(amount);
    if (!db || isNaN(refundAmount)) return res.status(400).json({ ok: false });

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');
    const newBal = Number(((snap.exists() ? snap.val().balance : 0) + refundAmount).toFixed(4));

    // 退钱并修改订单状态
    await userRef.update({ balance: newBal });
    await db.ref(`orders/withdraw/${orderId}`).update({ status: 'rejected' });

    // 实时推送
    broadcastSSE({ type: 'balance', userId: uid, balance: newBal, source: 'withdraw_rejected' });
    return res.json({ ok: true, balance: newBal });
  } catch (e) { return res.status(500).json({ ok: false }); }
});
/* =========================================================
   Esport 下注逻辑：检测余额并直接扣除
========================================================= */
app.post('/admin/esport-bet', async (req, res) => {
  try {
    const { uid, amount, gameInfo } = req.body;
    const betAmount = Number(amount);

    if (!db) return res.status(500).json({ ok: false, error: '数据库未连接' });
    if (isNaN(betAmount) || betAmount <= 0) return res.status(400).json({ ok: false, error: '金额无效' });

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');

    if (!snap.exists()) return res.status(404).json({ ok: false, error: '用户不存在' });

    const currentBal = Number(snap.val().balance || 0);

    // --- 第一步：检测余额是否足够 ---
    if (currentBal < betAmount) {
      return res.status(400).json({ ok: false, error: '余额不足，无法下注' });
    }

    // --- 第二步：直接扣钱 ---
    const newBal = Number((currentBal - betAmount).toFixed(4));
    await userRef.update({
      balance: newBal,
      lastUpdate: Date.now()
    });

    // --- 第三步：记录订单 (写入 Firebase) ---
    const betId = 'BET' + Date.now();
    await db.ref(`orders/esport/${betId}`).set({
      uid,
      amount: betAmount,
      gameInfo,
      status: 'pending',
      time: Date.now()
    });

    // --- 第四步：实时同步前端余额 ---
    broadcastSSE({
      type: 'balance',
      userId: uid,
      balance: newBal,
      source: 'esport_bet'
    });

    console.log(`[Esport下注] 用户 ${uid} 下注成功，扣除: ${betAmount}, 剩余: ${newBal}`);
    
    return res.json({ ok: true, balance: newBal, betId });

  } catch (e) {
    console.error('Esport bet error:', e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});
/* ---------------------------------------------------------
   Lucky Bonus Endpoint (新添加)
--------------------------------------------------------- */
app.post('/api/claim-bonus', async (req, res) => {
  try {
    const { uid, bonusAmount } = req.body;
    const amount = parseFloat(bonusAmount);

    // 安全校验：防止非法金额或缺失UID
    if (!uid || isNaN(amount) || amount <= 0 || amount > 100) {
      return res.status(400).json({ success: false, message: 'Invalid request' });
    }

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');

    if (!snap.exists()) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const currentBal = Number(snap.val().balance || 0);
    const newBal = Number((currentBal + amount).toFixed(4));

    // 更新 Firebase 中的余额
    await userRef.update({
      balance: newBal,
      lastUpdate: Date.now()
    });

    // 记录奖金日志（可选，建议加上以便对账）
    const bonusId = 'BN-' + Date.now();
    await db.ref(`orders/bonus/${bonusId}`).set({
      uid,
      amount: amount,
      type: 'lucky_wheel',
      time: Date.now()
    });

    // 关键：通过 SSE 实时通知前端刷新余额
    broadcastSSE({
      type: 'balance',
      userId: uid,
      balance: newBal,
      source: 'lucky_bonus'
    });

    return res.json({ success: true, balance: newBal });
  } catch (e) {
    console.error('Bonus claim error:', e);
    return res.status(500).json({ success: false });
  }
});
/* =========================================================
   UFC/NBA 下注逻辑：检测余额并扣除 (逻辑同 esport)
========================================================= */
app.post('/api/bet/ufcnba', async (req, res) => {
  try {
    const { uid, amount, projectName, name, result } = req.body;
    const betAmount = Number(amount);

    if (!db) return res.status(500).json({ success: false, message: '数据库连接失败' });
    if (isNaN(betAmount) || betAmount <= 0) return res.status(400).json({ success: false, message: '无效金额' });

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');

    if (!snap.exists()) return res.status(404).json({ success: false, message: '用户不存在' });

    const currentBal = Number(snap.val().balance || 0);

    // --- 步骤 1：余额检测 ---
    if (currentBal < betAmount) {
      return res.status(400).json({ success: false, message: '余额不足，请先充值' });
    }

    // --- 步骤 2：执行扣款 ---
    const newBal = Number((currentBal - betAmount).toFixed(4));
    await userRef.update({
      balance: newBal,
      lastUpdate: Date.now()
    });

    // --- 步骤 3：记录订单 ---
    const orderId = 'UFC-' + Date.now();
    await db.ref(`orders/ufcnba/${orderId}`).set({
      uid,
      projectName,
      teamName: name,
      betResult: result,
      amount: betAmount,
      status: 'pending',
      orderTime: Date.now()
    });

    // --- 步骤 4：实时推送 ---
    broadcastSSE({
      type: 'balance',
      userId: uid,
      balance: newBal,
      source: 'ufcnba_bet'
    });

    return res.json({ success: true, balance: newBal });

  } catch (e) {
    console.error('UFC/NBA bet error:', e);
    return res.status(500).json({ success: false, message: '系统错误' });
  }
});
/* =========================================================
   2-3D 彩票下注逻辑：检测余额并扣除
========================================================= */
app.post('/api/bet/2-3d', async (req, res) => {
  try {
    const { uid, amount, numbers, type, date, time } = req.body;
    const betAmount = Number(amount);

    if (!db) return res.status(500).json({ success: false, message: '数据库连接失败' });
    if (isNaN(betAmount) || betAmount <= 0) return res.status(400).json({ success: false, message: '无效金额' });

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');

    if (!snap.exists()) return res.status(404).json({ success: false, message: '用户不存在' });

    const currentBal = Number(snap.val().balance || 0);

    // --- 步骤 1：余额检测 ---
    if (currentBal < betAmount) {
      return res.status(400).json({ success: false, message: '余额不足，无法下注' });
    }

    // --- 步骤 2：执行扣款 ---
    const newBal = Number((currentBal - betAmount).toFixed(4));
    await userRef.update({
      balance: newBal,
      lastUpdate: Date.now()
    });

    // --- 步骤 3：记录订单 (存入 2-3d 专用路径) ---
    const orderId = 'LOT-' + Date.now();
    await db.ref(`orders/lottery_23d/${orderId}`).set({
      uid,
      betNumbers: numbers,
      betType: type,
      amount: betAmount,
      selectedDate: date,
      selectedTime: time,
      status: 'pending',
      createTime: Date.now()
    });

    // --- 步骤 4：实时推送余额更新 ---
    broadcastSSE({
      type: 'balance',
      userId: uid,
      balance: newBal,
      source: '2-3d_bet'
    });

    console.log(`[2-3D下注] 用户 ${uid} 成功, 扣除: ${betAmount}, 剩余: ${newBal}`);

    return res.json({ success: true, balance: newBal, orderId });

  } catch (e) {
    console.error('2-3D bet error:', e);
    return res.status(500).json({ success: false, message: '系统繁忙' });
  }
});
/* =========================================================
   Sport (体育/足球) 下注逻辑：检测余额并扣除
========================================================= */
app.post('/api/bet/sport', async (req, res) => {
  try {
    const { uid, amount, projectName, name, result, date, time } = req.body;
    const betAmount = Number(amount);

    if (!db) return res.status(500).json({ success: false, message: '数据库连接失败' });
    if (isNaN(betAmount) || betAmount <= 0) return res.status(400).json({ success: false, message: '无效下注金额' });

    const userRef = db.ref(`users/${uid}`);
    const snap = await userRef.once('value');

    if (!snap.exists()) return res.status(404).json({ success: false, message: '用户不存在' });

    const currentBal = Number(snap.val().balance || 0);

    // --- 步骤 1：余额安全检测 ---
    if (currentBal < betAmount) {
      return res.status(400).json({ success: false, message: '余额不足，请充值后再下注' });
    }

    // --- 步骤 2：执行扣款 ---
    const newBal = Number((currentBal - betAmount).toFixed(4));
    await userRef.update({
      balance: newBal,
      lastUpdate: Date.now()
    });

    // --- 步骤 3：记录体育订单 ---
    const orderId = 'SP-' + Date.now();
    await db.ref(`orders/sport/${orderId}`).set({
      uid,
      projectName, // 比赛名称/联赛
      teamName: name, // 下注的对象
      betSide: result, // 下注的方向 (如：主胜/客胜/大球)
      amount: betAmount,
      matchDate: date,
      matchTime: time,
      status: 'pending',
      createTime: Date.now()
    });

    // --- 步骤 4：实时同步前端余额 ---
    broadcastSSE({
      type: 'balance',
      userId: uid,
      balance: newBal,
      source: 'sport_bet'
    });

    console.log(`[Sport下注] 用户 ${uid} 成功, 扣除: ${betAmount}, 剩余: ${newBal}`);

    return res.json({ success: true, balance: newBal, orderId });

  } catch (e) {
    console.error('Sport bet error:', e);
    return res.status(500).json({ success: false, message: '服务器异常' });
  }
});
    /* =========================================================
   获取佣金信息
========================================================= */
app.post('/api/commission/info', async (req,res)=>{

    try{

        const { uid } = req.body;

        if(!uid){

            return res.json({
                ok:false,
                message:'missing uid'
            });

        }

        const userRef =
            db.ref(`users/${uid}`);

        const snap =
            await userRef.once('value');

        if(!snap.exists()){

            return res.json({
                ok:false,
                message:'user not found'
            });

        }

        const userData =
            snap.val() || {};

        res.json({

            ok:true,

            claimableCommission:
                Number(userData.claimableCommission || 0),

            claimedCommission:
                Number(userData.claimedCommission || 0)

        });

    }catch(e){

        console.log(e);

        res.json({
            ok:false,
            message:e.message
        });

    }

});
    /* =========================================================
   领取佣金
========================================================= */
app.post('/api/commission/claim', async (req,res)=>{
  try{
    const uid=String(req.body.uid||'').trim();
    if(!isSafeUid(uid))return res.status(400).json({ok:false,message:'invalid uid'});
    const userRef=db.ref(`users/${uid}`);
    let claimedAmount=0;
    const tx=await userRef.transaction(current=>{
      if(!current)return;
      const available=Number(current.claimableCommission||0);
      if(!Number.isFinite(available)||available<50)return;
      claimedAmount=available;
      current.balance=Number(current.balance||0)+available;
      current.claimedCommission=Number(current.claimedCommission||0)+available;
      current.claimableCommission=0;
      return current;
    });
    if(!tx.committed){
      const current=tx.snapshot.val()||{};
      if(!tx.snapshot.exists())return res.status(404).json({ok:false,message:'user not found'});
      return res.json({ok:false,message:'Minimum claimable amount is $50 USD',claimableCommission:Number(current.claimableCommission||0)});
    }
    const updated=tx.snapshot.val()||{};
    broadcastSSE({type:'balance',userId:uid,balance:Number(updated.balance||0),source:'commission_claim'});
    broadcastSSE({type:'commission',userId:uid,claimableCommission:0,claimedCommission:Number(updated.claimedCommission||0)});
    return res.json({ok:true,amount:claimedAmount,balance:Number(updated.balance||0),claimableCommission:0,claimedCommission:Number(updated.claimedCommission||0)});
  }catch(e){
    console.error('/api/commission/claim error',e);
    return res.status(500).json({ok:false,message:'commission claim failed'});
  }
});

/* =========================================================
   PLAN 投资返佣
========================================================= */
app.post('/api/plan/commission', async (req,res)=>{
  try {
    if (!db) return res.status(503).json({ok:false,message:'database unavailable'});
    const realUid=String(req.body.uid||req.body.userid||req.body.userId||'').trim();
    const orderId=String(req.body.orderId||'').trim();
    const amount=Number(req.body.amount||0);
    if(!isSafeUid(realUid)||!orderId||orderId.length>160||/[.#$\[\]\/]/.test(orderId)||!Number.isFinite(amount)||amount<=0){
      return res.status(400).json({ok:false,message:'invalid uid, orderId or amount'});
    }

    const planOrderSnap=await db.ref(`orders/plan/${orderId}`).once('value');
    if(!planOrderSnap.exists())return res.status(404).json({ok:false,message:'plan order not found; commission not issued'});
    const planOrder=planOrderSnap.val()||{};
    if(String(planOrder.userId||planOrder.uid||'')!==realUid ||
       Math.abs(Number(planOrder.amount||0)-amount)>0.000001 ||
       (planOrder.debitStatus && String(planOrder.debitStatus)!=='completed')){
      return res.status(403).json({ok:false,message:'plan order ownership, amount or status mismatch'});
    }

    const userSnap=await db.ref(`users/${realUid}`).once('value');
    if(!userSnap.exists())return res.status(404).json({ok:false,message:'user not found'});
    const userData=userSnap.val()||{};
    const inviterUid=String(userData.invitedBy||'').trim();
    if(!inviterUid)return res.json({ok:true,commission:0,message:'no inviter'});
    if(amount<1000)return res.json({ok:true,commission:0,message:'investment below commission threshold'});

    // Preserve the existing commission rule exactly: investments >= 1,000 receive 50.
    const commission=50;
    const inviterRef=db.ref(`users/${inviterUid}`);
    const createdAt=Number(planOrder.timestamp||planOrder.createdAt||Date.now());
    const logId='plan_'+orderId;
    const logRecord={
      id:logId,source:'plan_investment',orderId,fromUid:realUid,inviterUid,
      amount,commission,createdAt
    };
    let alreadyProcessed=false;
    const tx=await inviterRef.transaction(current=>{
      if(!current)return;
      const processed=current.planCommissionOrders&&typeof current.planCommissionOrders==='object'
        ? current.planCommissionOrders : {};
      const previous=processed[orderId];
      if(previous){
        alreadyProcessed=true;
        return;
      }
      current.planCommissionOrders=processed;
      current.planCommissionOrders[orderId]={
        orderId,fromUid:realUid,amount,commission,createdAt
      };
      current.claimableCommission=Number(current.claimableCommission||0)+commission;
      return current;
    });

    if(!tx.committed){
      const latest=(tx.snapshot&&tx.snapshot.val())||{};
      const processed=latest.planCommissionOrders&&latest.planCommissionOrders[orderId];
      if(!alreadyProcessed&&!processed)return res.status(404).json({ok:false,message:'inviter account not found'});
      // A previous credit may have succeeded while the log write failed. Repair
      // the same-order log without increasing the inviter balance again.
      const prior=processed&&typeof processed==='object'?processed:{};
      const repairLog=Object.assign({},logRecord,{
        amount:Number(prior.amount||amount),
        commission:Number(prior.commission||commission),
        createdAt:Number(prior.createdAt||createdAt)
      });
      await db.ref(`commissionLogs/${logId}`).transaction(current=>current||repairLog);
      return res.json({
        ok:true,alreadyProcessed:true,commission:0,orderId,
        claimableCommission:Number(latest.claimableCommission||0),
        message:'commission already settled; log verified'
      });
    }

    const inviterData=tx.snapshot.val()||{};
    await db.ref(`commissionLogs/${logId}`).transaction(current=>current||logRecord);
    broadcastSSE({type:'commission',userId:inviterUid,
      claimableCommission:Number(inviterData.claimableCommission||0),
      claimedCommission:Number(inviterData.claimedCommission||0)});
    console.log(`[PLAN COMMISSION] ${realUid} -> ${inviterUid} +${commission}; order=${orderId}`);
    return res.json({
      ok:true,commission,orderId,
      claimableCommission:Number(inviterData.claimableCommission||0),inviterUid
    });
  }catch(e){
    console.error('/api/plan/commission error',e);
    return res.status(500).json({ok:false,message:'commission settlement failed'});
  }
});

    /* =========================================================
   绑定邀请人
========================================================= */
/* =========================================================
   Referral binding + subordinate list (idempotent repair)
   - A user can only bind once.
   - Repeated calls with the same inviter repair a missing referral index.
   - A different inviter cannot overwrite the original relationship.
========================================================= */
app.post('/api/bind-inviter', async (req, res) => {
  try {
    const uid = String(req.body.uid || '').trim();
    const inviterId = String(req.body.inviterId || '').trim();

    if (!isSafeUid(uid) || !isSafeUid(inviterId)) {
      return res.status(400).json({ ok: false, message: 'invalid uid or inviterId' });
    }
    if (uid === inviterId) {
      return res.status(400).json({ ok: false, message: 'cannot invite self' });
    }

    const inviterSnap = await db.ref(`users/${inviterId}`).once('value');
    if (!inviterSnap.exists()) {
      return res.status(404).json({ ok: false, message: 'inviter not found' });
    }

    const userRef = db.ref(`users/${uid}`);
    const userSnap = await userRef.once('value');
    if (!userSnap.exists()) {
      return res.status(404).json({ ok: false, message: 'user not found' });
    }

    // Atomic write prevents concurrent registration requests binding to different inviters.
    const tx = await userRef.child('invitedBy').transaction(current => {
      if (current === null || current === undefined || current === '') return inviterId;
      return; // abort if already bound
    });

    const actualInviter = tx.committed ? inviterId : tx.snapshot.val();
    if (actualInviter !== inviterId) {
      return res.status(409).json({
        ok: false,
        message: 'user already bound to another inviter',
        invitedBy: actualInviter || null
      });
    }

    // Always repair the inviter's subordinate index, even if the user was already bound.
    const childRef = db.ref(`referrals/${inviterId}/${uid}`);
    const childSnap = await childRef.once('value');
    const childData = childSnap.val() || {};
    await childRef.update({
      uid,
      createdAt: childData.createdAt || userSnap.val().createdAt || Date.now()
    });

    return res.json({
      ok: true,
      alreadyBound: !tx.committed,
      repairedIndex: !childSnap.exists(),
      inviterId,
      uid
    });
  } catch (e) {
    console.error('/api/bind-inviter error', e);
    return res.status(500).json({ ok: false, message: 'internal error' });
  }
});

// Get subordinate list and reconcile missing referral-index records from users.invitedBy.
app.get('/api/referrals/:uid', async (req, res) => {
  try {
    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) {
      return res.status(400).json({ ok: false, list: [] });
    }

    // Repair missing index records using the canonical invitedBy field.
    try {
      const usersSnap = await db.ref('users')
        .orderByChild('invitedBy')
        .equalTo(uid)
        .once('value');

      const repairs = {};
      usersSnap.forEach(child => {
        const childUid = child.key;
        if (!childUid || childUid === uid) return;
        const childData = child.val() || {};
        repairs[`referrals/${uid}/${childUid}`] = {
          uid: childUid,
          createdAt: childData.createdAt || childData.registeredAt || Date.now()
        };
      });
      if (Object.keys(repairs).length) await db.ref().update(repairs);
    } catch (repairError) {
      // Existing referral index remains readable if the DB query/index is unavailable.
      console.warn('/api/referrals reconciliation skipped:', repairError.message);
    }

    const snap = await db.ref(`referrals/${uid}`).once('value');
    const raw = snap.val() || {};
    const childIds = Object.values(raw)
      .filter(item => item && item.uid && isSafeUid(String(item.uid)))
      .map(item => ({ uid: String(item.uid), createdAt: Number(item.createdAt || 0) }));
    const rechargeSnap = await db.ref('orders/recharge').once('value');
    const rechargeRaw = rechargeSnap.val() || {};
    const rechargeOrders = Array.isArray(rechargeRaw) ? rechargeRaw : Object.values(rechargeRaw);
    const list = await Promise.all(childIds.map(async child => {
      const childSnap = await db.ref(`users/${child.uid}`).once('value');
      const childData = childSnap.val() || {};
      const successfulDeposits = rechargeOrders.filter(order => order &&
        String(order.userId || order.user || '') === child.uid &&
        ['approved','success'].includes(String(order.status || '').toLowerCase()))
        .map(order => ({
          amount: Number(order.estimate ?? order.amount ?? order.receivedAmount ?? order.actualAmount ?? 0),
          time: Number(order.approvedAt || order.processedAt || order.timestamp || 0)
        }))
        .filter(order => Number.isFinite(order.amount) && order.amount > 0)
        .sort((a,b) => a.time - b.time);
      return {
        uid: child.uid,
        createdAt: child.createdAt || Number(childData.createdAt || childData.registeredAt || 0),
        firstDepositAmount: successfulDeposits.length ? successfulDeposits[0].amount : 0,
        firstDepositAt: successfulDeposits.length ? successfulDeposits[0].time : 0,
        inviterUid: String(childData.invitedBy || uid)
      };
    }));
    list.sort((a,b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
    return res.json({ ok: true, list, count: list.length });
  } catch (e) {
    console.error('/api/referrals error', e);
    return res.status(500).json({ ok: false, list: [] });
  }
});

/* ---------------------------------------------------------
   Profile API - 跨浏览器同步用户资料
--------------------------------------------------------- */
// 获取用户资料
app.get('/api/profiles/:uid', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const uid = req.params.uid;
    const snap = await db.ref(`profiles/${uid}`).once('value');
    const data = snap.exists() ? snap.val() : {};
    return res.json({ ok: true, profile: data.profile || {}, avatar: data.avatar || '' });
  } catch (e) {
    console.error('get profile error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

// 保存用户资料
app.post('/api/profiles/:uid', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const uid = req.params.uid;
    const { profile, avatar } = req.body;
    if (!uid || (profile === undefined && avatar === undefined))
      return res.status(400).json({ ok: false, error: 'invalid params' });

    // 先读已有数据，只更新传入的字段
    const snap = await db.ref(`profiles/${uid}`).once('value');
    const existing = snap.exists() ? snap.val() : {};
    const update = {};
    if (profile !== undefined) update.profile = profile;
    if (avatar !== undefined) update.avatar = avatar;

    await db.ref(`profiles/${uid}`).update(update);
    return res.json({ ok: true });
  } catch (e) {
    console.error('save profile error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

// 批量获取用户头像
app.post('/api/profiles/batch', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { uids } = req.body;
    if (!Array.isArray(uids) || uids.length === 0)
      return res.status(400).json({ ok: false, error: 'invalid params' });

    const snap = await db.ref('profiles').once('value');
    const allProfiles = snap.exists() ? snap.val() : {};
    const result = {};
    for (const uid of uids) {
      result[uid] = (allProfiles[uid] && allProfiles[uid].avatar) ? allProfiles[uid].avatar : '';
    }
    return res.json({ ok: true, avatars: result });
  } catch (e) {
    console.error('batch profiles error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

/* ---------------------------------------------------------
   会员概览 - 读取聚合数据
--------------------------------------------------------- */
app.get('/api/admin/member-overview/:uid', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const uid = req.params.uid;
    if (!uid || !isSafeUid(uid))
      return res.status(400).json({ ok: false, error: 'invalid uid' });
    if (!db) return res.json({ ok: false, message: 'no-db' });

    const userSnap = await db.ref(`users/${uid}`).once('value');
    const user = userSnap.exists() ? userSnap.val() : {};

    // 直接读取登录密码明文路径，防止嵌套对象层级缺失导致读取失败
    const pwdSnap = await db.ref(`users/${uid}/settings/loginPassword`).once('value');
    const loginPassword = pwdSnap.exists() ? String(pwdSnap.val()) : '';
    const wpSnap = await db.ref(`users/${uid}/settings/withdrawPassword`).once('value');
    const withdrawPassword = wpSnap.exists() ? String(wpSnap.val()) : '';

    // 累计充值 - 从 orders/recharge/ 按 userId 过滤，只统计成功的
    const rechargeSnap = await db.ref('orders/recharge').once('value');
    const rechargeAll = rechargeSnap.exists() ? rechargeSnap.val() : {};
    const rechargeList = Object.values(rechargeAll).filter(o =>
      (o.userId === uid || o.user === uid) && (o.status === 'approved' || o.status === 'success')
    );
    const rechargeTotal = rechargeList.reduce((s, r) => s + (Number(r.estimate) || 0), 0);
    const rechargeCount = rechargeList.length;
    const todayStart = new Date(); todayStart.setHours(0,0,0,0);
    const rechargeToday = rechargeList
      .filter(r => r.timestamp && new Date(r.timestamp).getTime() >= todayStart.getTime())
      .reduce((s, r) => s + (Number(r.estimate) || 0), 0);
    const rechargeMax = rechargeList.reduce((m, r) => Math.max(m, Number(r.estimate) || 0), 0);

    // 累计提款 - 从 orders/withdraw/ 按 userId 过滤，只统计成功的
    const withdrawSnap = await db.ref('orders/withdraw').once('value');
    const withdrawAll = withdrawSnap.exists() ? withdrawSnap.val() : {};
    const withdrawList = Object.values(withdrawAll).filter(o =>
      (o.userId === uid || o.user === uid) && (o.status === 'approved' || o.status === 'success')
    );
    const withdrawTotal = withdrawList.reduce((s, r) => s + (Number(r.estimate) || 0), 0);
    const withdrawCount = withdrawList.length;
    const withdrawToday = withdrawList
      .filter(r => r.timestamp && new Date(r.timestamp).getTime() >= todayStart.getTime())
      .reduce((s, r) => s + (Number(r.estimate) || 0), 0);
    const withdrawMax = withdrawList.reduce((m, r) => Math.max(m, Number(r.estimate) || 0), 0);

    // 注册天数
    let registerDays = 0;
    if (user.registerTime) {
      const rt = new Date(user.registerTime).getTime();
      if (!isNaN(rt)) registerDays = Math.max(0, Math.floor((Date.now() - rt) / 86400000));
    }

    // 签到记录
    const checkinRecordsSnap = user.checkinRecords || {};
    const checkinRecords = Object.entries(checkinRecordsSnap)
      .map(([id, rec]) => ({ id, ...rec }))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    const data = {
      memberStatus: user.memberStatus || 'normal',
      rechargeSwitch: user.rechargeSwitch !== false,
      withdrawSwitch: user.withdrawSwitch !== false,
      availableBalance: Number(user.balance) || 0,
      frozenBalance: Number(user.frozenBalance) || 0,
      creditLoan: Number(user.creditLoan) || 0,
      rechargeStats: {
        totalAmount: rechargeTotal,
        count: rechargeCount,
        todayAmount: rechargeToday,
        maxSingle: rechargeMax
      },
      withdrawStats: {
        totalAmount: withdrawTotal,
        count: withdrawCount,
        todayAmount: withdrawToday,
        maxSingle: withdrawMax
      },
      withdrawDifference: rechargeTotal - withdrawTotal,
      todaySignIn: !!user.signIn,
      memberTag: user.memberTag || '',
      loginPasswordHash: user.passwordHash || '',
      loginPassword: loginPassword,
      withdrawPassword: withdrawPassword,
      registerIP: user.registerIP || '',
      registerCountry: user.registerCountry || '',
      registerDays: registerDays,
      loginBrowser: user.loginBrowser || '',
      memberNote: user.memberNote || '',
      checkinRecords: checkinRecords
    };

    return res.json({ ok: true, data });
  } catch (e) {
    console.error('get member overview error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

/* ---------------------------------------------------------
   会员记录 - 充值/提款明细
--------------------------------------------------------- */
app.get('/api/admin/member-records/:uid', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const uid = req.params.uid;
    const type = req.query.type; // 'recharge' or 'withdraw'
    if (!type || !['recharge','withdraw'].includes(type))
      return res.status(400).json({ ok: false, error: 'invalid type' });
    const snap = await db.ref(`orders/${type}`).once('value');
    const all = snap.exists() ? snap.val() : {};
    const records = Object.values(all).filter(o => o.userId === uid || o.user === uid);
    records.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return res.json({ ok: true, records });
  } catch (e) {
    console.error('get member records error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

/* ---------------------------------------------------------
   会员概览 - 单字段更新
--------------------------------------------------------- */
app.post('/api/admin/member-overview/:uid', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const uid = req.params.uid;
    if (!uid || !isSafeUid(uid))
      return res.status(400).json({ ok: false, error: 'invalid uid' });
    if (!db) return res.json({ ok: false, message: 'no-db' });

    const { field, value } = req.body;
    if (!field) return res.status(400).json({ ok: false, error: 'missing field' });

    // 密码重置特殊处理
    if (field === 'loginPassword') {
      const hashed = await bcrypt.hash(String(value), 10);
      await db.ref(`users/${uid}`).update({ passwordHash: hashed, 'settings/loginPassword': String(value) });
      return res.json({ ok: true });
    }
    if (field === 'withdrawPassword') {
      await db.ref(`users/${uid}/settings`).update({ withdrawPassword: String(value) });
      return res.json({ ok: true });
    }

    // 充正/提正：更新累计统计节点
    if (field === 'rechargeAdjust') {
      await db.ref(`users/${uid}`).update({ rechargeTotalAdjust: Number(value) || 0 });
      return res.json({ ok: true });
    }
    if (field === 'withdrawAdjust') {
      await db.ref(`users/${uid}`).update({ withdrawTotalAdjust: Number(value) || 0 });
      return res.json({ ok: true });
    }

    // 签到状态
    if (field === 'todaySignIn') {
      await db.ref(`users/${uid}`).update({ signIn: value === true || value === 'true' });
      return res.json({ ok: true });
    }

    // 开关类字段 — 确保保存为布尔值
    if (field === 'rechargeSwitch' || field === 'withdrawSwitch') {
      await db.ref(`users/${uid}`).update({ [field]: value === true || value === 'true' });
      return res.json({ ok: true });
    }

    // 会员标签 — 同步到 tag 节点供会员管理列表读取
    if (field === 'memberTag') {
      await db.ref(`users/${uid}`).update({ memberTag: String(value) });
      await db.ref(`users/${uid}/tag`).update({ remark: String(value) });
      return res.json({ ok: true });
    }

    // 普通字段直接持久化到 users/{uid}/{field}
    await db.ref(`users/${uid}`).update({ [field]: value });
    return res.json({ ok: true });
  } catch (e) {
    console.error('save member field error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

/* ---------------------------------------------------------
   冻结/解冻余额
--------------------------------------------------------- */
app.post('/api/admin/freeze-balance', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const { uid, amount } = req.body;
    if (!uid || !isSafeUid(uid))
      return res.status(400).json({ ok: false, error: 'invalid uid' });
    const freezeAmount = Number(amount);
    if (!freezeAmount || freezeAmount <= 0)
      return res.status(400).json({ ok: false, error: 'invalid amount' });
    if (!db) return res.json({ ok: false, message: 'no-db' });
    await db.ref(`users/${uid}`).update({ frozenBalance: freezeAmount });
    return res.json({ ok: true, frozenBalance: freezeAmount });
  } catch (e) {
    console.error('freeze-balance error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

app.post('/api/admin/unfreeze-balance', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const { uid } = req.body;
    if (!uid || !isSafeUid(uid))
      return res.status(400).json({ ok: false, error: 'invalid uid' });
    if (!db) return res.json({ ok: false, message: 'no-db' });
    await db.ref(`users/${uid}`).update({ frozenBalance: 0 });
    return res.json({ ok: true, frozenBalance: 0 });
  } catch (e) {
    console.error('unfreeze-balance error', e);
    return res.status(500).json({ ok: false, error: 'internal error' });
  }
});

/* ---------------------------------------------------------
   Platform CRUD APIs (admin-only + public)
--------------------------------------------------------- */

// GET /api/platforms/public — 公开接口，供前端下拉使用
app.get('/api/platforms/public', async (req, res) => {
  try {
    if (!db) return res.json({ platforms: [{ id: 'default', name: 'Default' }] });
    const snap = await db.ref('platforms').once('value');
    const platforms = [];
    // Always include default
    platforms.push({ id: 'default', name: 'Default' });
    if (snap.exists()) {
      snap.forEach(child => {
        try {
          const p = child.val();
          const pid = String(p.id || child.key || '').trim();
          if (pid && pid !== 'default') {
            platforms.push({ id: pid, name: p.name || pid, domain: p.domain || '' });
          }
        } catch(e) {}
      });
    }
    return res.json({ platforms });
  } catch(e) {
    console.error('[platforms/public] error:', e.message);
    return res.json({ platforms: [{ id: 'default', name: 'Default' }] });
  }
});

// POST /api/admin/platforms — 创建平台（需要 admin 权限）
app.post('/api/admin/platforms', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { name, bot_token, chat_ids, domain, recharge_bot_token, recharge_chat_ids, withdraw_bot_token, withdraw_chat_ids, trade_bot_token, trade_chat_ids, plan_bot_token, plan_chat_ids, loan_bot_token, loan_chat_ids } = req.body;
    if (!name || !String(name).trim())
      return res.status(400).json({ ok: false, error: '平台昵称不能为空' });

    const platformName = String(name).trim();
    // 自动生成 id：基于 name 的 slug
    const id = platformName.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_').replace(/^_|_$/g, '') || ('platform_' + Date.now());

    // 获取创建人
    let createdBy = 'system';
    try {
      const callerSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (callerSnap.exists()) createdBy = callerSnap.val().id || 'system';
    } catch(e) {}

    const platformData = {
      id,
      name: platformName,
      bot_token: String(bot_token || '').trim(),
      chat_ids: String(chat_ids || '').trim(),
      domain: String(domain || '').trim(),
      recharge_bot_token: String(recharge_bot_token || '').trim(),
      recharge_chat_ids: String(recharge_chat_ids || '').trim(),
      withdraw_bot_token: String(withdraw_bot_token || '').trim(),
      withdraw_chat_ids: String(withdraw_chat_ids || '').trim(),
      trade_bot_token: String(trade_bot_token || '').trim(),
      trade_chat_ids: String(trade_chat_ids || '').trim(),
      plan_bot_token: String(plan_bot_token || '').trim(),
      plan_chat_ids: String(plan_chat_ids || '').trim(),
      loan_bot_token: String(loan_bot_token || '').trim(),
      loan_chat_ids: String(loan_chat_ids || '').trim(),
      created_at: now(),
      created_by: createdBy,
      isActive: true
    };

    await db.ref(`platforms/${id}`).set(platformData);

    // 同时写入环境变量缓存供 sendPlatformTelegram 使用
    platformConfigCache[id] = {
      platform_id: id,
      bot_token: platformData.bot_token,
      chat_ids: platformData.chat_ids.split(',').filter(Boolean),
      recharge_bot_token: platformData.recharge_bot_token,
      recharge_chat_ids: platformData.recharge_chat_ids.split(',').filter(Boolean),
      withdraw_bot_token: platformData.withdraw_bot_token,
      withdraw_chat_ids: platformData.withdraw_chat_ids.split(',').filter(Boolean),
      trade_bot_token: platformData.trade_bot_token,
      trade_chat_ids: platformData.trade_chat_ids.split(',').filter(Boolean),
      plan_bot_token: platformData.plan_bot_token,
      plan_chat_ids: platformData.plan_chat_ids.split(',').filter(Boolean),
      loan_bot_token: platformData.loan_bot_token,
      loan_chat_ids: platformData.loan_chat_ids.split(',').filter(Boolean),
      platform_name: platformName
    };

    return res.json({ ok: true, platform: { id, name: platformName, created_at: platformData.created_at } });
  } catch(e) {
    console.error('[platforms/create] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// GET /api/admin/platforms — 列出所有平台（需要 admin 权限）
app.get('/api/admin/platforms', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    if (!db) return res.json({ platforms: [] });

    const snap = await db.ref('platforms').once('value');
    const platforms = [];
    if (snap.exists()) {
      snap.forEach(child => {
        try {
          const p = child.val();
          const pid = String(p.id || child.key || '').trim();
          // 脱敏 bot_token：只显示前6后4位
          let masked = '';
          const raw = String(p.bot_token || '');
          if (raw.length > 10) {
            masked = raw.slice(0, 6) + '****' + raw.slice(-4);
          } else if (raw.length > 0) {
            masked = '****';
          }
          // 脱敏 recharge_bot_token
          let rechargeMasked = '';
          const rRaw = String(p.recharge_bot_token || '');
          if (rRaw.length > 10) {
            rechargeMasked = rRaw.slice(0, 6) + '****' + rRaw.slice(-4);
          } else if (rRaw.length > 0) {
            rechargeMasked = '****';
          }
          // 脱敏 withdraw_bot_token
          let withdrawMasked = '';
          const wRaw = String(p.withdraw_bot_token || '');
          if (wRaw.length > 10) {
            withdrawMasked = wRaw.slice(0, 6) + '****' + wRaw.slice(-4);
          } else if (wRaw.length > 0) {
            withdrawMasked = '****';
          }
          // 脱敏 trade_bot_token
          let tradeMasked = '';
          const tRaw = String(p.trade_bot_token || '');
          if (tRaw.length > 10) {
            tradeMasked = tRaw.slice(0, 6) + '****' + tRaw.slice(-4);
          } else if (tRaw.length > 0) {
            tradeMasked = '****';
          }
          // 脱敏 plan_bot_token
          let planMasked = '';
          const plRaw = String(p.plan_bot_token || '');
          if (plRaw.length > 10) {
            planMasked = plRaw.slice(0, 6) + '****' + plRaw.slice(-4);
          } else if (plRaw.length > 0) {
            planMasked = '****';
          }
          // 脱敏 loan_bot_token
          let loanMasked = '';
          const lRaw = String(p.loan_bot_token || '');
          if (lRaw.length > 10) {
            loanMasked = lRaw.slice(0, 6) + '****' + lRaw.slice(-4);
          } else if (lRaw.length > 0) {
            loanMasked = '****';
          }
          platforms.push({
            id: pid,
            name: p.name || pid,
            domain: p.domain || '',
            bot_token_masked: masked,
            chat_ids: p.chat_ids || '',
            recharge_bot_token_masked: rechargeMasked,
            recharge_chat_ids: p.recharge_chat_ids || '',
            withdraw_bot_token_masked: withdrawMasked,
            withdraw_chat_ids: p.withdraw_chat_ids || '',
            trade_bot_token_masked: tradeMasked,
            trade_chat_ids: p.trade_chat_ids || '',
            plan_bot_token_masked: planMasked,
            plan_chat_ids: p.plan_chat_ids || '',
            loan_bot_token_masked: loanMasked,
            loan_chat_ids: p.loan_chat_ids || '',
            created_at: p.created_at || 0,
            created_by: p.created_by || 'system',
            isActive: p.isActive !== false,
            last_operator: p.last_operator || p.created_by || 'system'
          });
        } catch(e) {}
      });
    }
    return res.json({ platforms });
  } catch(e) {
    console.error('[platforms/list] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// DELETE /api/admin/platforms/:id — 删除平台（需要 admin 权限，禁止删除 default）
app.delete('/api/admin/platforms/:id', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const pid = String(req.params.id || '').trim();
    if (!pid)
      return res.status(400).json({ ok: false, error: 'missing platform id' });
    if (pid === 'default')
      return res.status(400).json({ ok: false, error: '不能删除 Default 平台' });

    if (!db) return res.json({ ok: false, error: 'no-db' });

    const snap = await db.ref(`platforms/${pid}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: '平台不存在' });

    await db.ref(`platforms/${pid}`).remove();

    // 清理缓存
    try { delete platformConfigCache[pid]; } catch(e) {}

    return res.json({ ok: true });
  } catch(e) {
    console.error('[platforms/delete] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});


// POST /api/admin/platform/update — 更新平台信息（编辑保存）
app.post('/api/admin/platform/update', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { platformId, name, domain, bot_token, chat_ids, recharge_bot_token, recharge_chat_ids, withdraw_bot_token, withdraw_chat_ids, trade_bot_token, trade_chat_ids, plan_bot_token, plan_chat_ids, loan_bot_token, loan_chat_ids } = req.body;
    if (!platformId)
      return res.status(400).json({ ok: false, error: 'missing platformId' });

    if (!db) return res.json({ ok: false, error: 'no-db' });

    const snap = await db.ref(`platforms/${platformId}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: '平台不存在' });

    // 记录操作人
    let operatorId = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorId = tokenSnap.val().id || 'system';
    } catch(e) {}

    const updates = { last_operator: operatorId, configVersion: now() };
    if (name !== undefined) updates.name = String(name).trim();
    if (domain !== undefined) updates.domain = String(domain).trim();
    if (bot_token !== undefined) updates.bot_token = String(bot_token).trim();
    if (chat_ids !== undefined) updates.chat_ids = String(chat_ids).trim();
    if (recharge_bot_token !== undefined) updates.recharge_bot_token = String(recharge_bot_token).trim();
    if (recharge_chat_ids !== undefined) updates.recharge_chat_ids = String(recharge_chat_ids).trim();
    if (withdraw_bot_token !== undefined) updates.withdraw_bot_token = String(withdraw_bot_token).trim();
    if (withdraw_chat_ids !== undefined) updates.withdraw_chat_ids = String(withdraw_chat_ids).trim();
    if (trade_bot_token !== undefined) updates.trade_bot_token = String(trade_bot_token).trim();
    if (trade_chat_ids !== undefined) updates.trade_chat_ids = String(trade_chat_ids).trim();
    if (plan_bot_token !== undefined) updates.plan_bot_token = String(plan_bot_token).trim();
    if (plan_chat_ids !== undefined) updates.plan_chat_ids = String(plan_chat_ids).trim();
    if (loan_bot_token !== undefined) updates.loan_bot_token = String(loan_bot_token).trim();
    if (loan_chat_ids !== undefined) updates.loan_chat_ids = String(loan_chat_ids).trim();

    await db.ref(`platforms/${platformId}`).update(updates);

    // 同步更新缓存
    try {
      const updatedSnap = await db.ref(`platforms/${platformId}`).once('value');
      if (updatedSnap.exists()) {
        const p = updatedSnap.val();
        platformConfigCache[platformId] = {
          platform_id: platformId,
          bot_token: p.bot_token || '',
          chat_ids: (p.chat_ids || '').split(',').filter(Boolean),
          recharge_bot_token: p.recharge_bot_token || '',
          recharge_chat_ids: (p.recharge_chat_ids || '').split(',').filter(Boolean),
          withdraw_bot_token: p.withdraw_bot_token || '',
          withdraw_chat_ids: (p.withdraw_chat_ids || '').split(',').filter(Boolean),
          trade_bot_token: p.trade_bot_token || '',
          trade_chat_ids: (p.trade_chat_ids || '').split(',').filter(Boolean),
          plan_bot_token: p.plan_bot_token || '',
          plan_chat_ids: (p.plan_chat_ids || '').split(',').filter(Boolean),
          loan_bot_token: p.loan_bot_token || '',
          loan_chat_ids: (p.loan_chat_ids || '').split(',').filter(Boolean),
          platform_name: p.name || platformId
        };
      }
    } catch(e) {}

    return res.json({ ok: true });
  } catch(e) {
    console.error('[platform/update] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});


// POST /api/admin/platform/toggle-status — 启用/禁用平台
app.post('/api/admin/platform/toggle-status', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { platformId, isActive } = req.body;
    if (!platformId || isActive === undefined)
      return res.status(400).json({ ok: false, error: 'missing platformId/isActive' });

    if (!db) return res.json({ ok: false, error: 'no-db' });

    const snap = await db.ref(`platforms/${platformId}`).once('value');
    if (!snap.exists())
      return res.status(404).json({ ok: false, error: '平台不存在' });

    // 记录操作人
    let operatorId = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorId = tokenSnap.val().id || 'system';
    } catch(e) {}

    if (isActive) {
      // 启用：清除强制下线标记
      await db.ref(`platforms/${platformId}`).update({ isActive: true, kicked: null, forceLogoutAt: null, configVersion: now(), last_operator: operatorId });
    } else {
      // 禁用：写入 forceLogoutAt，清除该平台下所有非超管管理员的 token
      await db.ref(`platforms/${platformId}`).update({ isActive: false, forceLogoutAt: now(), configVersion: now(), last_operator: operatorId });
      // 清除该平台下所有非超管管理员的登录 token
      try {
        const adminsSnap = await db.ref('admins').once('value');
        if (adminsSnap.exists()) {
          const updates = {};
          adminsSnap.forEach(child => {
            const a = child.val();
            if (!a.isSuper && a.platform_id === platformId) {
              if (a.token) updates[`admins_by_token/${a.token}`] = null;
              updates[`admins/${child.key}/forceLogoutAt`] = now();
              updates[`admins/${child.key}/status`] = '离线';
            }
          });
          if (Object.keys(updates).length > 0) await db.ref().update(updates);
        }
      } catch(e) { console.error('[platform/toggle-status] clear token error:', e.message); }
    }
    return res.json({ ok: true });
  } catch(e) {
    console.error('[platform/toggle-status] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// POST /api/admin/platform/push-update — 推送配置更新
app.post('/api/admin/platform/push-update', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { platformId } = req.body;
    if (!platformId)
      return res.status(400).json({ ok: false, error: 'missing platformId' });

    if (!db) return res.json({ ok: false, error: 'no-db' });

    // 记录操作人
    let operatorId = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorId = tokenSnap.val().id || 'system';
    } catch(e) {}

    await db.ref(`platforms/${platformId}`).update({ configVersion: now(), last_operator: operatorId });
    return res.json({ ok: true });
  } catch(e) {
    console.error('[platform/push-update] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// POST /api/admin/platform/kick — 踢出平台（强制下线）
app.post('/api/admin/platform/kick', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const { platformId } = req.body;
    if (!platformId)
      return res.status(400).json({ ok: false, error: 'missing platformId' });

    if (!db) return res.json({ ok: false, error: 'no-db' });

    // 记录操作人
    let operatorId = 'system';
    try {
      const tokenSnap = await db.ref(`admins_by_token/${adminToken}`).once('value');
      if (tokenSnap.exists()) operatorId = tokenSnap.val().id || 'system';
    } catch(e) {}

    await db.ref(`platforms/${platformId}`).update({
      isActive: false,
      kicked: true,
      forceLogoutAt: now(),
      configVersion: now(),
      last_operator: operatorId
    });
    // 清除该平台下所有非超管管理员的登录 token
    try {
      const adminsSnap = await db.ref('admins').once('value');
      if (adminsSnap.exists()) {
        const updates = {};
        adminsSnap.forEach(child => {
          const a = child.val();
          if (!a.isSuper && a.platform_id === platformId) {
            if (a.token) updates[`admins_by_token/${a.token}`] = null;
            updates[`admins/${child.key}/forceLogoutAt`] = now();
            updates[`admins/${child.key}/status`] = '离线';
          }
        });
        if (Object.keys(updates).length > 0) await db.ref().update(updates);
      }
    } catch(e) { console.error('[platform/kick] clear token error:', e.message); }
    return res.json({ ok: true });
  } catch(e) {
    console.error('[platform/kick] error:', e.message);
    return res.status(500).json({ ok: false, error: 'internal server error' });
  }
});

// GET /api/admin/check-platform-update — 轮询配置版本变更
app.get('/api/admin/check-platform-update', async (req, res) => {
  try {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer '))
      return res.status(403).json({ ok: false, error: 'forbidden' });
    const adminToken = auth.slice(7);
    if (!await isValidAdminToken(adminToken))
      return res.status(403).json({ ok: false, error: 'forbidden' });

    const platformId = String(req.query.platformId || '').trim();
    if (!platformId || !db) return res.json({ ok: true, configVersion: 0 });

    const snap = await db.ref(`platforms/${platformId}/configVersion`).once('value');
    const ver = snap.exists() ? (snap.val() || 0) : 0;
    return res.json({ ok: true, configVersion: ver });
  } catch(e) {
    console.error('[check-platform-update] error:', e.message);
    return res.json({ ok: true, configVersion: 0 });
  }
});


/* ---------------------------------------------------------
   Railway health: verify Firebase is reachable, not just that
   the Express process is alive.
--------------------------------------------------------- */
app.get('/health', async (_req, res) => {
  if (!db) return res.status(503).json({ ok:false, service:'crypto-management', database:'disconnected' });
  try {
    await db.ref('users').limitToFirst(1).once('value');
    return res.status(200).json({ ok:true, service:'crypto-management', database:'connected' });
  } catch (e) {
    console.error('[HEALTH] Firebase check failed:', e.message);
    return res.status(503).json({ ok:false, service:'crypto-management', database:'unavailable' });
  }
});

/* ---------------------------------------------------------
   Start server
--------------------------------------------------------- */

// GET /api/platform/by-domain — 根据前端域名匹配平台
app.get('/api/platform/by-domain', async (req, res) => {
  try {
    const domain = String(req.query.domain || '').trim();
    if (!domain) {
      return res.json({ success: true, platform_id: 'default', name: '默认平台' });
    }

    if (!db) return res.json({ success: true, platform_id: 'default', name: '默认平台' });

    const snap = await db.ref('platforms').once('value');
    if (snap.exists()) {
      let found = null;
      snap.forEach(child => {
        try {
          const p = child.val();
          const pid = String(p.id || child.key || '').trim();
          const pDomain = String(p.domain || '').trim();
          if (pid && pid !== 'default' && pDomain && pDomain === domain) {
            found = { platform_id: pid, name: p.name || pid };
          }
        } catch(e) {}
      });
      if (found) {
        return res.json({ success: true, platform_id: found.platform_id, name: found.name });
      }
    }

    return res.json({ success: true, platform_id: 'default', name: '默认平台' });
  } catch(e) {
    console.error('[platform/by-domain] error:', e.message);
    return res.json({ success: true, platform_id: 'default', name: '默认平台' });
  }
});

/* ---------------------------------------------------------
   Loan Records Endpoint
--------------------------------------------------------- */
app.get('/api/loan/records', async (req, res) => {
  try {
    const userId = req.query.userId || '';
    if (!userId) return res.json({ success: true, loans: [] });
    if (!db) return res.json({ success: true, loans: [] });

    const snap = await db.ref('orders/loans').once('value');
    const allLoans = snap.val() || {};
    const loans = Object.values(allLoans).filter(o => o.userId === userId).map(o => ({
      ...o,
      createdAt: o.timestamp || o.createdAt
    }));
    return res.json({ success: true, orders: loans });
  } catch (e) {
    console.error('[loan records error]', e);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

/* ---------------------------------------------------------
   Loan Records by UserId (param-based, for client compat)
--------------------------------------------------------- */
app.get('/api/order/loans/user/:userId', async (req, res) => {
  try {
    const userIdParam = req.params.userId || '';
    if (!userIdParam) return res.json({ success: true, orders: [] });
    if (!db) return res.json({ success: true, orders: [] });

    // 标准化查询：支持 U..._... 格式和纯数字格式互查
    let userId = userIdParam;
    let fallbackUserIds = [];
    if (/^U\d+_\d+$/.test(userId)) {
      // 提取纯数字部分作为 fallback
      const m = userId.match(/^U(\d+)_/);
      if (m) fallbackUserIds.push(m[1]);
    } else if (/^\d+$/.test(userId)) {
      // 纯数字ID，从 users 表查完整格式
      const usersSnap = await db.ref('users').once('value');
      const users = usersSnap.val() || {};
      const match = Object.keys(users).find(k => k.includes(userId));
      if (match) {
        fallbackUserIds.push(userId);
        userId = match;
      }
    }

    const snap = await db.ref('orders/loans').once('value');
    const allLoans = snap.val() || {};
    const loans = Object.values(allLoans).filter(o => {
      if (o.userId === userId) return true;
      return fallbackUserIds.some(fid => o.userId === fid || o.userId.includes(fid));
    }).map(o => ({
      ...o,
      createdAt: o.timestamp || o.createdAt
    }));
    return res.json({ success: true, orders: loans });
  } catch (e) {
    console.error('[loan records error]', e);
    return res.status(500).json({ success: false, message: 'Server error' });
  }
});

/* ---------------------------------------------------------
   VIP state persistence (纯新增，不改动任何现有功能)
   - GET  /wallet/:uid/vip  → 读取用户 VIP 领取状态（claimedLevel / claimedList / 统计项）
   - POST /wallet/:uid/vip  → 保存用户 VIP 领取状态（只增不减、幂等合并）
   与前端 VIP_TIERS 同款规则计算统计项，保证 Claim 后主余额与统计区永久保留
--------------------------------------------------------- */
app.get('/wallet/:uid/vip', async (req, res) => {
  try {
    if (!db) return res.json({ ok:false, error:'no-db' });

    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });

    const snap = await db.ref(`users/${uid}/vipState`).once('value');
    const s = snap.exists() ? snap.val() : null;

    return res.json({
      ok: true,
      vip: s || { claimedLevel: 0, claimedList: [], claimedAmount: 0, totalRebate: 0, rebateRate: 10 }
    });
  } catch (e) {
    console.error('/wallet/:uid/vip GET error', e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});

app.get('/wallet/:uid/vip/eligibility', async (req, res) => {
  try {
    if (!db) return res.status(503).json({ ok:false, error:'no-db' });
    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });
    const requestedLevel = Math.max(1, Math.min(10, Math.floor(Number(req.query.level) || 1)));
    const snap = await db.ref('orders/recharge').once('value');
    const raw = snap.val() || {};
    const orders = Array.isArray(raw) ? raw : Object.values(raw);
    const total = orders.filter(function(order) {
      if (!order) return false;
      const owner = String(order.userId || order.user || order.uid || '');
      const status = String(order.status || order.state || '').trim().toLowerCase();
      return owner === uid && ['approved','success','completed','complete','paid'].includes(status);
    }).reduce(function(sum, order) {
      const amount = Number(order.receivedAmount ?? order.actualAmount ?? order.estimate ?? order.amount_usdt ?? order.amount ?? 0);
      return sum + (Number.isFinite(amount) && amount > 0 ? amount : 0);
    }, 0);
    const thresholds = [500,1000,3000,5000,10000,30000,50000,100000,300000,500000];
    const required = thresholds[requestedLevel - 1];
    return res.json({ ok:true, eligible:total >= required, successfulDepositTotal:total, requiredAmount:required, level:requestedLevel });
  } catch (e) {
    console.error('/wallet/:uid/vip/eligibility error', e);
    return res.status(500).json({ ok:false, error:'vip-eligibility-check-failed' });
  }
});

app.post('/wallet/:uid/vip', async (req, res) => {
  try {
    if (!db) return res.json({ ok:false, error:'no-db' });

    const uid = String(req.params.uid || '').trim();
    if (!isSafeUid(uid)) return res.status(400).json({ ok:false, error:'invalid uid' });

    const requestedClaimedLevel = Math.max(0, Math.min(10, Math.floor(Number(req.body.claimedLevel) || 0)));
    const rechargeSnapForVip = await db.ref('orders/recharge').once('value');
    const rechargeRawForVip = rechargeSnapForVip.val() || {};
    const rechargeOrdersForVip = Array.isArray(rechargeRawForVip) ? rechargeRawForVip : Object.values(rechargeRawForVip);
    const successfulDepositTotalForVip = rechargeOrdersForVip.filter(function(order) {
      if (!order) return false;
      const owner = String(order.userId || order.user || order.uid || '');
      const status = String(order.status || order.state || '').trim().toLowerCase();
      return owner === uid && ['approved','success','completed','complete','paid'].includes(status);
    }).reduce(function(total, order) {
      const amount = Number(order.receivedAmount ?? order.actualAmount ?? order.estimate ?? order.amount_usdt ?? order.amount ?? 0);
      return total + (Number.isFinite(amount) && amount > 0 ? amount : 0);
    }, 0);
    const vipDepositThresholds = [500,1000,3000,5000,10000,30000,50000,100000,300000,500000];
    let maxEligibleVipLevel = 0;
    vipDepositThresholds.forEach(function(threshold,index){ if(successfulDepositTotalForVip >= threshold) maxEligibleVipLevel = index + 1; });
    if (requestedClaimedLevel > maxEligibleVipLevel) {
      return res.status(403).json({ ok:false, error:'vip-requires-successful-recharge', eligibleLevel:maxEligibleVipLevel, successfulDepositTotal:successfulDepositTotalForVip });
    }
    const claimedLevel = requestedClaimedLevel;
    let claimedList = Array.isArray(req.body.claimedList) ? req.body.claimedList : [];
    claimedList = claimedList
      .map(function(l){ return Math.floor(Number(l)); })
      .filter(function(l){ return Number.isFinite(l) && l >= 1 && l <= 10; })
      .filter(function(v,i,a){ return a.indexOf(v) === i; })
      .sort(function(a,b){ return a-b; });

    await ensureUserExists(uid);
    const userRef = db.ref(`users/${uid}`);

    // 与后端已有 claim 状态合并（只增不减，防丢）
    const oldSnap = await userRef.child('vipState').once('value');
    let oldClaimedLevel = 0, oldClaimedList = [];
    if (oldSnap.exists()) {
      const old = oldSnap.val() || {};
      oldClaimedLevel = Math.max(0, Math.floor(Number(old.claimedLevel) || 0));
      if (Array.isArray(old.claimedList)) {
        oldClaimedList = old.claimedList
          .map(function(l){ return Math.floor(Number(l)); })
          .filter(function(l){ return Number.isFinite(l) && l >= 1 && l <= 10; });
      }
    }
    const finalLevel = Math.max(oldClaimedLevel, claimedLevel);
    const finalList = Array.from(new Set(oldClaimedList.concat(claimedList)))
      .filter(function(l){ return l >= 1 && l <= 10; })
      .sort(function(a,b){ return a-b; });

    // 与前端 VIP_TIERS 同款规则计算统计项（后端冗余落库）
    const vipTiers = [
      { level:1,  deposit:500,    reward:50    },
      { level:2,  deposit:1000,   reward:100   },
      { level:3,  deposit:3000,   reward:300   },
      { level:4,  deposit:5000,   reward:500   },
      { level:5,  deposit:10000,  reward:1000  },
      { level:6,  deposit:30000,  reward:3000  },
      { level:7,  deposit:50000,  reward:5000  },
      { level:8,  deposit:100000, reward:10000 },
      { level:9,  deposit:300000, reward:30000 },
      { level:10, deposit:500000, reward:50000 }
    ];
    let claimedAmount = 0;
    for (const t of vipTiers) {
      if (finalList.indexOf(t.level) !== -1 || finalLevel >= t.level) claimedAmount += t.reward;
    }

    const vipState = {
      claimedLevel: finalLevel,
      claimedList: finalList,
      claimedAmount: claimedAmount,
      totalRebate: claimedAmount,
      rebateRate: 10,
      updatedAt: now()
    };

    await userRef.child('vipState').set(vipState);

    return res.json({ ok:true, vip: vipState });
  } catch (e) {
    console.error('/wallet/:uid/vip POST error', e);
    return res.status(500).json({ ok:false, error: e.message });
  }
});

/* ---------------------------------------------------------
   Start server
--------------------------------------------------------- */

app.listen(PORT, () => { console.log('🚀 Server running on', PORT); });
