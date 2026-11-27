var state = {

  id: '',

  dir: '',

  admin: false,

  token: '',

  files: [],

  dirs: [],

  filter: 'all',

  view: 'list',

  total: 0,

  used: 0,

  lastFilesSig: ''

};



var thumbCache = {};

var thumbQueue = [];

var thumbActive = 0;

var MAX_CONCURRENT_THUMBS = 1;

var thumbObserver = null;

var previewFileName = '';



var uploadWakeLock = null;

var uploadInProgress = false;

var uploadPausedByUser = false;

var navPriorityUntil = 0;

var CHUNK_SIZE = 131072; // 128 KiB; o servidor grava em fluxo via HTTPRaw



try {

  state.token = sessionStorage.getItem('pnas_token') || '';

  state.view = localStorage.getItem('pnas_view') || 'list';

} catch (e) {}



function $(id) { return document.getElementById(id); }

function message(t) { var el = $('message'); if (el) el.textContent = t || ''; }



function triggerNavInterrupt(ms) {

  if (!uploadInProgress) return;

  navPriorityUntil = Math.max(navPriorityUntil, Date.now() + (ms || 450));

}



function escapeHtml(s) {

  return String(s).replace(/[&<>"']/g, function(c) {

    return { '&': '\&', '<': '<', '>': '\>', '"': '\"', "'": '\'' }[c];

  });

}



function extOf(name) {

  var parts = String(name).split('.');

  return parts.length > 1 ? parts.pop().toLowerCase() : '';

}



function isImageFile(name) {

  return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].indexOf(extOf(name)) >= 0;

}



function isVideoFile(name) {

  return ['mp4', 'mov', 'm4v', 'webm', '3gp'].indexOf(extOf(name)) >= 0;

}



function category(name) {

  if (isImageFile(name)) return 'img';

  if (isVideoFile(name)) return 'vid';

  return 'doc';

}



function sizeText(n) {

  if (!n || n <= 0) return '0 B';

  if (n < 1024) return n + ' B';

  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';

  if (n < 1073741824) return (n / 1048576).toFixed(2) + ' MB';

  return (n / 1073741824).toFixed(2) + ' GB';

}



function speedText(bps) {

  if (!bps || bps <= 0) return '0 KB/s';

  if (bps < 1024) return bps.toFixed(0) + ' B/s';

  if (bps < 1048576) return (bps / 1024).toFixed(1) + ' KB/s';

  return (bps / 1048576).toFixed(2) + ' MB/s';

}



function uptimeText(sec) {

  var s = Math.max(0, Number(sec || 0));

  var h = Math.floor(s / 3600);

  var m = Math.floor((s % 3600) / 60);

  var r = s % 60;

  if (h > 0) return h + 'h ' + m + 'm';

  if (m > 0) return m + 'm ' + r + 's';

  return r + 's';

}



function getFileUrl(name, forceDownload) {

  return '/download?dir=' + encodeURIComponent(state.dir) +

         '&f=' + encodeURIComponent(name) +

         (forceDownload ? '&dl=1' : '') +

         (state.token ? '&token=' + encodeURIComponent(state.token) : '');

}



// Download via XHR Blob + <a download> com fallback direto:

// Evita que o navegador do celular abra o gerenciador externo de downloads e perca a rota do Wi-Fi sem internet

function downloadFileSafe(fileName, btnEl) {

  triggerNavInterrupt(1200);

  var url = getFileUrl(fileName, true);

  if (btnEl) {

    btnEl.disabled = true;

    btnEl.textContent = '...';

  }

  message('Baixando ' + fileName + '...');



  var xhr = new XMLHttpRequest();

  xhr.open('GET', url, true);

  xhr.responseType = 'blob';

  xhr.timeout = 60000;



  xhr.onload = function() {

    if (btnEl) {

      btnEl.disabled = false;

      btnEl.textContent = 'Baixar';

    }

    if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {

      try {

        var blobUrl = URL.createObjectURL(xhr.response);

        var a = document.createElement('a');

        a.style.display = 'none';

        a.href = blobUrl;

        a.download = fileName;

        document.body.appendChild(a);

        a.click();

        setTimeout(function() {

          document.body.removeChild(a);

          URL.revokeObjectURL(blobUrl);

        }, 1500);

        message('Download concluido: ' + fileName);

      } catch (e) {

        window.location.assign(url);

      }

    } else {

      message('Falha ao baixar (' + xhr.status + ').');

    }

  };



  xhr.onerror = function() {

    if (btnEl) {

      btnEl.disabled = false;

      btnEl.textContent = 'Baixar';

    }

    window.location.assign(url);

  };



  xhr.ontimeout = function() {

    if (btnEl) {

      btnEl.disabled = false;

      btnEl.textContent = 'Baixar';

    }

    message('Tempo esgotado ao baixar ' + fileName + '.');

  };



  xhr.send();

}



function generateBrowserThumb(fileName, boxEl, done) {

  var cacheKey = (state.dir || '') + '/' + fileName;

  var ext = (extOf(fileName) || 'FILE').slice(0, 4).toUpperCase();

  if (thumbCache[cacheKey]) {

    boxEl.innerHTML = '<img src="' + thumbCache[cacheKey] + '" alt="' + escapeHtml(fileName) + '"><span class="thumb-badge">' + ext + '</span>';

    done();

    return;

  }



  var url = getFileUrl(fileName, false);

  var thumbSize = 180;



  function finishWithDataUrl(dataUrl) {

    if (dataUrl) {

      thumbCache[cacheKey] = dataUrl;

      boxEl.innerHTML = '<img src="' + dataUrl + '" alt="' + escapeHtml(fileName) + '"><span class="thumb-badge">' + ext + '</span>';

    }

    done();

  }



  if (isImageFile(fileName)) {

    var img = new Image();

    img.onload = function() {

      try {

        var canvas = document.createElement('canvas');

        var w = img.naturalWidth || img.width || thumbSize;

        var h = img.naturalHeight || img.height || thumbSize;

        var scale = Math.max(thumbSize / w, thumbSize / h);

        canvas.width = thumbSize;

        canvas.height = thumbSize;

        var ctx = canvas.getContext('2d');

        var dw = Math.max(1, Math.round(w * scale));

        var dh = Math.max(1, Math.round(h * scale));

        var dx = Math.round((thumbSize - dw) / 2);

        var dy = Math.round((thumbSize - dh) / 2);

        ctx.drawImage(img, dx, dy, dw, dh);

        finishWithDataUrl(canvas.toDataURL('image/jpeg', 0.72));

      } catch (e) {

        boxEl.innerHTML = '<img src="' + url + '" loading="lazy" alt="' + escapeHtml(fileName) + '"><span class="thumb-badge">' + ext + '</span>';

        done();

      }

    };

    img.onerror = function() { done(); };

    img.src = url;

    return;

  }



  if (isVideoFile(fileName)) {

    var vid = document.createElement('video');

    vid.muted = true;

    vid.playsInline = true;

    vid.preload = 'metadata';



    var settled = false;

    function settleVideo(ok) {

      if (settled) return;

      settled = true;

      if (ok) {

        try {

          var canvas = document.createElement('canvas');

          var vw = vid.videoWidth || thumbSize;

          var vh = vid.videoHeight || thumbSize;

          var scale = Math.max(thumbSize / vw, thumbSize / vh);

          canvas.width = thumbSize;

          canvas.height = thumbSize;

          var ctx = canvas.getContext('2d');

          var dw = Math.max(1, Math.round(vw * scale));

          var dh = Math.max(1, Math.round(vh * scale));

          var dx = Math.round((thumbSize - dw) / 2);

          var dy = Math.round((thumbSize - dh) / 2);

          ctx.drawImage(vid, dx, dy, dw, dh);

          finishWithDataUrl(canvas.toDataURL('image/jpeg', 0.72));

          return;

        } catch (e) {}

      }

      done();

    }



    vid.onloadeddata = function() {

      try {

        if (vid.duration && isFinite(vid.duration) && vid.duration > 0.2) {

          vid.currentTime = Math.min(1.0, vid.duration * 0.1);

        } else {

          settleVideo(true);

        }

      } catch (e) {

        settleVideo(true);

      }

    };

    vid.onseeked = function() { settleVideo(true); };

    vid.onerror = function() { settleVideo(false); };

    setTimeout(function() { settleVideo(false); }, 5000);

    vid.src = url;

    return;

  }



  done();

}



function pumpThumbQueue() {

  if (uploadInProgress && !uploadPausedByUser) return;

  while (thumbActive < MAX_CONCURRENT_THUMBS && thumbQueue.length > 0) {

    var task = thumbQueue.shift();

    if (!task || !task.boxEl || !task.boxEl.isConnected || task.boxEl.getAttribute('data-thumb-done') === '1') {

      continue;

    }

    task.boxEl.setAttribute('data-thumb-done', '1');

    thumbActive++;

    generateBrowserThumb(task.fileName, task.boxEl, function() {

      thumbActive = Math.max(0, thumbActive - 1);

      pumpThumbQueue();

    });

  }

}



function enqueueLazyThumb(boxEl, fileName) {

  if (!boxEl || boxEl.getAttribute('data-thumb-queued') === '1') return;

  boxEl.setAttribute('data-thumb-queued', '1');

  thumbQueue.push({ boxEl: boxEl, fileName: fileName });

  pumpThumbQueue();

}



function setupLazyThumbObserver() {

  if (thumbObserver) {

    thumbObserver.disconnect();

    thumbObserver = null;

  }



  var boxes = document.querySelectorAll('.thumb-box[data-thumb-name]');

  if (!boxes.length) return;



  if ('IntersectionObserver' in window) {

    thumbObserver = new IntersectionObserver(function(entries) {

      for (var i = 0; i < entries.length; i++) {

        var entry = entries[i];

        if (entry.isIntersecting || entry.intersectionRatio > 0) {

          var el = entry.target;

          var fname = el.getAttribute('data-thumb-name');

          thumbObserver.unobserve(el);

          enqueueLazyThumb(el, fname);

        }

      }

    }, { root: null, rootMargin: '160px 0px', threshold: 0.01 });



    for (var i = 0; i < boxes.length; i++) {

      var b = boxes[i];

      var name = b.getAttribute('data-thumb-name');

      var ext = (extOf(name) || 'FILE').slice(0, 4).toUpperCase();

      var cacheKey = (state.dir || '') + '/' + name;

      if (thumbCache[cacheKey]) {

        b.innerHTML = '<img src="' + thumbCache[cacheKey] + '" alt="' + escapeHtml(name) + '"><span class="thumb-badge">' + ext + '</span>';

        b.setAttribute('data-thumb-done', '1');

      } else {

        thumbObserver.observe(b);

      }

    }

  } else {

    for (var j = 0; j < boxes.length; j++) {

      enqueueLazyThumb(boxes[j], boxes[j].getAttribute('data-thumb-name'));

    }

  }

}



function renderDashboard(d) {

  $('cpuFreq').textContent = (d.cpuMhz || '--') + ' MHz';

  $('ramFree').textContent = 'RAM livre: ' + sizeText(d.freeHeap || 0);

  $('wifiPower').textContent = (d.wifiTxDbm !== undefined ? d.wifiTxDbm + ' dBm' : '--');

  var cli = Number(d.clients || 0);

  $('wifiClients').textContent = 'Canal ' + (d.wifiChannel || 6) + ' • ' + cli + (cli === 1 ? ' cliente' : ' clientes');

  $('writeSpeed').textContent = speedText(d.writeSpeedBps || 0);

  $('readSpeed').textContent = speedText(d.readSpeedBps || 0);

  $('uptimeVal').textContent = uptimeText(d.uptimeSec || 0);

  $('ipVal').textContent = 'pocketnas.local (' + (d.ip || '192.168.4.1') + ')';

  $('psramFree').textContent = (d.freePsram && d.freePsram > 0) ? sizeText(d.freePsram) : 'N/A';

  $('sdBusBadge').textContent = 'SD: ' + (d.sdMode || '--');

  $('dashStatus').textContent = d.sdMounted ? 'ONLINE' : 'AGUARDANDO SD';
  if (d.uploadChunkSize) CHUNK_SIZE = Number(d.uploadChunkSize);
  if (d.performanceProfile) {
    $('performancePreset').value = d.performanceBase || 'alto';
    setPerformanceFields({cpu:d.cpuTarget||240,wifi:d.wifiIndex||0,sd:d.sdFrequencyKHz||40000,chunk:d.uploadChunkSize||131072});
    $('perfProfileNote').textContent = 'Perfil ativo: ' + d.performanceProfile;
  }

}



function fetchJsonXHR(url, callback) {

  var xhr = new XMLHttpRequest();

  xhr.open('GET', url, true);

  if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);

  xhr.timeout = 8000;

  xhr.onload = function() {

    if (xhr.status >= 200 && xhr.status < 300) {

      try { callback(null, JSON.parse(xhr.responseText)); }

      catch (e) { callback(e, null); }

    } else {

      callback(new Error('HTTP ' + xhr.status), null);

    }

  };

  xhr.onerror = function() { callback(new Error('Erro de rede'), null); };

  xhr.ontimeout = function() { callback(new Error('Timeout'), null); };

  xhr.send();

}



function computeFilesSig(dir, files) {

  var sig = (dir || '') + '|';

  for (var i = 0; i < files.length; i++) {

    sig += files[i].name + ':' + files[i].size + ';';

  }

  return sig;

}



function updateCategoryCounters() {

  var cAll = state.files.length, cImg = 0, cVid = 0, cDoc = 0;

  for (var i = 0; i < state.files.length; i++) {

    var cat = category(state.files[i].name);

    if (cat === 'img') cImg++;

    else if (cat === 'vid') cVid++;

    else cDoc++;

  }

  $('cntAll').textContent = cAll;

  $('cntImg').textContent = cImg;

  $('cntVid').textContent = cVid;

  $('cntDoc').textContent = cDoc;

}



function refresh(forceRender, onDone) {

  triggerNavInterrupt(500);

  fetchJsonXHR('/api/state?dir=' + encodeURIComponent(state.dir), function(err, d) {

    if (err || !d) {

      if (typeof onDone === 'function') onDone(false);

      return;

    }

    state.id = d.myId;

    state.dir = d.dir;

    state.admin = d.isAdmin;

    state.files = d.files || [];

    state.dirs = d.dirs || [];

    state.total = d.totalBytes || 0;

    state.used = d.usedBytes || 0;



    renderDashboard(d);

    updateCategoryCounters();



    $('deviceName').textContent = d.alias || d.myId;

    $('deviceId').textContent = d.myId;

    if (document.activeElement !== $('alias')) {

      $('alias').value = (d.alias === d.myId ? '' : d.alias);

    }

    $('storageTitle').textContent = state.admin ? 'Uso do cartao SD' : 'Armazenamento';

    $('spaceText').textContent = d.sdMounted ? (sizeText(state.used) + ' / ' + sizeText(state.total)) : 'Aguardando Wi-Fi / SD';

    $('sdStatus').textContent = d.sdMounted ? ('Cartao SD ativo (' + (d.sdMode || 'OK') + ') • Pasta: ' + d.dir) : 'Cartao SD sera montado apos conexao Wi-Fi';

    $('spaceBar').style.width = (state.total ? Math.min(100, state.used / state.total * 100) : 0) + '%';



    $('adminBanner').classList.toggle('hidden', !state.admin);

    $('adminFolder').textContent = state.dir;

    $('loginBox').classList.toggle('hidden', state.admin);

    $('adminBox').classList.toggle('hidden', !state.admin);



    if (state.admin) {

      $('folderSelect').innerHTML = state.dirs.map(function(x) {

        return '<option value="' + escapeHtml(x.path) + '"' + (x.path === state.dir ? ' selected' : '') + '>' + escapeHtml(x.alias) + '</option>';

      }).join('');

    }



    var newSig = computeFilesSig(state.dir, state.files);

    if (forceRender || newSig !== state.lastFilesSig) {

      state.lastFilesSig = newSig;

      renderFiles();

    }

    if (typeof onDone === 'function') onDone(true);

  });

}



function setViewMode(mode) {

  state.view = (mode === 'grid') ? 'grid' : 'list';

  try { localStorage.setItem('pnas_view', state.view); } catch (e) {}

  $('btnViewList').classList.toggle('active', state.view === 'list');

  $('btnViewGrid').classList.toggle('active', state.view === 'grid');

  var box = $('fileList');

  box.className = (state.view === 'grid') ? 'files-grid' : 'files-list';

  renderFiles();

}



function setFilter(f, el) {

  triggerNavInterrupt(400);

  state.filter = f;

  var chips = document.querySelectorAll('.chip');

  for (var i = 0; i < chips.length; i++) chips[i].classList.remove('active');

  if (el) el.classList.add('active');

  renderFiles();

}



function renderFiles() {

  var q = ($('search').value || '').toLowerCase();

  var list = state.files.filter(function(f) {

    return (state.filter === 'all' || category(f.name) === state.filter) && f.name.toLowerCase().indexOf(q) >= 0;

  });



  var totalListBytes = 0;

  for (var k = 0; k < list.length; k++) totalListBytes += (list[k].size || 0);

  $('listSummaryText').textContent = list.length + (list.length === 1 ? ' arquivo exibido' : ' arquivos exibidos');

  $('listSummarySize').textContent = sizeText(totalListBytes);



  var box = $('fileList');

  box.className = (state.view === 'grid') ? 'files-grid' : 'files-list';



  if (!list.length) {

    box.innerHTML = '<div class="muted" style="grid-column:1/-1">Nenhum arquivo encontrado.</div>';

    return;

  }



  box.innerHTML = list.map(function(f) {

    var ext = (extOf(f.name) || 'FILE').slice(0, 4).toUpperCase();

    var enc = encodeURIComponent(f.name);

    var supportsThumb = isImageFile(f.name) || isVideoFile(f.name);

    var cacheKey = (state.dir || '') + '/' + f.name;

    var thumbInner = '<span>' + ext + '</span>';



    if (thumbCache[cacheKey]) {

      thumbInner = '<img src="' + thumbCache[cacheKey] + '" alt="' + escapeHtml(f.name) + '"><span class="thumb-badge">' + ext + '</span>';

    }



    return '<div class="file">' +

      '<div class="thumb-box" data-open="' + enc + '"' + (supportsThumb ? (' data-thumb-name="' + escapeHtml(f.name) + '"') : '') + '>' + thumbInner + '</div>' +

      '<div class="fileinfo"><div class="filename" title="' + escapeHtml(f.name) + '">' + escapeHtml(f.name) + '</div><div class="filesize">' + sizeText(f.size) + '</div></div>' +

      '<div class="file-actions">' +

        '<button class="btn secondary small" type="button" data-dl="' + enc + '">Baixar</button>' +

        '<button class="btn danger small" type="button" data-del="' + enc + '" title="Excluir arquivo">\✕</button>' +

      '</div>' +

    '</div>';

  }).join('');



  setupLazyThumbObserver();

}



function openPreview(encoded) {

  var fileName = decodeURIComponent(encoded);

  previewFileName = fileName;

  $('previewTitle').textContent = fileName;

  var container = $('previewContainer');

  var url = getFileUrl(fileName, false);



  if (isImageFile(fileName)) {

    container.innerHTML = '<img class="preview-media" src="' + url + '" alt="' + escapeHtml(fileName) + '">';

  } else if (isVideoFile(fileName)) {
    container.innerHTML = '<video class="preview-media" src="' + url + '" controls playsinline autoplay></video>';

  } else {

    container.innerHTML = '<div class="muted" style="padding:24px 12px;text-align:center">Pre-visualizacao indisponivel para este formato.<br>Toque em <strong>Baixar</strong> para salvar no dispositivo.</div>';

  }

  $('previewModal').style.display = 'flex';

}



function closePreview() {

  $('previewModal').style.display = 'none';

  $('previewContainer').innerHTML = '';

  previewFileName = '';

}



function deleteFile(encoded) {

  var fileName = decodeURIComponent(encoded);

  if (!confirm('Excluir "' + fileName + '" do cartao SD?')) return;

  triggerNavInterrupt(900);

  message('Excluindo ' + fileName + '...');

  var xhr = new XMLHttpRequest();

  xhr.open('POST', '/delete?dir=' + encodeURIComponent(state.dir) + '&f=' + encoded, true);

  if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);

  xhr.onload = function() {

    if (xhr.status >= 200 && xhr.status < 300) {

      delete thumbCache[(state.dir || '') + '/' + fileName];

      message('Arquivo excluido: ' + fileName);

      refresh(true);

    } else {

      message('Falha ao excluir arquivo (' + xhr.status + ').');

    }

  };

  xhr.onerror = function() { message('Erro de rede ao excluir arquivo.'); };

  xhr.send();

}



var performancePresets = {
  baixo: { cpu:80, wifi:1, sd:20000, chunk:32768 },
  normal: { cpu:160, wifi:2, sd:20000, chunk:65536 },
  alto: { cpu:240, wifi:3, sd:40000, chunk:131072 },
  overclocked: { cpu:240, wifi:5, sd:40000, chunk:262144 }
};

function setPerformanceFields(v) {
  $('perfCpu').value = String(v.cpu); $('perfWifi').value = String(v.wifi);
  $('perfSd').value = String(v.sd); $('perfChunk').value = String(v.chunk);
}

function markCustomPerformance() {
  var p = performancePresets[$('performancePreset').value];
  var custom = !p || Number($('perfCpu').value)!==p.cpu || Number($('perfWifi').value)!==p.wifi || Number($('perfSd').value)!==p.sd || Number($('perfChunk').value)!==p.chunk;
  $('perfProfileNote').textContent = custom ? 'Configuracao modificada: sera salva como Perfil personalizado.' : 'Configuracao padrao do perfil selecionado.';
}

function savePerformance() {
  var body = new URLSearchParams();
  body.set('profile', 'personalizado');
  body.set('base', $('performancePreset').value);
  body.set('cpu', $('perfCpu').value); body.set('wifi', $('perfWifi').value);
  body.set('sd', $('perfSd').value); body.set('chunk', $('perfChunk').value);
  var xhr = new XMLHttpRequest(); xhr.open('POST', '/api/performance', true);
  xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
  if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);
  xhr.onload = function() {
    if (xhr.status===200) { message(xhr.responseText || 'Perfil personalizado salvo.'); refresh(false); }
    else message('Falha ao salvar perfil de desempenho ('+xhr.status+').');
  };
  xhr.onerror = function() { message('Erro de rede ao salvar perfil.'); }; xhr.send(body.toString());
}

function openDrawer() { triggerNavInterrupt(500); $('modal').style.display = 'flex'; }

function closeDrawer() { $('modal').style.display = 'none'; }



function saveAlias() {

  triggerNavInterrupt(700);

  var xhr = new XMLHttpRequest();

  xhr.open('POST', '/api/alias', true);

  xhr.setRequestHeader('Content-Type', 'text/plain');

  if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);

  xhr.onload = function() {

    if (xhr.status === 200) { refresh(false); message('Nome salvo.'); }

    else message('Erro ao salvar nome.');

  };

  xhr.send($('alias').value);

}



function loginAdmin() {

  triggerNavInterrupt(700);

  var xhr = new XMLHttpRequest();

  xhr.open('POST', '/api/login', true);

  xhr.setRequestHeader('Content-Type', 'text/plain');

  xhr.onload = function() {

    if (xhr.status === 200) {

      state.token = xhr.responseText;

      try { sessionStorage.setItem('pnas_token', state.token); } catch (e) {}

      $('adminPassword').value = '';

      refresh(true);

    } else {

      alert('Senha incorreta');

    }

  };

  xhr.send($('adminPassword').value);

}



function logoutAdmin() {

  state.token = '';

  state.dir = '';

  try { sessionStorage.removeItem('pnas_token'); } catch (e) {}

  refresh(true);

}



function changeFolder(dir) { state.dir = dir; refresh(true); }



function wipeFolder() {

  if (!confirm('Apagar todos os arquivos da pasta selecionada?')) return;

  triggerNavInterrupt(900);

  var xhr = new XMLHttpRequest();

  xhr.open('POST', '/api/wipe?dir=' + encodeURIComponent(state.dir), true);

  if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);

  xhr.onload = function() { refresh(true); };

  xhr.send();

}



function wipeAll() {

  if (prompt('Digite APAGAR para excluir o conteudo do cartao SD:') !== 'APAGAR') return;

  triggerNavInterrupt(900);

  var xhr = new XMLHttpRequest();

  xhr.open('POST', '/api/wipe-all', true);

  if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);

  xhr.onload = function() { state.dir = ''; refresh(true); };

  xhr.send();

}



function requestUploadWakeLock() {

  if (!uploadInProgress || !('wakeLock' in navigator)) return;

  navigator.wakeLock.request('screen').then(function(lock) {

    uploadWakeLock = lock;

    lock.addEventListener('release', function() { uploadWakeLock = null; });

  }).catch(function() {});

}



document.addEventListener('visibilitychange', function() {

  if (document.visibilityState === 'visible' && uploadInProgress) requestUploadWakeLock();

});



function renderUploadItem(index, percent, status, metaText, cssClass) {

  var el = $('upload-item-' + index);

  if (!el) return;

  el.className = 'upload-item ' + (cssClass || '');

  el.querySelector('.upload-item-status').textContent = status;

  if (metaText !== null && metaText !== undefined) {

    el.querySelector('.upload-item-meta-right').textContent = metaText;

  }

  el.querySelector('.upload-fill').style.width = Math.max(0, Math.min(100, percent)) + '%';

}



function uploadFileInChunks(file, index, totalFiles, doneCb) {

  var totalBytes = file.size || 0;

  var offset = 0;

  var startTime = Date.now();

  var lastUiTime = startTime;

  var lastUiBytes = 0;

  var instantBps = 0;



  function scheduleNextChunk() {

    if (uploadPausedByUser) {

      renderUploadItem(

        index,

        totalBytes > 0 ? Math.round((offset / totalBytes) * 100) : 0,

        'Pausado',

        sizeText(offset) + ' / ' + sizeText(totalBytes) + ' • 0 KB/s',

        ''

      );

      setTimeout(scheduleNextChunk, 200);

      return;

    }



    var waitMs = navPriorityUntil - Date.now();

    if (waitMs > 0) {

      renderUploadItem(

        index,

        totalBytes > 0 ? Math.round((offset / totalBytes) * 100) : 0,

        'Aguardando navegacao...',

        sizeText(offset) + ' / ' + sizeText(totalBytes),

        ''

      );

      setTimeout(scheduleNextChunk, Math.min(waitMs, 150));

      return;

    }



    var isFirst = (offset === 0);

    var end = Math.min(offset + CHUNK_SIZE, totalBytes);

    var isLast = (end >= totalBytes);

    var slice = (totalBytes > 0) ? file.slice(offset, end) : new Blob([]);



    var xhr = new XMLHttpRequest();

    var url = '/upload-chunk?dir=' + encodeURIComponent(state.dir) +

              '&name=' + encodeURIComponent(file.name) +

              '&offset=' + offset +

              '&total=' + totalBytes +

              '&first=' + (isFirst ? '1' : '0') +

              '&last=' + (isLast ? '1' : '0');



    xhr.open('POST', url, true);

    if (state.token) xhr.setRequestHeader('X-Admin-Token', state.token);

    xhr.setRequestHeader('Content-Type', 'application/octet-stream');



    xhr.onload = function() {

      if (xhr.status === 409) {

        renderUploadItem(index, 100, 'Ja existe - ignorado', sizeText(totalBytes) + ' • Duplicado', 'duplicate');

        doneCb('duplicate');

        return;

      }

      if (xhr.status < 200 || xhr.status >= 300) {

        renderUploadItem(index, 0, 'Erro (' + xhr.status + ')', sizeText(totalBytes), 'error');

        doneCb('error');

        return;

      }



      offset = end;

      var now = Date.now();

      var dt = (now - lastUiTime) / 1000;

      if (dt >= 0.25 || isLast) {

        var deltaBytes = offset - lastUiBytes;

        instantBps = dt > 0 ? (deltaBytes / dt) : instantBps;

        lastUiTime = now;

        lastUiBytes = offset;

      }

      var avgSec = Math.max(0.05, (now - startTime) / 1000);

      var displayBps = instantBps > 0 ? instantBps : (offset / avgSec);

      var pct = totalBytes > 0 ? Math.min(99, Math.round((offset / totalBytes) * 100)) : 100;



      if (!isLast) {

        renderUploadItem(

          index,

          pct,

          pct + '%',

          sizeText(offset) + ' / ' + sizeText(totalBytes) + ' • ' + speedText(displayBps),

          ''

        );

        scheduleNextChunk();

      } else {

        var finalBps = totalBytes / avgSec;

        renderUploadItem(

          index,

          100,

          'Concluido',

          sizeText(totalBytes) + ' • Media ' + speedText(finalBps),

          'done'

        );

        doneCb('ok');

      }

    };



    xhr.onerror = function() {

      renderUploadItem(index, 0, 'Falha de conexao', sizeText(totalBytes), 'error');

      doneCb('error');

    };



    xhr.send(slice);

  }



  scheduleNextChunk();

}



function uploadFilesSequentially(files) {

  var box = $('uploadProgress');

  box.classList.remove('hidden');

  box.innerHTML = files.map(function(file, i) {

    return '<div class="upload-item" id="upload-item-' + i + '">' +

      '<div class="upload-item-head">' +

        '<span class="upload-item-name" title="' + escapeHtml(file.name) + '">' + escapeHtml(file.name) + '</span>' +

        '<span class="upload-item-status">Na fila</span>' +

      '</div>' +

      '<div class="upload-item-meta">' +

        '<span>Tamanho: ' + sizeText(file.size) + '</span>' +

        '<span class="upload-item-meta-right">0 B / ' + sizeText(file.size) + ' • 0 KB/s</span>' +

      '</div>' +

      '<div class="upload-track"><div class="upload-fill"></div></div></div>';

  }).join('');



  uploadInProgress = true;

  uploadPausedByUser = false;

  $('btnPauseUpload').classList.remove('hidden');

  $('btnPauseUpload').textContent = 'Pausar';

  requestUploadWakeLock();



  var index = 0, completed = 0, duplicates = 0, errors = 0;



  function finish() {

    uploadInProgress = false;

    uploadPausedByUser = false;

    if (uploadWakeLock) { uploadWakeLock.release().catch(function() {}); uploadWakeLock = null; }

    $('btnSubmitNative').disabled = false;

    $('fileInput').disabled = false;

    $('btnPauseUpload').classList.add('hidden');

    $('fileInput').value = '';

    message('Concluido: ' + completed + ' enviado(s), ' + duplicates + ' duplicado(s), ' + errors + ' erro(s). Atualizando pagina...');

    setTimeout(function() {

      window.location.replace('/?uploaded=1');

    }, 900);

  }



  function next() {

    if (index >= files.length) { finish(); return; }

    var current = index++;

    var file = files[current];

    message('Enviando (' + (current + 1) + '/' + files.length + '): ' + file.name + ' (' + sizeText(file.size) + ')');



    uploadFileInChunks(file, current, files.length, function(result) {

      if (result === 'ok') completed++;

      else if (result === 'duplicate') duplicates++;

      else errors++;

      next();

    });

  }



  $('btnSubmitNative').disabled = true;

  $('fileInput').disabled = true;

  next();

}



function bindEvents() {

  setViewMode(state.view);



  if (window.location.search.indexOf('uploaded=1') >= 0) {

    message('Lista atualizada apos envio para o cartao SD.');

    try { window.history.replaceState({}, '', '/'); } catch (e) {}

  } else if (window.location.search.indexOf('uploaded=0') >= 0) {

    message('Falha ao gravar no cartao SD. Verifique o Monitor Serial.');

  } else if (window.location.search.indexOf('uploaded=duplicate') >= 0) {

    message('Arquivo duplicado: o arquivo existente foi preservado.');

  }



  $('nativeUploadForm').onsubmit = function(ev) {

    ev.preventDefault();

    var inp = $('fileInput');

    var files = (inp && inp.files) ? Array.prototype.slice.call(inp.files) : [];

    if (!files.length) { message('Selecione ao menos um arquivo.'); return; }

    uploadFilesSequentially(files);

  };



  $('btnPauseUpload').onclick = function() {

    if (!uploadInProgress) return;

    uploadPausedByUser = !uploadPausedByUser;

    $('btnPauseUpload').textContent = uploadPausedByUser ? 'Retomar' : 'Pausar';

    message(uploadPausedByUser ? 'Transferencia pausada pelo usuario.' : 'Retomando transferencia...');

  };



  document.addEventListener('pointerdown', function() { triggerNavInterrupt(350); }, true);

  $('search').oninput = function() { triggerNavInterrupt(400); renderFiles(); };



  $('btnViewList').onclick = function() { setViewMode('list'); };

  $('btnViewGrid').onclick = function() { setViewMode('grid'); };



  $('fileList').onclick = function(ev) {

    triggerNavInterrupt(500);

    var t = ev.target;

    while (t && t !== $('fileList')) {

      if (t.getAttribute) {

        if (t.getAttribute('data-del') !== null) {

          deleteFile(t.getAttribute('data-del'));

          return;

        }

        if (t.getAttribute('data-dl') !== null) {

          downloadFileSafe(decodeURIComponent(t.getAttribute('data-dl')), t);

          return;

        }

        if (t.getAttribute('data-open') !== null) {

          openPreview(t.getAttribute('data-open'));

          return;

        }

      }

      t = t.parentNode;

    }

  };



  $('btnPreviewClose').onclick = closePreview;

  $('previewModal').onclick = function(ev) { if (ev.target === this) closePreview(); };

  $('btnPreviewDownload').onclick = function() {

    if (previewFileName) downloadFileSafe(previewFileName, this);

  };



  var chips = document.querySelectorAll('.chip');

  for (var i = 0; i < chips.length; i++) {

    (function(chip) {

      chip.onclick = function() { setFilter(chip.getAttribute('data-filter'), chip); };

    })(chips[i]);

  }



  $('btnSettings').onclick = openDrawer;
  $('performancePreset').onchange = function() { setPerformanceFields(performancePresets[this.value]); markCustomPerformance(); };
  $('perfCpu').onchange = markCustomPerformance; $('perfWifi').onchange = markCustomPerformance;
  $('perfSd').onchange = markCustomPerformance; $('perfChunk').onchange = markCustomPerformance;
  $('btnSavePerformance').onclick = savePerformance;

  $('btnCloseDrawer').onclick = closeDrawer;

  $('modal').onclick = function(ev) { if (ev.target === this) closeDrawer(); };

  $('btnSaveAlias').onclick = saveAlias;

  $('btnLoginAdmin').onclick = loginAdmin;

  $('btnLogoutAdmin').onclick = logoutAdmin;

  $('folderSelect').onchange = function() { changeFolder(this.value); };

  $('btnWipeFolder').onclick = wipeFolder;

  $('btnWipeAll').onclick = wipeAll;



  refresh(true);

  setInterval(function() { if (!uploadInProgress) refresh(false); }, 4000);

}



if (document.readyState === 'loading') {

  document.addEventListener('DOMContentLoaded', bindEvents);

} else {

  bindEvents();

}