// "Add a link" page: writes a new line into the Zettelkasten file of the
// (private) Obsidian vault through the GitHub API, then asks for a rebuild.
// The access token is typed in by the owner and kept only in this browser.

// Kept free of DOM access so it can be tested on its own.
function insertEntry(markdown, slug, title, url) {
  var CATEGORY = /^(.+?)\s*((?:\[\[[a-z0-9\- ]+\]\]\s*,?\s*)+)$/;
  var ENTRY = /^(.+?):\s*(https?:\/\/\S+)\s*$/;
  var eol = markdown.indexOf("\r\n") !== -1 ? "\r\n" : "\n";
  var lines = markdown.split(/\r?\n/);

  function slugOf(match) {
    var tag = match[2].match(/\[\[([a-z0-9\- ]+)\]\]/)[1];
    return tag.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }
  function plain(u) {
    try { return decodeURIComponent(u); } catch (e) { return u; }
  }

  var inside = false, header = -1, before = -1, last = -1;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    var category = line.match(CATEGORY);
    if (category) {
      if (inside) break;
      if (slugOf(category) === slug) { inside = true; header = i; }
      continue;
    }
    var entry = inside && line.match(ENTRY);
    if (!entry) continue;
    if (plain(entry[2]) === plain(url)) throw new Error("This link is already in that category, as “" + entry[1] + "”.");
    // Categories are alphabetical: go before the first title that sorts later.
    if (before < 0 && entry[1].localeCompare(title, "en", { sensitivity: "base" }) > 0) before = i;
    last = i;
  }
  if (header < 0) throw new Error("Category not found in the file.");

  var at = before >= 0 ? before : (last >= 0 ? last : header) + 1;
  lines.splice(at, 0, title + ": " + url);
  return lines.join(eol);
}

(function () {
  "use strict";
  if (typeof document === "undefined") return;
  var form = document.getElementById("add-form");
  if (!form) return;

  var cfg = form.dataset;
  var $ = function (id) { return document.getElementById(id); };
  var urlInput = $("add-url"), titleInput = $("add-title"), category = $("add-category");
  var tokenInput = $("add-token"), status = $("add-status"), button = $("add-submit");
  var TOKEN_KEY = "vault-token";
  var autoTitle = "";

  function showTokenState() {
    var saved = !!localStorage.getItem(TOKEN_KEY);
    $("token-field").hidden = saved;
    $("token-forget").hidden = !saved;
    tokenInput.required = !saved;
  }
  showTokenState();
  $("token-forget").addEventListener("click", function () {
    localStorage.removeItem(TOKEN_KEY);
    showTokenState();
  });

  // Returns {url, title} for a Wikipedia article address, or null.
  function parseWiki(value) {
    try {
      var u = new URL(value.trim());
      var host = u.hostname.replace(".m.wikipedia.org", ".wikipedia.org");
      if (!/^[a-z-]+\.wikipedia\.org$/.test(host) || u.pathname.indexOf("/wiki/") !== 0) return null;
      var name = decodeURIComponent(u.pathname.slice(6)).replace(/_/g, " ").trim();
      return name ? { url: "https://" + host + u.pathname, title: name } : null;
    } catch (e) { return null; }
  }

  urlInput.addEventListener("input", function () {
    var wiki = parseWiki(urlInput.value);
    if (wiki && (!titleInput.value || titleInput.value === autoTitle)) {
      titleInput.value = autoTitle = wiki.title;
    }
  });

  function api(path, options) {
    options = options || {};
    options.cache = "no-store";
    options.headers = {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + localStorage.getItem(TOKEN_KEY)
    };
    return fetch("https://api.github.com/repos/" + path, options);
  }

  function check(response) {
    if (response.ok) return response;
    var hints = {
      401: "GitHub rejected the token (wrong or expired). Forget it and paste a new one.",
      403: "The token is not allowed to do this. It needs Contents: read and write on the vault.",
      404: "Vault file not found. Check that the token has access to " + cfg.vaultRepo + "."
    };
    var error = new Error(hints[response.status] || "GitHub error " + response.status + ". Try again.");
    error.status = response.status;
    throw error;
  }

  function fromBase64(data) {
    var bytes = Uint8Array.from(atob(data.replace(/\s/g, "")), function (c) { return c.charCodeAt(0); });
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  }
  function toBase64(text) {
    var binary = "";
    new TextEncoder().encode(text).forEach(function (b) { binary += String.fromCharCode(b); });
    return btoa(binary);
  }

  // Read, insert, write. If the file changed in between (409), start over once.
  function save(slug, title, url, retry) {
    var path = cfg.vaultRepo + "/contents/" + cfg.vaultFile.split("/").map(encodeURIComponent).join("/");
    return api(path).then(check).then(function (r) { return r.json(); }).then(function (file) {
      var updated = insertEntry(fromBase64(file.content), slug, title, url);
      return api(path, {
        method: "PUT",
        body: JSON.stringify({ message: "Add " + title + " (from website)", content: toBase64(updated), sha: file.sha })
      }).then(check);
    }).catch(function (error) {
      if (error.status === 409 && retry) return save(slug, title, url, false);
      throw error;
    });
  }

  function rebuild() {
    return api(cfg.siteRepo + "/actions/workflows/deploy.yml/dispatches", {
      method: "POST",
      body: JSON.stringify({ ref: "main" })
    }).then(function (r) { return r.ok; }).catch(function () { return false; });
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var wiki = parseWiki(urlInput.value);
    var title = titleInput.value.replace(/\s+/g, " ").trim();
    if (!wiki) { status.textContent = "That is not a Wikipedia article link."; return; }
    if (!title) { status.textContent = "Please give the article a title."; return; }
    if (tokenInput.value.trim()) localStorage.setItem(TOKEN_KEY, tokenInput.value.trim());
    tokenInput.value = "";
    showTokenState();

    button.disabled = true;
    status.textContent = "Saving…";
    save(category.value, title, wiki.url, true)
      .then(rebuild)
      .then(function (started) {
        status.textContent = "Added “" + title + "” to your Zettelkasten. " + (started
          ? "The site is rebuilding and will show it in a few minutes."
          : "The site will show it at the next scheduled update.");
        urlInput.value = titleInput.value = autoTitle = "";
      })
      .catch(function (error) { status.textContent = error.message; })
      .then(function () { button.disabled = false; });
  });
})();
