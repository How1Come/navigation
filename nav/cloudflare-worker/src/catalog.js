export const MAX_CATALOG_BYTES = 25 * 1024 * 1024;

const DEFAULTS = [
  { id: "entertainment", label: "娱乐", icon: "fas fa-gamepad" },
  { id: "tools", label: "工具", icon: "fas fa-tools" },
  { id: "anime", label: "二次元", icon: "fas fa-heart" },
  { id: "ai-art", label: "AI画图", icon: "fas fa-paint-brush" },
];
const ALIASES = new Map([
  ["娱乐", "entertainment"], ["娛樂", "entertainment"], ["工具", "tools"], ["二次元", "anime"],
  ["ai画图", "ai-art"], ["ai畫圖", "ai-art"], ["ai绘图", "ai-art"], ["ai繪圖", "ai-art"],
  ...DEFAULTS.map(c => [c.id, c.id]),
]);

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function invalid(field, reason) {
  throw new ApiError(400, `${field}: ${reason}`);
}

function record(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(field, "expected an object");
  return value;
}

function string(value, field, maximum, required = true) {
  if (typeof value !== "string") invalid(field, "expected text");
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > maximum) invalid(field, "invalid text length");
  return trimmed;
}

function id(value, field) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) invalid(field, "invalid ID");
  return value;
}

function webUrl(value, field) {
  const url = string(value, field, 8192);
  let parsed;
  try { parsed = new URL(url); } catch { invalid(field, "expected an absolute HTTP(S) URL"); }
  if (!/^https?:\/\//i.test(url) || /[\\\u0000-\u001f\u007f]/.test(url) || parsed.username || parsed.password) {
    invalid(field, "expected HTTP(S) without embedded credentials");
  }
  return url;
}

function cover(value, field) {
  const url = string(value, field, MAX_CATALOG_BYTES, false);
  if (!url) return "";
  if (/^https?:/i.test(url)) return webUrl(url, field);
  if (/^data:/i.test(url)) {
    if (!/^data:image\/(?:png|jpe?g|webp|gif|avif|bmp|x-icon);base64,[a-z\d+/]+={0,2}$/i.test(url)) {
      invalid(field, "expected a base64 raster image");
    }
    return url;
  }
  let path;
  try { path = decodeURIComponent(url); } catch { invalid(field, "invalid image path"); }
  if (url.length > 8192 || path.startsWith("//") || /[\\:#?%\u0000-\u001f\u007f]/.test(path)
      || path.split("/").includes("..") || !/\.(?:png|jpe?g|webp|gif|avif|bmp|ico|svg)$/i.test(path)) {
    invalid(field, "expected an image path, a raster data URL, or HTTP(S)");
  }
  return url;
}

function category(value, i) {
  const field = `categories[${i}]`;
  record(value, field);
  const icon = string(value.icon, field + ".icon", 100);
  if (!/^(?:fas|far|fab|fa-solid|fa-regular|fa-brands) fa-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(icon)) {
    invalid(field + ".icon", "expected a Font Awesome icon such as fas fa-folder");
  }
  return { id: id(value.id, field + ".id"), label: string(value.label, field + ".label", 200), icon };
}

function site(value, i, categories) {
  const field = `sites[${i}]`;
  record(value, field);
  if (!categories.has(value.category)) invalid(field + ".category", "unknown category ID");
  if (typeof value.isRestricted !== "boolean") invalid(field + ".isRestricted", "expected true or false");
  const result = {
    id: id(value.id, field + ".id"), name: string(value.name, field + ".name", 200),
    url: webUrl(value.url, field + ".url"), description: string(value.description, field + ".description", 8000, false),
    category: value.category, imageUrl: cover(value.imageUrl, field + ".imageUrl"), isRestricted: value.isRestricted,
  };
  if (value.specialImageUrl !== undefined) {
    const special = cover(value.specialImageUrl, field + ".specialImageUrl");
    if (special) result.specialImageUrl = special;
  }
  return result;
}

function uniqueIds(items, field) {
  const ids = new Set(items.map(item => item.id));
  if (ids.size !== items.length) invalid(field, "duplicate IDs");
  return ids;
}

export function validateCatalog(value) {
  record(value, "catalog");
  if (!Array.isArray(value.categories)) invalid("categories", "expected a list");
  if (!Array.isArray(value.sites)) invalid("sites", "expected a list");
  const categories = value.categories.map(category);
  const ids = uniqueIds(categories, "categories");
  const sites = value.sites.map((s, i) => site(s, i, ids));
  uniqueIds(sites, "sites");
  return { sites, categories };
}

// Old category names were stored directly on cards, sometimes in both Chinese scripts.
export function migrateCatalog(input) {
  const raw = Array.isArray(input) ? { sites: input } : record(input, "catalog");
  if (!Array.isArray(raw.sites)) invalid("sites", "expected a list");
  if (raw.categories !== undefined && !Array.isArray(raw.categories)) invalid("categories", "expected a list");
  if (Array.isArray(raw.categories) && (raw.categories.length || !raw.sites.length)
      && raw.categories.every(c => typeof c === "object")) {
    return validateCatalog(raw);
  }
  const categories = DEFAULTS.map(c => ({ ...c }));
  const customIds = new Map();
  function resolve(value) {
    const label = string(value, "legacy category", 200);
    const builtin = ALIASES.get(label.toLowerCase());
    if (builtin) return builtin;
    if (!customIds.has(label)) {
      const id = "legacy-" + (categories.length + 1);
      customIds.set(label, id);
      categories.push({ id, label, icon: "fas fa-folder" });
    }
    return customIds.get(label);
  }
  for (const c of raw.categories || []) resolve(c);
  const sites = raw.sites.map((item, i) => {
    record(item, `sites[${i}]`);
    const s = { description: "", imageUrl: "", isRestricted: false, ...item, category: resolve(item.category) };
    const original = /^default-([0-9]|1[01])$/.exec(s.id);
    if (!s.specialImageUrl && original) s.specialImageUrl = `simages/s${Number(original[1]) + 1}.jpg`;
    return s;
  });
  return validateCatalog({ sites, categories });
}
