/**
 * Markdown renderer for the documentation site, powered by `marked`,
 * `github-slugger`, and `escape-html`.
 *
 * Adds GitHub-style heading anchors (including CJK), repository-to-site link
 * rewriting, unsafe URL scheme stripping, HTML escaping, GFM table wrappers,
 * and `[!NOTE]`-style callouts.
 */

import escapeHtmlLib from "escape-html";
import GithubSlugger, { slug as githubSlug } from "github-slugger";
import { Marked } from "marked";

const CALLOUTS = {
  NOTE: "note",
  TIP: "tip",
  IMPORTANT: "important",
  WARNING: "warning",
  CAUTION: "warning",
};

const UNSAFE_URL_SCHEME = /^(?:javascript|vbscript|data):/i;

export function escapeHtml(text) {
  return escapeHtmlLib(String(text));
}

/** GitHub's heading anchor via `github-slugger`. */
export function slugify(text) {
  return githubSlug(String(text).replace(/<[^>]+>/g, ""));
}

function sanitizeUrl(url) {
  const cleaned = String(url).replace(/[\u0000-\u001f\u007f\s]+/g, "");
  return UNSAFE_URL_SCHEME.test(cleaned) ? "" : String(url);
}

function unescapeEntities(text) {
  return String(text)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function createMarkdownInstance({ resolveLink = (href) => href, headings = [] } = {}) {
  const slugger = new GithubSlugger();
  const instance = new Marked({ gfm: true, breaks: false });

  instance.use({
    renderer: {
      heading({ tokens, depth, text }) {
        const plain = text.replace(/`/g, "");
        const slug = slugger.slug(plain);
        headings.push({ level: depth, text: plain, slug });
        return `<h${depth} id="${escapeHtml(slug)}"><a class="anchor" href="#${escapeHtml(slug)}">${this.parser.parseInline(tokens)}</a></h${depth}>\n`;
      },

      code({ text, lang }) {
        const language = lang ? ` class="language-${escapeHtml(lang)}"` : "";
        return `<pre><code${language}>${escapeHtml(text)}</code></pre>\n`;
      },

      codespan({ text }) {
        return `<code>${escapeHtml(unescapeEntities(text))}</code>`;
      },

      text(token) {
        if (token.tokens) return this.parser.parseInline(token.tokens);
        return escapeHtml(unescapeEntities(token.text)).replace(/\n/g, " ");
      },

      link({ href, tokens }) {
        const target = sanitizeUrl(resolveLink(unescapeEntities(href)));
        const external = /^https?:/.test(target);
        return `<a href="${escapeHtml(target)}"${external ? ' rel="noopener"' : ""}>${this.parser.parseInline(tokens)}</a>`;
      },

      image({ href, text }) {
        const target = sanitizeUrl(resolveLink(unescapeEntities(href)));
        return `<img src="${escapeHtml(target)}" alt="${escapeHtml(unescapeEntities(text))}" />`;
      },

      html({ raw }) {
        if (/^\s*<!--[\s\S]*?-->\s*$/.test(raw)) return "";
        return escapeHtml(raw);
      },

      paragraph({ tokens }) {
        return `<p>${this.parser.parseInline(tokens)}</p>\n`;
      },

      blockquote({ tokens }) {
        if (tokens.length > 0 && tokens[0].type === "paragraph") {
          const firstRaw = tokens[0].text || "";
          const match = /^\[!([A-Z]+)\](?:\n|$)/.exec(firstRaw);
          if (match && CALLOUTS[match[1]]) {
            const remainder = firstRaw.slice(match[0].length);
            const restTokens = tokens.slice(1);
            const bodyTokens = remainder
              ? instance.lexer(remainder).concat(restTokens)
              : restTokens;
            return `<div class="callout callout-${CALLOUTS[match[1]]}">${this.parser.parse(bodyTokens).trim()}</div>\n`;
          }
        }
        return `<blockquote>${this.parser.parse(tokens).trim()}</blockquote>\n`;
      },

      table(token) {
        const headCells = token.header.map((cell) => `<th>${this.parser.parseInline(cell.tokens)}</th>`).join("");
        const bodyRows = token.rows
          .map((row) => `<tr>${row.map((cell) => `<td>${this.parser.parseInline(cell.tokens)}</td>`).join("")}</tr>`)
          .join("");
        return `<div class="table-wrap"><table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>\n`;
      },

      list({ ordered, start, items }) {
        const tag = ordered ? "ol" : "ul";
        const startAttr = ordered && start !== 1 && start !== "" ? ` start="${start}"` : "";
        const body = items.map((item) => this.listitem(item)).join("");
        return `<${tag}${startAttr}>${body}</${tag}>\n`;
      },

      listitem(item) {
        const tokens = item.tokens || [];
        if (tokens.length === 0) return "<li></li>";
        const [first, ...rest] = tokens;
        const firstHtml = (first.type === "text" || first.type === "paragraph")
          ? this.parser.parseInline(first.tokens || [])
          : this.parser.parse([first]).trim();
        const restHtml = rest.length > 0 ? this.parser.parse(rest).trim() : "";
        return `<li>${firstHtml}${restHtml}</li>`;
      },
    },
  });

  return instance;
}

/**
 * Escapes unescaped `|` inside inline code spans on Markdown table rows so GFM
 * table tokenization does not split cells on pipes inside backticks.
 */
function escapeCodePipesInTables(source) {
  let inFence = false;
  return source.split("\n").map((line) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence || !/^\|.*\|\s*$/.test(line)) return line;
    return line.replace(/`([^`]+)`/g, (match, code) => `\`${code.replace(/(?<!\\)\|/g, "\\|")}\``);
  }).join("\n");
}

/**
 * @param {string} text inline Markdown
 * @param {(href: string) => string} resolveLink
 */
export function renderInline(text, resolveLink = (href) => href) {
  return createMarkdownInstance({ resolveLink }).parseInline(String(text));
}

/**
 * @param {string} source Markdown
 * @param {{ resolveLink?: (href: string) => string, headings?: object[] }} [options]
 * @returns {string} HTML
 */
export function renderMarkdown(source, options = {}) {
  const normalized = escapeCodePipesInTables(String(source).replace(/\r\n/g, "\n"));
  const html = createMarkdownInstance(options).parse(normalized);
  return html.trim();
}
