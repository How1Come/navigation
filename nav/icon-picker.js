// Metadata and fonts come from the same Font Awesome Free release.
const libraryUrl = new URL("./vendor/fontawesome-6.4.0/icons.json", import.meta.url);
const pageSize = 30;
const styles = {fas: "实心", far: "线框", fab: "品牌"};
const keywords = {
  文件夹: "folder", 星星: "star", 书籍: "book", 阅读: "book", 音乐: "music", 电影: "film",
  视频: "video", 代码: "code", 购物: "shopping", 教育: "school", 数据: "chart", 摄影: "camera",
  美食: "food", 旅行: "travel", 工作: "work", 游戏: "game", 心: "heart", 图片: "image", 工具: "tool",
  搜索: "search", 网站: "globe", 安全: "shield", 用户: "user", 论坛: "comments", 聊天: "chat",
};

export function setupIconPicker(form) {
  const get = selector => form.querySelector(selector);
  const panel = get(".icon-picker");
  const field = get("#newCategoryIcon");
  const query = get(".icon-query");
  const topic = get(".icon-topic");
  const style = get(".icon-style");
  const grid = get(".icon-grid");
  const count = get(".icon-count");
  const prev = get(".icon-prev");
  const next = get(".icon-next");
  let icons;
  let loading = false;
  let page = 0;

  function select(icon, label) {
    field.value = icon;
    get("summary i").className = icon;
    get("summary span").textContent = label;
  }

  function render() {
    if (!icons) return;
    const term = query.value.trim().toLowerCase();
    const search = keywords[term] || term;
    const matches = icons.filter(([prefix, name, label, terms, topics]) =>
      (!topic.value || topics.includes(topic.value)) &&
      (!style.value || style.value === prefix) &&
      (!search || (name + " " + label + " " + terms).toLowerCase().includes(search)));
    const pages = Math.ceil(matches.length / pageSize);
    page = Math.max(0, Math.min(page, pages - 1));
    grid.replaceChildren(...matches.slice(page * pageSize, (page + 1) * pageSize).map(([prefix, name, label]) => {
      const item = document.createElement("button");
      item.type = "button";
      item.dataset.value = prefix + " fa-" + name;
      item.dataset.label = label;
      item.title = label + " · " + styles[prefix];
      item.setAttribute("aria-label", item.title);
      item.setAttribute("aria-pressed", String(item.dataset.value === field.value));
      const glyph = document.createElement("i");
      glyph.className = item.dataset.value;
      glyph.setAttribute("aria-hidden", "true");
      item.append(glyph);
      return item;
    }));
    count.textContent = pages ? matches.length + " 个 · " + (page + 1) + " / " + pages : "没有匹配的图标";
    prev.disabled = page === 0;
    next.disabled = page + 1 >= pages;
  }

  panel.addEventListener("toggle", async () => {
    if (!panel.open || loading) return;
    if (icons) { render(); return; }
    loading = true;
    count.textContent = "正在加载图标…";
    prev.disabled = next.disabled = true;
    try {
      const response = await fetch(libraryUrl);
      if (!response.ok) throw new Error();
      icons = await response.json();
      const topics = [...new Set(icons.flatMap(row => row[4]))].sort((a, b) => a.localeCompare(b, "zh"));
      topic.append(...topics.map(label => new Option(label, label)));
      render();
    } catch {
      count.textContent = "图标未加载，收起后重新打开可重试。";
    } finally { loading = false; }
  });
  query.addEventListener("keydown", e => { if (e.key === "Enter") e.preventDefault(); });
  query.addEventListener("input", () => { page = 0; render(); });
  topic.addEventListener("change", () => { page = 0; render(); });
  style.addEventListener("change", () => { page = 0; render(); });
  prev.addEventListener("click", () => { page--; render(); });
  next.addEventListener("click", () => { page++; render(); });
  grid.addEventListener("click", e => {
    const item = e.target.closest("button");
    if (!item) return;
    select(item.dataset.value, item.dataset.label);
    panel.open = false;
    get("summary").focus();
  });
  form.addEventListener("reset", () => {
    page = 0;
    panel.open = false;
    select("fas fa-folder", "Folder");
  });
}
