import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { fault } from "./provider.mjs";

const cookieName = "__Host-td-workspace";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const minute = 60_000;

export const hostedDataRoutes = new Set([
  "/price", "/quote", "/time_series", "/eod", "/exchange_rate", "/currency_conversion",
  "/symbol_search", "/stocks", "/forex_pairs", "/cryptocurrencies", "/etfs", "/funds", "/commodities", "/bonds",
  "/money_market_funds/list", "/market_movers/{market}", "/logo", "/logo_base",
  "/profile", "/income_statement", "/dividends", "/revenue_estimate", "/edgar_filings/archive",
  "/etfs/world/summary", "/etfs/world/composition", "/etfs/world/performance", "/etfs/world/risk",
  "/mutual_funds/world/summary", "/mutual_funds/world/composition", "/mutual_funds/world/ratings", "/money_market_funds/world",
]);

function requestToken(value) {
  if (typeof value !== "string") return null;
  let found;
  for (const entry of value.split(";")) {
    const pair = entry.trim();
    if (!pair.startsWith(cookieName + "=")) continue;
    const token = pair.slice(cookieName.length + 1);
    if (found || !tokenPattern.test(token || "")) return null;
    found = token;
  }
  return found || null;
}

function clientAddress(req) {
  const peer = req.socket.remoteAddress || "";
  const forwarded = req.headers["x-real-ip"];
  // The TLS reverse proxy must overwrite X-Real-IP. Ignore it from non-loopback peers.
  const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer);
  return (loopback && typeof forwarded === "string" && isIP(forwarded) ? forwarded : peer) || "unknown";
}

function consume(bucket, limit, windowMs, now) {
  if (bucket.until <= now) {
    bucket.until = now + windowMs;
    bucket.count = 0;
  }
  if (bucket.count >= limit) return false;
  bucket.count++;
  return true;
}

export function createHostedWorkspaces({ origin, create, idleMs = 30 * minute, maxSessions = 24, now = Date.now } = {}) {
  let url;
  try { url = new URL(origin); } catch {}
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + "/")
    throw Error("HOSTED_ORIGIN must be a canonical HTTPS origin without a path.");
  const sessions = new Map();
  const addresses = new Map();
  const overflow = { count: 0, until: 0 };
  const maxAddresses = 1024;
  const newSessionWindow = 10 * minute;
  const cookieAge = idleMs * 2;
  const sharedWork = { count: 0, until: 0 };
  let activeWork = 0;
  let closed = false;

  function expire(at = now()) {
    for (const [token, session] of sessions) {
      if (at - session.lastUsed < idleMs) continue;
      sessions.delete(token);
      session.close();
    }
    for (const [ip, bucket] of addresses)
      if (bucket.until <= at) addresses.delete(ip);
  }
  const timer = setInterval(expire, Math.min(idleMs, minute));
  timer.unref();

  function validate(req, { originRequired = false } = {}) {
    if (String(req.headers.host || "").toLowerCase() !== url.host.toLowerCase() ||
        req.headers["sec-fetch-site"] === "cross-site" ||
        (req.headers.origin != null && req.headers.origin !== url.origin) ||
        (originRequired && req.headers.origin !== url.origin))
      throw fault(403, "Use this workspace from its configured origin.");
  }

  function acquire(req, res) {
    if (closed) throw fault(503, "The hosted workspace is shutting down.");
    const at = now();
    expire(at);
    let token = requestToken(req.headers.cookie);
    let session = token ? sessions.get(token) : null;
    if (!session) {
      const address = clientAddress(req);
      let slot = addresses.get(address);
      if (!slot) {
        slot = addresses.size < maxAddresses ? { count: 0, until: 0 } : overflow;
        if (slot !== overflow) addresses.set(address, slot);
      }
      if (!consume(slot, 16, newSessionWindow, at))
        throw fault(429, "Too many new workspaces. Try again in a few minutes.");
      if (sessions.size >= maxSessions)
        throw fault(503, "Hosted workspaces are full. Try again in a few minutes.");
      token = randomBytes(32).toString("base64url");
      session = Object.assign(create(), { general: {count:0, until:0}, work:{count:0, until:0},
        activeWork:0, streams:0, lastUsed:at, issuedAt:-Infinity });
      sessions.set(token, session);
    }
    if (!consume(session.general, 300, minute, at))
      throw fault(429, "This workspace is receiving too many requests. Try again in a minute.");
    session.lastUsed = at;
    if (at - session.issuedAt >= idleMs) {
      session.issuedAt = at;
      res.setHeader("Set-Cookie", cookieName + "=" + token + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + Math.ceil(cookieAge / 1000));
    }
    return session;
  }

  function track(session, res, kind) {
    if (kind === "stream") {
      if (session.streams >= 3) throw fault(429, "Close an open chart tab before starting another stream.");
      session.streams++;
      res.once("close", () => { session.streams--; });
    } else if (kind === "work") {
      if (session.activeWork >= 3 || !consume(session.work, 24, minute, now()))
        throw fault(429, "This workspace has reached its request limit. Try again in a minute.");
      if (activeWork >= 18 || !consume(sharedWork, 160, minute, now()))
        throw fault(503, "The hosted workspace service is busy. Try again in a minute.");
      activeWork++;
      session.activeWork++;
      let finished = false;
      return () => {
        if (finished) return;
        finished = true;
        activeWork--;
        session.activeWork--;
      };
    }
  }

  return {
    validate, acquire, track,
    close() {
      closed = true;
      clearInterval(timer);
      for (const session of sessions.values()) session.close();
      sessions.clear();
      addresses.clear();
    },
  };
}
