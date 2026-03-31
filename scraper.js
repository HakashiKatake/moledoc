const axios = require('axios');
const cheerio = require('cheerio');
const TurndownService = require('turndown');
const { URL } = require('url');

// Configure Turndown for clean LLM-friendly markdown
function createTurndown() {
  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
  });

  // Remove script/style/svg but NOT nav (we need that for link extraction)
  turndown.remove(['script', 'style', 'noscript', 'iframe', 'svg']);

  // Custom rule: preserve code blocks with language hints
  turndown.addRule('codeBlocks', {
    filter: (node) => {
      return (
        node.nodeName === 'PRE' &&
        node.querySelector('code')
      );
    },
    replacement: (content, node) => {
      const codeEl = node.querySelector('code');
      const classNames = codeEl.className || '';
      const langMatch = classNames.match(/(?:language-|lang-|hljs-)(\w+)/);
      const lang = langMatch ? langMatch[1] : '';
      const code = codeEl.textContent || '';
      return `\n\`\`\`${lang}\n${code.trim()}\n\`\`\`\n`;
    },
  });

  // Custom rule: inline code
  turndown.addRule('inlineCode', {
    filter: (node) => {
      return node.nodeName === 'CODE' && !node.closest('pre');
    },
    replacement: (content) => {
      if (!content.trim()) return '';
      return `\`${content}\``;
    },
  });

  // Custom rule: tables - make them clean
  turndown.addRule('tables', {
    filter: 'table',
    replacement: (content, node) => {
      const rows = [];
      const headerCells = [];
      const $ = cheerio.load(node.outerHTML);

      $('thead tr, tr:first-child').first().find('th, td').each((_, el) => {
        headerCells.push($(el).text().trim().replace(/\|/g, '\\|'));
      });

      if (headerCells.length === 0) return content;

      rows.push('| ' + headerCells.join(' | ') + ' |');
      rows.push('| ' + headerCells.map(() => '---').join(' | ') + ' |');

      $('tbody tr, tr:not(:first-child)').each((_, tr) => {
        const cells = [];
        $(tr).find('td, th').each((_, td) => {
          cells.push($(td).text().trim().replace(/\|/g, '\\|').replace(/\n/g, ' '));
        });
        if (cells.length > 0) {
          rows.push('| ' + cells.join(' | ') + ' |');
        }
      });

      return '\n\n' + rows.join('\n') + '\n\n';
    },
  });

  return turndown;
}

// Selectors for main content area (ordered by specificity)
const CONTENT_SELECTORS = [
  'article[role="main"]',
  'main[role="main"]',
  '[role="main"]',
  'article.markdown-body',
  '.markdown-body',
  'article.documentation',
  '.documentation-content',
  '.doc-content',
  '.docs-content',
  '.content-body',
  '.page-content',
  '.article-content',
  '.post-content',
  '.entry-content',
  'article',
  'main',
  '.content',
  '#content',
  '#main-content',
  '.main-content',
  // Framework-specific selectors
  '[class*="docMainContainer"]',   // Docusaurus
  '.theme-doc-markdown',           // Docusaurus v2
  '.docItemContainer',             // Docusaurus
  '.rst-content',                  // ReadTheDocs / Sphinx
  '.document',                     // Sphinx
  '.section',                      // Sphinx
  '.gitbook-root main',            // GitBook
  '.vp-doc',                       // VitePress
  '.theme-default-content',        // VuePress
  '#docs-content',                 // Various
  '.body',                         // Sphinx (Furo theme)
  '[role="main"]',                 // Accessibility
];

// Selectors for elements to remove from content ONLY (not from link discovery)
const NOISE_SELECTORS = [
  'nav', '.navbar', '.sidebar', '.toc', '.table-of-contents',
  '.breadcrumb', '.breadcrumbs', '.pagination', '.pager',
  '.edit-page', '.edit-this-page', '.page-nav', '.page-navigation',
  '.footer', 'footer', '.header', 'header',
  '.ads', '.advertisement', '.banner',
  '.cookie-banner', '.cookie-consent',
  '.feedback', '.feedback-widget',
  '.social-share', '.share-buttons',
  '.newsletter', '.subscribe',
  '[class*="sidebar"]', '[class*="Sidebar"]',
  '[class*="navigation"]', '[class*="Navigation"]',
  '.search', '.search-bar', '[class*="search"]',
  'button', 'input[type="search"]',
  '.copy-button', '.copy-code-button',
  '[aria-hidden="true"]',
  '.sr-only', '.visually-hidden',
  // Sphinx/Furo specific
  '.sidebar-drawer', '.sidebar-container', '.sidebar-sticky',
  '.mobile-header', '.related-pages',
];

/**
 * Discover ALL documentation links from the page BEFORE cleaning.
 * This is critical — cleaning removes nav/sidebar which contain the links.
 */
function discoverLinks($, baseUrl, docScope) {
  const links = new Set();
  const base = new URL(baseUrl);

  $('a[href]').each((_, el) => {
    let href = $(el).attr('href');
    if (!href) return;

    // Skip anchors, javascript, mailto, etc.
    if (href.startsWith('#') || href.startsWith('javascript:') ||
        href.startsWith('mailto:') || href.startsWith('tel:')) return;

    // Skip file downloads
    if (/\.(pdf|zip|tar|gz|png|jpg|jpeg|gif|svg|mp4|mp3|exe|dmg|woff|woff2|ttf|eot|css|js)$/i.test(href)) return;

    try {
      const resolved = new URL(href, baseUrl);

      // Must be same origin
      if (resolved.origin !== base.origin) return;

      // Must be within doc scope
      if (!resolved.pathname.startsWith(docScope)) return;

      // Remove hash fragment only
      resolved.hash = '';

      // Keep the URL as-is (don't strip trailing slashes from .html pages)
      links.add(resolved.toString());
    } catch {}
  });

  return links;
}

/**
 * Extract the main documentation content from a page (AFTER link discovery)
 */
function extractContent($) {
  // Remove noise elements for content extraction
  NOISE_SELECTORS.forEach(sel => {
    try { $(sel).remove(); } catch {}
  });

  // Try to find the main content area
  let contentEl = null;
  for (const selector of CONTENT_SELECTORS) {
    const el = $(selector).first();
    if (el.length && el.text().trim().length > 50) {
      contentEl = el;
      break;
    }
  }

  // Fallback: use body
  if (!contentEl || contentEl.length === 0) {
    contentEl = $('body');
  }

  return contentEl.html() || '';
}

/**
 * Extract the page title
 */
function extractTitle($) {
  const selectors = [
    'h1', 'article h1', 'main h1', '[role="main"] h1',
    '.page-title', '.doc-title', 'title',
  ];

  for (const sel of selectors) {
    const el = $(sel).first();
    if (el.length) {
      const text = el.text().trim()
        .replace(/¶$/, '')   // Remove Sphinx paragraph marks
        .replace(/^\s+|\s+$/g, '');
      if (text && text.length > 0 && text.length < 200) return text;
    }
  }

  return 'Untitled Page';
}

/**
 * Determine the documentation scope from the initial URL.
 * For https://app.xobin.com/api/docs/index.html → /api/docs
 * For https://docs.python.org/3/tutorial/ → /3/tutorial
 */
function getDocScope(url) {
  const parsed = new URL(url);
  let pathname = parsed.pathname;

  // Remove filename from path (e.g., /api/docs/index.html → /api/docs/)
  if (/\.\w+$/.test(pathname)) {
    pathname = pathname.substring(0, pathname.lastIndexOf('/') + 1);
  }

  // Remove trailing slash for consistency
  pathname = pathname.replace(/\/+$/, '') || '/';

  // If path is root or very short, use it as-is
  const pathParts = pathname.split('/').filter(Boolean);
  if (pathParts.length <= 2) return pathname === '/' ? '/' : pathname;

  // Use up to 2 segments for scope
  return '/' + pathParts.slice(0, 2).join('/');
}

/**
 * Normalize URL for deduplication
 */
function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    // Remove trailing slash ONLY if path doesn't end with .html or similar
    if (!/\.\w+$/.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Fetch a single page with retry logic
 */
async function fetchPage(url, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await axios.get(url, {
        timeout: 15000,
        maxRedirects: 5,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5',
        },
        validateStatus: (status) => status < 400,
      });

      // Only process HTML responses
      const contentType = response.headers['content-type'] || '';
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
        return null;
      }

      return response.data;
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
}

/**
 * Process a single page: fetch, extract links, extract content, convert to markdown
 * Returns { links, page } or null if the page should be skipped
 */
async function processPage(url, depth, docScope, turndown, maxDepth) {
  const html = await fetchPage(url);
  if (!html) return null;

  const $links = cheerio.load(html);
  const $content = cheerio.load(html);

  // Discover links from unmodified HTML
  let newLinks = [];
  if (depth < maxDepth) {
    newLinks = [...discoverLinks($links, url, docScope)];
  }

  // Extract title from unmodified HTML
  const title = extractTitle($links);

  // Extract content (this modifies the DOM by removing noise)
  const contentHtml = extractContent($content);

  if (!contentHtml || contentHtml.trim().length < 50) {
    return { links: newLinks, page: null, title };
  }

  // Convert to markdown
  let md = turndown.turndown(contentHtml);

  // Clean up
  md = md
    .replace(/\[Skip to .*?\]\(.*?\)/gi, '')
    .replace(/\[Edit (?:this )?page.*?\]\(.*?\)/gi, '')
    .replace(/\[Back to top\]\(.*?\)/gi, '')
    .replace(/\[View this page\]\(.*?\)/gi, '')
    .replace(/\[Next\s*\n\s*.*?\]\(.*?\)/gi, '')
    .replace(/\[Previous\s*\n\s*.*?\]\(.*?\)/gi, '')
    .replace(/¶/g, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();

  if (md.length < 30) {
    return { links: newLinks, page: null, title };
  }

  return {
    links: newLinks,
    title,
    page: { url, title, markdown: md, depth },
  };
}

/**
 * Main scraping function — uses concurrent worker pool for speed
 */
async function scrapeDocumentation(startUrl, options = {}) {
  const {
    maxPages = 100,
    maxDepth = 5,
    concurrency = 6,
    onProgress = () => {},
  } = options;

  const turndown = createTurndown();
  const visited = new Set();
  const queued = new Set(); // tracks URLs already queued (avoids dupes)
  const queue = [];
  const pages = [];
  const docScope = getDocScope(startUrl);
  let docTitle = '';

  const startNorm = normalizeUrl(startUrl);
  queue.push({ url: startNorm, depth: 0 });
  queued.add(startNorm);

  console.log(`[MoleDoc] Starting scrape of: ${startUrl}`);
  console.log(`[MoleDoc] Doc scope: ${docScope}`);
  console.log(`[MoleDoc] Concurrency: ${concurrency}, Max pages: ${maxPages}, Max depth: ${maxDepth}`);

  const startTime = Date.now();

  onProgress({ discovered: 1, scraped: 0, total: 1, currentUrl: startUrl });

  // Add a URL to the queue if not already seen
  function enqueue(url, depth) {
    const normalized = normalizeUrl(url);
    if (!visited.has(normalized) && !queued.has(normalized)) {
      queued.add(normalized);
      queue.push({ url: normalized, depth });
      return true;
    }
    return false;
  }

  // Take the next batch of URLs from the queue
  function takeBatch(size) {
    const batch = [];
    while (batch.length < size && queue.length > 0 && pages.length + batch.length < maxPages) {
      const item = queue.shift();
      if (!visited.has(item.url)) {
        batch.push(item);
      }
    }
    return batch;
  }

  // Process pages in concurrent batches
  while ((queue.length > 0) && pages.length < maxPages) {
    const batch = takeBatch(concurrency);
    if (batch.length === 0) break;

    // Mark all batch URLs as visited
    batch.forEach(item => visited.add(item.url));

    onProgress({
      discovered: queued.size,
      scraped: pages.length,
      total: queued.size,
      currentUrl: `Fetching ${batch.length} pages in parallel...`,
    });

    // Fetch all pages in the batch concurrently
    const results = await Promise.allSettled(
      batch.map(async ({ url, depth }) => {
        try {
          const result = await processPage(url, depth, docScope, turndown, maxDepth);
          return { url, depth, result };
        } catch (err) {
          console.error(`[MoleDoc] ✗ Failed: ${url}: ${err.message}`);
          return { url, depth, result: null };
        }
      })
    );

    // Process results: collect pages and enqueue new links
    for (const settled of results) {
      if (settled.status !== 'fulfilled' || !settled.value.result) continue;

      const { url, depth, result } = settled.value;

      // Set doc title from the first page
      if (pages.length === 0 && result.title) {
        docTitle = result.title;
      }

      // Enqueue discovered links
      let addedCount = 0;
      for (const link of result.links) {
        if (enqueue(link, depth + 1)) addedCount++;
      }
      if (addedCount > 0) {
        console.log(`[MoleDoc] Found ${addedCount} new links on ${url}`);
      }

      // Add page if it has content
      if (result.page) {
        pages.push(result.page);
        console.log(`[MoleDoc] ✓ Scraped page ${pages.length}: ${result.page.title}`);
      }
    }

    onProgress({
      discovered: queued.size,
      scraped: pages.length,
      total: queued.size,
      currentUrl: pages.length > 0 ? pages[pages.length - 1].url : '',
    });

    // Small delay between batches to be polite (not between individual requests)
    if (queue.length > 0) {
      await new Promise(r => setTimeout(r, 100));
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  if (pages.length === 0) {
    throw new Error('No documentation content found. The site may be JavaScript-rendered or blocking scrapers.');
  }

  // Sort pages by depth then alphabetically for logical ordering
  pages.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.url.localeCompare(b.url);
  });

  console.log(`[MoleDoc] ⚡ Done! Scraped ${pages.length} pages in ${elapsed}s`);

  return {
    title: docTitle,
    markdown: buildFinalMarkdown(docTitle, pages, startUrl),
    pages,
  };
}

/**
 * Build the final structured markdown document
 */
function buildFinalMarkdown(docTitle, pages, sourceUrl) {
  const now = new Date().toISOString().split('T')[0];

  let output = '';

  // Header
  output += `# ${docTitle}\n\n`;
  output += `> **Source**: [${sourceUrl}](${sourceUrl})\n>\n`;
  output += `> **Scraped**: ${now} | **Pages**: ${pages.length}\n>\n`;
  output += `> **Generated by**: MoleDoc — Documentation Scraper for LLMs\n\n`;
  output += `---\n\n`;

  // Table of contents
  output += `## 📑 Table of Contents\n\n`;
  pages.forEach((page, i) => {
    const indent = '  '.repeat(Math.max(0, page.depth - pages[0].depth));
    output += `${indent}${i + 1}. [${page.title}](#page-${i + 1})\n`;
  });
  output += `\n---\n\n`;

  // Each page as a section
  pages.forEach((page, i) => {
    output += `<a id="page-${i + 1}"></a>\n\n`;
    output += `## ${i + 1}. ${page.title}\n\n`;
    output += `> Source: ${page.url}\n\n`;

    // Add the page content (skip the first H1 if it matches the title)
    let content = page.markdown;
    const h1Regex = /^#\s+(.+)$/m;
    const h1Match = content.match(h1Regex);
    if (h1Match && h1Match[1].trim() === page.title.trim()) {
      content = content.replace(h1Regex, '').trim();
    }

    // Bump heading levels: ## → ###, ### → ####, etc.
    content = content.replace(/^(#{1,5})\s/gm, (match, hashes) => {
      return '#'.repeat(Math.min(hashes.length + 2, 6)) + ' ';
    });

    output += content + '\n\n';

    if (i < pages.length - 1) {
      output += `---\n\n`;
    }
  });

  // Normalize whitespace
  output = output
    .replace(/\n{4,}/g, '\n\n\n')
    .replace(/^\s+$/gm, '')
    .trim();

  return output + '\n';
}

/**
 * Discover pages from sitemap.xml
 * Fetches {origin}/sitemap.xml and extracts URLs within the doc scope
 */
async function discoverFromSitemap(startUrl) {
  const parsed = new URL(startUrl);
  const docScope = getDocScope(startUrl);
  const sitemapUrls = [
    `${parsed.origin}/sitemap.xml`,
    `${parsed.origin}/sitemap_index.xml`,
    `${parsed.origin}/sitemap-0.xml`,
  ];

  for (const sitemapUrl of sitemapUrls) {
    try {
      console.log(`[MoleDoc] Checking sitemap: ${sitemapUrl}`);
      const res = await axios.get(sitemapUrl, {
        timeout: 10000,
        headers: { 'User-Agent': 'MoleDoc/1.0' },
        validateStatus: (s) => s < 400,
      });

      const xml = res.data;
      if (typeof xml !== 'string') continue;

      // Extract all <loc> URLs
      const urls = [];
      const locRegex = /<loc>(.*?)<\/loc>/gi;
      let match;
      while ((match = locRegex.exec(xml)) !== null) {
        const url = match[1].trim();
        try {
          const urlParsed = new URL(url);
          if (urlParsed.origin === parsed.origin && urlParsed.pathname.startsWith(docScope)) {
            urls.push(url);
          }
        } catch {}
      }

      if (urls.length > 0) {
        console.log(`[MoleDoc] Found ${urls.length} URLs from sitemap`);
        return urls;
      }

      // Check for sitemap index (contains references to other sitemaps)
      const sitemapRefRegex = /<sitemap>.*?<loc>(.*?)<\/loc>.*?<\/sitemap>/gis;
      const subSitemaps = [];
      while ((match = sitemapRefRegex.exec(xml)) !== null) {
        subSitemaps.push(match[1].trim());
      }

      if (subSitemaps.length > 0) {
        const allUrls = [];
        for (const subUrl of subSitemaps.slice(0, 5)) { // Max 5 sub-sitemaps
          try {
            const subRes = await axios.get(subUrl, {
              timeout: 10000,
              headers: { 'User-Agent': 'MoleDoc/1.0' },
              validateStatus: (s) => s < 400,
            });
            const subXml = subRes.data;
            if (typeof subXml !== 'string') continue;
            let subMatch;
            while ((subMatch = locRegex.exec(subXml)) !== null) {
              const subUrlStr = subMatch[1].trim();
              try {
                const subParsed = new URL(subUrlStr);
                if (subParsed.origin === parsed.origin && subParsed.pathname.startsWith(docScope)) {
                  allUrls.push(subUrlStr);
                }
              } catch {}
            }
          } catch {}
        }
        if (allUrls.length > 0) {
          console.log(`[MoleDoc] Found ${allUrls.length} URLs from sitemap index`);
          return allUrls;
        }
      }
    } catch {
      continue;
    }
  }

  console.log(`[MoleDoc] No sitemap found, will use link crawling`);
  return [];
}

/**
 * Compare two markdown documents and generate a diff summary
 */
function compareDocVersions(newMarkdown, oldMarkdown) {
  const newSections = extractSections(newMarkdown);
  const oldSections = extractSections(oldMarkdown);

  const oldMap = new Map(oldSections.map(s => [s.heading, s.content]));
  const newMap = new Map(newSections.map(s => [s.heading, s.content]));

  const added = [];
  const removed = [];
  const changed = [];

  // Find added and changed
  for (const [heading, content] of newMap) {
    if (!oldMap.has(heading)) {
      added.push(heading);
    } else if (oldMap.get(heading) !== content) {
      changed.push(heading);
    }
  }

  // Find removed
  for (const [heading] of oldMap) {
    if (!newMap.has(heading)) {
      removed.push(heading);
    }
  }

  return {
    added,
    removed,
    changed,
    unchanged: newSections.length - added.length - changed.length,
    summary: `${added.length} added, ${removed.length} removed, ${changed.length} changed, ${newSections.length - added.length - changed.length} unchanged`,
  };
}

/**
 * Extract sections from markdown for diffing
 */
function extractSections(markdown) {
  const sections = [];
  const lines = markdown.split('\n');
  let current = { heading: '', lines: [] };

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      if (current.heading || current.lines.length > 0) {
        sections.push({ heading: current.heading, content: current.lines.join('\n').trim() });
      }
      current = { heading: headingMatch[2].trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.heading || current.lines.length > 0) {
    sections.push({ heading: current.heading, content: current.lines.join('\n').trim() });
  }

  return sections;
}

/**
 * Simple text search across scraped documentation
 * Used by the Agent API for querying docs
 */
function searchDocs(markdown, query, maxResults = 5) {
  if (!query || !markdown) return [];

  const sections = extractSections(markdown);
  const queryLower = query.toLowerCase();
  const queryTerms = queryLower.split(/\s+/).filter(t => t.length > 2);

  // Score each section by relevance
  const scored = sections
    .map(section => {
      const text = (section.heading + ' ' + section.content).toLowerCase();
      let score = 0;

      // Exact phrase match (highest value)
      if (text.includes(queryLower)) score += 10;

      // Individual term matches
      for (const term of queryTerms) {
        const occurrences = (text.match(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')) || []).length;
        score += occurrences * 2;

        // Title match bonus
        if (section.heading.toLowerCase().includes(term)) score += 5;
      }

      return { ...section, score };
    })
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults);

  return scored.map(s => ({
    heading: s.heading,
    content: s.content.substring(0, 2000), // Truncate for API response
    score: s.score,
  }));
}

module.exports = { scrapeDocumentation, discoverFromSitemap, compareDocVersions, searchDocs };
