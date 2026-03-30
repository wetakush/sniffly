// ============================================
// Sniffly — Renderer Logic
// ============================================

(function () {
  'use strict';

  // ---- State ----
  const state = {
    requests: new Map(),       // id -> { request, response }
    selectedRequestId: null,
    interceptQueue: [],
    currentInterceptId: null,
    repeaterTabs: [],
    activeRepeaterTab: null,
    repeaterCounter: 0,
    requestCount: 0,
    filterText: ''
  };

  // ---- DOM refs ----
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // ---- Window controls ----
  $('#btn-minimize').addEventListener('click', () => window.sniffly.minimize());
  $('#btn-maximize').addEventListener('click', () => window.sniffly.maximize());
  $('#btn-close').addEventListener('click', () => window.sniffly.close());

  // ---- GitHub link ----
  $('#github-link').addEventListener('click', (e) => {
    e.preventDefault();
    window.sniffly.openExternal('https://github.com/wetakush/sniffly');
  });

  // ---- Export CA ----
  $('#btn-export-ca').addEventListener('click', async () => {
    const path = await window.sniffly.exportCa();
    if (path) {
      showToast('CA certificate exported to ' + path);
    }
  });

  // ---- Launch Browser ----
  let browserRunning = false;

  async function launchBrowser() {
    if (browserRunning) {
      await window.sniffly.closeBrowser();
      browserRunning = false;
      updateBrowserStatus();
      return;
    }

    const result = await window.sniffly.launchBrowser(8888);
    if (result.success) {
      browserRunning = true;
      updateBrowserStatus();
      showToast(`Launched ${result.browser} with proxy`);
    } else {
      showToast(result.error);
    }
  }

  function updateBrowserStatus() {
    const el = $('#browser-status');
    const sidebarBtn = $('#btn-launch-browser');
    if (browserRunning) {
      el.textContent = 'Browser: active';
      el.style.color = 'var(--green)';
      sidebarBtn.style.color = 'var(--green)';
      sidebarBtn.title = 'Close proxied browser';
    } else {
      el.textContent = '';
      sidebarBtn.style.color = '';
      sidebarBtn.title = 'Open Browser with Proxy';
    }
  }

  $('#btn-launch-browser').addEventListener('click', launchBrowser);

  // The "Open Browser" button in the empty state
  const mainLaunchBtn = $('#btn-launch-browser-main');
  if (mainLaunchBtn) {
    mainLaunchBtn.addEventListener('click', launchBrowser);
  }

  window.sniffly.onBrowserClosed(() => {
    browserRunning = false;
    updateBrowserStatus();
  });

  window.sniffly.onBrowserError((msg) => {
    browserRunning = false;
    updateBrowserStatus();
    showToast('Browser error: ' + msg);
  });

  // ---- Tab navigation ----
  $$('.sidebar-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.sidebar-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      $$('.tab-panel').forEach(p => p.classList.remove('active'));
      $(`#panel-${tab.dataset.tab}`).classList.add('active');
    });
  });

  // ---- Proxy events ----
  window.sniffly.onRequest((data) => {
    state.requestCount++;
    state.requests.set(data.id, { request: data, response: null });
    addHistoryRow(data);
    updateRequestCount();
  });

  window.sniffly.onResponse((data) => {
    const entry = state.requests.get(data.id);
    if (entry) {
      entry.response = data;
      updateHistoryRow(data.id);

      // Update detail panel if this request is selected
      if (state.selectedRequestId === data.id) {
        showRequestDetail(data.id);
      }
    }
  });

  window.sniffly.onIntercept((data) => {
    state.interceptQueue.push(data);
    updateInterceptBadge();
    addInterceptRow(data);
  });

  window.sniffly.onError((msg) => {
    showToast('Proxy error: ' + msg);
  });

  // Set proxy status to online on load (auto-started)
  setTimeout(() => {
    $('#proxy-status-dot').classList.add('online');
    $('#proxy-status-text').textContent = 'Proxy: running';
  }, 500);

  // ====================
  // HISTORY
  // ====================

  function addHistoryRow(req) {
    const empty = $('#history-empty');
    if (empty) empty.style.display = 'none';

    const tbody = $('#history-body');
    const tr = document.createElement('tr');
    tr.id = `req-row-${req.id}`;
    tr.dataset.id = req.id;

    const methodClass = `method-${req.method}`;
    const host = req.host || '-';
    const path = req.path || req.url || '-';

    tr.innerHTML = `
      <td class="col-id">${req.id}</td>
      <td class="col-method"><span class="method-badge ${methodClass}">${req.method}</span></td>
      <td class="col-host">${escapeHtml(host)}</td>
      <td class="col-path" title="${escapeHtml(path)}">${escapeHtml(path)}</td>
      <td class="col-status"><span class="status-badge" id="status-${req.id}">...</span></td>
      <td class="col-type" id="type-${req.id}">-</td>
      <td class="col-size" id="size-${req.id}">-</td>
      <td class="col-time" id="time-${req.id}">-</td>
    `;

    tr.addEventListener('click', () => {
      $$('.history-table tbody tr').forEach(r => r.classList.remove('selected'));
      tr.classList.add('selected');
      state.selectedRequestId = req.id;
      showRequestDetail(req.id);
    });

    // Apply filter
    if (state.filterText) {
      const text = `${req.method} ${host} ${path}`.toLowerCase();
      if (!text.includes(state.filterText)) {
        tr.style.display = 'none';
      }
    }

    tbody.insertBefore(tr, tbody.firstChild);
  }

  function updateHistoryRow(id) {
    const entry = state.requests.get(id);
    if (!entry || !entry.response) return;
    const res = entry.response;

    if (res.dropped) {
      const statusEl = $(`#status-${id}`);
      if (statusEl) {
        statusEl.textContent = 'DROP';
        statusEl.className = 'status-badge status-5xx';
      }
      return;
    }

    const statusEl = $(`#status-${id}`);
    if (statusEl) {
      statusEl.textContent = res.statusCode;
      const statusClass = getStatusClass(res.statusCode);
      statusEl.className = `status-badge ${statusClass}`;
    }

    const typeEl = $(`#type-${id}`);
    if (typeEl && res.headers) {
      const ct = res.headers['content-type'] || '-';
      typeEl.textContent = ct.split(';')[0].trim();
      typeEl.title = ct;
    }

    const sizeEl = $(`#size-${id}`);
    if (sizeEl) {
      sizeEl.textContent = res.size != null ? formatSize(res.size) : '-';
    }

    const timeEl = $(`#time-${id}`);
    if (timeEl) {
      timeEl.textContent = res.time != null ? `${res.time}ms` : '-';
    }
  }

  function showRequestDetail(id) {
    const detail = $('#history-detail');
    const entry = state.requests.get(id);
    if (!entry) return;

    detail.style.display = 'flex';

    const reqContent = $('#detail-request-content');
    reqContent.textContent = entry.request.raw || formatRequestData(entry.request);

    const resContent = $('#detail-response-content');
    if (entry.response && !entry.response.dropped) {
      resContent.textContent = entry.response.raw || formatResponseData(entry.response);
    } else if (entry.response && entry.response.dropped) {
      resContent.textContent = '[ Request was dropped ]';
    } else {
      resContent.textContent = '[ Waiting for response... ]';
    }
  }

  // Detail sub-tabs
  $$('.detail-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.detail-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      const target = tab.dataset.detail;
      $('#detail-request').style.display = target === 'request' ? 'block' : 'none';
      $('#detail-response').style.display = target === 'response' ? 'block' : 'none';
    });
  });

  // Search/filter
  $('#history-search').addEventListener('input', (e) => {
    state.filterText = e.target.value.toLowerCase();
    filterHistory();
  });

  function filterHistory() {
    $$('.history-table tbody tr').forEach(tr => {
      if (!state.filterText) {
        tr.style.display = '';
        return;
      }
      const text = tr.textContent.toLowerCase();
      tr.style.display = text.includes(state.filterText) ? '' : 'none';
    });
  }

  // Clear history
  $('#btn-clear-history').addEventListener('click', () => {
    state.requests.clear();
    state.requestCount = 0;
    state.selectedRequestId = null;
    $('#history-body').innerHTML = '';
    $('#history-detail').style.display = 'none';
    $('#history-empty').style.display = 'flex';
    updateRequestCount();
  });

  // Send to repeater
  $('#btn-send-to-repeater').addEventListener('click', () => {
    if (!state.selectedRequestId) return;
    const entry = state.requests.get(state.selectedRequestId);
    if (!entry) return;
    createRepeaterTab(entry.request);

    // Switch to repeater tab
    $$('.sidebar-tab').forEach(t => t.classList.remove('active'));
    document.querySelector('[data-tab="repeater"]').classList.add('active');
    $$('.tab-panel').forEach(p => p.classList.remove('active'));
    $('#panel-repeater').classList.add('active');
  });

  // ====================
  // INTERCEPT
  // ====================

  const interceptToggle = $('#intercept-toggle');

  interceptToggle.addEventListener('change', () => {
    const enabled = interceptToggle.checked;
    window.sniffly.setIntercept(enabled);

    if (enabled) {
      $('#intercept-status-label').textContent = 'Intercept is on';
      $('#intercept-empty-text').textContent = 'Waiting for requests...';
    } else {
      $('#intercept-status-label').textContent = 'Intercept is off';
      $('#intercept-empty-text').textContent = 'Intercept is off';
      state.interceptQueue = [];
      state.currentInterceptId = null;
      $('#intercept-queue-body').innerHTML = '';
      $('#intercept-table-wrapper').style.display = 'none';
      $('#intercept-detail').style.display = 'none';
      $('#intercept-empty').style.display = 'flex';
      updateInterceptBadge();
    }
  });

  function addInterceptRow(data) {
    $('#intercept-empty').style.display = 'none';
    $('#intercept-table-wrapper').style.display = 'block';

    const tbody = $('#intercept-queue-body');
    const tr = document.createElement('tr');
    tr.id = `intercept-row-${data.id}`;
    tr.dataset.id = data.id;

    const methodClass = `method-${data.method}`;
    tr.innerHTML = `
      <td class="col-id">${data.id}</td>
      <td class="col-method"><span class="method-badge ${methodClass}">${data.method}</span></td>
      <td class="col-host">${escapeHtml(data.host || '-')}</td>
      <td class="col-path" title="${escapeHtml(data.path || data.url)}">${escapeHtml(data.path || data.url)}</td>
      <td class="col-intercept-actions">
        <div class="intercept-row-actions">
          <button class="intercept-row-btn fwd" data-action="fwd" title="Forward">Fwd</button>
          <button class="intercept-row-btn drp" data-action="drp" title="Drop">Drop</button>
        </div>
      </td>
    `;

    // Click row to select & edit
    tr.addEventListener('click', (e) => {
      if (e.target.closest('.intercept-row-btn')) return;
      selectInterceptRow(data.id);
    });

    // Inline forward button
    tr.querySelector('[data-action="fwd"]').addEventListener('click', () => {
      window.sniffly.forwardRequest(data.id, null);
      removeInterceptItem(data.id);
    });

    // Inline drop button
    tr.querySelector('[data-action="drp"]').addEventListener('click', () => {
      window.sniffly.dropRequest(data.id);
      removeInterceptItem(data.id);
    });

    tbody.appendChild(tr);

    // Auto-select first item
    if (!state.currentInterceptId) {
      selectInterceptRow(data.id);
    }
  }

  function selectInterceptRow(id) {
    const data = state.interceptQueue.find(d => d.id === id);
    if (!data) return;

    state.currentInterceptId = id;

    // Highlight row
    $$('#intercept-queue-body tr').forEach(r => r.classList.remove('selected'));
    const row = $(`#intercept-row-${id}`);
    if (row) row.classList.add('selected');

    // Show detail editor
    $('#intercept-detail').style.display = 'flex';
    $('#intercept-method').textContent = data.method;
    $('#intercept-url').textContent = data.url;
    $('#intercept-editor').value = data.raw || formatRequestData(data);
  }

  function removeInterceptItem(id) {
    state.interceptQueue = state.interceptQueue.filter(d => d.id !== id);
    const row = $(`#intercept-row-${id}`);
    if (row) row.remove();

    if (state.currentInterceptId === id) {
      state.currentInterceptId = null;
      if (state.interceptQueue.length > 0) {
        selectInterceptRow(state.interceptQueue[0].id);
      } else {
        $('#intercept-detail').style.display = 'none';
        $('#intercept-table-wrapper').style.display = 'none';
        $('#intercept-empty').style.display = 'flex';
        if (interceptToggle.checked) {
          $('#intercept-empty-text').textContent = 'Waiting for requests...';
        }
      }
    }

    updateInterceptBadge();
  }

  function updateInterceptBadge() {
    const badge = $('#intercept-badge');
    const total = state.interceptQueue.length;
    if (total > 0) {
      badge.textContent = total;
      badge.style.display = 'flex';
    } else {
      badge.style.display = 'none';
    }
  }

  // Forward selected
  $('#btn-forward').addEventListener('click', () => {
    if (!state.currentInterceptId) return;
    window.sniffly.forwardRequest(state.currentInterceptId, null);
    removeInterceptItem(state.currentInterceptId);
  });

  // Forward edited
  $('#btn-forward-edited').addEventListener('click', () => {
    if (!state.currentInterceptId) return;
    const edited = $('#intercept-editor').value;
    window.sniffly.forwardRequest(state.currentInterceptId, edited);
    removeInterceptItem(state.currentInterceptId);
  });

  // Drop selected
  $('#btn-drop').addEventListener('click', () => {
    if (!state.currentInterceptId) return;
    window.sniffly.dropRequest(state.currentInterceptId);
    removeInterceptItem(state.currentInterceptId);
  });

  // Forward all
  $('#btn-forward-all').addEventListener('click', () => {
    const ids = state.interceptQueue.map(d => d.id);
    ids.forEach(id => window.sniffly.forwardRequest(id, null));
    state.interceptQueue = [];
    state.currentInterceptId = null;
    $('#intercept-queue-body').innerHTML = '';
    $('#intercept-table-wrapper').style.display = 'none';
    $('#intercept-detail').style.display = 'none';
    $('#intercept-empty').style.display = 'flex';
    if (interceptToggle.checked) {
      $('#intercept-empty-text').textContent = 'Waiting for requests...';
    }
    updateInterceptBadge();
  });

  // Drop all
  $('#btn-drop-all').addEventListener('click', () => {
    const ids = state.interceptQueue.map(d => d.id);
    ids.forEach(id => window.sniffly.dropRequest(id));
    state.interceptQueue = [];
    state.currentInterceptId = null;
    $('#intercept-queue-body').innerHTML = '';
    $('#intercept-table-wrapper').style.display = 'none';
    $('#intercept-detail').style.display = 'none';
    $('#intercept-empty').style.display = 'flex';
    if (interceptToggle.checked) {
      $('#intercept-empty-text').textContent = 'Waiting for requests...';
    }
    updateInterceptBadge();
  });

  // Send intercepted to repeater
  $('#btn-intercept-to-repeater').addEventListener('click', () => {
    if (!state.currentInterceptId) return;
    const data = state.interceptQueue.find(d => d.id === state.currentInterceptId);
    if (!data) return;
    createRepeaterTab(data);

    $$('.sidebar-tab').forEach(t => t.classList.remove('active'));
    document.querySelector('[data-tab="repeater"]').classList.add('active');
    $$('.tab-panel').forEach(p => p.classList.remove('active'));
    $('#panel-repeater').classList.add('active');
  });

  // ====================
  // REPEATER
  // ====================

  function createRepeaterTab(requestData) {
    const tabId = ++state.repeaterCounter;
    const tabName = requestData
      ? `${requestData.method} ${requestData.host || ''}`.substring(0, 30)
      : `Tab ${tabId}`;

    const tab = {
      id: tabId,
      name: tabName,
      method: requestData?.method || 'GET',
      url: requestData?.url || 'https://',
      headers: requestData?.raw || buildDefaultRequest(),
      response: null,
      loading: false
    };

    state.repeaterTabs.push(tab);
    renderRepeaterTabs();
    switchRepeaterTab(tabId);
    $('#repeater-empty').style.display = 'none';
  }

  function renderRepeaterTabs() {
    const bar = $('#repeater-tabs-bar');
    bar.innerHTML = '';

    state.repeaterTabs.forEach(tab => {
      const btn = document.createElement('div');
      btn.className = `repeater-tab-btn ${tab.id === state.activeRepeaterTab ? 'active' : ''}`;
      btn.innerHTML = `
        <span>${escapeHtml(tab.name)}</span>
        <button class="repeater-tab-close" data-close="${tab.id}">&times;</button>
      `;

      btn.addEventListener('click', (e) => {
        if (e.target.closest('.repeater-tab-close')) return;
        switchRepeaterTab(tab.id);
      });

      btn.querySelector('.repeater-tab-close').addEventListener('click', () => {
        closeRepeaterTab(tab.id);
      });

      bar.appendChild(btn);
    });
  }

  function switchRepeaterTab(tabId) {
    // Save current tab state
    saveCurrentRepeaterState();

    state.activeRepeaterTab = tabId;
    renderRepeaterTabs();
    renderRepeaterPane(tabId);
  }

  function saveCurrentRepeaterState() {
    if (!state.activeRepeaterTab) return;
    const tab = state.repeaterTabs.find(t => t.id === state.activeRepeaterTab);
    if (!tab) return;

    const editor = $('#repeater-container .repeater-editor');
    if (editor) {
      tab.headers = editor.value;
    }

    const urlInput = $('#repeater-container .repeater-url-input');
    if (urlInput) {
      tab.url = urlInput.value;
    }

    const methodSelect = $('#repeater-container .repeater-method-select');
    if (methodSelect) {
      tab.method = methodSelect.value;
    }
  }

  function renderRepeaterPane(tabId) {
    const tab = state.repeaterTabs.find(t => t.id === tabId);
    if (!tab) return;

    const container = $('#repeater-container');

    // Remove existing panes
    container.querySelectorAll('.repeater-pane').forEach(p => p.remove());

    const pane = document.createElement('div');
    pane.className = 'repeater-pane active';
    pane.innerHTML = `
      <div class="repeater-send-bar">
        <select class="repeater-method-select">
          <option value="GET" ${tab.method === 'GET' ? 'selected' : ''}>GET</option>
          <option value="POST" ${tab.method === 'POST' ? 'selected' : ''}>POST</option>
          <option value="PUT" ${tab.method === 'PUT' ? 'selected' : ''}>PUT</option>
          <option value="PATCH" ${tab.method === 'PATCH' ? 'selected' : ''}>PATCH</option>
          <option value="DELETE" ${tab.method === 'DELETE' ? 'selected' : ''}>DELETE</option>
          <option value="HEAD" ${tab.method === 'HEAD' ? 'selected' : ''}>HEAD</option>
          <option value="OPTIONS" ${tab.method === 'OPTIONS' ? 'selected' : ''}>OPTIONS</option>
        </select>
        <input type="text" class="repeater-url-input" value="${escapeAttr(tab.url)}" placeholder="https://example.com/api/endpoint">
        <button class="btn btn-primary repeater-send-btn">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          Send
        </button>
      </div>
      <div class="repeater-split">
        <div class="repeater-request">
          <div class="repeater-section-header">Request</div>
          <textarea class="repeater-editor" spellcheck="false">${escapeHtml(tab.headers)}</textarea>
        </div>
        <div class="repeater-response">
          <div class="repeater-section-header">
            Response
            <span class="repeater-response-status" style="font-family: var(--font-mono); font-weight: 400;"></span>
          </div>
          <div class="repeater-response-content">
            ${tab.response
              ? `<pre>${escapeHtml(formatRepeaterResponse(tab.response))}</pre>`
              : '<div class="repeater-response-empty">Send a request to see the response</div>'
            }
          </div>
        </div>
      </div>
    `;

    // Send button handler
    const sendBtn = pane.querySelector('.repeater-send-btn');
    const editor = pane.querySelector('.repeater-editor');
    const urlInput = pane.querySelector('.repeater-url-input');
    const methodSelect = pane.querySelector('.repeater-method-select');
    const responseContent = pane.querySelector('.repeater-response-content');
    const responseStatus = pane.querySelector('.repeater-response-status');

    sendBtn.addEventListener('click', async () => {
      const method = methodSelect.value;
      const url = urlInput.value;
      let rawRequest = editor.value.trim();

      // If the editor is empty or user edited URL/method, rebuild
      if (!rawRequest || rawRequest === buildDefaultRequest()) {
        rawRequest = `${method} ${url} HTTP/1.1\r\nHost: ${getHostFromUrl(url)}\r\n\r\n`;
      } else {
        // Update the method and URL in the first line
        const lines = rawRequest.split(/\r?\n/);
        const firstLineParts = lines[0].split(' ');
        if (firstLineParts.length >= 3) {
          lines[0] = `${method} ${url} ${firstLineParts.slice(2).join(' ')}`;
        } else {
          lines[0] = `${method} ${url} HTTP/1.1`;
        }
        rawRequest = lines.join('\r\n');
      }

      sendBtn.disabled = true;
      sendBtn.innerHTML = '<div class="spinner"></div> Sending...';
      responseContent.innerHTML = '<div class="repeater-response-empty"><div class="spinner"></div></div>';

      try {
        const response = await window.sniffly.sendRequest(rawRequest);
        tab.response = response;
        responseStatus.textContent = `${response.statusCode} ${response.statusMessage}`;
        responseStatus.style.color = getStatusColor(response.statusCode);
        responseContent.innerHTML = `<pre>${escapeHtml(formatRepeaterResponse(response))}</pre>`;
      } catch (err) {
        responseContent.innerHTML = `<pre style="color: var(--red)">Error: ${escapeHtml(err.message || String(err))}</pre>`;
      } finally {
        sendBtn.disabled = false;
        sendBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          Send
        `;
      }
    });

    container.appendChild(pane);
  }

  function closeRepeaterTab(tabId) {
    state.repeaterTabs = state.repeaterTabs.filter(t => t.id !== tabId);

    if (state.activeRepeaterTab === tabId) {
      if (state.repeaterTabs.length > 0) {
        switchRepeaterTab(state.repeaterTabs[state.repeaterTabs.length - 1].id);
      } else {
        state.activeRepeaterTab = null;
        const container = $('#repeater-container');
        container.querySelectorAll('.repeater-pane').forEach(p => p.remove());
        $('#repeater-empty').style.display = 'flex';
      }
    }

    renderRepeaterTabs();
  }

  // New repeater tab button
  $('#btn-new-repeater').addEventListener('click', () => {
    createRepeaterTab(null);
  });

  // ====================
  // HELPERS
  // ====================

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function getStatusClass(code) {
    if (code < 200) return 'status-1xx';
    if (code < 300) return 'status-2xx';
    if (code < 400) return 'status-3xx';
    if (code < 500) return 'status-4xx';
    return 'status-5xx';
  }

  function getStatusColor(code) {
    if (code < 200) return 'var(--text-secondary)';
    if (code < 300) return 'var(--green)';
    if (code < 400) return 'var(--yellow)';
    if (code < 500) return 'var(--orange)';
    return 'var(--red)';
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escapeAttr(str) {
    if (!str) return '';
    return str.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatRequestData(req) {
    let result = `${req.method} ${req.path || req.url} HTTP/${req.httpVersion || '1.1'}\r\n`;
    if (req.headers) {
      for (const [key, val] of Object.entries(req.headers)) {
        result += `${key}: ${val}\r\n`;
      }
    }
    result += '\r\n';
    if (req.body) result += req.body;
    return result;
  }

  function formatResponseData(res) {
    let result = `HTTP/1.1 ${res.statusCode} ${res.statusMessage}\r\n`;
    if (res.headers) {
      for (const [key, val] of Object.entries(res.headers)) {
        if (Array.isArray(val)) {
          val.forEach(v => { result += `${key}: ${v}\r\n`; });
        } else {
          result += `${key}: ${val}\r\n`;
        }
      }
    }
    result += '\r\n';
    if (res.body) result += res.body;
    return result;
  }

  function formatRepeaterResponse(res) {
    let result = `HTTP/1.1 ${res.statusCode} ${res.statusMessage}\r\n`;
    if (res.headers) {
      for (const [key, val] of Object.entries(res.headers)) {
        if (Array.isArray(val)) {
          val.forEach(v => { result += `${key}: ${v}\r\n`; });
        } else {
          result += `${key}: ${val}\r\n`;
        }
      }
    }
    result += '\r\n';
    if (res.body) result += res.body;
    return result;
  }

  function buildDefaultRequest() {
    return 'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: Sniffly/1.0\r\nAccept: */*\r\n\r\n';
  }

  function getHostFromUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      return u.host;
    } catch {
      return 'localhost';
    }
  }

  function updateRequestCount() {
    $('#request-count').textContent = `${state.requestCount} request${state.requestCount !== 1 ? 's' : ''}`;
  }

  function showToast(message) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.remove(), 3000);
  }

})();
