export const bookmark = "https://zhangtao-sjtu.github.io/aqmj-training-dashboard/";
const rawManifest = "https://raw.githubusercontent.com/ZhangTao-SJTU/aqmj-training-dashboard/routes/routes.json";
const apiManifest = "https://api.github.com/repos/ZhangTao-SJTU/aqmj-training-dashboard/contents/routes.json?ref=routes";
const mainHost = /^[a-z0-9-]+\.trycloudflare\.com$/;
const standbyHost = /^(?:[a-z0-9-]+\.)+(?:pinggy(?:-free)?\.link|pinggy\.online|pinggy\.io|lhr\.life|localhost\.run)$/;
const cacheKey = "aqmj-training-dashboard:routes:v1";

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

export function createDashboardFetch({ fetcher = globalThis.fetch.bind(globalThis), storage, initialRoutes, onStatusRoute = () => {} } = {}) {
  let routes, published = 0, rawAttempt = -Infinity, apiAttempt = -Infinity, rawPending, apiPending;
  let apiRead = -Infinity;
  try {
    const cached = JSON.parse(storage?.getItem(cacheKey));
    if (Date.now() - cached.saved < 24 * 60 * 60 * 1000) {
      routes = validRoutes(cached.routes);
      published = Number(cached.published) || 0;
    }
  } catch {}
  if (!routes && initialRoutes) routes = validRoutes(initialRoutes);

  function remember(data, viaAPI) {
    const validated = validRoutes(data);
    const stamp = Date.parse(data.updated_at) || 0;
    if (routes && ((stamp && stamp < published) || (!viaAPI && !stamp && Date.now() - apiRead < 120000))) return routes;
    routes = validated;
    published = stamp;
    if (viaAPI) apiRead = Date.now();
    try { storage?.setItem(cacheKey, JSON.stringify({ routes, published, saved: Date.now() })); } catch {}
    return routes;
  }

  // Browsers on the same page share lookups across simultaneous control/status refreshes.
  async function lookup(viaAPI) {
    const now = Date.now();
    if (viaAPI && apiPending) return apiPending;
    if (!viaAPI && rawPending) return rawPending;
    if (now - (viaAPI ? apiAttempt : rawAttempt) < (viaAPI ? 120000 : 45000)) return routes;
    const task = async () => {
      const response = await fetcher(viaAPI ? apiManifest + "&v=" + Math.floor(now / 120000) : rawManifest,
        { mode: "cors", credentials: "omit", redirect: "error", signal: timeout(3200),
          cache: viaAPI ? "no-store" : "default",
          headers: viaAPI ? { Accept: "application/vnd.github.raw+json" } : {} });
      if (!response.ok) throw Error("Manifest unavailable");
      const manifest = await response.json();
      return remember(manifest, viaAPI);
    };
    if (viaAPI) {
      apiAttempt = now;
      apiPending = task().catch(() => routes).finally(() => { apiPending = null; });
      return apiPending;
    }
    rawAttempt = now;
    rawPending = task().catch(() => routes).finally(() => { rawPending = null; });
    return rawPending;
  }

  async function read(url, role, path, parent) {
    const res = await fetcher(url + path, { mode: "cors", credentials: "omit", redirect: "error", cache: "no-store",
      signal: timeout(role === "primary" ? 3200 : 3900, parent),
      headers: role === "standby" ? { "X-Pinggy-No-Screen": "1" } : {} });
    if (!res.ok) throw Error("Tunnel unavailable");
    const data = await res.json();
    const valid = path === "/api/local-control" ? isControl(data) :
      typeof data?.as_of === "string" && Array.isArray(data.pipeline?.steps);
    if (!valid) throw Error("Invalid dashboard data");
    return data;
  }

  return async function dashboardFetch(path, init = {}) {
    const method = (init.method || "GET").toUpperCase();
    if (path === "/api/public-access" && method === "GET") return Response.json({ url: bookmark });
    const write = method === "POST" && path === "/api/local-control";
    if (!["/api/status","/api/local-control"].includes(path) || (!write && method !== "GET"))
      throw Error("Unexpected dashboard request");
    let payload;
    if (write) {
      payload = JSON.parse(init.body);
      if (!["pause","resume"].includes(payload?.action) || Object.keys(payload).length !== 1) throw Error("Invalid command");
    }

    const tried = new Set();
    let readOnly;
    async function attempt(current) {
      for (const role of ["primary","standby"]) {
        const url = current?.[role];
        if (!url || tried.has(url)) continue;
        tried.add(url);
        init.signal?.throwIfAborted();
        let info;
        try { info = await read(url, role, path, init.signal); } catch { continue; }
        if (path === "/api/local-control" && !info.can_control) {
          if (!write) readOnly = info;
          continue;
        }
        if (!write) {
          if (path === "/api/status") onStatusRoute(role);
          return Response.json(info);
        }
        // After this point the command may have been accepted. A lost reply must not trigger a second POST.
        init.signal?.throwIfAborted();
        const headers = { "Content-Type": "application/json", "X-AQMJ-Control": "1" };
        if (role === "standby") headers["X-Pinggy-No-Screen"] = "1";
        try {
          const response = await fetcher(url + path, { method: "POST", mode: "cors", credentials: "omit",
            redirect: "error", headers, body: JSON.stringify({ action: payload.action }), signal: timeout(7000, init.signal) });
          const receipt = await response.json();
          if (response.ok && !isControl(receipt)) throw Error();
          return Response.json(receipt, { status: response.status });
        } catch {
          return Response.json({ error: "控制请求的结果尚未确认，请刷新后查看实际状态。" }, { status: 502 });
        }
      }
    }
    // The saved URLs can work immediately even if raw.githubusercontent.com responds slowly.
    const raw = lookup(false);
    let result = await attempt(routes);
    if (!result) result = await attempt(await raw);
    if (!result) result = await attempt(await lookup(true));
    if (result) return result;
    if (readOnly) return Response.json(readOnly);
    if (path === "/api/status") onStatusRoute(null);
    throw Error("暂时连不上本机看板，页面将自动重试。");
  };
}
