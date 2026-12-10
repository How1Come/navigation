// The catalog lives only in memory, for the duration of the validated session.
export const MAX_BODY_BYTES = 25 * 1024 * 1024;
export const iconPattern = /^(?:fas|far|fab|fa-solid|fa-regular|fa-brands) fa-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const dataImage = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/i;

export function siteUrl(value) {
  if (typeof value !== "string" || value.length > 8192 || !/^https?:\/\//i.test(value) ||
      /[\\\u0000-\u001f\u007f]/.test(value)) return "";
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

export function coverUrl(value) {
  if (!value || typeof value !== "string" || value.length > MAX_BODY_BYTES) return "";
  if (/^data:/i.test(value)) return dataImage.test(value) ? value : "";
  if (/^https?:/i.test(value)) return siteUrl(value);
  if (value.length > 8192) return "";
  try {
    const path = decodeURIComponent(value);
    if (path.startsWith("//") || /[\\:#?%\u0000-\u001f\u007f]/.test(path) ||
        path.split("/").includes("..") || !/\.(?:png|jpe?g|webp|gif|avif|bmp|ico|svg)$/i.test(path)) return "";
    const url = new URL(value, document.baseURI);
    return url.origin === location.origin ? url.href : "";
  } catch {
    return "";
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function card(site, category, special) {
  const article = element("article", "box site-card");
  article.dataset.id = site.id;
  const link = document.createElement("a");
  const url = siteUrl(site.url);
  if (url) {
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  const cover = element("div", "box-image");
  const initial = element("span", "cover-initial", Array.from(site.name.trim())[0] || "✦");
  initial.setAttribute("aria-hidden", "true");
  cover.append(initial);
  const normalSrc = coverUrl(site.imageUrl);
  const specialSrc = special && coverUrl(site.specialImageUrl);
  const src = specialSrc || normalSrc;
  if (src) {
    cover.classList.toggle("special-cover", Boolean(specialSrc));
    const img = document.createElement("img");
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      cover.classList.remove("special-cover");
      if (normalSrc && img.getAttribute("src") !== normalSrc) {
        img.src = normalSrc;
      } else {
        img.remove();
        initial.hidden = false;
      }
    });
    img.addEventListener("load", () => {
      cover.classList.toggle("wide-cover", !cover.classList.contains("special-cover") && img.naturalWidth >= img.naturalHeight * 2.8);
    });
    img.src = src;
    initial.hidden = true;
    cover.append(img);
  }
  const content = element("div", "box-content");
  cover.append(element("span", "card-category", category));
  content.append(element("h2", "", site.name));
  if (site.description) content.append(element("p", "", site.description));
  if (url) {
    const host = element("span", "card-host", new URL(url).hostname);
    const arrow = element("span", "card-arrow", "↗");
    arrow.setAttribute("aria-hidden", "true");
    const footer = element("div", "card-footer");
    footer.append(host, arrow);
    content.append(footer);
  }
  link.append(cover, content);
  article.append(link);
  return article;
}

const allCategory = {id: "", label: "全部", icon: "fas fa-globe"};
const searchable = (text) => String(text || "").normalize("NFKC").toLocaleLowerCase();

export function createCatalog({onCategorySelected} = {}) {
  const byId = (id) => document.getElementById(id);
  const grid = byId("sitesContainer");
  const list = document.querySelector(".category-list");
  const search = byId("siteSearch");
  const empty = byId("catalogEmpty");
  const title = byId("catalogTitle");
  const count = byId("resultCount");
  const restrictedToggle = byId("toggleWarnBtn");
  const visuals = byId("visualsToggle");
  let data = null;
  let category = "";
  let admin = false;
  let showRestricted = false;
  let special = false;

  function renderGrid() {
    if (!data) {
      grid.replaceChildren();
      empty.hidden = true;
      if (count) count.textContent = "";
      if (title) title.textContent = "";
      return;
    }
    const labels = new Map(data.categories.map(({id, label}) => [id, label]));
    const query = searchable(search.value.trim());
    const matches = data.sites.filter(site => {
      if (site.isRestricted && !(admin && showRestricted)) return false;
      if (category && site.category !== category) return false;
      return !query || [site.name, site.description, site.url, labels.get(site.category)].some(
        field => searchable(field).includes(query)
      );
    });
    grid.replaceChildren(...matches.map(site => card(site, labels.get(site.category) || "", admin && special)));
    empty.hidden = matches.length > 0;
    empty.textContent = query ? "没有找到符合条件的网站。" : category ? "此分类暂无网站。" : "暂无网站。";
    if (count) count.textContent = matches.length + " 个网站";
    if (title) title.textContent = labels.get(category) || "全部网站";
  }

  function renderCategories() {
    list.replaceChildren();
    if (!data) return;
    if (!data.categories.some(item => item.id === category)) category = "";
    for (const item of [allCategory, ...data.categories]) {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.category = item.id;
      const icon = element("i", iconPattern.test(item.icon) ? item.icon : "fas fa-folder");
      icon.setAttribute("aria-hidden", "true");
      button.append(icon, element("span", "category-label", item.label));
      button.classList.toggle("active", item.id === category);
      button.setAttribute("aria-pressed", String(item.id === category));
      li.append(button);
      list.append(li);
    }
  }

  function updateControls() {
    restrictedToggle.disabled = !admin;
    restrictedToggle.setAttribute("aria-pressed", String(showRestricted));
    restrictedToggle.textContent = showRestricted ? "隐藏受限网站" : "显示受限网站";
    visuals.checked = special;
    visuals.disabled = !admin;
    const existing = byId("bgVideo");
    const glass = admin && (showRestricted || special);
    document.body.classList.toggle("special-visuals", glass);
    const play = glass && !motion.matches && !navigator.connection?.saveData;
    if (!play && existing) {
      existing.pause();
      existing.removeAttribute("src");
      existing.load();
      existing.remove();
    } else if (play) {
      const src = "bg_video/" + (document.documentElement.dataset.theme === "hutao" ? "hutao" : "raiden") + ".mp4";
      if (existing?.getAttribute("src") === src) return;
      const video = existing || document.createElement("video");
      video.id = "bgVideo";
      video.muted = true;
      video.loop = true;
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute("aria-hidden", "true");
      video.poster = src.replace(".mp4", ".webp");
      video.src = src;
      if (!existing) document.body.prepend(video);
      video.play().catch(() => {});
    }
  }

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  motion.addEventListener("change", updateControls);
  search.addEventListener("input", renderGrid);
  document.addEventListener("keydown", event => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (!data || !search.getClientRects().length || document.querySelector("dialog[open]")) return;
    if (event.target.closest("input, select, textarea, [contenteditable]")) return;
    event.preventDefault();
    search.focus();
  });
  list.addEventListener("click", event => {
    const selected = event.target.closest("button[data-category]");
    if (!data || !selected || !list.contains(selected)) return;
    category = selected.dataset.category;
    for (const button of list.querySelectorAll("button")) {
      const active = button === selected;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    renderGrid();
    onCategorySelected?.(category);
  });
  restrictedToggle.addEventListener("click", () => {
    if (!admin) return;
    showRestricted = !showRestricted;
    updateControls();
    renderGrid();
  });
  visuals.addEventListener("change", () => {
    special = admin && visuals.checked;
    updateControls();
    renderGrid();
  });

  function setAdmin(value) {
    admin = Boolean(value);
    if (!admin) {
      showRestricted = false;
      special = false;
      if (data) {
        const sites = data.sites.filter(site => !site.isRestricted).map(({specialImageUrl, ...site}) => site);
        data = {...data, sites};
      }
    }
    updateControls();
    renderGrid();
  }

  return {
    updateControls,
    get data() { return data; },
    get isAdmin() { return admin; },
    setAdmin,
    setCatalog(next) {
      if (!Array.isArray(next?.sites) || !Array.isArray(next?.categories) || !Number.isSafeInteger(next?.revision) || next.revision < 0) {
        throw new Error("网站数据格式错误，请重新加载。");
      }
      data = next;
      renderCategories();
      renderGrid();
    },
    clear() {
      data = null;
      category = "";
      search.value = "";
      setAdmin(false);
      renderCategories();
    },
  };
}
