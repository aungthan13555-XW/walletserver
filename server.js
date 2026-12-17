const express = require("express");
const path = require("path");
const { createProxyMiddleware } = require("http-proxy-middleware");

const app = express();
const PORT = process.env.PORT || 3000;
const BACKEND_API_URL = (process.env.BACKEND_API_URL || "https://crypto-management-production-5e04.up.railway.app").replace(/\/+$/, "");
const publicDir = path.join(__dirname, "public");

// Proxy API and wallet streaming endpoints to the existing Railway backend.
// Keeping the path intact preserves the old backend's endpoint contract.
const apiProxy = createProxyMiddleware({
  target: BACKEND_API_URL,
  changeOrigin: true,
  ws: true,
  xfwd: true,
  logLevel: "warn",
  on: {
    error(err, req, res) {
      console.error("[backend-proxy]", err.message);
      if (!res.headersSent) res.status(502).json({ ok: false, error: "Backend service unavailable" });
    }
  }
});
app.use((req, res, next) => {
  if (req.path.startsWith("/api/") || req.path.startsWith("/wallet/")) return apiProxy(req, res, next);
  next();
});
app.use(express.static(publicDir, { extensions: ["html"], maxAge: "1h" }));
app.get("/health", (_req, res) => res.json({ ok: true, service: "xwallet-frontend" }));
app.get("*", (req, res) => res.sendFile(path.join(publicDir, "index.html")));
app.listen(PORT, "0.0.0.0", () => {
  console.log(`X-Wallet frontend listening on ${PORT}; backend=${BACKEND_API_URL}`);
});
