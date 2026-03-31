/**
 * MoleDoc v2 — Frontend Application
 * Tab navigation, scraping, workspace, agent API, and history management
 */

// ============================================================
//  CONFIGURATION
// ============================================================

const API_BASE = window.location.port === '5500' || window.location.port === '5501'
  ? 'http://localhost:3000' : '';

let currentJobId = null;
let currentResult = null;
let currentSourceType = 'website';
let pollInterval = null;

// ============================================================
//  TAB NAVIGATION
// ============================================================

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));

  document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');
  document.getElementById(`tab-${tabName}`).classList.add('active');

  // Load tab-specific data
  if (tabName === 'workspace') loadWorkspaces();
  if (tabName === 'agent') loadAgentInfo();
  if (tabName === 'history') loadHistory();
}

// ============================================================
//  SOURCE TYPE TOGGLE
// ============================================================

function setSourceType(type) {
  currentSourceType = type;
  document.querySelectorAll('.source-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector(`[data-source="${type}"]`).classList.add('active');

  const urlInput = document.getElementById('url-input');
  const urlLabel = document.getElementById('url-label');

  if (type === 'github') {
    urlInput.placeholder = 'https://github.com/owner/repo';
    urlLabel.textContent = 'GitHub Repository URL';
  } else {
    urlInput.placeholder = 'https://docs.example.com/getting-started';
    urlLabel.textContent = 'Documentation URL';
  }
}

function setUrl(url) {
  document.getElementById('url-input').value = url;
  // Auto-detect GitHub
  if (url.includes('github.com')) {
    setSourceType('github');
  } else {
    setSourceType('website');
  }
}

// ============================================================
//  SCRAPING
// ============================================================

async function startScrape() {
  const url = document.getElementById('url-input').value.trim();
  if (!url) return shakeInput();

  const maxPages = parseInt(document.getElementById('max-pages').value) || 100;
  const maxDepth = parseInt(document.getElementById('max-depth').value) || 5;

  // Auto-detect GitHub
  if (url.includes('github.com')) currentSourceType = 'github';

  const endpoint = currentSourceType === 'github' ? '/api/scrape/github' : '/api/scrape';
  const body = currentSourceType === 'github' ? { url } : { url, maxPages, maxDepth };

  showSection('progress');
  document.getElementById('scrape-btn').disabled = true;

  try {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to start scrape');

    currentJobId = data.jobId;
    
    if (data.cached) {
      showToast('⚡ Loaded already scraped site from cache!');
      document.getElementById('progress-status').textContent = 'Loaded from cache...';
      document.getElementById('progress-fill').style.width = '100%';
      setTimeout(() => loadResult(), 500); // Small delay for UX transition
    } else {
      startPolling();
    }
  } catch (err) {
    showError(err.message);
    document.getElementById('scrape-btn').disabled = false;
  }
}

function startPolling() {
  if (pollInterval) clearInterval(pollInterval);
  pollInterval = setInterval(checkStatus, 800);
}

async function checkStatus() {
  if (!currentJobId) return;

  try {
    const res = await fetch(`${API_BASE}/api/status/${currentJobId}`);
    const data = await res.json();

    updateProgress(data);

    if (data.status === 'done') {
      clearInterval(pollInterval);
      pollInterval = null;
      await loadResult();
    } else if (data.status === 'error') {
      clearInterval(pollInterval);
      pollInterval = null;
      showError(data.error);
    }
  } catch (err) {
    console.error('Polling error:', err);
  }
}

function updateProgress(data) {
  const { progress } = data;
  if (!progress) return;

  const pct = progress.total > 0 ? Math.round((progress.scraped / progress.total) * 100) : 0;
  document.getElementById('progress-fill').style.width = `${Math.max(pct, 5)}%`;
  document.getElementById('progress-scraped').textContent = `${progress.scraped} pages scraped`;
  document.getElementById('progress-discovered').textContent = `${progress.discovered || progress.total} discovered`;
  document.getElementById('progress-status').textContent = `Processing... ${pct}% complete`;
  document.getElementById('progress-url').textContent = progress.currentUrl || '';
}

async function loadResult() {
  try {
    const res = await fetch(`${API_BASE}/api/result/${currentJobId}`);
    const data = await res.json();

    currentResult = data;

    document.getElementById('result-title').textContent = data.title;
    document.getElementById('result-stats').textContent =
      `${data.pageCount} pages • ${(data.markdown.length / 1024).toFixed(1)} KB`;
    document.getElementById('pages-count').textContent = `${data.pageCount} pages scraped`;

    // Populate pages list
    const pagesList = document.getElementById('pages-list-content');
    pagesList.innerHTML = data.pages.map((p, i) =>
      `<li><span class="page-number">${i + 1}.</span> ${escapeHtml(p.title)}</li>`
    ).join('');

    // Preview
    document.getElementById('markdown-preview').textContent =
      data.markdown.substring(0, 5000) + (data.markdown.length > 5000 ? '\n\n... (truncated preview)' : '');

    // Save to browser history
    saveToLocalHistory(data);

    showSection('result');
    document.getElementById('scrape-btn').disabled = false;

  } catch (err) {
    showError('Failed to load result: ' + err.message);
  }
}

// ============================================================
//  RESULT ACTIONS
// ============================================================

async function downloadResult() {
  if (!currentJobId) return;
  const format = document.getElementById('export-format').value;
  window.open(`${API_BASE}/api/download/${currentJobId}?format=${format}`, '_blank');
}

async function saveToProject() {
  if (!currentJobId) return;
  const format = document.getElementById('export-format').value;

  try {
    const res = await fetch(`${API_BASE}/api/save/${currentJobId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format }),
    });
    const data = await res.json();
    if (data.saved) {
      showToast(`✅ Saved as ${data.filename}`);
    }
  } catch (err) {
    showToast('❌ Save failed: ' + err.message);
  }
}

async function copyToClipboard() {
  if (!currentResult) return;
  try {
    await navigator.clipboard.writeText(currentResult.markdown);
    showToast('📋 Copied to clipboard!');
  } catch {
    showToast('❌ Copy failed');
  }
}

async function viewChunks() {
  if (!currentJobId) return;
  const chunksView = document.getElementById('chunks-view');

  if (!chunksView.classList.contains('hidden')) {
    chunksView.classList.add('hidden');
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/chunks/${currentJobId}`);
    const data = await res.json();

    document.getElementById('chunks-stats').textContent =
      `${data.chunkCount} chunks • ~${data.totalTokens.toLocaleString()} tokens total`;

    document.getElementById('chunks-list').innerHTML = data.chunks.map(c => `
      <div class="chunk-item">
        <div class="chunk-item-header">
          <span class="chunk-title">${escapeHtml(c.title)}</span>
          <span class="chunk-tokens">~${c.tokens} tokens</span>
        </div>
        <div class="chunk-preview">${escapeHtml(c.content.substring(0, 200))}...</div>
      </div>
    `).join('');

    chunksView.classList.remove('hidden');
  } catch (err) {
    showToast('❌ Failed to load chunks');
  }
}

// ============================================================
//  OPTIMIZER
// ============================================================

let currentOptimizedMd = '';

function updateTokenLabel(val) {
  const label = val >= 1000 ? (val / 1000) + 'K' : val;
  document.getElementById('token-budget-value').textContent = label;
}

async function optimizeDocs() {
  if (!currentJobId) return;
  const optView = document.getElementById('optimizer-view');

  if (!optView.classList.contains('hidden')) {
    optView.classList.add('hidden');
    return;
  }

  optView.classList.remove('hidden');
  await fetchOptimizedDocs();
}

async function reoptimize() {
  await fetchOptimizedDocs();
}

async function fetchOptimizedDocs() {
  const budget = document.getElementById('token-budget').value;
  const preview = document.getElementById('optimized-preview');
  const statsContainer = document.getElementById('optimizer-stats');

  preview.textContent = 'Optimizing docs for execution... 🐹⚡';
  statsContainer.innerHTML = '';

  try {
    const res = await fetch(`${API_BASE}/api/optimize/${currentJobId}?maxTokens=${budget}`);
    const data = await res.json();

    if (res.ok) {
      currentOptimizedMd = data.optimized;
      preview.textContent = data.optimized.substring(0, 5000) + (data.optimized.length > 5000 ? '\n\n... (preview truncated)' : '');

      statsContainer.innerHTML = `
        <div class="opt-stat reduction">
          <span class="opt-stat-value">-${data.stats.reduction}</span>
          <span class="opt-stat-label">bloat removed</span>
        </div>
        <div class="opt-stat">
          <span class="opt-stat-value">~${data.stats.optimizedTokens.toLocaleString()}</span>
          <span class="opt-stat-label">tokens output</span>
        </div>
        <div class="opt-stat">
          <span class="opt-stat-value">${data.stats.sectionsIncluded}/${data.stats.sectionsTotal}</span>
          <span class="opt-stat-label">units kept</span>
        </div>
      `;
    } else {
      preview.textContent = 'Optimization failed: ' + data.error;
    }
  } catch (err) {
    preview.textContent = 'Error: ' + err.message;
  }
}

async function downloadOptimized() {
  if (!currentJobId) return;
  const budget = document.getElementById('token-budget').value;
  window.open(`${API_BASE}/api/optimize/${currentJobId}/download?maxTokens=${budget}`, '_blank');
}

async function copyOptimized() {
  if (!currentOptimizedMd) return;
  try {
    await navigator.clipboard.writeText(currentOptimizedMd);
    showToast('📋 Copied optimized docs!');
  } catch {
    showToast('❌ Copy failed');
  }
}

// ============================================================
//  WORKSPACE
// ============================================================

async function loadWorkspaces() {
  try {
    const res = await fetch(`${API_BASE}/api/workspace`);
    const workspaces = await res.json();

    const container = document.getElementById('workspaces-list');

    if (workspaces.length === 0) {
      container.innerHTML = '<div class="empty-state">No workspaces yet. Create one above!</div>';
      return;
    }

    container.innerHTML = workspaces.map(ws => `
      <div class="ws-card" data-ws-id="${ws.id}">
        <div class="ws-card-header">
          <div>
            <div class="ws-card-title">📚 ${escapeHtml(ws.name)}</div>
            <div class="ws-card-meta">${ws.sourceCount} sources • Created ${new Date(ws.createdAt).toLocaleDateString()}</div>
          </div>
          ${ws.hasMergedOutput ? '<span class="chunk-tokens">Built ✓</span>' : ''}
        </div>
        <div class="ws-card-actions">
          <button class="btn-secondary btn-sm" onclick="buildWorkspace('${ws.id}')">🔨 Build</button>
          <button class="btn-secondary btn-sm" onclick="downloadWorkspace('${ws.id}')">⬇️ Download</button>
          <button class="btn-ghost btn-sm" onclick="deleteWorkspace('${ws.id}')">🗑️ Delete</button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    console.error('Failed to load workspaces:', err);
  }
}

async function createWorkspace() {
  const name = document.getElementById('ws-name-input').value.trim();
  if (!name) return;

  try {
    await fetch(`${API_BASE}/api/workspace`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    document.getElementById('ws-name-input').value = '';
    loadWorkspaces();
    showToast('✅ Workspace created');
  } catch (err) {
    showToast('❌ Failed to create workspace');
  }
}

async function deleteWorkspace(id) {
  try {
    await fetch(`${API_BASE}/api/workspace/${id}`, { method: 'DELETE' });
    loadWorkspaces();
    showToast('🗑️ Workspace deleted');
  } catch (err) {
    showToast('❌ Failed to delete');
  }
}

async function buildWorkspace(id) {
  try {
    const res = await fetch(`${API_BASE}/api/workspace/${id}/build`, { method: 'POST' });
    const data = await res.json();

    if (data.markdown) {
      showToast(`✅ Built! ${data.sourceCount} sources, ${(data.totalLength / 1024).toFixed(1)} KB`);
      loadWorkspaces();
    } else {
      showToast('⚠️ Workspace is empty. Add some docs first!');
    }
  } catch (err) {
    showToast('❌ Build failed');
  }
}

async function downloadWorkspace(id) {
  window.open(`${API_BASE}/api/workspace/${id}/download`, '_blank');
}

// Add to workspace modal
async function addToWorkspace() {
  if (!currentJobId) return;

  try {
    const res = await fetch(`${API_BASE}/api/workspace`);
    const workspaces = await res.json();

    const list = document.getElementById('ws-modal-list');

    if (workspaces.length === 0) {
      list.innerHTML = '<div class="empty-state">No workspaces. Create one in the Workspace tab first!</div>';
    } else {
      list.innerHTML = workspaces.map(ws => `
        <div class="ws-modal-item" onclick="addJobToWorkspace('${ws.id}')">
          <span>📚 ${escapeHtml(ws.name)}</span>
          <span style="font-size:11px;color:var(--text-tertiary)">${ws.sourceCount} sources</span>
        </div>
      `).join('');
    }

    document.getElementById('ws-modal').classList.remove('hidden');
  } catch (err) {
    showToast('❌ Failed to load workspaces');
  }
}

async function addJobToWorkspace(wsId) {
  try {
    const url = document.getElementById('url-input').value.trim();
    await fetch(`${API_BASE}/api/workspace/${wsId}/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: currentJobId,
        url,
        type: currentSourceType,
      }),
    });
    closeModal();
    showToast('✅ Added to workspace');
  } catch (err) {
    showToast('❌ Failed to add');
  }
}

function closeModal() {
  document.getElementById('ws-modal').classList.add('hidden');
}

// ============================================================
//  AGENT API TAB
// ============================================================

async function loadAgentInfo() {
  try {
    const res = await fetch(`${API_BASE}/api/agent/info`);
    const data = await res.json();

    const docsContainer = document.getElementById('agent-active-docs');

    if (data.activeDocs.length === 0) {
      docsContainer.innerHTML = '<div class="empty-state">No docs loaded. Scrape something first!</div>';
    } else {
      docsContainer.innerHTML = data.activeDocs.map(doc => `
        <div class="active-doc-item">
          <span>${escapeHtml(doc.title)} <span style="color:var(--text-tertiary)">(${doc.pages} pages)</span></span>
          <span class="active-doc-id">${doc.jobId}</span>
        </div>
      `).join('');
    }
  } catch (err) {
    console.error('Failed to load agent info:', err);
  }
}

async function agentQuery() {
  const query = document.getElementById('agent-query-input').value.trim();
  if (!query) return;

  const resultsContainer = document.getElementById('agent-results');
  resultsContainer.innerHTML = '<div class="empty-state">Searching...</div>';

  try {
    const res = await fetch(`${API_BASE}/api/query?q=${encodeURIComponent(query)}`);
    const data = await res.json();

    if (data.results.length === 0) {
      resultsContainer.innerHTML = '<div class="empty-state">No results found. Try a different query or scrape some docs first.</div>';
      return;
    }

    resultsContainer.innerHTML = data.results.map(r => `
      <div class="search-result">
        <div class="search-result-header">
          <span class="search-result-title">${escapeHtml(r.heading || 'Untitled')}</span>
          <span class="search-result-score">score: ${r.score}</span>
        </div>
        <div class="search-result-content">${escapeHtml(r.content.substring(0, 300))}...</div>
        ${r.source ? `<div class="search-result-source">📄 ${escapeHtml(r.source)}</div>` : ''}
      </div>
    `).join('');
  } catch (err) {
    resultsContainer.innerHTML = `<div class="empty-state">❌ Search failed: ${err.message}</div>`;
  }
}

// ============================================================
//  HISTORY (LocalStorage + Server)
// ============================================================

function saveToLocalHistory(result) {
  const history = getLocalHistory();
  history.unshift({
    jobId: currentJobId,
    title: result.title,
    url: document.getElementById('url-input').value.trim(),
    type: currentSourceType,
    pageCount: result.pageCount,
    size: (result.markdown.length / 1024).toFixed(1) + ' KB',
    scrapedAt: new Date().toISOString(),
  });
  // Keep last 30
  if (history.length > 30) history.pop();
  localStorage.setItem('moledoc_history', JSON.stringify(history));
}

function getLocalHistory() {
  try {
    return JSON.parse(localStorage.getItem('moledoc_history')) || [];
  } catch {
    return [];
  }
}

function loadHistory() {
  const history = getLocalHistory();
  const container = document.getElementById('history-list');

  if (history.length === 0) {
    container.innerHTML = '<div class="empty-state">No scrape history yet.</div>';
    return;
  }

  container.innerHTML = history.map(h => `
    <div class="history-item">
      <div class="history-info">
        <div class="history-title">${escapeHtml(h.title)}</div>
        <div class="history-url">${escapeHtml(h.url)}</div>
        <div class="history-meta">
          <span class="history-badge ${h.type || 'website'}">${h.type || 'website'}</span>
          <span>${h.pageCount} pages</span>
          <span>${h.size}</span>
          <span>${new Date(h.scrapedAt).toLocaleString()}</span>
        </div>
      </div>
      <div class="history-actions">
        <button class="btn-secondary btn-sm" onclick="rescrape('${escapeHtml(h.url)}', '${h.type || 'website'}')">🔄 Re-scrape</button>
      </div>
    </div>
  `).join('');
}

function clearHistory() {
  localStorage.removeItem('moledoc_history');
  loadHistory();
  showToast('🗑️ History cleared');
}

function rescrape(url, type) {
  switchTab('scrape');
  document.getElementById('url-input').value = url;
  setSourceType(type);
  startScrape();
}

// ============================================================
//  UI HELPERS
// ============================================================

function showSection(section) {
  ['input', 'progress', 'result', 'error'].forEach(s => {
    document.getElementById(`${s}-section`).classList.toggle('hidden', s !== section);
  });
  // Always show input at top
  if (section !== 'input') {
    document.getElementById('input-section').classList.remove('hidden');
  }
}

function showError(message) {
  document.getElementById('error-message').textContent = message;
  showSection('error');
  document.getElementById('scrape-btn').disabled = false;
}

function resetApp() {
  currentJobId = null;
  currentResult = null;
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
  showSection('input');
  document.getElementById('scrape-btn').disabled = false;
  document.getElementById('chunks-view').classList.add('hidden');
}

function shakeInput() {
  const input = document.getElementById('url-input');
  input.style.animation = 'none';
  input.offsetHeight; // reflow
  input.style.animation = 'shake 0.4s ease';
  input.focus();
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Toast notification
let toastTimeout = null;
function showToast(message) {
  let toast = document.getElementById('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(100px);
      background: rgba(17, 17, 24, 0.95);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #f0f0f5;
      padding: 10px 20px;
      border-radius: 10px;
      font-size: 13px;
      font-family: 'Inter', sans-serif;
      z-index: 200;
      transition: transform 0.3s ease;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
    `;
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.style.transform = 'translateX(-50%) translateY(0)';

  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.style.transform = 'translateX(-50%) translateY(100px)';
  }, 3000);
}

// ============================================================
//  PARTICLES BACKGROUND
// ============================================================

function initParticles() {
  const canvas = document.getElementById('particles-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  const particles = Array.from({ length: 35 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    vx: (Math.random() - 0.5) * 0.3,
    vy: (Math.random() - 0.5) * 0.3,
    r: Math.random() * 1.5 + 0.5,
  }));

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(99, 102, 241, 0.4)';

    particles.forEach(p => {
      p.x += p.vx;
      p.y += p.vy;
      if (p.x < 0 || p.x > canvas.width) p.vx *= -1;
      if (p.y < 0 || p.y > canvas.height) p.vy *= -1;

      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    });

    // Draw connections
    ctx.strokeStyle = 'rgba(99, 102, 241, 0.08)';
    ctx.lineWidth = 0.5;
    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const dx = particles[i].x - particles[j].x;
        const dy = particles[i].y - particles[j].y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 150) {
          ctx.beginPath();
          ctx.moveTo(particles[i].x, particles[i].y);
          ctx.lineTo(particles[j].x, particles[j].y);
          ctx.stroke();
        }
      }
    }

    requestAnimationFrame(draw);
  }
  draw();
}

// Add shake animation
const style = document.createElement('style');
style.textContent = `@keyframes shake { 0%,100%{transform:translateX(0)} 25%{transform:translateX(-6px)} 75%{transform:translateX(6px)} }`;
document.head.appendChild(style);

// ============================================================
//  INIT
// ============================================================

document.addEventListener('DOMContentLoaded', () => {
  initParticles();

  // Auto-detect GitHub URLs on paste
  document.getElementById('url-input').addEventListener('input', (e) => {
    const val = e.target.value;
    if (val.includes('github.com') && currentSourceType !== 'github') {
      setSourceType('github');
    } else if (!val.includes('github.com') && currentSourceType !== 'website') {
      setSourceType('website');
    }
  });

  // Enter key to start scrape
  document.getElementById('url-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') startScrape();
  });
});
