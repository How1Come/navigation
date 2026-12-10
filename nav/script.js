import { createCatalog } from "./catalog.js?v=20261210-2";
import { startOpening } from "./opening.js?v=20261210-3";

const apiBase = new URL("./api", import.meta.url).href;
const byId = (id) => document.getElementById(id);
const entry = byId("entryScreen");
const gate = byId("passwordGate");
const directory = byId("directory");
const login = byId("loginModal");
const menu = byId("sidebarIcon");
const mobile = matchMedia("(max-width: 768px)");
const catalog = createCatalog({ onCategorySelected: () => setMenu(false) });

let visitorToken = "";
let adminToken = "";
let editor;
let sessionVersion = 0;
let loginAttempt = 0;

async function request(path, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(apiBase + path, {
    method, headers, cache: "no-store", credentials: "omit",
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    const error = new Error("请求失败，请稍后重试。");
    error.status = response.status;
    if (response.status === 400 || response.status === 413 || response.status === 422) {
      const detail = await response.json().catch(() => null);
      if (typeof detail?.error === "string") error.message = detail.error;
    }
    throw error;
  }
  return response.json();
}

async function readCatalog(token) {
  const data = await request("/sites", { token });
  if (!Array.isArray(data.sites) || !Array.isArray(data.categories) || !Number.isSafeInteger(data.revision)) {
    throw new Error("导航数据暂时无法读取。");
  }
  return data;
}

async function authenticate(path, body) {
  const data = await request(path, { method: "POST", body });
  if (typeof data.token !== "string" || !data.token) throw new Error("登录服务暂时无法使用。");
  return data.token;
}

function setMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
  document.querySelector(".header-nav").classList.toggle("open", open);
}

function showGate(message = "") {
  gate.hidden = false;
  entry.hidden = false;
  directory.hidden = true;
  byId("gateError").textContent = message;
  byId("passwordInput").focus();
}

function toggleRegion(button, region, title, symbols) {
  function setExpanded(expanded) {
    region.hidden = !expanded;
    button.setAttribute("aria-expanded", String(expanded));
    button.setAttribute("aria-label", (expanded ? "收起" : "展开") + title);
    button.textContent = expanded ? symbols[0] : symbols[1];
  }
  button.addEventListener("click", () => setExpanded(region.hidden));
  mobile.addEventListener("change", () => {
    if (mobile.matches) setExpanded(true);
    setMenu(false);
  });
}

menu.addEventListener("click", () => setMenu(menu.getAttribute("aria-expanded") !== "true"));
document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !directory.hidden && !event.ctrlKey && !event.metaKey && !event.altKey
      && !event.target.closest("input, textarea, select, [contenteditable], dialog")) {
    event.preventDefault();
    byId("siteSearch").focus();
  }
  if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
    setMenu(false);
    menu.focus();
  }
});
toggleRegion(byId("foldHeaderBtn"), document.querySelector(".site-header"), "页头", ["⌃", "⌄"]);
toggleRegion(byId("foldSidebarBtn"), byId("sidebar"), "分类", ["‹", "›"]);

function messageFor(error, invalidCredentials) {
  if (error.status === 401 || error.status === 403) return invalidCredentials;
  if (error.status === 429) return "尝试次数过多，请稍后再试。";
  return "暂时无法连接到导航服务，请重试。";
}

byId("passwordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = byId("submitBtn");
  if (submit.disabled) return;
  submit.disabled = true;
  byId("gateError").textContent = "";
  try {
    const token = await authenticate("/visit", { password: byId("passwordInput").value });
    const data = await readCatalog(token);
    catalog.setCatalog(data);
    visitorToken = token;
    loadDirectoryIcons();
    byId("passwordForm").reset();
    entry.hidden = true;
    directory.hidden = false;
    byId("catalogTitle").focus();
  } catch (error) {
    showGate(messageFor(error, "通行码不正确。"));
  } finally {
    submit.disabled = false;
  }
});

function loadDirectoryIcons() {
  if (document.getElementById("directoryIcons")) return;
  const stylesheet = document.createElement("link");
  stylesheet.id = "directoryIcons";
  stylesheet.rel = "stylesheet";
  stylesheet.href = "./vendor/fontawesome-6.4.0/css/all.min.css";
  document.head.append(stylesheet);
}

function openLogin() {
  byId("loginError").textContent = "";
  login.showModal();
  byId("username").focus();
}

byId("loginToggle").addEventListener("click", () => {
  setMenu(false);
  if (adminToken) editor.open();
  else openLogin();
});
for (const dialog of [login, byId("adminModal")]) {
  dialog.querySelector(".close-btn").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog === login) byId("loginForm").reset();
    if (!directory.hidden && !document.querySelector("dialog[open]")) {
      (mobile.matches ? menu : byId("loginToggle")).focus();
    }
  });
}

async function leaveAdmin() {
  const token = adminToken;
  ++sessionVersion;
  adminToken = "";
  editor?.clear();
  catalog.clear();
  byId("loginToggle").textContent = "管理员登录";
  if (token) request("/logout", { method: "POST", token }).catch(() => {});
  // Remove the privileged DOM before refreshing the visitor projection.
  directory.hidden = true;
  try {
    const data = await readCatalog(visitorToken);
    catalog.setCatalog(data);
    directory.hidden = false;
    byId("catalogTitle").focus();
  } catch {
    visitorToken = "";
    showGate("请重新输入通行码。");
  }
}

async function withAdmin(operation) {
  const version = sessionVersion;
  const token = adminToken;
  if (!token) throw new Error("请重新登录。");
  try {
    const result = await operation(token);
    if (sessionVersion !== version) throw new Error("管理会话已结束。");
    return result;
  } catch (error) {
    if (error.status === 401 && sessionVersion === version) await leaveAdmin();
    throw error;
  }
}

byId("exitAdminBtn").addEventListener("click", leaveAdmin);
byId("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = byId("loginBtn");
  if (submit.disabled) return;
  submit.disabled = true;
  byId("loginError").textContent = "";
  const attempt = ++loginAttempt;
  try {
    const token = await authenticate("/auth", { username: byId("username").value.trim(), password: byId("password").value });
    const [data, { createEditor }] = await Promise.all([readCatalog(token), import("./editor.js?v=20261210-2")]);
    if (!login.open || loginAttempt !== attempt) return;
    editor ??= createEditor({
      catalog,
      save: (body) => withAdmin((token) => request("/sites", { method: "POST", token, body })),
      findCover: (url) => withAdmin((token) => request("/cover", { method: "POST", token, body: {url} })),
      reload: () => withAdmin(readCatalog),
    });
    adminToken = token;
    catalog.setAdmin(true);
    catalog.setCatalog(data);
    byId("loginToggle").textContent = "网站管理";
    login.close();
    editor.open();
  } catch (error) {
    byId("loginError").textContent = messageFor(error, "用户名或密码不正确。");
  } finally {
    submit.disabled = false;
  }
});
login.addEventListener("close", () => { ++loginAttempt; });

const themes = {hutao: "胡桃 · 烛火", raiden: "雷电 · 鸣紫"};
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const other = theme === "hutao" ? "raiden" : "hutao";
  for (const button of document.querySelectorAll("[data-theme-switch]")) {
    button.textContent = "切换至" + themes[other];
  }
  catalog.updateControls();
}
let savedTheme;
try { savedTheme = localStorage.getItem("nav-theme"); } catch {}
const openingClip = Object.hasOwn(themes, savedTheme) ? savedTheme : (Math.random() < 0.5 ? "hutao" : "raiden");
applyTheme(openingClip);
for (const button of document.querySelectorAll("[data-theme-switch]")) {
  button.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "hutao" ? "raiden" : "hutao";
    applyTheme(next);
    if (mobile.matches && menu.getAttribute("aria-expanded") === "true") {
      setMenu(false);
      menu.focus();
    }
    try { localStorage.setItem("nav-theme", next); } catch {}
  });
}
startOpening(() => showGate(), openingClip);
