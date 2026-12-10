// Only follow ordinary public web names. Workers' public fetch supplies the egress boundary.
function publicUrl(value, base) {
  if (typeof value !== "string" || !value.trim() || value.length > 8192) return null;
  try {
    const url = new URL(value, base);
    const host = url.hostname.replace(/\.$/, "");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port ||
        !/^[\w.-]+\.[a-z][a-z0-9-]*$/i.test(host) ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid|onion|home\.arpa)$/i.test(host)) return null;
    url.hash = "";
    return url;
  } catch { return null; }
}

// HTMLRewriter exposes the raw attribute, including escaped query separators.
function attributeUrl(raw, base) {
  if (!raw) return null;
  const entities = {amp: "&", quot: '"', apos: "'", lt: "<", gt: ">"};
  const value = raw.replace(/&(amp|quot|apos|lt|gt|#x[0-9a-f]+|#[0-9]+);/gi, (_, entity) => {
    if (entity[0] !== "#") return entities[entity.toLowerCase()];
    const hex = entity[1].toLowerCase() === "x";
    const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
  });
  return publicUrl(value, base);
}

async function pagePrefix(response) {
  const reader = response.body.getReader();
  const bytes = new Uint8Array(256 * 1024);
  let size = 0;
  try {
    while (size < bytes.length) {
      const {value, done} = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, bytes.length - size);
      bytes.set(chunk, size);
      size += chunk.length;
    }
  } finally {
    await reader.cancel();
  }
  return bytes.subarray(0, size);
}

export async function findCovers(value) {
  let page = publicUrl(value);
  const signal = AbortSignal.timeout(6000);
  for (let hop = 0; page && hop <= 3; hop++) {
    const response = await fetch(page.href, {
      redirect: "manual", signal, headers: {Accept: "text/html,application/xhtml+xml"},
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      page = publicUrl(response.headers.get("Location"), page);
      await response.body?.cancel();
      continue;
    }
    if (!response.ok || !response.body || !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(response.headers.get("Content-Type") || "")) {
      await response.body?.cancel();
      break;
    }
    const candidates = [[], [], [], []];
    let base;
    const rewriter = new HTMLRewriter()
      .on("head base[href]", {element(el) { base ??= attributeUrl(el.getAttribute("href"), page); }})
      .on("meta", {element(el) {
        const key = (el.getAttribute("property") || el.getAttribute("name") || "").toLowerCase();
        const group = /^og:image(?::(?:url|secure_url))?$/.test(key) ? 0 :
          /^twitter:image(?::src)?$/.test(key) ? 1 : el.getAttribute("itemprop") === "image" ? 2 : -1;
        if (group >= 0 && candidates[group].length < 8) candidates[group].push(el.getAttribute("content"));
      }})
      .on("img[src]", {element(el) {
        if (candidates[3].length >= 8) return;
        const src = el.getAttribute("src");
        const identity = [el.getAttribute("id"), el.getAttribute("class"), el.getAttribute("alt"),
          src.split(/[?#]/)[0].split("/").pop()].filter(Boolean).join(" ");
        if (/(?:^|[\s_.-])(?:logo|masthead)(?:$|[\s_.-])/i.test(identity)) candidates[3].push(src);
      }})
      .on("link[rel]", {element(el) {
        if (el.getAttribute("rel").toLowerCase().split(/\s+/).includes("image_src") && candidates[2].length < 8) {
          candidates[2].push(el.getAttribute("href"));
        }
      }});
    await rewriter.transform(new Response(await pagePrefix(response))).arrayBuffer();
    const urls = candidates.flat().map(raw => attributeUrl(raw, base || page)?.href).filter(Boolean);
    return [...new Set(urls)].slice(0, 6);
  }
  return [];
}
