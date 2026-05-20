const API = '';
let templateFile = null;
let csvFile = null;
let csvHeaders = [];
let ws = null;
let audioFile = null;
let subtitleFile = null;
let uploadedImages = [];

/* ===== 通用上传 ===== */
function setupUpload(zoneId, inputId, onUpload) {
  const zone = document.getElementById(zoneId);
  const input = document.getElementById(inputId);
  if (!zone || !input) return;

  zone.addEventListener('click', () => input.click());
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    if (e.dataTransfer.files.length) {
      input.files = e.dataTransfer.files;
      Array.from(input.files).forEach(f => handleFile(f, onUpload));
    }
  });
  input.addEventListener('change', () => {
    if (input.files.length) Array.from(input.files).forEach(f => handleFile(f, onUpload));
  });
}

function handleFile(file, onUpload) {
  const form = new FormData();
  let endpoint = '';
  if (file.type.startsWith('video/')) {
    endpoint = 'template'; form.append('template', file);
  } else if (file.type === 'text/csv' || file.name.endsWith('.csv')) {
    endpoint = 'csv'; form.append('csv', file);
  } else if (file.type.startsWith('image/')) {
    endpoint = 'images'; form.append('images', file);
  } else if (file.type.startsWith('audio/')) {
    endpoint = 'audio'; form.append('audio', file);
  } else if (file.name.endsWith('.srt')) {
    endpoint = 'subtitle'; form.append('subtitle', file);
  } else {
    endpoint = 'images'; form.append('images', file);
  }

  fetch(`${API}/api/upload-${endpoint}`, { method: 'POST', body: form })
    .then(r => r.json())
    .then(data => {
      if (data.success) onUpload(file, data);
      else alert('上传失败: ' + (data.error || '未知错误'));
    })
    .catch(err => alert('上传出错: ' + err.message));
}

/* ===== 模板上传 ===== */
setupUpload('template-zone', 'template-input', (file, data) => {
  templateFile = data.filename;
  const chip = document.getElementById('template-info');
  chip.querySelector('.chip-text').textContent = file.name;
  chip.classList.remove('hidden');
  checkReady();
});

/* ===== CSV 上传 ===== */
setupUpload('csv-zone', 'csv-input', (file, data) => {
  csvFile = data.filename;
  csvHeaders = data.headers || [];
  const chip = document.getElementById('csv-info');
  chip.querySelector('.chip-text').textContent = `${file.name} · ${data.rowCount} 行 · ${data.headers.length} 列`;
  chip.classList.remove('hidden');
  renderCsvPreview(data.headers);
  checkReady();
});

function renderCsvPreview(headers) {
  const div = document.getElementById('csv-preview');
  div.innerHTML = `<p>可用变量 ${headers.map(h => `<span class="tag">{{${h}}}</span>`).join(' ')}</p>`;
  div.classList.remove('hidden');
}

/* ===== 文字层 / 图片层 ===== */
let overlayCount = 0;
const overlaysList = document.getElementById('overlays-list');

function createOverlayItem(type, data = {}) {
  overlayCount++;
  const el = document.createElement('div');
  el.className = 'overlay-item';
  el.dataset.id = overlayCount;
  el.dataset.type = type;

  const isImage = type === 'image';
  const sourceLabel = isImage ? 'CSV 图片列名' : '文本内容';
  const sourcePlaceholder = isImage ? '例如: photo（列值为图片文件名）' : '例如: 你好 {{name}}';
  const sourceValue = isImage ? (data.csvColumn || '') : (data.text || '');

  el.innerHTML = `
    <div class="field field-source">
      <label>${sourceLabel}</label>
      <input type="text" class="ov-source" value="${sourceValue}" placeholder="${sourcePlaceholder}">
    </div>
    <div class="overlay-row">
      <div class="field">
        <label>X 坐标</label>
        <input type="number" class="ov-x" value="${data.x ?? 100}">
      </div>
      <div class="field">
        <label>Y 坐标</label>
        <input type="number" class="ov-y" value="${data.y ?? 100}">
      </div>
      ${isImage ? `
      <div class="field">
        <label>宽度</label>
        <input type="number" class="ov-w" value="${data.width ?? 200}" placeholder="自动">
      </div>
      <div class="field">
        <label>高度</label>
        <input type="number" class="ov-h" value="${data.height ?? ''}" placeholder="自动">
      </div>
      ` : `
      <div class="field">
        <label>字号</label>
        <input type="number" class="ov-size" value="${data.fontsize ?? 48}">
      </div>
      <div class="field">
        <label>颜色</label>
        <select class="ov-color">
          <option value="white" ${data.fontcolor === 'white' ? 'selected' : ''}>白色</option>
          <option value="black" ${data.fontcolor === 'black' ? 'selected' : ''}>黑色</option>
          <option value="red" ${data.fontcolor === 'red' ? 'selected' : ''}>红色</option>
          <option value="yellow" ${data.fontcolor === 'yellow' ? 'selected' : ''}>黄色</option>
        </select>
      </div>
      `}
      <button class="btn-remove" title="删除">×</button>
    </div>
  `;
  el.querySelector('.btn-remove').addEventListener('click', () => el.remove());
  overlaysList.appendChild(el);
}

document.getElementById('add-text-overlay').addEventListener('click', () => createOverlayItem('text'));
document.getElementById('add-image-overlay').addEventListener('click', () => {
  createOverlayItem('image');
  document.getElementById('image-library').classList.remove('hidden');
});

createOverlayItem('text', { text: '{{name}}', x: 100, y: 100, fontsize: 48, fontcolor: 'white' });

/* ===== 图片素材库 ===== */
setupUpload('image-upload-zone', 'image-upload-input', (file, data) => {
  uploadedImages.push(...(data.filenames || []));
  renderImageChips();
  document.getElementById('image-library').classList.remove('hidden');
});

function renderImageChips() {
  const container = document.getElementById('image-chips');
  container.innerHTML = uploadedImages.map(f => `<span class="img-chip">🖼️ ${f}</span>`).join('');
}

/* ===== 音频 ===== */
document.getElementById('enable-audio').addEventListener('change', (e) => {
  document.getElementById('audio-panel').classList.toggle('hidden', !e.target.checked);
});

setupUpload('audio-zone', 'audio-input', (file, data) => {
  audioFile = data.filename;
  const chip = document.getElementById('audio-info');
  chip.querySelector('.chip-text').textContent = file.name;
  chip.classList.remove('hidden');
});

document.getElementById('audio-volume').addEventListener('input', (e) => {
  document.getElementById('vol-val').textContent = e.target.value + '%';
});

/* ===== 字幕 ===== */
document.getElementById('enable-subtitle').addEventListener('change', (e) => {
  document.getElementById('subtitle-panel').classList.toggle('hidden', !e.target.checked);
});

document.getElementById('subtitle-source').addEventListener('change', (e) => {
  const isCsv = e.target.value === 'csv-column';
  document.getElementById('subtitle-csv-panel').classList.toggle('hidden', !isCsv);
  document.getElementById('subtitle-srt-panel').classList.toggle('hidden', isCsv);
});

setupUpload('subtitle-zone', 'subtitle-input', (file, data) => {
  subtitleFile = data.filename;
  const chip = document.getElementById('subtitle-info');
  chip.querySelector('.chip-text').textContent = file.name;
  chip.classList.remove('hidden');
});

/* ===== 生成按钮状态 ===== */
const startBtn = document.getElementById('start-generate');
function checkReady() {
  startBtn.disabled = !(templateFile && csvFile);
}

/* ===== 开始生成 ===== */
startBtn.addEventListener('click', async () => {
  const overlays = [];
  const imageOverlays = [];

  overlaysList.querySelectorAll('.overlay-item').forEach(el => {
    const type = el.dataset.type;
    const base = {
      x: parseInt(el.querySelector('.ov-x').value) || 0,
      y: parseInt(el.querySelector('.ov-y').value) || 0,
    };
    if (type === 'text') {
      overlays.push({
        ...base,
        text: el.querySelector('.ov-source').value,
        fontsize: parseInt(el.querySelector('.ov-size').value) || 48,
        fontcolor: el.querySelector('.ov-color').value,
        box: true
      });
    } else {
      imageOverlays.push({
        ...base,
        csvColumn: el.querySelector('.ov-source').value,
        width: parseInt(el.querySelector('.ov-w').value) || null,
        height: parseInt(el.querySelector('.ov-h').value) || null,
      });
    }
  });

  const payload = {
    templateFile,
    csvFile,
    overlays,
    imageOverlays,
    outputPrefix: document.getElementById('output-prefix').value || 'video'
  };

  const enableAudio = document.getElementById('enable-audio').checked;
  if (enableAudio && audioFile) {
    payload.audioConfig = {
      file: audioFile,
      mode: document.getElementById('audio-mode').value,
      volume: parseInt(document.getElementById('audio-volume').value) / 100
    };
  }

  const enableSubtitle = document.getElementById('enable-subtitle').checked;
  if (enableSubtitle) {
    const subSource = document.getElementById('subtitle-source').value;
    payload.subtitleConfig = {
      type: subSource === 'csv-column' ? 'text' : 'file',
      position: document.getElementById('subtitle-pos').value,
      fontsize: parseInt(document.getElementById('subtitle-size').value) || 36,
      fontcolor: document.getElementById('subtitle-color').value
    };
    if (subSource === 'csv-column') {
      payload.subtitleConfig.csvColumn = document.getElementById('subtitle-column').value;
    } else if (subSource === 'srt-file' && subtitleFile) {
      payload.subtitleConfig.file = subtitleFile;
    }
  }

  startBtn.disabled = true;
  document.getElementById('progress-panel').classList.remove('hidden');

  try {
    const res = await fetch(`${API}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (data.success) {
      connectWebSocket(data.jobId);
    } else {
      alert('启动失败: ' + (data.error || '未知错误'));
      startBtn.disabled = false;
    }
  } catch (err) {
    alert('请求出错: ' + err.message);
    startBtn.disabled = false;
  }
});

/* ===== WebSocket 进度 ===== */
function connectWebSocket(jobId) {
  if (ws) ws.close();
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${protocol}//${window.location.host}`);

  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.jobId !== jobId && msg.type !== 'connected') return;

    if (msg.type === 'progress') {
      const overall = msg.overallProgress || 0;
      document.getElementById('progress-fill').style.width = overall + '%';
      document.getElementById('progress-text').textContent =
        `正在生成 ${msg.current} / ${msg.total}（当前进度 ${msg.itemProgress}%）`;
    } else if (msg.type === 'item-complete') {
      document.getElementById('progress-text').textContent = `${msg.filename} 已完成`;
    } else if (msg.type === 'complete') {
      document.getElementById('progress-fill').style.width = '100%';
      document.getElementById('progress-text').textContent = '全部完成 ✨';
      startBtn.disabled = false;
      loadJobs();
    } else if (msg.type === 'item-error') {
      document.getElementById('progress-text').textContent = `第 ${msg.index + 1} 个生成出错`;
    }
  };
}

/* ===== 任务列表 ===== */
async function loadJobs() {
  try {
    const res = await fetch(`${API}/api/jobs`);
    const jobs = await res.json();
    const container = document.getElementById('jobs-list');
    if (!jobs.length) {
      container.innerHTML = '';
      return;
    }
    container.innerHTML = jobs.map(j => `
      <div class="job-item">
        <div class="job-info">
          <div class="job-id">
            任务 ${j.id.slice(0, 8)}
            <span class="job-status ${j.status}">${statusLabel(j.status)}</span>
          </div>
          <div class="job-meta">
            共 ${j.total} 个 · 成功 ${j.completed} · 失败 ${j.failed} · ${new Date(j.createdAt).toLocaleString()}
          </div>
        </div>
        <div class="job-actions">
          ${j.outputs.map(f => `<a href="/output/${f}" download target="_blank">下载</a>`).join('')}
          <button onclick="deleteJob('${j.id}')">删除</button>
        </div>
      </div>
    `).join('');
  } catch (e) {
    console.error('加载任务失败', e);
  }
}

function statusLabel(s) {
  const map = { running: '生成中', completed: '已完成', failed: '失败', partial: '部分完成' };
  return map[s] || s;
}

async function deleteJob(id) {
  if (!confirm('确定删除此任务及所有输出文件？')) return;
  await fetch(`${API}/api/jobs/${id}`, { method: 'DELETE' });
  loadJobs();
}

loadJobs();
