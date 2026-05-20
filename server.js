const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const WebSocket = require('ws');
const http = require('http');
const { spawn } = require('child_process');

let ffmpegPath;
try {
  ffmpegPath = require('@ffmpeg-installer/ffmpeg').path;
} catch (e) {
  ffmpegPath = 'ffmpeg';
}

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;

// Ensure directories exist
const dirs = ['uploads/templates', 'uploads/data', 'uploads/images', 'uploads/audio', 'uploads/subtitles', 'output'];
dirs.forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

app.use(cors());
app.use(express.json());
app.use(express.static('public'));
app.use('/output', express.static('output'));

// Multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (file.fieldname === 'template') cb(null, 'uploads/templates');
    else if (file.fieldname === 'csv') cb(null, 'uploads/data');
    else if (file.fieldname === 'images') cb(null, 'uploads/images');
    else if (file.fieldname === 'audio') cb(null, 'uploads/audio');
    else if (file.fieldname === 'subtitle') cb(null, 'uploads/subtitles');
    else cb(null, 'uploads');
  },
  filename: (req, file, cb) => {
    const unique = uuidv4() + path.extname(file.originalname);
    cb(null, unique);
  }
});
const upload = multer({ storage });

const jobs = {};

function broadcast(jobId, data) {
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ jobId, ...data }));
    }
  });
}

function parseCSV(content) {
  const lines = content.trim().split(/\r?\n/).filter(l => l.trim());
  if (lines.length === 0) return { headers: [], rows: [] };

  const parseLine = (line) => {
    const result = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(line => {
    const values = parseLine(line);
    const row = {};
    headers.forEach((h, i) => { row[h] = values[i] !== undefined ? values[i] : ''; });
    return row;
  });

  return { headers, rows };
}

function escapeDrawtext(text) {
  return text.replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/\n/g, '\\n');
}

function computeSubtitlePosition(pos, fontSize) {
  switch (pos) {
    case 'top-center': return { x: '(w-text_w)/2', y: `${fontSize + 20}` };
    case 'center': return { x: '(w-text_w)/2', y: '(h-text_h)/2' };
    case 'bottom-left': return { x: '40', y: `h-th-40` };
    case 'bottom-center':
    default: return { x: '(w-text_w)/2', y: 'h-th-40' };
  }
}

function buildFmpegCommand(templatePath, outputPath, row, options) {
  const { textOverlays, imageOverlays, audioConfig, subtitleConfig } = options;

  const inputs = ['-y', '-i', templatePath];
  const videoFilters = [];
  const audioFilters = [];
  let currentLabel = '[0:v]';

  // Text overlays
  textOverlays.forEach((o, idx) => {
    const text = escapeDrawtext(o.text.replace(/\{\{(\w+)\}\}/g, (m, key) => row[key] !== undefined ? row[key] : m));
    const nextLabel = `[vtxt${idx}]`;
    videoFilters.push(`${currentLabel}drawtext=text='${text}':x=${o.x}:y=${o.y}:fontsize=${o.fontsize}:fontcolor=${o.fontcolor}${o.box ? ':box=1:boxcolor=black@0.5' : ''}${nextLabel}`);
    currentLabel = nextLabel;
  });

  // Image overlays
  imageOverlays.forEach((o, idx) => {
    const imgFile = row[o.csvColumn];
    if (!imgFile) return;
    const imgPath = path.join('uploads/images', imgFile);
    if (!fs.existsSync(imgPath)) return;

    inputs.push('-i', imgPath);
    const inputIdx = inputs.filter(a => a === '-i').length - 1;
    const nextLabel = `[vimg${idx}]`;
    let scaleExpr = '';
    if (o.width || o.height) {
      const w = o.width || -1;
      const h = o.height || -1;
      scaleExpr = `,scale=${w}:${h}`;
    }
    videoFilters.push(`${currentLabel}[${inputIdx}:v]overlay=x=${o.x}:y=${o.y}${scaleExpr}${nextLabel}`);
    currentLabel = nextLabel;
  });

  // Subtitle (text mode)
  if (subtitleConfig && subtitleConfig.type === 'text') {
    const subText = escapeDrawtext(row[subtitleConfig.csvColumn] || '');
    if (subText) {
      const pos = computeSubtitlePosition(subtitleConfig.position, subtitleConfig.fontsize);
      const nextLabel = `[vsub]`;
      videoFilters.push(`${currentLabel}drawtext=text='${subText}':x=${pos.x}:y=${pos.y}:fontsize=${subtitleConfig.fontsize}:fontcolor=${subtitleConfig.fontcolor}:borderw=2:bordercolor=black@0.8:box=1:boxcolor=black@0.4${nextLabel}`);
      currentLabel = nextLabel;
    }
  }

  // Subtitle (file mode)
  if (subtitleConfig && subtitleConfig.type === 'file' && subtitleConfig.file) {
    const subPath = path.join('uploads/subtitles', subtitleConfig.file);
    if (fs.existsSync(subPath)) {
      const nextLabel = `[vsubf]`;
      videoFilters.push(`${currentLabel}subtitles='${subPath.replace(/\\/g, '/').replace(/:/g, '\\:')}'${nextLabel}`);
      currentLabel = nextLabel;
    }
  }

  // Audio processing
  let audioOutputLabel = null;
  if (audioConfig && audioConfig.file) {
    const audioPath = path.join('uploads/audio', audioConfig.file);
    if (fs.existsSync(audioPath)) {
      inputs.push('-i', audioPath);
      const audioInputIdx = inputs.filter(a => a === '-i').length - 1;
      if (audioConfig.mode === 'mix') {
        const vol = audioConfig.volume !== undefined ? audioConfig.volume : 0.8;
        audioFilters.push(`[0:a][${audioInputIdx}:a]amix=inputs=2:duration=first:weights='1 ${vol}'[aout]`);
        audioOutputLabel = '[aout]';
      } else {
        // replace: just use new audio
        audioFilters.push(`[${audioInputIdx}:a]acopy[aout]`);
        audioOutputLabel = '[aout]';
      }
    }
  }

  const args = [...inputs];

  // Build filter_complex
  const allFilters = [...videoFilters, ...audioFilters];
  if (allFilters.length > 0) {
    const complex = allFilters.join(';');
    args.push('-filter_complex', complex);
  }

  if (videoFilters.length > 0) {
    args.push('-map', currentLabel);
  } else {
    args.push('-map', '0:v');
  }

  if (audioOutputLabel) {
    args.push('-map', audioOutputLabel);
  } else {
    args.push('-map', '0:a?');
  }

  args.push('-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-movflags', '+faststart', outputPath);

  return { args };
}

function runFmpeg(args, onProgress) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args);
    let duration = 0;

    proc.stderr.on('data', (data) => {
      const str = data.toString();
      const durMatch = str.match(/Duration: (\d{2}):(\d{2}):(\d{2}\.\d{2})/);
      if (durMatch) {
        duration = parseInt(durMatch[1]) * 3600 + parseInt(durMatch[2]) * 60 + parseFloat(durMatch[3]);
      }
      const timeMatch = str.match(/time=(\d{2}):(\d{2}):(\d{2}\.\d{2})/);
      if (timeMatch && duration > 0) {
        const time = parseInt(timeMatch[1]) * 3600 + parseInt(timeMatch[2]) * 60 + parseFloat(timeMatch[3]);
        const progress = Math.min(100, Math.round((time / duration) * 100));
        onProgress(progress);
      }
    });

    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}`));
    });
    proc.on('error', reject);
  });
}

// Routes

app.post('/api/upload-template', upload.single('template'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({ success: true, filename: req.file.filename, originalname: req.file.originalname });
});

app.post('/api/upload-csv', upload.single('csv'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const content = fs.readFileSync(req.file.path, 'utf-8');
    const { headers, rows } = parseCSV(content);
    res.json({ success: true, filename: req.file.filename, headers, rowCount: rows.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/upload-images', upload.array('images', 50), (req, res) => {
  if (!req.files || !req.files.length) return res.status(400).json({ error: 'No files uploaded' });
  const filenames = req.files.map(f => f.filename);
  res.json({ success: true, filenames });
});

app.post('/api/upload-audio', upload.single('audio'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({ success: true, filename: req.file.filename, originalname: req.file.originalname });
});

app.post('/api/upload-subtitle', upload.single('subtitle'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({ success: true, filename: req.file.filename, originalname: req.file.originalname });
});

app.post('/api/generate', async (req, res) => {
  const { templateFile, csvFile, overlays, imageOverlays, audioConfig, subtitleConfig, outputPrefix } = req.body;
  if (!templateFile || !csvFile) {
    return res.status(400).json({ error: 'Missing template or csv' });
  }

  const templatePath = path.join('uploads/templates', templateFile);
  const csvPath = path.join('uploads/data', csvFile);

  if (!fs.existsSync(templatePath)) return res.status(400).json({ error: 'Template not found' });
  if (!fs.existsSync(csvPath)) return res.status(400).json({ error: 'CSV not found' });

  const csvContent = fs.readFileSync(csvPath, 'utf-8');
  const { rows } = parseCSV(csvContent);

  const jobId = uuidv4();
  const job = {
    id: jobId,
    status: 'running',
    total: rows.length,
    completed: 0,
    failed: 0,
    outputs: [],
    errors: [],
    createdAt: new Date().toISOString()
  };
  jobs[jobId] = job;

  res.json({ success: true, jobId });

  (async () => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const outputName = `${outputPrefix || 'video'}_${i + 1}_${Date.now()}.mp4`;
      const outputPath = path.join('output', outputName);

      try {
        const resolvedTexts = (overlays || []).map(o => ({
          text: o.text.replace(/\{\{(\w+)\}\}/g, (m, key) => row[key] !== undefined ? row[key] : m),
          x: o.x, y: o.y, fontsize: o.fontsize, fontcolor: o.fontcolor, box: o.box
        }));

        const { args } = buildFmpegCommand(templatePath, outputPath, row, {
          textOverlays: resolvedTexts,
          imageOverlays: imageOverlays || [],
          audioConfig,
          subtitleConfig
        });

        await runFmpeg(args, (prog) => {
          broadcast(jobId, {
            type: 'progress',
            current: i + 1,
            total: rows.length,
            itemProgress: prog,
            overallProgress: Math.round(((i + prog / 100) / rows.length) * 100)
          });
        });

        job.completed++;
        job.outputs.push(outputName);
        broadcast(jobId, { type: 'item-complete', filename: outputName, index: i });
      } catch (err) {
        job.failed++;
        job.errors.push({ index: i, error: err.message });
        broadcast(jobId, { type: 'item-error', index: i, error: err.message });
      }
    }

    job.status = job.failed > 0 ? (job.completed > 0 ? 'partial' : 'failed') : 'completed';
    broadcast(jobId, { type: 'complete', job });
  })();
});

app.get('/api/jobs/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

app.get('/api/jobs', (req, res) => {
  res.json(Object.values(jobs).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
});

app.delete('/api/jobs/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'Job not found' });

  job.outputs.forEach(f => {
    const p = path.join('output', f);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  });
  delete jobs[req.params.jobId];
  res.json({ success: true });
});

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ type: 'connected', message: 'WebSocket connected' }));
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
