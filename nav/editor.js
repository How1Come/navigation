import { setupIconPicker } from "./icon-picker.js?v=20261210-1";
import {coverUrl, MAX_BODY_BYTES, siteUrl} from "./catalog.js?v=20261210-2";

const byId = (id) => document.getElementById(id);
const imageType = /^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|x-icon)$/i;

function button(id, text, className) {
  const node = document.createElement("button");
  node.type = "button";
  node.id = id;
  node.textContent = text;
  node.className = className;
  return node;
}

function showImage(container, value, alt) {
  container.replaceChildren();
  const src = coverUrl(value);
  container.hidden = !src;
  if (src) {
    const img = document.createElement("img");
    img.alt = alt;
    img.referrerPolicy = "no-referrer";
    img.src = src;
    container.append(img);
  }
}

function options(select, items, prompt) {
  const current = select.value;
  const nodes = items.map(item => new Option(item.label ?? item.name, item.id));
  if (prompt) nodes.unshift(new Option(prompt, ""));
  select.replaceChildren(...nodes);
  if (items.some(item => item.id === current)) select.value = current;
}

function categoryForm() {
  const form = document.createElement("form");
  form.id = "categoryForm";
  form.className = "category-form";
  form.hidden = true;
  // This template contains only literal UI labels.
  form.innerHTML = `
    <h4>添加新分类</h4>
    <label for="newCategoryName">分类名称</label>
    <input id="newCategoryName" required maxlength="200">
    <input id="newCategoryIcon" type="hidden" value="fas fa-folder">
    <details class="icon-picker">
      <summary>分类图标 <i class="fas fa-folder" aria-hidden="true"></i> <span>Folder</span></summary>
      <label>搜索图标<input type="search" class="icon-query" placeholder="音乐、music、GitHub…"></label>
      <label>图标主题<select class="icon-topic"><option value="">全部主题</option></select></label>
      <label>图标样式<select class="icon-style"><option value="">全部</option><option value="fas">实心</option><option value="far">线框</option><option value="fab">品牌</option></select></label>
      <div class="icon-grid" role="group" aria-label="选择分类图标"></div>
      <div class="icon-pages">
        <button type="button" class="btn secondary-btn icon-prev">上一页</button>
        <small class="icon-count" role="status"></small>
        <button type="button" class="btn secondary-btn icon-next">下一页</button>
      </div>
      <a class="icon-library" href="https://fontawesome.com/v6/search?o=r&amp;m=free" target="_blank" rel="noopener noreferrer">Font Awesome Free 6.4 ↗</a>
    </details>
    <div class="category-form__actions">
      <button type="submit" class="btn primary-btn" id="confirmCategoryBtn">保存分类</button>
      <button type="button" class="btn secondary-btn" id="cancelCategoryBtn">取消</button>
    </div>`;
  setupIconPicker(form);
  return form;
}

const siteLabels = {
  url: "网站链接", name: "网站名称", description: "网站描述", category: "网站分类",
  imageUrl: "普通封面", specialImageUrl: "特殊封面", isRestricted: "限制访问",
};

function formRecord(fields) {
  const record = {};
  for (const key of Object.keys(siteLabels)) {
    record[key] = key === "isRestricted" ? fields[key].checked : fields[key].value.trim();
  }
  return record;
}

function siteFields(edit) {
  const field = (suffix) => byId((edit ? "editSite" : "site") + suffix);
  return {
    form: byId(edit ? "editSiteForm" : "addSiteForm"),
    url: field("Url"),
    name: field("Name"),
    description: field("Description"),
    category: field("Category"),
    imageUrl: field("Image"),
    specialImageUrl: field("SpecialImage"),
    isRestricted: byId(edit ? "editIsRestricted" : "isRestricted"),
  };
}

export function createEditor({catalog, save, reload, findCover}) {
  const modal = byId("adminModal");
  const tabs = modal.querySelector(".tabs");
  const add = siteFields(false);
  const edit = siteFields(true);
  const editSelect = byId("editSiteSelect");
  const removeSelect = byId("removeSiteSelect");
  const removePreview = byId("removeSitePreview");
  const banner = document.createElement("div");
  banner.className = "editor-feedback";
  const status = document.createElement("p");
  status.id = "editorStatus";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const refreshButton = button("reloadCatalogBtn", "重新加载最新数据", "btn secondary-btn");
  refreshButton.hidden = true;
  banner.append(status, refreshButton);
  const editConflicts = document.createElement("section");
  editConflicts.id = "editConflicts";
  edit.form.before(editConflicts);
  const newCategory = categoryForm();
  tabs.before(banner, newCategory);
  let categoryTarget = add;
  let editBaseline;
  const unresolved = new Set();
  const createDrafts = {
    sites: {panel: add.form, fields: () => formRecord(add)},
    categories: {panel: newCategory, fields: () => ({
      label: byId("newCategoryName").value.trim(), icon: byId("newCategoryIcon").value.trim() || "fas fa-folder",
    })},
  };
  for (const draft of Object.values(createDrafts)) {
    draft.notice = document.createElement("section");
    draft.notice.className = "create-recovery";
    draft.panel.prepend(draft.notice);
  }
  let busy = false;
  let conflict = false;
  let session = 0;
  let disabledForRequest = [];
  const readers = new Map();
  const previews = new Map();

  function message(text, error = false, canReload = conflict) {
    status.textContent = text;
    banner.classList.toggle("error", error);
    refreshButton.hidden = !canReload;
  }

  function setBusy(value) {
    busy = value;
    modal.setAttribute("aria-busy", String(value));
    if (value) {
      disabledForRequest = [...modal.querySelectorAll("button, input, select, textarea")].filter(
        control => !control.disabled && control.id !== "exitAdminBtn" && !control.matches(".close-btn")
      );
      for (const control of disabledForRequest) control.disabled = true;
    } else {
      for (const control of disabledForRequest) control.disabled = false;
      disabledForRequest = [];
    }
  }

  function updateSelectors() {
    const {sites, categories} = catalog.data;
    for (const select of [add.category, edit.category]) options(select, categories);
    for (const select of [editSelect, removeSelect]) options(select, sites, "选择网站…");
    updateRemovePreview();
  }

  function stopReading(field) {
    const reader = readers.get(field);
    if (reader) {
      readers.delete(field);
      reader.abort();
    }
  }

  function setCover(field, value) {
    stopReading(field);
    field.value = value || "";
    field.setCustomValidity("");
    showImage(previews.get(field), field.value, "封面预览");
  }

  const coverStatus = byId("coverStatus");
  const coverHint = coverStatus.textContent;
  let coverVersion = 0;
  let checkedUrl = "";
  let foundCover = "";
  let pendingCover;

  function cancelLookup() {
    coverVersion++;
    pendingCover = undefined;
    foundCover = "";
    coverStatus.textContent = coverHint;
  }

  function canDisplay(src, timeout) {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    return new Promise(resolve => {
      function finish(ok) {
        clearTimeout(timer);
        img.onload = img.onerror = null;
        img.removeAttribute("src");
        resolve(ok);
      }
      const timer = setTimeout(() => finish(false), timeout);
      img.onload = () => finish(img.naturalWidth > 1 && img.naturalHeight > 1);
      img.onerror = () => finish(false);
      img.src = src;
    });
  }

  function lookupCover(retry = false) {
    const url = siteUrl(add.url.value.trim());
    if (!url || !catalog.isAdmin || busy || readers.has(add.imageUrl)) return;
    if (!retry && (add.imageUrl.value || checkedUrl === url)) return pendingCover;
    const version = ++coverVersion;
    const original = add.imageUrl.value;
    checkedUrl = url;
    coverStatus.textContent = "正在查找网页公布的封面…";
    const current = () => version === coverVersion && original === add.imageUrl.value &&
      url === siteUrl(add.url.value.trim()) && catalog.isAdmin && !readers.has(add.imageUrl);
    pendingCover = (async () => {
      try {
        const {images = []} = await findCover(url);
        const deadline = Date.now() + 6000;
        for (const src of images) {
          if (!current() || Date.now() >= deadline) break;
          if (siteUrl(src) && await canDisplay(src, Math.min(3000, deadline - Date.now())) && current()) {
            setCover(add.imageUrl, src);
            foundCover = src;
            coverStatus.textContent = "已找到网站封面，可预览或更换。";
            return;
          }
        }
        if (current()) coverStatus.textContent = "没有找到可显示的网页封面。可上传图片或直接保存。";
      } catch {
        if (current()) coverStatus.textContent = "暂时无法读取网页封面，可重试或直接保存。";
      } finally {
        if (version === coverVersion) pendingCover = undefined;
      }
    })();
    return pendingCover;
  }

  add.url.addEventListener("input", event => {
    if (foundCover && add.imageUrl.value === foundCover) setCover(add.imageUrl, "");
    cancelLookup();
    checkedUrl = "";
    if (event.inputType === "insertFromPaste") lookupCover();
  });
  add.url.addEventListener("change", () => lookupCover());
  add.imageUrl.addEventListener("input", cancelLookup);
  byId("findSiteCover").addEventListener("click", () => {
    if (siteUrl(add.url.value.trim())) lookupCover(true);
    else coverStatus.textContent = "请先填写有效的网站链接。";
  });

  function resetForm(fields) {
    if (fields === add) { cancelLookup(); checkedUrl = ""; }
    fields.form.reset();
    fields.name.setCustomValidity("");
    fields.url.setCustomValidity("");
    setCover(fields.imageUrl, "");
    setCover(fields.specialImageUrl, "");
  }

  function setEditField(key, value) {
    if (key === "isRestricted") edit[key].checked = Boolean(value);
    else if (previews.has(edit[key])) setCover(edit[key], value);
    else edit[key].value = value ?? "";
  }

  function populateEdit() {
    resetForm(edit);
    unresolved.clear();
    editConflicts.replaceChildren();
    editBaseline = catalog.data?.sites.find(item => item.id === editSelect.value);
    if (editBaseline) {
      for (const key of Object.keys(siteLabels)) setEditField(key, editBaseline[key]);
    }
  }

  function serverField(key, value) {
    const row = document.createElement("div");
    const label = document.createElement("strong");
    label.textContent = (siteLabels[key] || (key === "icon" ? "图标" : "分类名称")) + "（服务器）：";
    row.append(label);
    if (typeof value === "string" && /^data:image\//i.test(value)) {
      const preview = document.createElement("div");
      preview.className = "image-preview";
      showImage(preview, value, "服务器保存的封面");
      row.append(preview);
    } else {
      let display = value;
      if (key === "isRestricted") display = value ? "是" : "否";
      if (key === "category") display = catalog.data.categories.find(c => c.id === value)?.label || value;
      row.append(document.createTextNode(display || "（空）"));
    }
    return row;
  }

  function renderConflicts() {
    editConflicts.replaceChildren();
    for (const key of unresolved) {
      const row = serverField(key, editBaseline[key]);
      for (const [choice, text] of [["local", "保留我的修改"], ["server", "使用服务器值"]]) {
        const select = button("resolve-" + key + "-" + choice, text, "btn secondary-btn");
        select.addEventListener("click", () => {
          if (choice === "server") setEditField(key, editBaseline[key]);
          unresolved.delete(key);
          renderConflicts();
        });
        row.append(select);
      }
      editConflicts.append(row);
    }
  }

  function rebaseEdit(draft) {
    if (!editBaseline) return "";
    const latest = catalog.data.sites.find(site => site.id === editBaseline.id);
    if (!latest) {
      unresolved.clear();
      editConflicts.textContent = "这个网站已在服务器上删除。草稿已保留。";
      return editConflicts.textContent;
    }
    editSelect.value = latest.id;
    for (const key of Object.keys(siteLabels)) {
      const before = editBaseline[key] ?? "";
      const remote = latest[key] ?? "";
      const local = draft[key];
      if (local === remote) unresolved.delete(key);
      else if (local !== before && remote !== before) unresolved.add(key);
      // Leave a locally modified value in the form. Adopt a remote change to an untouched field.
      setEditField(key, local === before && !unresolved.has(key) ? remote : local);
    }
    editBaseline = latest;
    renderConflicts();
    return unresolved.size ? "同一字段有多处修改，请选择要保留的值。" : "";
  }

  function finishCreate(collection) {
    const draft = createDrafts[collection];
    if (collection === "sites") resetForm(add);
    else {
      categoryTarget.category.value = draft.id;
      newCategory.reset();
      newCategory.hidden = true;
    }
    draft.id = null;
    draft.notice.replaceChildren();
  }

  function reconcileCreate(collection) {
    const draft = createDrafts[collection];
    const existing = catalog.data[collection].find(item => item.id === draft.id);
    if (!existing) {
      draft.notice.replaceChildren();
      return "";
    }
    const differences = Object.entries(draft.fields()).filter(([key, value]) => value !== (existing[key] ?? ""));
    if (!differences.length) {
      finishCreate(collection);
      return collection === "sites" ? "服务器已确认添加的网站。" : "服务器已确认添加的分类。";
    }
    // The stable ID exists but the server or the local draft changed in the meantime.
    const accept = button("accept-" + collection, "接受服务器记录并结束添加", "btn secondary-btn");
    accept.addEventListener("click", () => {
      finishCreate(collection);
      message("已使用服务器保存的记录。");
    });
    draft.notice.replaceChildren(...differences.map(([key]) => serverField(key, existing[key])), accept);
    return "服务器已保存此记录，内容与添加草稿有差异。请核对服务器值。";
  }

  function updateRemovePreview() {
    removePreview.replaceChildren();
    const site = catalog.data?.sites.find(item => item.id === removeSelect.value);
    if (!site) return;
    const title = document.createElement("strong");
    title.textContent = site.name;
    const details = document.createElement("p");
    details.textContent = site.description;
    const url = document.createElement("p");
    url.textContent = site.url;
    const category = document.createElement("p");
    category.textContent = (catalog.data.categories.find(item => item.id === site.category)?.label || "") +
      (site.isRestricted ? " · 限制访问" : "");
    const cover = document.createElement("div");
    cover.className = "image-preview";
    showImage(cover, site.imageUrl, "网站封面");
    removePreview.append(cover, title, details, url, category);
  }

  function allowWrite() {
    if (busy || !catalog.isAdmin || !catalog.data) return false;
    if (conflict) {
      message("数据已更新。请先重新加载，再确认并保存草稿。", true);
      return false;
    }
    if (readers.size) {
      message("正在读取封面，请稍后保存。");
      return false;
    }
    return true;
  }

  async function persist(changes, afterSave, successText) {
    if (!allowWrite()) return;
    const currentSession = session;
    const payload = {...catalog.data, ...changes};
    if (new Blob([JSON.stringify(payload)]).size > MAX_BODY_BYTES) {
      message("总数据超过 25 MiB。请缩小图片或使用图片链接后再保存。", true);
      return;
    }
    setBusy(true);
    message("正在保存…");
    try {
      const result = await save(payload);
      if (session !== currentSession || !catalog.isAdmin) return;
      if (!Number.isSafeInteger(result?.revision) || result.revision <= payload.revision) {
        throw new Error("未收到服务器的保存确认。");
      }
      catalog.setCatalog({...payload, revision: result.revision});
      updateSelectors();
      afterSave();
      message(successText);
    } catch (error) {
      if (session !== currentSession || !catalog.isAdmin) return;
      conflict = error.status === 409;
      message(conflict ? "数据已被更新。草稿已保留，请重新加载后核对并保存。" :
        (error.message || "保存失败，请重试。"), true, true);
    } finally {
      if (session === currentSession) setBusy(false);
    }
  }

  refreshButton.addEventListener("click", async () => {
    if (busy || !catalog.isAdmin) return;
    const currentSession = session;
    setBusy(true);
    message("正在加载…");
    try {
      const next = await reload();
      if (session !== currentSession || !catalog.isAdmin) return;
      const editDraft = formRecord(edit);
      const addCategory = add.category.value;
      catalog.setCatalog(next);
      updateSelectors();
      if (addCategory) add.category.value = addCategory;
      conflict = false;
      const notices = [rebaseEdit(editDraft), reconcileCreate("sites"), reconcileCreate("categories")].filter(Boolean);
      message(notices.join(" ") || "已加载最新数据。请核对草稿后再保存。");
    } catch (error) {
      if (session === currentSession && catalog.isAdmin) message(error.message || "加载失败，请重试。", true, true);
    } finally {
      if (session === currentSession) setBusy(false);
    }
  });

  function switchTab(name) {
    for (const tab of tabs.querySelectorAll("[data-tab]")) {
      const active = name === tab.dataset.tab;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-pressed", String(active));
      const panel = byId(tab.dataset.tab + "Tab");
      panel.style.removeProperty("display");
      panel.hidden = !active;
    }
  }
  tabs.addEventListener("click", event => {
    const tab = event.target.closest("button[data-tab]");
    if (tab) switchTab(tab.dataset.tab);
  });
  editSelect.addEventListener("change", populateEdit);
  removeSelect.addEventListener("change", updateRemovePreview);

  function bindUpload(fields, special, areaId, inputId, previewId) {
    const field = special ? fields.specialImageUrl : fields.imageUrl;
    const preview = byId(previewId);
    const area = byId(areaId);
    const picker = byId(inputId);
    previews.set(field, preview);
    picker.accept = "image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp,image/x-icon";
    area.tabIndex = 0;
    area.setAttribute("role", "button");
    area.setAttribute("aria-label", special ? "上传特殊封面" : "上传普通封面");
    area.addEventListener("click", event => {
      if (event.target !== picker && !busy && catalog.isAdmin) picker.click();
    });
    area.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (!busy && catalog.isAdmin) picker.click();
      }
    });
    function read(file) {
      if (!file || !catalog.isAdmin || busy) return;
      stopReading(field);
      // The base64 expansion and MIME prefix count toward the request limit.
      if (!imageType.test(file.type) || !file.size || 4 * Math.ceil(file.size / 3) + 64 > MAX_BODY_BYTES) {
        message("请选择有效的 PNG、JPEG、GIF、WebP、AVIF、BMP 或 ICO 图片。编码后的图片需小于 25 MiB。", true);
        return;
      }
      if (field === add.imageUrl) cancelLookup();
      const reader = new FileReader();
      readers.set(field, reader);
      reader.addEventListener("load", () => {
        if (readers.get(field) !== reader || !catalog.isAdmin) return;
        readers.delete(field);
        setCover(field, reader.result);
      });
      reader.addEventListener("error", () => {
        if (readers.get(field) === reader) {
          readers.delete(field);
          message("图片读取失败，请重新选择。", true);
        }
      });
      reader.readAsDataURL(file);
    }
    picker.addEventListener("change", () => { read(picker.files[0]); picker.value = ""; });
    for (const type of ["dragover", "dragleave", "drop"]) {
      area.addEventListener(type, event => {
        event.preventDefault();
        area.classList.toggle("active", type === "dragover");
        if (type === "drop") read(event.dataTransfer.files[0]);
      });
    }
    field.addEventListener("input", () => { stopReading(field); field.setCustomValidity(""); });
    field.addEventListener("change", () => showImage(preview, field.value.trim(), "封面预览"));
  }
  bindUpload(add, false, "dragArea", "fileInput", "imagePreview");
  bindUpload(add, true, "specialDragArea", "specialFileInput", "specialImagePreview");
  bindUpload(edit, false, "editDragArea", "editFileInput", "editImagePreview");
  bindUpload(edit, true, "editSpecialDragArea", "editSpecialFileInput", "editSpecialImagePreview");

  for (const fields of [add, edit]) {
    fields.name.maxLength = 200;
    fields.url.maxLength = 8192;
    fields.description.maxLength = 8000;
    fields.url.addEventListener("input", () => fields.url.setCustomValidity(""));
    fields.name.addEventListener("input", () => fields.name.setCustomValidity(""));
    fields.form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!allowWrite()) return;
      const editing = fields === edit;
      if (editing) {
        const latest = catalog.data.sites.find(site => site.id === editBaseline?.id);
        if (!latest) {
          message(editBaseline ? "这个网站已被删除。草稿已保留。" : "请选择要编辑的网站。", true);
          return;
        }
        if (latest !== editBaseline) rebaseEdit(formRecord(edit));
      }
      if (editing && unresolved.size) {
        message("请先解决此网站的字段冲突。", true);
        return;
      }
      if (!editing && createDrafts.sites.id) {
        const notice = reconcileCreate("sites");
        if (notice) { message(notice); return; }
      }
      fields.url.setCustomValidity(siteUrl(fields.url.value.trim()) ? "" : "请输入有效的 HTTP 或 HTTPS 链接。");
      fields.name.setCustomValidity(fields.name.value.trim() ? "" : "请输入网站名称。");
      for (const field of [fields.imageUrl, fields.specialImageUrl]) {
        const value = field.value.trim();
        field.setCustomValidity(!value || coverUrl(value) ? "" : "请输入有效的图片地址或上传图片。");
      }
      if (!fields.form.reportValidity()) return;
      if (!editing) {
        const lookup = lookupCover();
        if (lookup) {
          const version = coverVersion;
          await lookup;
          if (version !== coverVersion || !allowWrite() || !fields.form.reportValidity()) return;
        }
      }
      const values = formRecord(fields);
      let sites;
      if (editing) {
        const record = {...editBaseline};
        for (const [key, value] of Object.entries(values)) {
          if (value !== (editBaseline[key] ?? "")) record[key] = value;
        }
        sites = catalog.data.sites.map(site => site.id === record.id ? record : site);
      } else {
        createDrafts.sites.id ??= crypto.randomUUID();
        sites = [...catalog.data.sites, {id: createDrafts.sites.id, ...values}];
      }
      persist({sites}, () => editing ? populateEdit() : finishCreate("sites"), editing ? "网站已更新。" : "网站已添加。");
    });
  }

  byId("removeLinkBtn").addEventListener("click", () => {
    if (!allowWrite()) return;
    const site = catalog.data.sites.find(item => item.id === removeSelect.value);
    if (!site) { message("请选择要删除的网站。", true); return; }
    if (!window.confirm("确定删除“" + site.name + "”？")) return;
    const clearEdit = editSelect.value === site.id;
    persist({sites: catalog.data.sites.filter(item => item.id !== site.id)}, () => {
      if (clearEdit) populateEdit();
    }, "网站已删除。");
  });

  const labelInput = byId("newCategoryName");
  for (const [id, target] of [["addCategoryBtn", add], ["editAddCategoryBtn", edit]]) {
    byId(id).addEventListener("click", () => {
      categoryTarget = target;
      newCategory.hidden = false;
      labelInput.focus();
    });
  }
  byId("cancelCategoryBtn").addEventListener("click", () => {
    newCategory.hidden = true;
    categoryTarget.category.focus();
  });
  labelInput.addEventListener("input", () => labelInput.setCustomValidity(""));
  newCategory.addEventListener("submit", event => {
    event.preventDefault();
    if (!allowWrite()) return;
    const notice = reconcileCreate("categories");
    if (notice) { message(notice); return; }
    const {label, icon} = createDrafts.categories.fields();
    const exists = catalog.data.categories.some(item => item.label === label);
    labelInput.setCustomValidity(!label ? "请输入分类名称。" : exists ? "分类已存在。" : "");
    if (!newCategory.reportValidity()) return;
    createDrafts.categories.id ??= "custom-" + crypto.randomUUID();
    const category = {id: createDrafts.categories.id, label, icon};
    persist({categories: [...catalog.data.categories, category]}, () => finishCreate("categories"), "分类已保存。");
  });

  function clear() {
    session++;
    setBusy(false);
    conflict = false;
    editBaseline = null;
    unresolved.clear();
    editConflicts.replaceChildren();
    for (const draft of Object.values(createDrafts)) {
      draft.id = null;
      draft.notice.replaceChildren();
    }
    if (modal.open) modal.close();
    resetForm(add);
    resetForm(edit);
    for (const field of [editSelect, removeSelect, edit.category, add.category]) field.replaceChildren();
    for (const field of [edit.name, add.name, labelInput]) field.setCustomValidity("");
    removePreview.replaceChildren();
    newCategory.reset();
    newCategory.hidden = true;
    message("");
    switchTab("add");
  }

  return {
    open() {
      if (!catalog.isAdmin || !catalog.data) return;
      updateSelectors();
      if (!modal.open) modal.showModal();
    },
    clear,
  };
}
