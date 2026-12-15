(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.QRProtocol = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const textDecoder = new TextDecoder("utf-8");

  // =========================================================================
  // 1. GF(256) (poly 0x11D) 与 CRC32 —— 与 send_web.py / receive_screem.py 逐比特一致
  // =========================================================================
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  const GF_INV = new Uint8Array(256);
  const GF_MUL_TABLE = new Uint8Array(256 * 256);

  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11D;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
    for (let a = 1; a < 256; a++) {
      GF_INV[a] = GF_EXP[255 - GF_LOG[a]];
      const logA = GF_LOG[a];
      const base = a << 8;
      for (let b = 1; b < 256; b++) {
        GF_MUL_TABLE[base | b] = GF_EXP[logA + GF_LOG[b]];
      }
    }
  })();

  const CRC32_TABLE = new Uint32Array(256);
  (function initCRC32() {
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      CRC32_TABLE[i] = c >>> 0;
    }
  })();

  function crc32Update(crc, u8, start, end) {
    let c = crc >>> 0;
    for (let i = start; i < end; i++) {
      c = CRC32_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    }
    return c >>> 0;
  }

  function crc32Bytes(u8, start, end) {
    const s = start || 0;
    const e = (end === undefined) ? u8.length : end;
    return (crc32Update(0xFFFFFFFF, u8, s, e) ^ 0xFFFFFFFF) >>> 0;
  }

  // =========================================================================
  // 2. Python base64.b85decode (RFC 1924 / Git Base85) 与 Base64 解码
  // =========================================================================
  const B85_ALPHABET =
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~";
  const B85_MAP = new Int8Array(128).fill(-1);
  for (let i = 0; i < B85_ALPHABET.length; i++) {
    B85_MAP[B85_ALPHABET.charCodeAt(i)] = i;
  }

  function b85Decode(u8) {
    const len = u8.length;
    if (len === 0) return new Uint8Array(0);
    const fullGroups = Math.floor(len / 5);
    const rem = len % 5;
    if (rem === 1) throw new Error("Base85 长度无效");
    const outLen = fullGroups * 4 + (rem > 0 ? rem - 1 : 0);
    const out = new Uint8Array(outLen);
    let inPos = 0;
    let outPos = 0;

    for (let g = 0; g < fullGroups; g++) {
      let acc = 0;
      for (let k = 0; k < 5; k++) {
        const ch = u8[inPos++];
        const v = ch < 128 ? B85_MAP[ch] : -1;
        if (v < 0) throw new Error("Base85 非法字符");
        acc = acc * 85 + v;
      }
      if (acc > 0xFFFFFFFF) throw new Error("Base85 溢出");
      out[outPos++] = (acc >>> 24) & 0xFF;
      out[outPos++] = (acc >>> 16) & 0xFF;
      out[outPos++] = (acc >>> 8) & 0xFF;
      out[outPos++] = acc & 0xFF;
    }

    if (rem > 0) {
      let acc = 0;
      for (let k = 0; k < rem; k++) {
        const ch = u8[inPos++];
        const v = ch < 128 ? B85_MAP[ch] : -1;
        if (v < 0) throw new Error("Base85 非法字符");
        acc = acc * 85 + v;
      }
      for (let k = rem; k < 5; k++) acc = acc * 85 + 84;
      if (acc > 0xFFFFFFFF) throw new Error("Base85 尾块溢出");
      const keep = rem - 1;
      if (keep >= 1) out[outPos++] = (acc >>> 24) & 0xFF;
      if (keep >= 2) out[outPos++] = (acc >>> 16) & 0xFF;
      if (keep >= 3) out[outPos++] = (acc >>> 8) & 0xFF;
    }
    return out;
  }

  function b64ToBytes(str) {
    if (typeof atob === "function") {
      const bin = atob(str);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(str, "base64"));
  }

  // =========================================================================
  // 3. Zlib (RFC 1950) 解压与 SHA-256（优先原生 API，附纯 JS SHA-256 兜底）
  // =========================================================================
  async function zlibDecompress(u8) {
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("deflate");
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(u8).then(function () {
        return writer.close();
      });
      const reader = ds.readable.getReader();
      const chunks = [];
      let totalLen = 0;
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        chunks.push(step.value);
        totalLen += step.value.byteLength;
      }
      await writePromise;
      const merged = new Uint8Array(totalLen);
      let off = 0;
      for (let i = 0; i < chunks.length; i++) {
        merged.set(chunks[i], off);
        off += chunks[i].byteLength;
      }
      return merged;
    }
    if (typeof require === "function") {
      return new Uint8Array(require("zlib").inflateSync(Buffer.from(u8)));
    }
    throw new Error("当前浏览器不支持 DecompressionStream，请升级系统浏览器（iOS 16.4+ / Chrome 80+）");
  }

  function sha256PureJS(bytes) {
    const K = new Uint32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ]);
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

    const len = bytes.length;
    const bitLenHi = Math.floor(len / 0x20000000);
    const bitLenLo = (len << 3) >>> 0;
    const paddedLen = ((len + 9 + 63) & ~63);
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, bitLenHi, false);
    dv.setUint32(paddedLen - 4, bitLenLo, false);

    const w = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    const hs = [h0, h1, h2, h3, h4, h5, h6, h7];
    return hs.map(function (v) { return v.toString(16).padStart(8, "0"); }).join("");
  }

  async function sha256Hex(u8) {
    if (typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.digest === "function") {
      try {
        const digest = await crypto.subtle.digest("SHA-256", u8);
        const arr = new Uint8Array(digest);
        let hex = "";
        for (let i = 0; i < arr.length; i++) hex += arr[i].toString(16).padStart(2, "0");
        return hex;
      } catch (_) {}
    }
    return sha256PureJS(u8);
  }

  // =========================================================================
  // 4. QRT3 / QRT2 / V1 统一解包器
  // =========================================================================
  function parsePacket(rawBytes) {
    if (!rawBytes || rawBytes.length < 5) return null;
    const u8 = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);

    // 1. V3 (QRT3)
    if (u8.length >= 13 && u8[0] === 0x51 && u8[1] === 0x52 && u8[2] === 0x54 && u8[3] === 0x33) {
      const pktType = u8[4];
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      const sessionId = dv.getUint32(5, false);

      if (pktType === 0x01) {
        const crcExpect = dv.getUint32(9, false);
        const jsonBytes = u8.subarray(13);
        if (crc32Bytes(jsonBytes, 0, jsonBytes.length) !== crcExpect) return null;
        const meta = JSON.parse(textDecoder.decode(jsonBytes));
        return { protocol: "v3", kind: "meta", sessionId: sessionId, metadata: meta };
      }

      if (pktType === 0x02 && u8.length >= 21) {
        const blockId = dv.getUint32(9, false);
        const blockK = u8[13];
        const symbolId = u8[14];
        const symLen = dv.getUint16(15, false);
        const crcExpect = dv.getUint32(17, false);
        const payload = u8.subarray(21);
        if (payload.length !== symLen || blockK < 1 || symbolId > 254) return null;
        let c = crc32Update(0xFFFFFFFF, u8, 0, 17);
        c = crc32Update(c, u8, 21, u8.length);
        if (((c ^ 0xFFFFFFFF) >>> 0) !== crcExpect) return null;
        // 复制出独立字节切片，避免引用 WASM 临时堆内存
        return {
          protocol: "v3",
          kind: "data",
          sessionId: sessionId,
          blockId: blockId,
          blockK: blockK,
          symbolId: symbolId,
          symLen: symLen,
          payload: new Uint8Array(payload)
        };
      }
      return null;
    }

    // 2. V2 (QRT2|idx/total|KIND|payload)
    if (u8.length >= 10 && u8[0] === 0x51 && u8[1] === 0x52 && u8[2] === 0x54 && u8[3] === 0x32 && u8[4] === 0x7C) {
      let sep1 = 4;
      let sep2 = -1, sep3 = -1;
      for (let i = sep1 + 1; i < u8.length; i++) {
        if (u8[i] === 0x7C) {
          if (sep2 < 0) sep2 = i;
          else { sep3 = i; break; }
        }
      }
      if (sep2 < 0 || sep3 < 0) return null;
      const idxTotal = textDecoder.decode(u8.subarray(sep1 + 1, sep2)).split("/");
      if (idxTotal.length !== 2) return null;
      const idx = parseInt(idxTotal[0], 10);
      const total = parseInt(idxTotal[1], 10);
      if (isNaN(idx) || isNaN(total)) return null;
      const kind = textDecoder.decode(u8.subarray(sep2 + 1, sep3)).toLowerCase();
      const payload = u8.subarray(sep3 + 1);
      if (kind === "meta") {
        return {
          protocol: "v2",
          kind: "meta",
          idx: idx,
          total: total,
          metadata: JSON.parse(textDecoder.decode(payload))
        };
      }
      if (kind === "data") {
        return {
          protocol: "v2",
          kind: "data",
          idx: idx,
          total: total,
          payload: new Uint8Array(payload)
        };
      }
      return null;
    }

    // 3. 旧版 V1 ([idx/total]|...)
    try {
      const str = textDecoder.decode(u8);
      const m = /^\[(\d+)\/(\d+)\]\|([\s\S]*)$/.exec(str);
      if (!m) return null;
      const idx = parseInt(m[1], 10);
      const total = parseInt(m[2], 10);
      const payload = m[3];
      if (idx === 0 && payload.indexOf("META:") === 0) {
        const metaJson = textDecoder.decode(b64ToBytes(payload.slice(5)));
        return { protocol: "v1", kind: "meta", idx: idx, total: total, metadata: JSON.parse(metaJson) };
      }
      if (idx > 0) {
        return { protocol: "v1", kind: "data", idx: idx, total: total, payload: payload };
      }
    } catch (_) {}
    return null;
  }

  // =========================================================================
  // 5. 块级 Cauchy GF(256) FEC 解码器
  // =========================================================================
  function decodeCauchyBlock(blockK, symLen, sysSyms, repSyms) {
    if (sysSyms.size === blockK) {
      const out = new Uint8Array(blockK * symLen);
      for (let j = 0; j < blockK; j++) out.set(sysSyms.get(j), j * symLen);
      return { bytes: out, fecUsed: 0 };
    }

    const missing = [];
    for (let j = 0; j < blockK; j++) {
      if (!sysSyms.has(j)) missing.push(j);
    }
    const m = missing.length;
    const reps = [];
    repSyms.forEach(function (val, key) {
      if (reps.length < m) reps.push([key, val]);
    });
    if (reps.length < m) throw new Error("FEC 符号不足");

    const mat = new Uint8Array(m * m);
    const rhs = new Uint8Array(m * symLen);

    for (let r = 0; r < m; r++) {
      const sId = reps[r][0];
      const repData = reps[r][1];
      const rhsOff = r * symLen;
      rhs.set(repData, rhsOff);

      sysSyms.forEach(function (sysData, j) {
        const mulRow = GF_INV[sId ^ j] << 8;
        for (let b = 0; b < symLen; b++) {
          rhs[rhsOff + b] ^= GF_MUL_TABLE[mulRow | sysData[b]];
        }
      });

      const matOff = r * m;
      for (let c = 0; c < m; c++) {
        mat[matOff + c] = GF_INV[sId ^ missing[c]];
      }
    }

    // GF(256) 高斯-约旦消元
    for (let col = 0; col < m; col++) {
      let pivot = -1;
      for (let r = col; r < m; r++) {
        if (mat[r * m + col] !== 0) { pivot = r; break; }
      }
      if (pivot < 0) throw new Error("Cauchy 矩阵奇异");

      if (pivot !== col) {
        const aM = col * m, bM = pivot * m;
        for (let k = 0; k < m; k++) {
          const tmp = mat[aM + k]; mat[aM + k] = mat[bM + k]; mat[bM + k] = tmp;
        }
        const aR = col * symLen, bR = pivot * symLen;
        for (let k = 0; k < symLen; k++) {
          const tmp = rhs[aR + k]; rhs[aR + k] = rhs[bR + k]; rhs[bR + k] = tmp;
        }
      }

      const pivVal = mat[col * m + col];
      const invPiv = GF_INV[pivVal];
      if (invPiv !== 1) {
        const invRow = invPiv << 8;
        const mOff = col * m;
        for (let k = 0; k < m; k++) mat[mOff + k] = GF_MUL_TABLE[invRow | mat[mOff + k]];
        const rOff = col * symLen;
        for (let k = 0; k < symLen; k++) rhs[rOff + k] = GF_MUL_TABLE[invRow | rhs[rOff + k]];
      }

      const pivMOff = col * m;
      const pivROff = col * symLen;
      for (let r = 0; r < m; r++) {
        if (r === col) continue;
        const factor = mat[r * m + col];
        if (factor === 0) continue;
        const fRow = factor << 8;
        const rMOff = r * m;
        for (let k = 0; k < m; k++) {
          mat[rMOff + k] ^= GF_MUL_TABLE[fRow | mat[pivMOff + k]];
        }
        const rROff = r * symLen;
        for (let k = 0; k < symLen; k++) {
          rhs[rROff + k] ^= GF_MUL_TABLE[fRow | rhs[pivROff + k]];
        }
      }
    }

    const out = new Uint8Array(blockK * symLen);
    sysSyms.forEach(function (val, j) { out.set(val, j * symLen); });
    for (let i = 0; i < m; i++) {
      out.set(rhs.subarray(i * symLen, (i + 1) * symLen), missing[i] * symLen);
    }
    return { bytes: out, fecUsed: m };
  }

  // =========================================================================
  // 6. V3 & V2/V1 会话管理器
  // =========================================================================
  class V3BlockCollector {
    constructor(blockK, symLen) {
      this.blockK = blockK;
      this.symLen = symLen;
      this.sysSyms = new Map();
      this.repSyms = new Map();
      this.doneBytes = null;
      this.fecUsed = 0;
    }
    get receivedCount() {
      return this.doneBytes ? this.blockK : (this.sysSyms.size + this.repSyms.size);
    }
    addSymbol(symbolId, payload) {
      if (this.doneBytes || payload.length !== this.symLen) return { added: false, done: false };
      let added = false;
      if (symbolId < this.blockK) {
        if (!this.sysSyms.has(symbolId)) { this.sysSyms.set(symbolId, payload); added = true; }
      } else {
        if (!this.repSyms.has(symbolId)) { this.repSyms.set(symbolId, payload); added = true; }
      }
      if (!added) return { added: false, done: false };

      if (this.sysSyms.size + this.repSyms.size >= this.blockK) {
        const res = decodeCauchyBlock(this.blockK, this.symLen, this.sysSyms, this.repSyms);
        this.doneBytes = res.bytes;
        this.fecUsed = res.fecUsed;
        this.sysSyms.clear();
        this.repSyms.clear();
        return { added: true, done: true };
      }
      return { added: true, done: false };
    }
  }

  class V3ReceiverSession {
    constructor(sessionId) {
      this.sessionId = sessionId;
      this.metadata = null;
      this.blocks = new Map();
      this.completedBlocks = new Map();
      this.uniqueSymbols = 0;
      this.fecRecoveredTotal = 0;
      this.startTime = Date.now();
    }
    setMetadata(meta) {
      if (this.metadata) return false;
      this.metadata = meta;
      return true;
    }
    addDataPacket(pkt) {
      const bid = pkt.blockId;
      if (this.completedBlocks.has(bid)) return { added: false, blockDone: false };
      if (this.metadata && bid >= this.metadata.num_blocks) return { added: false, blockDone: false };

      let col = this.blocks.get(bid);
      if (!col) {
        col = new V3BlockCollector(pkt.blockK, pkt.symLen);
        this.blocks.set(bid, col);
      } else if (col.blockK !== pkt.blockK || col.symLen !== pkt.symLen) {
        return { added: false, blockDone: false };
      }

      const res = col.addSymbol(pkt.symbolId, pkt.payload);
      if (res.added) this.uniqueSymbols++;
      if (res.done) {
        this.completedBlocks.set(bid, col.doneBytes);
        this.fecRecoveredTotal += col.fecUsed;
        this.blocks.delete(bid);
      }
      return { added: res.added, blockDone: res.done };
    }
    isComplete() {
      if (!this.metadata) return false;
      return this.completedBlocks.size >= this.metadata.num_blocks;
    }
    missingBlockDetails() {
      if (!this.metadata) return [];
      const totalBlocks = this.metadata.num_blocks;
      const totalChunks = this.metadata.num_chunks;
      const blockSize = this.metadata.block_size;
      const details = [];
      for (let b = 0; b < totalBlocks; b++) {
        if (this.completedBlocks.has(b)) continue;
        const expectedK = Math.min(blockSize, totalChunks - b * blockSize);
        const col = this.blocks.get(b);
        const got = col ? col.receivedCount : 0;
        details.push({ blockId: b, remaining: Math.max(1, expectedK - got), got: got, expectedK: expectedK });
      }
      return details;
    }
    receivedPayloadBytes() {
      let total = 0;
      this.completedBlocks.forEach(function (v) { total += v.byteLength; });
      this.blocks.forEach(function (c) { total += c.receivedCount * c.symLen; });
      return this.metadata ? Math.min(total, this.metadata.enc_size) : total;
    }
    async rebuildRawBytes() {
      if (!this.metadata) throw new Error("缺少元数据");
      const numBlocks = this.metadata.num_blocks;
      const encSize = this.metadata.enc_size;
      let encoded;
      if (numBlocks === 0) {
        encoded = new Uint8Array(0);
      } else {
        let fullLen = 0;
        for (let b = 0; b < numBlocks; b++) fullLen += this.completedBlocks.get(b).byteLength;
        const merged = new Uint8Array(fullLen);
        let off = 0;
        for (let b = 0; b < numBlocks; b++) {
          const chunk = this.completedBlocks.get(b);
          merged.set(chunk, off);
          off += chunk.byteLength;
        }
        encoded = merged.subarray(0, encSize);
      }

      const rawBytes = (this.metadata.comp === "zlib")
        ? await zlibDecompress(encoded)
        : new Uint8Array(encoded);

      if (typeof this.metadata.size === "number" && rawBytes.byteLength !== this.metadata.size) {
        throw new Error("大小校验失败：期望 " + this.metadata.size + " 字节，实际 " + rawBytes.byteLength + " 字节");
      }
      const actualSha = await sha256Hex(rawBytes);
      if (this.metadata.sha256 && actualSha !== this.metadata.sha256) {
        throw new Error("SHA-256 校验失败！期望 " + this.metadata.sha256 + "，实际 " + actualSha);
      }
      return { bytes: rawBytes, sha256: actualSha };
    }
  }

  class V2ReceiverSession {
    constructor(total) {
      this.total = total;
      this.metadata = null;
      this.packets = new Map();
      this.startTime = Date.now();
    }
    setMetadata(meta) {
      if (this.metadata) return false;
      this.metadata = meta;
      return true;
    }
    addDataPacket(idx, payload) {
      if (idx <= 0 || idx >= this.total || this.packets.has(idx)) return false;
      this.packets.set(idx, payload);
      return true;
    }
    isComplete() {
      return this.metadata !== null && this.packets.size >= this.total - 1;
    }
    async rebuildRawBytes() {
      if (!this.metadata) throw new Error("缺少元数据");
      let rawBytes;
      if (this.metadata.protocol === "v2") {
        const parts = [];
        let totalLen = 0;
        const isB85 = this.metadata.chunk_encoding === "base85";
        for (let i = 1; i < this.total; i++) {
          const p = this.packets.get(i);
          const decoded = isB85 ? b85Decode(p) : p;
          parts.push(decoded);
          totalLen += decoded.byteLength;
        }
        const merged = new Uint8Array(totalLen);
        let off = 0;
        for (let i = 0; i < parts.length; i++) {
          merged.set(parts[i], off);
          off += parts[i].byteLength;
        }
        rawBytes = (this.metadata.compression === "zlib") ? await zlibDecompress(merged) : merged;
      } else {
        let fullB64 = "";
        for (let i = 1; i < this.total; i++) fullB64 += this.packets.get(i);
        rawBytes = await zlibDecompress(b64ToBytes(fullB64));
      }
      if (typeof this.metadata.size === "number" && rawBytes.byteLength !== this.metadata.size) {
        throw new Error("大小校验失败");
      }
      const actualSha = await sha256Hex(rawBytes);
      return { bytes: rawBytes, sha256: actualSha };
    }
  }

  return {
    parsePacket: parsePacket,
    decodeCauchyBlock: decodeCauchyBlock,
    b85Decode: b85Decode,
    zlibDecompress: zlibDecompress,
    sha256Hex: sha256Hex,
    V3ReceiverSession: V3ReceiverSession,
    V2ReceiverSession: V2ReceiverSession
  };
});
