const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { scrapeDocumentation, discoverFromSitemap, compareDocVersions, searchDocs } = require('./scraper');
const { scrapeGitHub } = require('./github-scraper');
const { chunkByHeading, formatChunkedOutput } = require('./chunker');
const { exportAs } = require('./exporter');
const { optimizeDocs } = require('./optimizer');
const workspace = require('./workspace');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
//  JOB STORAGE
// ============================================================
const jobs = new Map();
const history = []; // Server-side history (last 50 scrapes)

function createJob(url, type) {
  const jobId = Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
  jobs.set(jobId, {
    url, type,
    status: 'running',
    progress: { discovered: 0, scraped: 0, total: 0, currentUrl: '' },
    result: null,
    error: null,
    startedAt: Date.now(),
  });
  return jobId;
}

function addToHistory(jobId, result, sourceUrl, type) {
  history.unshift({
    jobId,
    title: result.title,
    url: sourceUrl,
    type: type || 'website',
    pageCount: result.pages.length,
    markdownLength: result.markdown.length,
    scrapedAt: new Date().toISOString(),
  });
  // Keep last 50
  if (history.length > 50) history.pop();
}

// ============================================================
//  SCRAPING ROUTES
// ============================================================

// Start doc scraping
app.post('/api/scrape', async (req, res) => {
  const { url, maxPages, maxDepth } = req.body;

  if (!url) return res.status(400).json({ error: 'URL is required' });
  try { new URL(url); } catch { return res.status(400).json({ error: 'Invalid URL' }); }

  // Check cache
  const existingJob = Array.from(jobs.entries()).find(([id, job]) => job.status === 'done' && job.url === url && job.type === 'website');
  if (existingJob) {
    return res.json({ jobId: existingJob[0], cached: true });
  }

  const jobId = createJob(url, 'website');
  res.json({ jobId });

  (async () => {
    try {
      const result = await scrapeDocumentation(url, {
        maxPages: maxPages || 100,
        maxDepth: maxDepth || 5,
        onProgress: (p) => { const j = jobs.get(jobId); if (j) j.progress = p; },
      });
      const job = jobs.get(jobId);
      if (job) { job.status = 'done'; job.result = result; }
      addToHistory(jobId, result, url, 'website');
    } catch (err) {
      const job = jobs.get(jobId);
      if (job) { job.status = 'error'; job.error = err.message; }
    }
  })();
});

// Scrape GitHub repo
app.post('/api/scrape/github', async (req, res) => {
  const { url } = req.body;

  if (!url) return res.status(400).json({ error: 'GitHub URL is required' });
  if (!url.includes('github.com')) return res.status(400).json({ error: 'Not a GitHub URL' });

  // Check cache
  const existingJob = Array.from(jobs.entries()).find(([id, job]) => job.status === 'done' && job.url === url && job.type === 'github');
  if (existingJob) {
    return res.json({ jobId: existingJob[0], cached: true });
  }

  const jobId = createJob(url, 'github');
  res.json({ jobId });

  (async () => {
    try {
      const result = await scrapeGitHub(url, {
        onProgress: (p) => {
          const j = jobs.get(jobId);
          if (j) j.progress = { discovered: p.total, scraped: p.scraped, total: p.total, currentUrl: p.stage };
        },
      });
      const job = jobs.get(jobId);
      if (job) { job.status = 'done'; job.result = result; }
      addToHistory(jobId, result, url, 'github');
    } catch (err) {
      const job = jobs.get(jobId);
      if (job) { job.status = 'error'; job.error = err.message; }
    }
  })();
});

// ============================================================
//  JOB STATUS & RESULTS
// ============================================================

app.get('/api/status/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });

  const response = { status: job.status, progress: job.progress };
  if (job.status === 'done') {
    response.pageCount = job.result.pages.length;
    response.markdownLength = job.result.markdown.length;
    response.title = job.result.title;
  }
  if (job.status === 'error') response.error = job.error;
  res.json(response);
});

app.get('/api/result/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  res.json({
    markdown: job.result.markdown,
    title: job.result.title,
    pageCount: job.result.pages.length,
    pages: job.result.pages.map(p => ({ url: p.url, title: p.title })),
  });
});

// ============================================================
//  EXPORT ROUTES
// ============================================================

// Download in any format
app.get('/api/download/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const format = req.query.format || 'md';
  const exported = exportAs(job.result.markdown, format, job.result.title);

  const baseName = (job.result.title || 'documentation')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  res.setHeader('Content-Type', `${exported.mime}; charset=utf-8`);
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.${exported.ext}"`);
  res.send(exported.content);
});

// Export to specific format (API)
app.get('/api/export/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const format = req.query.format || 'md';
  const exported = exportAs(job.result.markdown, format, job.result.title);

  res.json({
    format: exported.ext,
    content: exported.content,
    title: job.result.title,
  });
});

// Save to disk
app.post('/api/save/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const format = req.body.format || 'md';
  const exported = exportAs(job.result.markdown, format, job.result.title);
  const outputDir = path.join(__dirname, 'output');
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const baseName = (job.result.title || 'documentation')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  const filename = `${baseName}.${exported.ext}`;
  fs.writeFileSync(path.join(outputDir, filename), exported.content, 'utf-8');
  res.json({ saved: true, filename, path: path.join(outputDir, filename) });
});

// ============================================================
//  SMART CHUNKING
// ============================================================

app.get('/api/chunks/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const maxTokens = parseInt(req.query.maxTokens) || 4000;
  const chunks = chunkByHeading(job.result.markdown, { maxTokens });

  res.json({
    title: job.result.title,
    chunkCount: chunks.length,
    totalTokens: chunks.reduce((sum, c) => sum + c.tokens, 0),
    chunks,
  });
});

// ============================================================
//  DOC OPTIMIZER (Execution-First)
// ============================================================

app.get('/api/optimize/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const maxTokens = parseInt(req.query.maxTokens) || 8000;
  const mode = req.query.mode || 'structured';

  const result = optimizeDocs(job.result.markdown, { maxTokens, mode });

  res.json({
    title: job.result.title,
    optimized: result.optimized,
    stats: result.stats,
  });
});

// Download optimized version
app.get('/api/optimize/:jobId/download', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const maxTokens = parseInt(req.query.maxTokens) || 8000;
  const result = optimizeDocs(job.result.markdown, { maxTokens });

  const baseName = (job.result.title || 'documentation')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}-optimized.md"`);
  res.send(result.optimized);
});

// ============================================================
//  CHANGE DETECTION / DIFF
// ============================================================

app.post('/api/diff/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'Job not finished' });

  const { previousMarkdown } = req.body;
  if (!previousMarkdown) return res.status(400).json({ error: 'previousMarkdown is required' });

  const diff = compareDocVersions(job.result.markdown, previousMarkdown);
  res.json(diff);
});

// ============================================================
//  AGENT API (Query docs)
// ============================================================

// Search across all available docs
app.get('/api/query', (req, res) => {
  const { q, jobId, maxResults } = req.query;
  if (!q) return res.status(400).json({ error: 'Query parameter "q" is required' });

  // If jobId specified, search that specific result
  if (jobId) {
    const job = jobs.get(jobId);
    if (!job || job.status !== 'done') {
      return res.status(404).json({ error: 'Job not found or not finished' });
    }
    const results = searchDocs(job.result.markdown, q, parseInt(maxResults) || 5);
    return res.json({ query: q, source: job.result.title, results });
  }

  // Otherwise search across all completed jobs
  const allResults = [];
  for (const [id, job] of jobs) {
    if (job.status !== 'done') continue;
    const results = searchDocs(job.result.markdown, q, 3);
    results.forEach(r => {
      allResults.push({ ...r, source: job.result.title, jobId: id });
    });
  }

  // Sort by score and take top results
  allResults.sort((a, b) => b.score - a.score);
  res.json({
    query: q,
    totalResults: allResults.length,
    results: allResults.slice(0, parseInt(maxResults) || 10),
  });
});

// Agent API info
app.get('/api/agent/info', (req, res) => {
  const activeDocs = [];
  for (const [id, job] of jobs) {
    if (job.status === 'done') {
      activeDocs.push({ jobId: id, title: job.result.title, pages: job.result.pages.length });
    }
  }

  res.json({
    name: 'MoleDoc Agent API',
    version: '2.0',
    endpoints: {
      query: 'GET /api/query?q=<search>&jobId=<optional>&maxResults=<optional>',
      chunks: 'GET /api/chunks/<jobId>?maxTokens=<optional>',
      export: 'GET /api/export/<jobId>?format=md|xml|json|txt',
      result: 'GET /api/result/<jobId>',
    },
    activeDocs,
  });
});

// ============================================================
//  WORKSPACE ROUTES
// ============================================================

// List workspaces
app.get('/api/workspace', (req, res) => {
  res.json(workspace.listWorkspaces());
});

// Create workspace
app.post('/api/workspace', (req, res) => {
  const { name } = req.body;
  const ws = workspace.createWorkspace(name);
  res.json(ws);
});

// Get workspace
app.get('/api/workspace/:id', (req, res) => {
  const ws = workspace.getWorkspace(req.params.id);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  // Don't send full markdown in listing response
  const { mergedMarkdown, ...rest } = ws;
  rest.sources = rest.sources.map(s => {
    const { markdown, ...source } = s;
    return { ...source, hasContent: !!markdown };
  });
  rest.hasMergedOutput = !!mergedMarkdown;
  res.json(rest);
});

// Update workspace
app.put('/api/workspace/:id', (req, res) => {
  const ws = workspace.updateWorkspace(req.params.id, req.body);
  if (!ws) return res.status(404).json({ error: 'Workspace not found' });
  res.json({ id: ws.id, name: ws.name, updatedAt: ws.updatedAt });
});

// Delete workspace
app.delete('/api/workspace/:id', (req, res) => {
  const deleted = workspace.deleteWorkspace(req.params.id);
  res.json({ deleted });
});

// Add source to workspace (from a job result)
app.post('/api/workspace/:id/add', (req, res) => {
  const { jobId, url, title, type } = req.body;

  let sourceData;
  if (jobId) {
    const job = jobs.get(jobId);
    if (!job || job.status !== 'done') {
      return res.status(400).json({ error: 'Job not found or not finished' });
    }
    sourceData = {
      url: url || 'unknown',
      title: job.result.title,
      type: type || 'website',
      pageCount: job.result.pages.length,
      markdown: job.result.markdown,
    };
  } else {
    return res.status(400).json({ error: 'jobId is required' });
  }

  const source = workspace.addSource(req.params.id, sourceData);
  if (!source) return res.status(404).json({ error: 'Workspace not found' });
  res.json(source);
});

// Remove source from workspace
app.delete('/api/workspace/:id/source/:sourceId', (req, res) => {
  const removed = workspace.removeSource(req.params.id, req.params.sourceId);
  res.json({ removed });
});

// Build/merge workspace
app.post('/api/workspace/:id/build', (req, res) => {
  const result = workspace.buildWorkspace(req.params.id);
  if (!result) return res.status(404).json({ error: 'Workspace not found or empty' });
  res.json(result);
});

// Download workspace merged output
app.get('/api/workspace/:id/download', (req, res) => {
  const ws = workspace.getWorkspace(req.params.id);
  if (!ws || !ws.mergedMarkdown) {
    return res.status(400).json({ error: 'Workspace not found or not built yet' });
  }

  const format = req.query.format || 'md';
  const exported = exportAs(ws.mergedMarkdown, format, ws.name);
  const baseName = ws.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

  res.setHeader('Content-Type', `${exported.mime}; charset=utf-8`);
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.${exported.ext}"`);
  res.send(exported.content);
});

// ============================================================
//  SITEMAP DISCOVERY ROUTE
// ============================================================

app.post('/api/sitemap', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  try {
    const urls = await discoverFromSitemap(url);
    res.json({ found: urls.length, urls: urls.slice(0, 200) });
  } catch (err) {
    res.json({ found: 0, urls: [], error: err.message });
  }
});

// ============================================================
//  HISTORY ROUTES
// ============================================================

app.get('/api/history', (req, res) => {
  res.json(history);
});

app.delete('/api/history', (req, res) => {
  history.length = 0;
  res.json({ cleared: true });
});

// ============================================================
//  CLEANUP & START
// ============================================================

setInterval(() => {
  const cutoff = Date.now() - 7200000; // 2 hours
  for (const [id, job] of jobs) {
    if (job.startedAt < cutoff && job.status !== 'running') jobs.delete(id);
  }
}, 600000);

app.listen(PORT, () => {
  console.log(`\n  🐹 MoleDoc v2 is running at http://localhost:${PORT}`);
  console.log(`  📡 Agent API: http://localhost:${PORT}/api/query?q=your+search`);
  console.log(`  📚 Workspaces: http://localhost:${PORT}/api/workspace\n`);
});
