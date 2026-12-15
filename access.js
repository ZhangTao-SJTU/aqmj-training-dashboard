import {createDashboardFetch} from "./routes.js?v=b0d4e9d278544021";

const screen = document.getElementById("access-screen");
const form = document.getElementById("access-form");
const field = document.getElementById("access-password");
const submit = document.getElementById("access-submit");
const message = document.getElementById("access-message");
const key = "aqmj-training-dashboard:tab-session";
let session = null, board = null, lifetime = null, expiryTimer, restoreTimer;
try {
  const saved = JSON.parse(sessionStorage.getItem(key));
  if (typeof saved?.token === "string" && saved.token && Date.now() < saved.until) session = saved;
  else sessionStorage.removeItem(key);
} catch {}

function lock(reason) {
  clearTimeout(expiryTimer);
  clearTimeout(restoreTimer);
  session = null;
  try { sessionStorage.removeItem(key); } catch {}
  lifetime?.abort();
  lifetime = null;
  board?.remove();
  board = null;
  field.value = "";
  screen.hidden = false;
  message.textContent = reason;
}

const request = createDashboardFetch({
  getToken: () => session?.token ?? null,
  onUnauthorized() { if (session) lock("登录已过期，请重新输入密码。"); },
  onStatusRoute(route) {
    const text = board?.querySelector("#connection-route");
    if (text) text.textContent = route === "primary" ? "当前线路 · 主线路"
      : route === "standby" ? "当前线路 · 备用线路" : "主、备线路暂时无法连接，等待自动重试。";
  }
});

function watchExpiry() {
  clearTimeout(expiryTimer);
  if (session) {
    const remaining = session.until - Date.now();
    if (remaining <= 0) lock("登录已过期，请重新输入密码。");
    else expiryTimer = setTimeout(watchExpiry, Math.min(remaining, 2147483647));
  }
}

async function openBoard(active) {
  const {mountDashboard} = await import("./ui.js?v=794aa9c4283ae025");
  if (session !== active || Date.now() >= active.until) {
    watchExpiry();
    return;
  }
  board = document.createElement("div");
  board.append(document.getElementById("board-template").content.cloneNode(true));
  screen.hidden = true;
  document.body.append(board);
  const controller = new AbortController();
  lifetime = controller;
  board.querySelector("#dashboard-logout").addEventListener("click", async () => {
    const revocation = request("/api/logout", {method:"POST", signal:AbortSignal.timeout(10000)});
    lock("已退出登录。");
    field.focus();
    // An offline browser can always clear its session immediately.
    await revocation.catch(() => {});
  }, {once:true});
  mountDashboard(board, (path, init = {}) => {
    const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    return request(path, {...init, signal});
  }, controller.signal);
}

async function restore() {
  const active = session;
  if (!active || board || submit.disabled) return;
  clearTimeout(restoreTimer);
  if (Date.now() >= active.until) return watchExpiry();
  submit.disabled = true;
  message.textContent = "正在验证登录状态…";
  try {
    const reply = await request("/api/local-control", {signal:AbortSignal.timeout(18000)});
    if (reply.status === 401) {
      if (session === active) lock("登录已过期，请重新输入密码。");
      return;
    }
    if (!reply.ok) throw Error();
    if (session === active) await openBoard(active);
  } catch {
    if (session === active && !board) {
      // Retry the existing session with a read only. Never retain a password
      // or replay a login, logout or training-control command after an outage.
      message.textContent = "暂时无法连接看板，15 秒后自动重试。";
      restoreTimer = setTimeout(restore, 15000);
    }
  } finally {
    submit.disabled = false;
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (submit.disabled || !field.value) return;
  clearTimeout(restoreTimer);
  submit.disabled = true;
  message.textContent = "正在验证…";
  try {
    const attempt = request("/api/login", {method:"POST", body:JSON.stringify({password:field.value}),
      signal:AbortSignal.timeout(20000)});
    field.value = "";
    const reply = await attempt;
    if (reply.status === 401 || reply.status === 429) {
      message.textContent = reply.status === 401 ? "密码错误，请重新输入。" : "尝试次数过多，请稍后再试。";
      field.focus();
      return;
    }
    if (!reply.ok) throw Error();
    const {token, expires_in:seconds} = await reply.json();
    if (typeof token !== "string" || !token || !Number.isSafeInteger(seconds) || seconds < 1) throw Error();
    session = {token, until:Date.now() + seconds * 1000};
    try { sessionStorage.setItem(key, JSON.stringify(session)); } catch {}
    watchExpiry();
    await openBoard(session);
  } catch {
    message.textContent = "暂时无法连接看板，请稍后重试。";
  } finally {
    submit.disabled = false;
  }
});

document.addEventListener("visibilitychange", () => { if (!document.hidden) watchExpiry(); });
window.addEventListener("pagehide", event => { if (event.persisted && board) board.hidden = true; });
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
submit.disabled = false;
watchExpiry();
if (session) void restore();
