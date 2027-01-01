/**
 * Pure HTML renderer for the documentation site's home and markdown pages.
 */

import { existsSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { IMAGE_DIRECTORY } from "../../scripts/generate_diagrams.mjs";
import { REPO_ROOT, formatMegabytes } from "../../src/core/meta.mjs";
import { chrome, DOCUMENTS, LANGUAGES, SITE_NAME } from "../content/chrome.mjs";
import { home } from "../content/home.mjs";
import { escapeHtml, renderMarkdown } from "./markdown.mjs";
import { SiteDataLoader, compareVersions } from "./site_data.mjs";

const WEBSITE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BRANCH = "main";
/** How wide a screenshot is shown, in CSS pixels. The files are twice that or more. */
const SCREENSHOT_WIDTH = 260;

const ICONS = {
  export: '<path d="M12 3v11"/><path d="M8 7l4-4 4 4"/><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
  code: '<path d="M8 7l-5 5 5 5"/><path d="M16 7l5 5-5 5"/><path d="M13.5 4l-3 16"/>',
  repeat: '<path d="M4 11a8 8 0 0 1 14-4l2 2"/><path d="M20 4v5h-5"/><path d="M20 13a8 8 0 0 1-14 4l-2-2"/><path d="M4 20v-5h5"/>',
};

function homeRoute(lang) {
  return LANGUAGES[lang].prefix;
}

/** The language of the page that serves a document for readers of `lang`. */
function documentLanguage(doc, lang) {
  return doc.source[lang] ? lang : Object.keys(doc.source)[0];
}

function documentRoute(doc, lang) {
  return `${LANGUAGES[documentLanguage(doc, lang)].prefix}${doc.id}/`;
}

/** A relative address from one route (a folder) to another. */
export function relativeHref(from, to) {
  const path = posix.relative(from || ".", to || ".");
  return path === "" ? "./" : `${path}/`;
}

function splitFragment(href) {
  const index = href.indexOf("#");
  return index < 0 ? [href, ""] : [href.slice(0, index), href.slice(index)];
}

/**
 * Turns a link written for the repository into one that works on the site: a
 * document the site renders becomes its page, any other repository file
 * becomes its address on the code host.
 */
export function resolveDocumentLink(href, { source, route, lang, site, repoRoot = REPO_ROOT }) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) return href;
  const [path, fragment] = splitFragment(href);
  const target = posix.normalize(posix.join(posix.dirname(source), path));
  if (target.startsWith("..") || !existsSync(join(repoRoot, target))) {
    throw new Error(`${source} links to ${href}, which is not a file in the repository`);
  }
  if (target.startsWith("docs/screenshots/")) {
    return `${relativeHref(route, "")}screenshots/${target.slice("docs/screenshots/".length)}`;
  }
  if (target.startsWith(`${IMAGE_DIRECTORY}/`)) {
    let file = target.slice(IMAGE_DIRECTORY.length + 1);
    // A document written once for both languages shows each reader the
    // figure in their own language when there is one.
    const shared = DOCUMENTS.some((entry) => Object.values(entry.source).filter((item) => item === source).length > 1);
    const translated = file.replace(/-(zh|en)\.svg$/, `-${lang}.svg`);
    if (shared && existsSync(join(repoRoot, IMAGE_DIRECTORY, translated))) file = translated;
    return `${relativeHref(route, "")}images/${file}`;
  }
  const doc = DOCUMENTS.find((entry) => Object.values(entry.source).includes(target));
  if (!doc) return `${site.repository}/blob/${DEFAULT_BRANCH}/${target}${fragment}`;
  // A file shared by both languages keeps the reader in the current one.
  const targetLang = doc.source[lang] === target
    ? lang
    : Object.keys(doc.source).find((key) => doc.source[key] === target);
  return `${relativeHref(route, `${LANGUAGES[targetLang].prefix}${doc.id}/`)}${fragment}`;
}

/** Replaces {name} with a site value, and fails on a name nobody defined. */
function fillPlaceholders(template, values) {
  return template.replace(/\{([a-zA-Z]+)\}/g, (match, key) => {
    if (!(key in values)) throw new Error(`unknown placeholder ${match} in site copy`);
    return values[key];
  });
}

/** A lookup that fails loudly, so a new matrix value cannot print "undefined". */
function pickRequired(table, key, description) {
  if (!table || !(key in table)) throw new Error(`the site copy has no ${description} for "${key}"`);
  return table[key];
}

/** How far a platform has come: "simulated", "devtool", or "device". */
function platformStage(platform) {
  const validation = platform.validation;
  if (validation.devtoolCompile !== "verified") return "simulated";
  return validation.realDevice === "verified" ? "device" : "devtool";
}

/** The first plain paragraph of a document, for the page description. */
function firstParagraph(markdown) {
  let inFence = false;
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) { inFence = !inFence; continue; }
    if (inFence || trimmed === "" || /^(#|>|\||<!--|[-*]\s|\d+\.\s)/.test(trimmed)) continue;
    const plain = trimmed.replace(/`/g, "").replace(/\*\*/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    return plain.length > 200 ? `${plain.slice(0, 197)}...` : plain;
  }
  return "";
}

/**
 * How far a validation level has come, read from the matrix: "all", "some",
 * or "none" of the entries that carry it are verified.
 */
function validationProgress(entries, fields) {
  const states = entries.flatMap((entry) => fields.flatMap((field) => {
    if (!(field in entry.validation)) throw new Error(`support-matrix.json: missing validation.${field}`);
    const value = entry.validation[field];
    return (typeof value === "object" ? Object.values(value) : [value]).map((state) => state === "verified");
  }));
  if (states.every(Boolean)) return "all";
  return states.some(Boolean) ? "some" : "none";
}

function verifiedPlatforms(level, names) {
  return Object.keys(level)
    .filter((key) => level[key] === "verified")
    .map((key) => pickRequired(names, key, "short platform name"));
}

function renderIcon(name) {
  const shape = pickRequired(ICONS, name, "icon");
  return `<span class="icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${shape}</svg></span>`;
}

function renderTable(headers, rows, modifier = "") {
  return `<div class="table-wrap${modifier ? ` ${modifier}` : ""}"><table>
<thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
<tbody>
${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("\n")}
</tbody>
</table></div>`;
}

function renderSectionHead(kicker, title, lead) {
  return `<p class="section-kicker">${escapeHtml(kicker)}</p>
    <h2>${escapeHtml(title)}</h2>${lead ? `\n    <p class="section-lead">${escapeHtml(lead)}</p>` : ""}`;
}

export class SiteRenderer {
  #dataLoader;
  #websiteDir;

  constructor({ dataLoader = new SiteDataLoader(), websiteDir = WEBSITE_ROOT } = {}) {
    this.#dataLoader = dataLoader;
    this.#websiteDir = websiteDir;
  }

  renderAll(site) {
    const pages = [];
    for (const lang of Object.keys(LANGUAGES)) {
      pages.push(this.renderHome(lang, site));
      for (const doc of DOCUMENTS) {
        if (doc.source[lang]) pages.push(this.renderDocument(doc, lang, site));
      }
    }
    return pages;
  }

  renderLayout({ lang, route, title, description, body, current, alternates, site }) {
    const copy = chrome[lang];
    const routeHref = (target) => relativeHref(route, target);
    const navigation = DOCUMENTS.map((doc) => {
      const marker = current === doc.id ? ' aria-current="page"' : "";
      return `<a href="${routeHref(documentRoute(doc, lang))}"${marker}>${escapeHtml(doc.nav[lang])}</a>`;
    });
    const languageLinks = Object.keys(LANGUAGES)
      .filter((other) => other !== lang && alternates[other] !== undefined)
      .map((other) => {
        const code = LANGUAGES[other].htmlLang;
        return `<a href="${routeHref(alternates[other])}" lang="${code}" hreflang="${code}">${escapeHtml(LANGUAGES[other].label)}</a>`;
      });
    const version = fillPlaceholders(copy.footerVersion, site.values);

    return `<!doctype html>
<html lang="${LANGUAGES[lang].htmlLang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}" />
<meta name="color-scheme" content="dark" />
<link rel="icon" type="image/svg+xml" href="${routeHref("")}assets/favicon.svg" />
<link rel="stylesheet" href="${routeHref("")}assets/site.css" />
</head>
<body>
<a class="skip-link" href="#main">${escapeHtml(copy.skip)}</a>
<header class="site-header">
  <div class="nav-shell">
    <a class="brand" href="${routeHref(homeRoute(lang))}"><span class="brand-mark" aria-hidden="true"></span>${escapeHtml(SITE_NAME)}</a>
    <nav class="nav-links" aria-label="${escapeHtml(copy.navLabel)}">
      ${navigation.join("\n      ")}
    </nav>
    <div class="nav-meta">
      ${[...languageLinks, `<a href="${escapeHtml(site.repository)}" rel="noopener">${escapeHtml(copy.github)}</a>`].join("\n      ")}
    </div>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div class="container">
    <p>${copy.footer.map(escapeHtml).join(" ")}</p>
    <p>${escapeHtml(version)} · <a href="${escapeHtml(site.repository)}" rel="noopener">${escapeHtml(site.repository.replace(/^https?:\/\//, ""))}</a></p>
  </div>
</footer>
</body>
</html>
`;
  }

  renderDocument(doc, lang, site) {
    const copy = chrome[lang];
    const source = doc.source[lang];
    const route = documentRoute(doc, lang);
    const markdown = this.#dataLoader.readRepoFile(source);
    const headings = [];
    const article = renderMarkdown(markdown, {
      headings,
      resolveLink: (href) => resolveDocumentLink(href, {
        source, route, lang, site, repoRoot: this.#dataLoader.repoRoot,
      }),
    });
    const topHeading = headings.find((heading) => heading.level === 1);
    if (!topHeading) throw new Error(`${source} has no level-1 heading; the page needs a title`);

    const documentLinks = DOCUMENTS.map((entry) => {
      const marker = entry.id === doc.id ? ' aria-current="page"' : "";
      return `<li><a href="${relativeHref(route, documentRoute(entry, lang))}"${marker}>${escapeHtml(entry.nav[lang])}</a></li>`;
    });
    const pageLinks = headings
      .filter((heading) => heading.level === 2 || heading.level === 3)
      .map((heading) => `<li class="depth-${heading.level}"><a href="#${escapeHtml(heading.slug)}">${escapeHtml(heading.text)}</a></li>`);

    const body = `<div class="container docs">
  <aside class="docs-nav" aria-label="${escapeHtml(copy.docsLabel)}">
    <p class="group">${escapeHtml(copy.docsGroup)}</p>
    <ul>
      ${documentLinks.join("\n      ")}
    </ul>
    <p class="group">${escapeHtml(copy.pageGroup)}</p>
    <ul>
      ${pageLinks.join("\n      ")}
    </ul>
  </aside>
  <article class="prose">
${article}
  </article>
</div>`;

    const alternates = {};
    for (const other of Object.keys(LANGUAGES)) {
      if (doc.source[other]) alternates[other] = `${LANGUAGES[other].prefix}${doc.id}/`;
    }
    return {
      route,
      lang,
      kind: "document",
      id: doc.id,
      source,
      html: this.renderLayout({
        lang, route, site, body, alternates,
        current: doc.id,
        title: `${topHeading.text} · ${copy.titleSuffix}`,
        description: firstParagraph(markdown),
      }),
    };
  }

  renderHome(lang, site) {
    const copy = home[lang];
    const route = homeRoute(lang);
    const docHref = (id) => relativeHref(route, documentRoute(DOCUMENTS.find((doc) => doc.id === id), lang));
    const formatCopy = (value) => escapeHtml(fillPlaceholders(value, site.values));
    const platforms = Object.entries(site.matrix.platformContracts);
    const engines = [...site.matrix.engines].sort((a, b) => compareVersions(b.defoldVersion, a.defoldVersion));

    const platformRows = this.#buildPlatformRows(platforms, copy, route);
    const engineRows = this.#buildEngineRows(engines, copy);
    const validationRows = this.#buildValidationRows(platforms, engines, copy);
    const runRows = this.#buildHostRunRows(site.matrix.hostRuns || [], lang, copy);
    const screenshots = this.#buildScreenshots(copy.shots, route);
    const { luaSnippet, exportExample, agentInstall } = this.#dataLoader.extractHomeSnippets(lang, DOCUMENTS);
    const chips = platforms.map(([key]) => `<li>${this.#platformLogo(key, route)}${escapeHtml(pickRequired(copy.platformNames, key, "platform name"))}</li>`);

    const body = `<section class="hero">
  <div class="container">
    <div class="hero-grid">
      <div class="hero-copy">
        <p class="kicker">${formatCopy(copy.kicker)}</p>
        <h1>${copy.heading}</h1>
        <p class="lead">${formatCopy(copy.lead)}</p>
        <div class="cta-row">
          <a class="button primary" href="${docHref("quick-start")}">${formatCopy(copy.primary)}</a>
          <a class="button" href="${docHref("guide")}">${formatCopy(copy.secondary)}</a>
        </div>
        <ul class="platform-chips" aria-label="${formatCopy(copy.platformsLabel)}">
          ${chips.join("\n          ")}
        </ul>
      </div>
      <figure class="terminal" aria-label="${formatCopy(copy.terminalLabel)}">
        <div class="terminal-bar" aria-hidden="true"><i></i><i></i><i></i></div>
        <pre><code><span class="prompt">$ </span>${escapeHtml(exportExample.command)}
<span class="output">${escapeHtml(exportExample.output)}</span></code></pre>
        <figcaption>${formatCopy(copy.terminalCaption)}</figcaption>
      </figure>
    </div>
  </div>
</section>

<section class="section" id="demo">
  <div class="container">
    ${renderSectionHead(copy.demoKicker, copy.demoTitle, fillPlaceholders(copy.demoLead, site.values))}
    <div class="demo">
      <video src="${relativeHref(route, "")}videos/island.mp4" poster="${relativeHref(route, "")}videos/island-poster.png" width="780" height="1688" controls muted loop playsinline preload="metadata" aria-label="${escapeHtml(copy.demoVideoLabel)}"></video>
      <div class="demo-notes">
        <ul>
          ${copy.demoPoints.map((point) => `<li>${formatCopy(point)}</li>`).join("\n          ")}
        </ul>
        <p class="more"><a href="${escapeHtml(site.repository)}/tree/main/example/island" rel="noopener">${formatCopy(copy.demoLink)} →</a></p>
      </div>
    </div>
  </div>
</section>

<section class="section" id="overview">
  <div class="container">
    ${this.#renderFigure(site, "banner", lang, route, { eager: true })}
  </div>
</section>

<section class="section" id="at-a-glance">
  <div class="container">
    <div class="grid four">
      ${copy.stats.map((stat) => `<div class="card stat"><div class="value">${formatCopy(stat.value)}</div><div class="label">${formatCopy(stat.label)}</div></div>`).join("\n      ")}
    </div>
  </div>
</section>

<section class="section" id="features">
  <div class="container">
    ${renderSectionHead(copy.featuresKicker, copy.featuresTitle, copy.featuresLead)}
    <div class="grid two">
      ${copy.features.map((feature) => `<div class="card">${renderIcon(feature.icon)}<h3>${formatCopy(feature.title)}</h3><p>${formatCopy(feature.body)}</p></div>`).join("\n      ")}
    </div>
  </div>
</section>

<section class="section" id="platforms">
  <div class="container">
    ${renderSectionHead(copy.platformsKicker, copy.platformsTitle, copy.platformsLead)}
    ${renderTable(copy.platformHeaders, platformRows, "wide")}
  </div>
</section>

<section class="section" id="versions">
  <div class="container">
    ${renderSectionHead(copy.versionsKicker, copy.versionsTitle, copy.versionsLead)}
    ${renderTable(copy.versionHeaders, engineRows, "wide")}
  </div>
</section>

<section class="section" id="workflow">
  <div class="container">
    ${renderSectionHead(copy.workflowKicker, copy.workflowTitle)}
    <div class="grid four steps">
      ${copy.workflow.map((step) => `<div class="card"><h3>${formatCopy(step.title)}</h3><p>${formatCopy(step.body)}</p></div>`).join("\n      ")}
    </div>
  </div>
</section>

<section class="section" id="agents">
  <div class="container">
    ${renderSectionHead(copy.agentsKicker, copy.agentsTitle, copy.agentsLead)}
    <div class="grid">
      ${copy.agentsInstall.map((card) => `<div class="card agent-card"><h3>${formatCopy(card.title)}</h3><pre><code>${escapeHtml(pickRequired(agentInstall, card.show, "install line"))}</code></pre><p>${formatCopy(card.note)}</p></div>`).join("\n      ")}
    </div>
    <h3 class="figure-title">${formatCopy(copy.agentsUseTitle)}</h3>
    <div class="grid two">
      <div class="card agent-card"><h3>${formatCopy(copy.agentsPromptsTitle)}</h3><ul>${copy.agentsPrompts.map((prompt) => `<li>${formatCopy(prompt)}</li>`).join("")}</ul><p>${formatCopy(copy.agentsInvoke)}</p></div>
      <div class="card agent-card"><h3>${formatCopy(copy.agentsYoursTitle)}</h3><ul>${copy.agentsYours.map((item) => `<li>${formatCopy(item)}</li>`).join("")}</ul></div>
    </div>
    <p class="more"><a href="${docHref("agents")}">${formatCopy(copy.agentsLink)} →</a></p>
  </div>
</section>

<section class="section" id="package">
  <div class="container">
    ${renderSectionHead(copy.packageKicker, copy.packageTitle, fillPlaceholders(copy.packageLead, site.values))}
    ${this.#renderFigure(site, "package", lang, route)}
  </div>
</section>

<section class="section" id="how-it-works">
  <div class="container">
    ${renderSectionHead(copy.architectureKicker, copy.architectureTitle, copy.architectureLead)}
    ${this.#renderFigure(site, "architecture", lang, route)}
    <p class="more"><a href="${docHref("architecture")}">${escapeHtml(DOCUMENTS.find((doc) => doc.id === "architecture").nav[lang])} →</a></p>
  </div>
</section>

<section class="section" id="sdk">
  <div class="container">
    ${renderSectionHead(copy.sdkKicker, copy.sdkTitle, fillPlaceholders(copy.sdkLead, site.values))}
    <pre><code class="language-lua">${escapeHtml(luaSnippet)}</code></pre>
    <p class="more"><a href="${docHref("api")}">${formatCopy(copy.sdkLink)} →</a></p>
    <h3 class="figure-title">${formatCopy(copy.bridgeTitle)}</h3>
    ${this.#renderFigure(site, "bridge", lang, route)}
  </div>
</section>

<section class="section" id="validation">
  <div class="container">
    ${renderSectionHead(copy.validationKicker, copy.validationTitle)}
    ${renderTable(copy.validationHeaders, validationRows)}
    <h3 class="figure-title">${formatCopy(copy.runsTitle)}</h3>
    ${renderTable(copy.runHeaders, runRows, "wide")}
    <p class="section-lead runs-note">${formatCopy(copy.runsNote)}</p>
  </div>
</section>

<section class="section" id="screenshots">
  <div class="container">
    ${renderSectionHead(copy.screenshotsKicker, copy.screenshotsTitle, fillPlaceholders(copy.screenshotsLead, site.values))}
    <div class="screenshots">
      ${screenshots.join("\n      ")}
    </div>
    <p class="section-lead runs-note">${formatCopy(copy.shotsNote)}</p>
  </div>
</section>

<section class="section" id="faq">
  <div class="container">
    <h2>${formatCopy(copy.faqTitle)}</h2>
    <div class="grid two faq">
      ${copy.faq.map(([question, answer]) => `<div class="card"><h3>${formatCopy(question)}</h3><p>${formatCopy(answer)}</p></div>`).join("\n      ")}
    </div>
  </div>
</section>

<section class="final-cta">
  <div class="container">
    <h2>${formatCopy(copy.finalTitle)}</h2>
    <p>${formatCopy(copy.finalLead)}</p>
    <div class="cta-row">
      <a class="button primary" href="${docHref("quick-start")}">${formatCopy(copy.primary)}</a>
      <a class="button" href="${escapeHtml(site.repository)}" rel="noopener">${escapeHtml(chrome[lang].github)}</a>
    </div>
  </div>
</section>`;

    const alternates = {};
    for (const other of Object.keys(LANGUAGES)) alternates[other] = homeRoute(other);
    return {
      route,
      lang,
      kind: "home",
      id: "home",
      html: this.renderLayout({
        lang, route, site, body, alternates,
        current: "home",
        title: fillPlaceholders(copy.title, site.values),
        description: fillPlaceholders(copy.description, site.values),
      }),
    };
  }

  #renderPill(state, copy) {
    if (state === "all") return `<span class="pill ok">${escapeHtml(copy.verified)}</span>`;
    if (state === "some") return `<span class="pill warn">${escapeHtml(copy.partial)}</span>`;
    return `<span class="pill todo">${escapeHtml(copy.notRun)}</span>`;
  }

  #renderFigure(site, name, lang, route, { eager = false } = {}) {
    const drawn = site.figures.find((entry) => entry.name === name && entry.lang === lang);
    if (!drawn) throw new Error(`there is no figure "${name}" in ${lang}`);
    return `<figure class="figure"><img src="${relativeHref(route, "")}images/${drawn.file}" alt="${escapeHtml(drawn.description)}" width="${drawn.width}" height="${drawn.height}"${eager ? "" : ' loading="lazy"'} /></figure>`;
  }

  #platformLogo(key, route) {
    if (!existsSync(join(this.#websiteDir, "assets", "logos", `${key}.svg`))) {
      throw new Error(`website/assets/logos has no logo for "${key}"`);
    }
    return `<img src="${relativeHref(route, "")}assets/logos/${key}.svg" alt="" width="20" height="20" />`;
  }

  #buildPlatformRows(platforms, copy, route) {
    return platforms.map(([key, platform]) => {
      const limits = platform.packageLimitsBytes;
      const client = platform.minimumClientVersion
        ? `<br /><small>${escapeHtml(copy.minimumClient.replace("{client}", platform.minimumClientVersion))}</small>`
        : "";
      return [
        `<span class="platform-name">${this.#platformLogo(key, route)}${escapeHtml(pickRequired(copy.platformNames, key, "platform name"))}</span>${client}`,
        `<code>${escapeHtml(platform.apiNamespace)}</code>`,
        `<code>${escapeHtml(platform.subpackageField)}</code>`,
        `${formatMegabytes(limits.main)} / ${formatMegabytes(limits.total)}`,
        escapeHtml(pickRequired(copy.persistence, platform.defaults.persistence, "save backend name")),
        escapeHtml(platform.defaults.engineAudio ? copy.audio.on : copy.audio.off),
        `<span class="pill warn">${escapeHtml(pickRequired(copy.tier, platform.supportTier, "support tier name"))}</span>`
          + ` <small>${escapeHtml(pickRequired(copy.platformStatus, platformStage(platform), "platform status"))}</small>`,
      ];
    });
  }

  #buildEngineRows(engines, copy) {
    const perPlatform = (level) => {
      const verified = verifiedPlatforms(level, copy.platformShort);
      const state = validationProgress([{ validation: { level } }], ["level"]);
      return state === "some"
        ? `${this.#renderPill(state, copy)} <small>${escapeHtml(verified.join(copy.listSeparator))}</small>`
        : this.#renderPill(state, copy);
    };
    return engines.map((engine) => [
      `<code>${escapeHtml(engine.defoldVersion)}</code>`,
      `<code>${escapeHtml(engine.engineSha1.slice(0, 12))}</code>`,
      escapeHtml(pickRequired(copy.generation, engine.loaderGeneration, "loader design name")),
      this.#renderPill(validationProgress([engine], ["staticContract", "wasmFeatureScan"]), copy),
      perPlatform(engine.validation.devtool),
      perPlatform(engine.validation.realDevice),
    ]);
  }

  #buildValidationRows(platforms, engines, copy) {
    const evidence = {
      automated: `<span class="pill ok">${escapeHtml(copy.automated)}</span>`,
      static: this.#renderPill(validationProgress(engines, ["staticContract", "wasmFeatureScan"]), copy),
      devtool: this.#renderPill(validationProgress(platforms.map(([, platform]) => platform), ["devtoolCompile"]), copy),
      device: this.#renderPill(validationProgress(platforms.map(([, platform]) => platform), ["realDevice"]), copy),
    };
    return copy.validation.map(([level, description, key]) => [
      `<strong>${escapeHtml(level)}</strong>`,
      escapeHtml(description),
      pickRequired(evidence, key, "validation level"),
    ]);
  }

  #buildHostRunRows(hostRuns, lang, copy) {
    return [...hostRuns]
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((run) => {
        const localized = lang === "zh" && run.zh ? run.zh : run;
        return [
          escapeHtml(run.date),
          `${escapeHtml(pickRequired(copy.platformShort, run.platform, "short platform name"))}<br /><small>${escapeHtml(run.host)}</small>`,
          `<code>${escapeHtml(run.defoldVersion)}</code>${run.channel === "stable" ? "" : ` <small>${escapeHtml(run.channel)}</small>`}`,
          `${escapeHtml(localized.bundle)}<br /><small>${escapeHtml(localized.result)}</small>`,
        ];
      });
  }

  #buildScreenshots(shots, route) {
    return shots.map((shot) => {
      const size = this.#dataLoader.readScreenshotSize(shot.file);
      const height = Math.round((SCREENSHOT_WIDTH * size.height) / size.width);
      return `<figure><img src="${relativeHref(route, "")}screenshots/${shot.file}" alt="${escapeHtml(shot.caption)}" width="${SCREENSHOT_WIDTH}" height="${height}" loading="lazy" />`
        + `<figcaption>${escapeHtml(shot.caption)}</figcaption></figure>`;
    });
  }
}
