export const bookmark = "https://zhangtao-sjtu.github.io/aqmj-training-dashboard/";
const rawManifest = "https://raw.githubusercontent.com/ZhangTao-SJTU/aqmj-training-dashboard/routes/routes.json";
const apiManifest = "https://api.github.com/repos/ZhangTao-SJTU/aqmj-training-dashboard/contents/routes.json?ref=routes";
const mainHost = /^[a-z0-9-]+\.trycloudflare\.com$/;
const standbyHost = /^(?:[a-z0-9-]+\.)+(?:pinggy(?:-free)?\.link|pinggy\.online|pinggy\.io|lhr\.life|localhost\.run)$/;
const day = 24 * 60 * 60 * 1000;

function tunnelUrl(value, hosts) {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 255) throw Error("Invalid tunnel URL");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || !hosts.test(url.hostname) ||
      (value !== url.origin && value !== url.origin + "/")) throw Error("Invalid tunnel URL");
  return url.origin;
}

export function validRoutes(data) {
  return { primary: tunnelUrl(data.primary, mainHost), standby: tunnelUrl(data.standby, standbyHost) };
}

function timeout(ms, parent) {
  const timer = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([timer, parent]) : timer;
}

function isControl(info) {
  return ["running", "paused", "pausing", "resuming", "error"].includes(info?.phase) &&
    typeof info.paused === "boolean" && typeof info.can_control === "boolean";
}

// Hedge only GETs. A slow primary must not spend the whole interaction waiting
// for its timeout, and a late reply must never submit a second POST.
async function firstAvailable(roles, parent, probe) {
  if (!roles.length) return null;
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  let timer;
  try {
    const first = probe(roles[0], signal);
    if (roles.length === 1) return await first;
    const useBackup = await Promise.race([
      first.then(() => false, () => true),
      new Promise(resolve => { timer = setTimeout(resolve, 1800, true); })
    ]);
    if (!useBackup) return await first;
    signal.throwIfAborted();
    return await Promise.any([first, probe(roles[1], signal)]);
  } catch {
    parent?.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export function createDashboardFetch({ fetcher = globalThis.fetch.bind(globalThis), getToken = () => null,
  onUnauthorized = () => {}, onStatusRoute = () => {} } = {}) {
  let routes, checked = -Infinity, published = -Infinity;
  const pending = new Map();
  const nextAttempt = new Map();

  // Only use addresses obtained from the publisher during this page session. Old localStorage
  // or a URL embedded at build time is insufficient to identify the recipient of a credential.
  function recentRoutes() {
    return Date.now() - checked < 120000 && Date.now() - published <= day + 60 * 60 * 1000 ? routes : null;
  }

  function lookup(fresh) {
    const now = Date.now();
    if (pending.has(fresh)) return pending.get(fresh);
    if (now < nextAttempt.get(fresh)) return Promise.resolve(recentRoutes());
    nextAttempt.set(fresh, now + (fresh ? 120000 : 45000));
    const task = async () => {
      // Keep the usual 45s polling interval, but allow a new cache key for a
      // quick recovery probe. The rate-limited GitHub API remains on 120s.
      const bucket = Math.floor(now / (fresh ? 120000 : 5000));
      const endpoint = fresh ? apiManifest + "&v=" + bucket : rawManifest + "?v=" + bucket;
      const res = await fetcher(endpoint, { mode: "cors", credentials: "omit", redirect: "error", cache: "no-store",
        signal: timeout(3200), headers: fresh ? { Accept: "application/vnd.github.raw+json" } : {} });
      if (!res.ok) throw Error("Manifest unavailable");
      const data = await res.json();
      const stamp = Date.parse(data.updated_at);
      if (!Number.isFinite(stamp) || now - stamp > day + 60 * 60 * 1000 || stamp - now > 5 * 60000) {
        throw Error("Outdated route registration");
      }
      if (stamp >= published) {
        routes = validRoutes(data);
        published = stamp;
        checked = Date.now();
      }
      return recentRoutes();
    };
    const result = task().catch(() => recentRoutes()).finally(() => pending.delete(fresh));
    pending.set(fresh, result);
    return result;
  }

  function unauthorized(token) {
    if (getToken() === token) onUnauthorized();
    return Response.json({ error: "请先登录训练看板。" }, {status:401});
  }

  async function read(url, role, path, token, parent) {
    const headers = role === "standby" ? { "X-Pinggy-No-Screen": "1" } : {};
    if (token) headers.Authorization = "Bearer " + token;
    // Browsers preflight bearer requests. Include that round trip as well as the actual read.
    const budget = token ? 7000 : role === "primary" ? 3200 : 3900;
    const res = await fetcher(url + path, {mode:"cors",credentials:"omit",redirect:"error",cache:"no-store",
      signal:timeout(budget, parent),headers});
    if (res.status === 401 && token) return { expired:true };
    if (!res.ok) throw Error("Tunnel unavailable");
    const data = await res.json();
    const valid = path === "/api/health" ? data?.service === "aqmj-training-dashboard" :
      path === "/api/local-control" ? isControl(data) : typeof data?.as_of === "string" && Array.isArray(data.pipeline?.steps);
    if (!valid) throw Error("Invalid dashboard data");
    return { data };
  }

  async function sendOnce(url, role, path, payload, token, parent) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    if (path === "/api/local-control") headers["X-AQMJ-Control"] = "1";
    if (role === "standby") headers["X-Pinggy-No-Screen"] = "1";
    try {
      const res = await fetcher(url + path, {method:"POST",mode:"cors",credentials:"omit",redirect:"error",
        cache:"no-store",headers,body:JSON.stringify(payload),signal:timeout(7000,parent)});
      if (res.status === 401 && token) return unauthorized(token);
      const receipt = await res.json();
      if (res.ok) {
        const valid = path === "/api/login" ? typeof receipt?.token === "string" && receipt.token.length > 0 &&
          Number.isFinite(receipt.expires_in) && receipt.expires_in > 0 :
          path === "/api/logout" ? receipt?.ok === true : isControl(receipt);
        if (!valid) throw Error("Invalid response");
      }
      const retry = res.headers.get("Retry-After");
      return Response.json(receipt, {status:res.status,headers:retry ? {"Retry-After":retry} : {}});
    } catch {
      // A lost reply does not establish that a submitted password or control command failed.
      return Response.json({error:"请求的结果尚未确认，请稍后重试。"}, {status:502});
    }
  }

  return async function dashboardFetch(path, init = {}) {
    const method = (init.method || "GET").toUpperCase();
    if (path === "/api/public-access" && method === "GET") return Response.json({ url: bookmark });
    const login = path === "/api/login" && method === "POST";
    const logout = path === "/api/logout" && method === "POST";
    const control = path === "/api/local-control";
    const write = method === "POST";
    if (!(login || logout || (control && (write || method === "GET")) || (path === "/api/status" && method === "GET")))
      throw Error("Unexpected dashboard request");
    const token = login ? null : getToken();
    if (!login && !token) return unauthorized(token);
    let payload;
    if (write) {
      payload = JSON.parse(init.body || "{}");
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw Error("Invalid request");
      const keys = Object.keys(payload).join(",");
      if (login && (keys !== "password" || typeof payload.password !== "string" || !payload.password.length)) throw Error("请输入访问密码。");
      if (logout && keys) throw Error("Invalid logout");
      if (control && (keys !== "action" || !["pause","resume"].includes(payload.action))) throw Error("Invalid command");
    }

    const tried = new Set();
    let readOnly;
    for (const fresh of [false,true]) {
      const current = await lookup(fresh);
      init.signal?.throwIfAborted();
      const roles = ["primary","standby"].filter(role => current?.[role] && !tried.has(current[role]));
      const result = await firstAvailable(roles, init.signal, async (role, signal) => {
        const url = current?.[role];
        tried.add(url);
        const health = login || logout;
        const found = await read(url,role,health ? "/api/health" : path,health ? null : token,signal);
        if (!found.expired && control && !found.data.can_control) {
          if (!write) readOnly = found.data;
          throw Error("Read-only relay");
        }
        return {role, url, found};
      });
      if (!result) continue;
      init.signal?.throwIfAborted();
      const {role, url, found} = result;
      if (found.expired) return unauthorized(token);
      if (!write) {
        if (path === "/api/status") onStatusRoute(role);
        return Response.json(found.data);
      }
      return sendOnce(url,role,path,payload,token,init.signal);
    }
    if (readOnly) return Response.json(readOnly);
    // A published empty manifest revokes both old addresses. Recheck the raw
    // branch soon, even if the secondary API has exhausted its anonymous quota.
    nextAttempt.set(false, Math.min(nextAttempt.get(false), Date.now() + 5000));
    if (path === "/api/status") onStatusRoute(null);
    throw Error("暂时连不上本机看板，请稍后重试。");
  };
}
