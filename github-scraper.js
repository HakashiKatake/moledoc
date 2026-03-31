/**
 * MoleDoc — GitHub Scraper
 * Scrapes README and /docs folder from any GitHub repo
 */

const axios = require('axios');
const path = require('path');

const RAW_BASE = 'https://raw.githubusercontent.com';
const API_BASE = 'https://api.github.com';

/**
 * Parse a GitHub URL into owner/repo/branch
 * Handles: github.com/user/repo, github.com/user/repo/tree/main, etc.
 */
function parseGitHubUrl(url) {
  const cleaned = url.replace(/\.git$/, '').replace(/\/$/, '');

  // Match patterns:
  // github.com/owner/repo
  // github.com/owner/repo/tree/branch
  // github.com/owner/repo/tree/branch/path
  const match = cleaned.match(
    /github\.com\/([^/]+)\/([^/]+)(?:\/tree\/([^/]+)(?:\/(.+))?)?/
  );

  if (!match) {
    throw new Error('Invalid GitHub URL. Use format: github.com/owner/repo');
  }

  return {
    owner: match[1],
    repo: match[2],
    branch: match[3] || null, // null = will detect default branch
    path: match[4] || null,
  };
}

/**
 * Get the default branch for a repo
 */
async function getDefaultBranch(owner, repo) {
  try {
    const res = await axios.get(`${API_BASE}/repos/${owner}/${repo}`, {
      headers: {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'MoleDoc/1.0',
      },
      timeout: 10000,
    });
    return res.data.default_branch || 'main';
  } catch {
    // Fallback: try main, then master
    return 'main';
  }
}

/**
 * Fetch a file from GitHub raw content
 */
async function fetchRawFile(owner, repo, branch, filePath) {
  const url = `${RAW_BASE}/${owner}/${repo}/${branch}/${filePath}`;
  try {
    const res = await axios.get(url, {
      timeout: 10000,
      headers: { 'User-Agent': 'MoleDoc/1.0' },
      validateStatus: (s) => s < 400,
    });
    return { content: res.data, path: filePath, url };
  } catch {
    return null;
  }
}

/**
 * List files in a directory using GitHub API (recursive for docs folders)
 */
async function listDirectory(owner, repo, branch, dirPath) {
  try {
    const url = `${API_BASE}/repos/${owner}/${repo}/contents/${dirPath}?ref=${branch}`;
    const res = await axios.get(url, {
      headers: {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'MoleDoc/1.0',
      },
      timeout: 10000,
    });

    if (!Array.isArray(res.data)) return [];

    const files = [];
    for (const item of res.data) {
      if (item.type === 'file' && /\.(md|mdx|txt|rst)$/i.test(item.name)) {
        files.push(item.path);
      } else if (item.type === 'dir') {
        // Recurse into subdirectories
        const subFiles = await listDirectory(owner, repo, branch, item.path);
        files.push(...subFiles);
      }
    }
    return files;
  } catch {
    return [];
  }
}

/**
 * Find documentation directories in the repo
 */
async function findDocDirs(owner, repo, branch) {
  const candidates = ['docs', 'doc', 'documentation', 'wiki', 'guide', 'guides', 'content/docs', 'src/docs', 'pages/docs'];
  const found = [];

  // Check root directory for doc-like folders
  try {
    const url = `${API_BASE}/repos/${owner}/${repo}/contents/?ref=${branch}`;
    const res = await axios.get(url, {
      headers: {
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'MoleDoc/1.0',
      },
      timeout: 10000,
    });

    if (Array.isArray(res.data)) {
      for (const item of res.data) {
        if (item.type === 'dir' && candidates.includes(item.name.toLowerCase())) {
          found.push(item.path);
        }
      }
    }
  } catch {}

  return found;
}

/**
 * Main GitHub scraping function
 */
async function scrapeGitHub(repoUrl, options = {}) {
  const { onProgress = () => {} } = options;

  const { owner, repo, branch: specifiedBranch } = parseGitHubUrl(repoUrl);
  const branch = specifiedBranch || await getDefaultBranch(owner, repo);

  console.log(`[MoleDoc:GitHub] Scraping ${owner}/${repo} (branch: ${branch})`);

  onProgress({ stage: 'Detecting structure...', scraped: 0, total: 0 });

  const files = [];

  // 1. Fetch README
  const readmeNames = ['README.md', 'readme.md', 'Readme.md', 'README.MD', 'README.rst', 'README.txt'];
  let readmeFile = null;
  for (const name of readmeNames) {
    readmeFile = await fetchRawFile(owner, repo, branch, name);
    if (readmeFile) break;
  }

  if (readmeFile) {
    files.push(readmeFile);
    console.log(`[MoleDoc:GitHub] ✓ Found README`);
  }

  // 2. Find and scrape doc directories
  onProgress({ stage: 'Finding documentation folders...', scraped: files.length, total: 0 });
  const docDirs = await findDocDirs(owner, repo, branch);
  console.log(`[MoleDoc:GitHub] Found doc dirs: ${docDirs.length ? docDirs.join(', ') : 'none'}`);

  let docFilePaths = [];
  for (const dir of docDirs) {
    const dirFiles = await listDirectory(owner, repo, branch, dir);
    docFilePaths.push(...dirFiles);
  }

  // Also check for CONTRIBUTING.md, CHANGELOG.md, etc.
  const extraFiles = ['CONTRIBUTING.md', 'CHANGELOG.md', 'API.md', 'GUIDE.md'];
  for (const name of extraFiles) {
    const file = await fetchRawFile(owner, repo, branch, name);
    if (file) {
      docFilePaths.push(name);
      files.push(file);
    }
  }

  console.log(`[MoleDoc:GitHub] Found ${docFilePaths.length} doc files to scrape`);

  // 3. Fetch all doc files concurrently
  onProgress({ stage: 'Fetching documentation files...', scraped: files.length, total: files.length + docFilePaths.length });

  const concurrency = 6;
  for (let i = 0; i < docFilePaths.length; i += concurrency) {
    const batch = docFilePaths.slice(i, i + concurrency);
    const results = await Promise.allSettled(
      batch.map(fp => fetchRawFile(owner, repo, branch, fp))
    );

    for (const result of results) {
      if (result.status === 'fulfilled' && result.value) {
        files.push(result.value);
      }
    }

    onProgress({
      stage: `Fetching files... (${Math.min(i + concurrency, docFilePaths.length)}/${docFilePaths.length})`,
      scraped: files.length,
      total: files.length + docFilePaths.length - i - batch.length,
    });
  }

  if (files.length === 0) {
    throw new Error('No documentation files found in this repository.');
  }

  // 4. Build final markdown
  const title = `${owner}/${repo} Documentation`;
  const markdown = buildGitHubMarkdown(title, files, owner, repo, branch);

  const pages = files.map(f => ({
    url: f.url,
    title: f.path,
    markdown: typeof f.content === 'string' ? f.content : '',
    depth: f.path.split('/').length - 1,
  }));

  console.log(`[MoleDoc:GitHub] ⚡ Done! Scraped ${files.length} files from ${owner}/${repo}`);

  return { title, markdown, pages };
}

/**
 * Build the final markdown from all GitHub files
 */
function buildGitHubMarkdown(title, files, owner, repo, branch) {
  const now = new Date().toISOString().split('T')[0];
  let output = '';

  output += `# ${title}\n\n`;
  output += `> **Repository**: [github.com/${owner}/${repo}](https://github.com/${owner}/${repo})\n>\n`;
  output += `> **Branch**: ${branch} | **Files**: ${files.length}\n>\n`;
  output += `> **Scraped**: ${now}\n>\n`;
  output += `> **Generated by**: MoleDoc — GitHub Documentation Scraper\n\n`;
  output += `---\n\n`;

  // Table of contents
  output += `## 📑 Table of Contents\n\n`;
  files.forEach((file, i) => {
    output += `${i + 1}. [${file.path}](#file-${i + 1})\n`;
  });
  output += `\n---\n\n`;

  // File contents
  files.forEach((file, i) => {
    output += `<a id="file-${i + 1}"></a>\n\n`;
    output += `## ${i + 1}. ${file.path}\n\n`;
    output += `> Source: ${file.url}\n\n`;

    const content = typeof file.content === 'string' ? file.content : '';

    // Bump heading levels in file content
    const adjusted = content.replace(/^(#{1,5})\s/gm, (match, hashes) => {
      return '#'.repeat(Math.min(hashes.length + 2, 6)) + ' ';
    });

    output += adjusted + '\n\n';

    if (i < files.length - 1) {
      output += `---\n\n`;
    }
  });

  return output.replace(/\n{4,}/g, '\n\n\n').trim() + '\n';
}

module.exports = { scrapeGitHub, parseGitHubUrl };
