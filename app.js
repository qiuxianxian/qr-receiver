(function () {
  "use strict";

  const P = window.QRProtocol;
  const ZX = window.ZXingWASM;

  const el = {
    engineBadge: document.getElementById("engineBadge"),
    offlineBadge: document.getElementById("offlineBadge"),
    wxBanner: document.getElementById("wxBanner"),
    errBox: document.getElementById("errBox"),
    video: document.getElementById("video"),
    overlay: document.getElementById("overlay"),
    roiGuide: document.getElementById("roiGuide"),
    placeholder: document.getElementById("placeholder"),
    hudStatus: document.getElementById("hudStatus"),
    hudPerf: document.getElementById("hudPerf"),
    btnCam: document.getElementById("btnCam"),
    btnSwitchCam: document.getElementById("btnSwitchCam"),
    btnTorch: document.getElementById("btnTorch"),
    btnRoi: document.getElementById("btnRoi"),
    inpFile: document.getElementById("inpFile"),
    zoomRow: document.getElementById("zoomRow"),
    rngZoom: document.getElementById("rngZoom"),
    valZoom: document.getElementById("valZoom"),
    stFileName: document.getElementById("stFileName"),
    stPct: document.getElementById("stPct"),
    barFill: document.getElementById("barFill"),
    heatmap: document.getElementById("heatmap"),
    stProto: document.getElementById("stProto"),
    stSize: document.getElementById("stSize"),
    stBlocks: document.getElementById("stBlocks"),
    stFec: document.getElementById("stFec"),
    stSpeed: document.getElementById("stSpeed"),
    stPkts: document.getElementById("stPkts"),
    missBox: document.getElementById("missBox"),
    missSummary: document.getElementById("missSummary"),
    missCode: document.getElementById("missCode"),
    btnCopyMiss: document.getElementById("btnCopyMiss"),
    btnReset: document.getElementById("btnReset"),
    doneCard: document.getElementById("doneCard"),
    doneTitle: document.getElementById("doneTitle"),
    doneName: document.getElementById("doneName"),
    doneSize: document.getElementById("doneSize"),
    doneTime: document.getElementById("doneTime"),
    doneSpeed: document.getElementById("doneSpeed"),
    doneSha: document.getElementById("doneSha"),
    btnDownload: document.getElementById("btnDownload"),
    btnShare: document.getElementById("btnShare"),
    btnCopyText: document.getElementById("btnCopyText"),
    textPreview: document.getElementById("textPreview"),
    btnNextFile: document.getElementById("btnNextFile"),
    toast: document.getElementById("toast")
  };

  const state = {
    wasmReady: false,
    scanning: false,
    decodingBusy: false,
    stream: null,
    track: null,
    videoDevices: [],
    deviceIdx: 0,
    torchOn: false,
    centerCrop: false,
    wakeLock: null,
    // 协议会话
    v3Session: null,
    v3CandSid: null,
    v3CandHits: 0,
    v2Session: null,
    finished: false,
    // 结果保存
    lastBlobUrl: null,
    lastFileObj: null,
    lastFileName: "",
    lastTextStr: null,
    // 性能统计
    framesScanned: 0,
    lastPerfUpdate: 0,
    avgDecodeMs: 0,
    scanFps: 0
  };

  // 离屏抓帧画布
  const capCanvas = document.createElement("canvas");
  const capCtx = capCanvas.getContext("2d", { willReadFrequently: true });

  function showError(msg) {
    if (!msg) {
      el.errBox.classList.remove("show");
      el.errBox.textContent = "";
      return;
    }
    el.errBox.textContent = msg;
    el.errBox.classList.add("show");
  }

  function formatBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(2) + " MB";
  }

  let toastTimer = null;
  function showToast(msg, kind) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.className = "toast show " + (kind || "ok");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.toast.classList.remove("show");
    }, 2200);
  }

  function selectElementText(node) {
    if (!node) return;
    try {
      const range = document.createRange();
      range.selectNodeContents(node);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (_) {}
  }

  function execCommandCopySync(text) {
    let ok = false;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "readonly");
    // 16px 字号避免 iOS Safari 自动放大，视口内透明避免 iOS 忽略屏幕外选区
    ta.style.cssText = "position:fixed;top:0;left:0;width:2em;height:2em;padding:0;border:none;outline:none;box-shadow:none;background:transparent;opacity:0;font-size:16px;z-index:-1;";
    document.body.appendChild(ta);
    try {
      ta.focus({ preventScroll: true });
    } catch (_) {
      ta.focus();
    }
    ta.select();
    try {
      ta.setSelectionRange(0, ta.value.length);
    } catch (_) {}
    try {
      ok = document.execCommand("copy");
    } catch (_) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  // 兼容 iOS Safari / Android Chrome / 各类内置 WebView 的双重复制方案
  function copyTextRobust(text, btn, okLabel, defaultLabel, fallbackSelectEl) {
    if (text === null || text === undefined || text === "") {
      showToast("没有可复制的内容", "warn");
      return;
    }
    function onSuccess() {
      vibrate(25);
      showToast("✅ 已复制到剪贴板", "ok");
      if (btn) {
        btn.textContent = okLabel;
        btn.classList.add("ok");
        setTimeout(function () {
          btn.textContent = defaultLabel;
          btn.classList.remove("ok");
        }, 2000);
      }
    }
    function onFail() {
      if (fallbackSelectEl) selectElementText(fallbackSelectEl);
      showToast("当前浏览器限制自动复制，已为您选中文本，请长按复制", "warn");
    }

    // 1. 趁用户点击同步手势尚未失效，先执行一次免弹键盘 textarea 同步复制（iOS Safari / WebView 最稳）
    const syncOk = execCommandCopySync(text);

    // 2. 若支持现代 Clipboard API，再同步发起写入确保新内核也写入成功
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(function () {
        onSuccess();
      }).catch(function () {
        if (syncOk) onSuccess();
        else onFail();
      });
      return;
    }

    if (syncOk) onSuccess();
    else onFail();
  }

  function vibrate(pattern) {
    try {
      if (navigator.vibrate) navigator.vibrate(pattern);
    } catch (_) {}
  }

  // 检测微信内置浏览器
  if (/MicroMessenger/i.test(navigator.userAgent || "")) {
    el.wxBanner.classList.add("show");
  }

  // 注册离线 PWA Service Worker
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./sw.js").then(function () {
        el.offlineBadge.textContent = "PWA 离线就绪";
      }).catch(function () {});
    });
  }

  // 初始化本地 vendored ZXing-WASM（零外部 CDN）
  async function initWasmEngine() {
    if (state.wasmReady) return;
    try {
      await ZX.prepareZXingModule({
        overrides: {
          locateFile: function (path, prefix) {
            if (path.endsWith(".wasm")) return "./vendor/zxing_reader.wasm";
            return prefix + path;
          }
        },
        fireImmediately: true
      });
      state.wasmReady = true;
      el.engineBadge.textContent = "ZXing-WASM 就绪";
      el.engineBadge.className = "pill ok";
    } catch (err) {
      el.engineBadge.textContent = "引擎加载失败";
      el.engineBadge.className = "pill warn";
      showError("ZXing-WASM 引擎加载失败：" + (err && err.message ? err.message : String(err)));
      throw err;
    }
  }

  // Wake Lock 防扫码中途息屏
  async function acquireWakeLock() {
    try {
      if ("wakeLock" in navigator && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request("screen");
        state.wakeLock.addEventListener("release", function () {
          state.wakeLock = null;
        });
      }
    } catch (_) {}
  }

  function releaseWakeLock() {
    try {
      if (state.wakeLock) {
        state.wakeLock.release();
        state.wakeLock = null;
      }
    } catch (_) {}
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && state.scanning) {
      acquireWakeLock();
    }
  });

  // 摄像头启动 / 切换 / 变焦 / 补光灯
  async function refreshVideoDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const vids = devices.filter(function (d) { return d.kind === "videoinput"; });
      state.videoDevices = vids;
      el.btnSwitchCam.style.display = vids.length > 1 ? "inline-flex" : "none";
    } catch (_) {}
  }

  function setupTrackCapabilities(track) {
    state.track = track;
    state.torchOn = false;
    el.btnTorch.classList.remove("active");
    el.btnTorch.style.display = "none";
    el.zoomRow.style.display = "none";

    if (!track || typeof track.getCapabilities !== "function") return;
    try {
      const caps = track.getCapabilities();
      // 尽量开启连续自动对焦
      if (caps.focusMode && caps.focusMode.indexOf("continuous") >= 0) {
        track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(function () {});
      }
      if (caps.torch) {
        el.btnTorch.style.display = "inline-flex";
      }
      if (caps.zoom && typeof caps.zoom.min === "number" && typeof caps.zoom.max === "number" && caps.zoom.max > caps.zoom.min) {
        const minZ = Math.max(1, caps.zoom.min);
        const maxZ = Math.min(4, caps.zoom.max);
        el.rngZoom.min = String(minZ);
        el.rngZoom.max = String(maxZ);
        el.rngZoom.step = String(caps.zoom.step || 0.1);
        const curZ = (track.getSettings && track.getSettings().zoom) || minZ;
        el.rngZoom.value = String(curZ);
        el.valZoom.textContent = Number(curZ).toFixed(1) + "×";
        el.zoomRow.style.display = "flex";
      }
    } catch (_) {}
  }

  async function startCamera(deviceId) {
    showError("");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showError("当前浏览器不支持摄像头接口，请确认已通过 HTTPS 访问并使用系统自带 Safari / Chrome。");
      return;
    }
    await initWasmEngine();
    stopCamera();

    const videoConstraint = deviceId
      ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      : { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } };

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
    } catch (_) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch (err2) {
        showError("无法打开摄像头：" + (err2 && err2.message ? err2.message : String(err2)) + "。请检查浏览器摄像头权限。");
        return;
      }
    }

    state.stream = stream;
    el.video.srcObject = stream;
    await el.video.play();

    const tracks = stream.getVideoTracks();
    if (tracks.length > 0) setupTrackCapabilities(tracks[0]);
    await refreshVideoDevices();
    if (tracks.length > 0 && tracks[0].getSettings) {
      const curId = tracks[0].getSettings().deviceId;
      const idx = state.videoDevices.findIndex(function (d) { return d.deviceId === curId; });
      if (idx >= 0) state.deviceIdx = idx;
    }

    state.scanning = true;
    state.lastPerfUpdate = performance.now();
    state.framesScanned = 0;
    el.placeholder.classList.add("hidden");
    el.btnCam.textContent = "停止摄像头";
    el.btnCam.className = "danger";
    el.hudStatus.textContent = "扫描中…";
    acquireWakeLock();
    scheduleScanLoop();
  }

  function stopCamera() {
    state.scanning = false;
    state.decodingBusy = false;
    if (state.stream) {
      state.stream.getTracks().forEach(function (t) { t.stop(); });
      state.stream = null;
      state.track = null;
    }
    el.video.srcObject = null;
    clearOverlay();
    el.placeholder.classList.remove("hidden");
    el.btnCam.textContent = "启动摄像头扫码";
    el.btnCam.className = "primary";
    el.hudStatus.textContent = "待机";
    el.hudPerf.textContent = "-";
    el.btnTorch.style.display = "none";
    el.zoomRow.style.display = "none";
    releaseWakeLock();
  }

  function clearOverlay() {
    const ctx = el.overlay.getContext("2d");
    ctx.clearRect(0, 0, el.overlay.width, el.overlay.height);
  }

  // 绘制识别到的二维码绿框（兼容 object-fit: cover 映射）
  function drawDetections(validResults, cropX, cropY, srcW, srcH, capScale) {
    const rect = el.video.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ow = Math.max(1, Math.round(rect.width * dpr));
    const oh = Math.max(1, Math.round(rect.height * dpr));
    if (el.overlay.width !== ow || el.overlay.height !== oh) {
      el.overlay.width = ow;
      el.overlay.height = oh;
    }
    const ctx = el.overlay.getContext("2d");
    ctx.clearRect(0, 0, ow, oh);
    if (!validResults.length || !srcW || !srcH) return;

    const coverScale = Math.max(ow / srcW, oh / srcH);
    const drawnW = srcW * coverScale;
    const drawnH = srcH * coverScale;
    const offX = (ow - drawnW) / 2;
    const offY = (oh - drawnH) / 2;

    ctx.lineWidth = Math.max(2, 3 * dpr);
    ctx.strokeStyle = "#22c55e";
    ctx.fillStyle = "rgba(34, 197, 94, 0.14)";

    for (let i = 0; i < validResults.length; i++) {
      const pos = validResults[i].position;
      if (!pos) continue;
      const pts = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft];
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const vx = cropX + pts[k].x / capScale;
        const vy = cropY + pts[k].y / capScale;
        const dx = offX + vx * coverScale;
        const dy = offY + vy * coverScale;
        if (k === 0) ctx.moveTo(dx, dy);
        else ctx.lineTo(dx, dy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  // 绘制块级进度热力图（绿=已完成，蓝=收集中，深灰=未收到）
  function renderHeatmap() {
    const canvas = el.heatmap;
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = "#0c111b";
    ctx.fillRect(0, 0, w, h);

    const s = state.v3Session;
    if (!s || !s.metadata) return;
    const total = s.metadata.num_blocks;
    if (total === 0) {
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(0, 0, w, h);
      return;
    }
    const blockW = w / total;
    for (let b = 0; b < total; b++) {
      if (s.completedBlocks.has(b)) {
        ctx.fillStyle = "#22c55e";
      } else if (s.blocks.has(b)) {
        ctx.fillStyle = "#38bdf8";
      } else {
        continue;
      }
      const x = Math.floor(b * blockW);
      const bw = Math.max(1, Math.ceil(blockW));
      ctx.fillRect(x, 0, bw, h);
    }
  }

  function updateProgressUI() {
    if (state.v3Session) {
      const s = state.v3Session;
      el.stProto.textContent = "V3 高速 (FEC)";
      el.stPkts.textContent = String(s.uniqueSymbols);
      el.stFec.textContent = s.fecRecoveredTotal + " 片";

      if (s.metadata) {
        const m = s.metadata;
        el.stFileName.textContent = m.name || "未命名文件";
        el.stSize.textContent = formatBytes(m.size)
          + (m.comp === "zlib" ? (" (压缩 " + formatBytes(m.enc_size) + ")") : "");
        const doneB = s.completedBlocks.size;
        const totalB = m.num_blocks;
        const recvBytes = s.receivedPayloadBytes();
        const pct = m.enc_size > 0 ? Math.min(100, (recvBytes / m.enc_size) * 100) : 100;
        el.stPct.textContent = pct.toFixed(1) + "%";
        el.barFill.style.width = pct.toFixed(1) + "%";
        el.stBlocks.textContent = doneB + " / " + totalB + " 块";

        const sec = Math.max(0.2, (Date.now() - s.startTime) / 1000);
        el.stSpeed.textContent = ((recvBytes / 1024) / sec).toFixed(1) + " KB/s";
        renderHeatmap();

        const miss = s.missingBlockDetails();
        if (miss.length > 0 && miss.length <= 40 && totalB > 0 && (doneB / totalB) >= 0.5) {
          const csv = miss.map(function (d) { return d.blockId; }).join(",");
          const totalNeed = miss.reduce(function (acc, d) { return acc + d.remaining; }, 0);
          const sample = miss.slice(0, 6).map(function (d) { return "B" + d.blockId + "缺" + d.remaining; }).join(" ");
          el.missSummary.textContent = "剩余 " + miss.length + " 块（共缺 " + totalNeed + " 片：" + sample + (miss.length > 6 ? " …" : "") + "）";
          el.missCode.textContent = csv;
          el.missBox.classList.add("show");
        } else {
          el.missBox.classList.remove("show");
        }
      } else {
        el.stFileName.textContent = "已捕获数据包，等待元数据…";
        el.stBlocks.textContent = s.completedBlocks.size + " 块完成";
      }
      return;
    }

    if (state.v2Session) {
      const s = state.v2Session;
      el.stProto.textContent = "V2 兼容 (QRT2)";
      el.stFec.textContent = "不支持";
      el.stPkts.textContent = String(s.packets.size);
      const dataTotal = Math.max(1, s.total - 1);
      const pct = Math.min(100, (s.packets.size / dataTotal) * 100);
      el.stPct.textContent = pct.toFixed(1) + "%";
      el.barFill.style.width = pct.toFixed(1) + "%";
      el.stBlocks.textContent = s.packets.size + " / " + dataTotal + " 包";
      if (s.metadata) {
        el.stFileName.textContent = s.metadata.name || "未命名文件";
        el.stSize.textContent = formatBytes(s.metadata.size || 0);
      } else {
        el.stFileName.textContent = "等待 V2 元数据包…";
      }
      el.missBox.classList.remove("show");
      return;
    }

    el.stFileName.textContent = "等待扫描二维码…";
    el.stPct.textContent = "0.0%";
    el.barFill.style.width = "0%";
    el.stProto.textContent = "-";
    el.stSize.textContent = "-";
    el.stBlocks.textContent = "-";
    el.stFec.textContent = "0 片";
    el.stSpeed.textContent = "-";
    el.stPkts.textContent = "0";
    el.missBox.classList.remove("show");
    renderHeatmap();
  }

  function triggerDownload(url, filename) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  async function finalizeTransfer(rawBytes, sha256Hex, metadata, startTimeMs, fecCount) {
    state.finished = true;
    stopCamera();
    vibrate([40, 40, 80]);

    if (state.lastBlobUrl) {
      URL.revokeObjectURL(state.lastBlobUrl);
      state.lastBlobUrl = null;
    }

    const fileName = (metadata && metadata.name) ? metadata.name : ("received_file" + ((metadata && metadata.ext) || ".bin"));
    const isText = metadata && metadata.binary === false;
    const mime = isText ? "text/plain;charset=utf-8" : "application/octet-stream";
    const blob = new Blob([rawBytes], { type: mime });
    const url = URL.createObjectURL(blob);
    state.lastBlobUrl = url;
    state.lastFileName = fileName;
    try {
      state.lastFileObj = new File([blob], fileName, { type: mime });
    } catch (_) {
      state.lastFileObj = null;
    }

    const elapsed = Math.max(0.1, (Date.now() - startTimeMs) / 1000);
    const kbs = (rawBytes.byteLength / 1024) / elapsed;

    el.stPct.textContent = "100.0%";
    el.barFill.style.width = "100%";
    el.missBox.classList.remove("show");
    el.doneTitle.textContent = "接收完成！" + (fecCount > 0 ? ("（FEC 救回 " + fecCount + " 片）") : "");
    el.doneName.textContent = fileName;
    el.doneSize.textContent = formatBytes(rawBytes.byteLength) + " (" + rawBytes.byteLength + " B)";
    el.doneTime.textContent = elapsed.toFixed(1) + " 秒";
    el.doneSpeed.textContent = kbs.toFixed(1) + " KB/s";
    el.doneSha.textContent = "SHA-256: " + sha256Hex;

    // 文本预览与全文复制（支持 <= 2MB 的纯文本；超过 60KB 时预览截取前 60KB 防页面卡顿，复制仍为完整全文）
    state.lastTextStr = null;
    if (isText && rawBytes.byteLength <= 2 * 1024 * 1024) {
      try {
        const txt = new TextDecoder("utf-8").decode(rawBytes);
        state.lastTextStr = txt;
        const maxPreviewChars = 60000;
        el.textPreview.textContent = txt.length > maxPreviewChars
          ? (txt.slice(0, maxPreviewChars) + "\n\n…（预览仅展示前 60,000 字，点击「复制文本」可复制完整全文）")
          : txt;
        el.textPreview.classList.add("show");
        el.btnCopyText.style.display = "inline-flex";
      } catch (_) {
        el.textPreview.classList.remove("show");
        el.btnCopyText.style.display = "none";
      }
    } else {
      el.textPreview.classList.remove("show");
      el.btnCopyText.style.display = "none";
    }

    // 系统分享按钮（iOS / Android 保存到“文件”极好用）
    const canShareFile = !!(
      state.lastFileObj &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [state.lastFileObj] })
    );
    el.btnShare.style.display = canShareFile ? "inline-flex" : "none";
    el.doneCard.classList.add("show");

    // 自动触发一次下载（iOS 若被拦截用户可点下方按钮或系统分享）
    triggerDownload(url, fileName);
  }

  async function ingestDecodedResults(results) {
    const validForOverlay = [];
    let changed = false;

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!r || !r.isValid || !r.bytes || r.bytes.length === 0) continue;
      let pkt;
      try {
        pkt = P.parsePacket(r.bytes);
      } catch (_) {
        continue;
      }
      if (!pkt) continue;
      validForOverlay.push(r);

      if (state.finished) continue;

      if (pkt.protocol === "v3") {
        state.v2Session = null;
        if (!state.v3Session) {
          state.v3Session = new P.V3ReceiverSession(pkt.sessionId);
        } else if (state.v3Session.sessionId !== pkt.sessionId) {
          if (state.v3CandSid === pkt.sessionId) state.v3CandHits++;
          else { state.v3CandSid = pkt.sessionId; state.v3CandHits = 1; }
          if (state.v3CandHits >= 3) {
            state.v3Session = new P.V3ReceiverSession(pkt.sessionId);
            state.v3CandSid = null;
            state.v3CandHits = 0;
          } else {
            continue;
          }
        }

        if (pkt.kind === "meta") {
          if (state.v3Session.setMetadata(pkt.metadata)) {
            changed = true;
            vibrate(20);
          }
        } else if (pkt.kind === "data") {
          const res = state.v3Session.addDataPacket(pkt);
          if (res.added || res.blockDone) changed = true;
          if (res.blockDone) vibrate(12);
        }

        if (state.v3Session.isComplete()) {
          updateProgressUI();
          try {
            const rebuilt = await state.v3Session.rebuildRawBytes();
            await finalizeTransfer(
              rebuilt.bytes,
              rebuilt.sha256,
              state.v3Session.metadata,
              state.v3Session.startTime,
              state.v3Session.fecRecoveredTotal
            );
          } catch (err) {
            showError("文件组装或校验失败：" + (err && err.message ? err.message : String(err)));
          }
          return validForOverlay;
        }
      } else {
        // V2 / V1 兼容
        if (!state.v2Session || state.v2Session.total !== pkt.total) {
          if (!state.v3Session) {
            state.v2Session = new P.V2ReceiverSession(pkt.total);
          } else {
            continue;
          }
        }
        if (pkt.kind === "meta") {
          if (state.v2Session.setMetadata(pkt.metadata)) changed = true;
        } else if (pkt.kind === "data") {
          if (state.v2Session.addDataPacket(pkt.idx, pkt.payload)) changed = true;
        }
        if (state.v2Session.isComplete()) {
          updateProgressUI();
          try {
            const rebuilt = await state.v2Session.rebuildRawBytes();
            await finalizeTransfer(
              rebuilt.bytes,
              rebuilt.sha256,
              state.v2Session.metadata,
              state.v2Session.startTime,
              0
            );
          } catch (err) {
            showError("V2 文件组装失败：" + (err && err.message ? err.message : String(err)));
          }
          return validForOverlay;
        }
      }
    }

    if (changed) updateProgressUI();
    return validForOverlay;
  }

  async function scanOneVideoFrame() {
    if (!state.scanning || state.decodingBusy || state.finished) return;
    const vw = el.video.videoWidth;
    const vh = el.video.videoHeight;
    if (!vw || !vh) return;

    state.decodingBusy = true;
    try {
      let cropX = 0, cropY = 0, cropW = vw, cropH = vh;
      if (state.centerCrop) {
        cropW = Math.round(vw * 0.75);
        cropH = Math.round(vh * 0.75);
        cropX = Math.round((vw - cropW) / 2);
        cropY = Math.round((vh - cropH) / 2);
      }

      // 限制最大送入 WASM 尺寸为 1280px，保证手机端 15-35ms 高帧率解码
      const maxDim = Math.max(cropW, cropH);
      const scale = Math.min(1.0, 1280 / maxDim);
      const tw = Math.max(64, Math.round(cropW * scale));
      const th = Math.max(64, Math.round(cropH * scale));
      if (capCanvas.width !== tw || capCanvas.height !== th) {
        capCanvas.width = tw;
        capCanvas.height = th;
      }
      capCtx.drawImage(el.video, cropX, cropY, cropW, cropH, 0, 0, tw, th);
      const imgData = capCtx.getImageData(0, 0, tw, th);

      const t0 = performance.now();
      const results = await ZX.readBarcodes(imgData, {
        formats: ["QRCode"],
        tryHarder: true,
        tryRotate: true,
        tryDownscale: true,
        tryInvert: false,
        maxNumberOfSymbols: 6
      });
      const dt = performance.now() - t0;

      const valid = await ingestDecodedResults(results);
      drawDetections(valid, cropX, cropY, vw, vh, scale);

      state.framesScanned++;
      state.avgDecodeMs = state.avgDecodeMs ? (state.avgDecodeMs * 0.8 + dt * 0.2) : dt;
      const now = performance.now();
      if (now - state.lastPerfUpdate >= 1000) {
        state.scanFps = state.framesScanned / ((now - state.lastPerfUpdate) / 1000);
        state.framesScanned = 0;
        state.lastPerfUpdate = now;
        el.hudPerf.textContent = state.scanFps.toFixed(1) + " fps | " + state.avgDecodeMs.toFixed(0) + "ms";
      }
      el.hudStatus.textContent = valid.length > 0 ? ("已锁定 " + valid.length + " 码") : "寻找二维码…";
    } catch (_) {
    } finally {
      state.decodingBusy = false;
    }
  }

  function scheduleScanLoop() {
    if (!state.scanning) return;
    requestAnimationFrame(function () {
      scanOneVideoFrame().then(function () {
        if (state.scanning) setTimeout(scheduleScanLoop, 8);
      });
    });
  }

  // 支持从相册/本地图片批量解码（便于调试或静态截图导入）
  async function decodeImageFiles(files) {
    if (!files || !files.length) return;
    showError("");
    await initWasmEngine();
    let decodedCount = 0;
    for (let i = 0; i < files.length; i++) {
      if (state.finished) break;
      const results = await ZX.readBarcodes(files[i], {
        formats: ["QRCode"],
        tryHarder: true,
        tryRotate: true,
        tryDownscale: true,
        maxNumberOfSymbols: 8
      });
      const valid = await ingestDecodedResults(results);
      decodedCount += valid.length;
    }
    if (decodedCount === 0) {
      showError("所选图片中未识别到有效的光闸二维码（QRT3 / QRT2）。");
    }
  }

  function resetTransfer() {
    state.v3Session = null;
    state.v3CandSid = null;
    state.v3CandHits = 0;
    state.v2Session = null;
    state.finished = false;
    el.doneCard.classList.remove("show");
    showError("");
    updateProgressUI();
  }

  // 按钮事件绑定
  el.btnCam.addEventListener("click", function () {
    if (state.scanning) stopCamera();
    else {
      if (state.finished) resetTransfer();
      startCamera(null);
    }
  });

  el.btnSwitchCam.addEventListener("click", function () {
    if (state.videoDevices.length <= 1) return;
    state.deviceIdx = (state.deviceIdx + 1) % state.videoDevices.length;
    startCamera(state.videoDevices[state.deviceIdx].deviceId);
  });

  el.btnTorch.addEventListener("click", function () {
    if (!state.track) return;
    state.torchOn = !state.torchOn;
    state.track.applyConstraints({ advanced: [{ torch: state.torchOn }] }).then(function () {
      el.btnTorch.classList.toggle("active", state.torchOn);
    }).catch(function () {
      state.torchOn = false;
    });
  });

  el.btnRoi.addEventListener("click", function () {
    state.centerCrop = !state.centerCrop;
    el.btnRoi.classList.toggle("active", state.centerCrop);
    el.roiGuide.classList.toggle("show", state.centerCrop);
  });

  el.rngZoom.addEventListener("input", function () {
    const z = parseFloat(el.rngZoom.value);
    el.valZoom.textContent = z.toFixed(1) + "×";
    if (state.track) {
      state.track.applyConstraints({ advanced: [{ zoom: z }] }).catch(function () {});
    }
  });

  el.inpFile.addEventListener("change", function () {
    if (el.inpFile.files && el.inpFile.files.length) {
      decodeImageFiles(Array.from(el.inpFile.files));
      el.inpFile.value = "";
    }
  });

  el.btnCopyMiss.addEventListener("click", function () {
    const txt = (el.missCode.textContent || "").trim();
    copyTextRobust(
      txt,
      el.btnCopyMiss,
      "✓ 已复制！去电脑网页粘贴即可",
      "一键复制块号（粘贴到发送端「定向补发块」）",
      el.missCode
    );
  });

  el.btnReset.addEventListener("click", resetTransfer);

  el.btnDownload.addEventListener("click", function () {
    if (state.lastBlobUrl) triggerDownload(state.lastBlobUrl, state.lastFileName);
  });

  el.btnShare.addEventListener("click", function () {
    if (state.lastFileObj && navigator.share) {
      navigator.share({ files: [state.lastFileObj], title: state.lastFileName }).catch(function () {});
    }
  });

  el.btnCopyText.addEventListener("click", function () {
    copyTextRobust(
      state.lastTextStr,
      el.btnCopyText,
      "✓ 已复制全文",
      "复制文本",
      el.textPreview
    );
  });

  el.doneSha.addEventListener("click", function () {
    const sha = (el.doneSha.textContent || "").replace(/^SHA-256:\s*/i, "").trim();
    if (sha) copyTextRobust(sha, null, "", "", el.doneSha);
  });

  el.btnNextFile.addEventListener("click", function () {
    resetTransfer();
    startCamera(null);
  });

  // 调试/自动化验证钩子
  window.__MOBILE_RECEIVER__ = {
    initWasmEngine: initWasmEngine,
    ingestDecodedResults: ingestDecodedResults,
    decodeImageFiles: decodeImageFiles,
    getState: function () { return state; }
  };

  // 页面加载即预热本地 WASM 引擎
  initWasmEngine();
})();
