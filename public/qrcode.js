/**
 * Self-contained ISO/IEC 18004 QR Code Encoder (Byte Mode, Error Correction Level M)
 * Supports Versions 1 through 12 (up to 287 UTF-8 bytes) with zero external dependencies.
 */

// Galois Field GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    rem[ecCount - 1] = gfMul(gen[ecCount], factor);
  }
  return rem;
}

// Version specs for EC Level M:
// [version, totalDataBytes, ecPerBlock, [g1Count, g1Data], [g2Count, g2Data], alignCoords]
const VERSION_SPECS_M = [
  null,
  [1, 16, 10, [1, 16], [0, 0], []],
  [2, 28, 16, [1, 28], [0, 0], [6, 18]],
  [3, 44, 26, [1, 44], [0, 0], [6, 22]],
  [4, 64, 18, [2, 32], [0, 0], [6, 26]],
  [5, 86, 24, [2, 43], [0, 0], [6, 30]],
  [6, 108, 16, [4, 27], [0, 0], [6, 34]],
  [7, 124, 18, [4, 31], [0, 0], [6, 22, 38]],
  [8, 154, 22, [2, 38], [2, 39], [6, 24, 42]],
  [9, 182, 22, [3, 36], [2, 37], [6, 26, 46]],
  [10, 216, 26, [4, 43], [1, 44], [6, 28, 50]],
  [11, 254, 30, [1, 50], [4, 51], [6, 30, 54]],
  [12, 290, 22, [6, 36], [2, 37], [6, 32, 58]]
];

function chooseVersion(byteLength) {
  for (let v = 1; v <= 12; v++) {
    const totalDataBytes = VERSION_SPECS_M[v][1];
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxPayloadBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    if (byteLength <= maxPayloadBytes) return v;
  }
  throw new Error('QR payload exceeds version 12 capacity');
}

function buildDataCodewords(bytes, version) {
  const totalDataBytes = VERSION_SPECS_M[version][1];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const totalBits = totalDataBytes * 8;
  const termLen = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalDataBytes);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    codewords[byteIdx++] = b;
  }

  // Alternating pad bytes 0xEC, 0x11
  let toggle = true;
  while (byteIdx < totalDataBytes) {
    codewords[byteIdx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }

  return codewords;
}

function interleaveBlocks(dataCodewords, version) {
  const [, , ecPerBlock, [g1Count, g1Data], [g2Count, g2Data]] = VERSION_SPECS_M[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1Count; i++) {
    const slice = dataCodewords.slice(offset, offset + g1Data);
    offset += g1Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, ecPerBlock));
  }
  for (let i = 0; i < g2Count; i++) {
    const slice = dataCodewords.slice(offset, offset + g2Data);
    offset += g2Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, ecPerBlock));
  }

  const maxDataLen = Math.max(g1Data, g2Data);
  const result = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < dataBlocks.length; b++) {
      if (i < dataBlocks[b].length) result.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < ecBlocks.length; b++) {
      result.push(ecBlocks[b][i]);
    }
  }
  return result;
}

function computeFormatBits(maskPattern) {
  // EC Level M = 00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= gen << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  const gen = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= gen << (i - 12);
  }
  return (version << 12) | rem;
}

function createMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = val ? 1 : 0;
      isFunction[r][c] = 1;
    }
  };

  // Finder patterns + separators
  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inSeparator = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        setFn(r, c, !inSeparator && (inBorder || inCenter));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const bit = i % 2 === 0 ? 1 : 0;
    if (!isFunction[6][i]) setFn(6, i, bit);
    if (!isFunction[i][6]) setFn(i, 6, bit);
  }

  // Alignment patterns
  const coords = VERSION_SPECS_M[version][5];
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      const cr = coords[i];
      const cc = coords[j];
      // Skip corners overlapping finder patterns
      if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + fixed dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, 0);
      setFn(i, 8, 0);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, 0);
    setFn(i, 8, 0);
  }
  setFn(size - 8, 8, 1); // Always-dark module

  // Version information (Versions >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { size, modules, isFunction };
}

function placeDataBits(matrix, codewords) {
  const { size, modules, isFunction } = matrix;
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let lr = 0; lr < 2; lr++) {
        const c = right - lr;
        if (!isFunction[r][c]) {
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          }
          modules[r][c] = bit;
          bitIdx++;
        }
      }
    }
    upward = !upward;
  }
}

function maskCondition(pattern, r, c) {
  switch (pattern) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function writeFormatInfo(modules, size, maskPattern) {
  const bits = computeFormatBits(maskPattern);
  // Top-left around finder
  for (let i = 0; i <= 5; i++) modules[i][8] = (bits >>> i) & 1;
  modules[7][8] = (bits >>> 6) & 1;
  modules[8][8] = (bits >>> 7) & 1;
  modules[8][7] = (bits >>> 8) & 1;
  for (let i = 9; i < 15; i++) modules[8][14 - i] = (bits >>> i) & 1;

  // Bottom-left and top-right
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = (bits >>> i) & 1;
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = (bits >>> i) & 1;
  modules[size - 8][8] = 1;
}

function evaluatePenalty(modules, size) {
  let penalty = 0;

  // Rule 1: Adjacent modules in row/column of same color
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns
  const matchFinder = (arr, start) => {
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    let m1 = true;
    let m2 = true;
    for (let k = 0; k < 11; k++) {
      if (arr[start + k] !== p1[k]) m1 = false;
      if (arr[start + k] !== p2[k]) m2 = false;
    }
    return m1 || m2;
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      if (matchFinder(modules[r], c)) penalty += 40;
    }
  }
  const colBuf = new Uint8Array(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = modules[r][c];
    for (let r = 0; r <= size - 11; r++) {
      if (matchFinder(colBuf, r)) penalty += 40;
    }
  }

  // Rule 4: Dark/light ratio balance
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) dark += modules[r][c];
  }
  const percent = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const dataCodewords = buildDataCodewords(bytes, version);
  const interleaved = interleaveBlocks(dataCodewords, version);
  const base = createMatrix(version);
  placeDataBits(base, interleaved);

  let bestPenalty = Infinity;
  let bestModules = null;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.modules.map((row) => new Uint8Array(row));
    for (let r = 0; r < base.size; r++) {
      for (let c = 0; c < base.size; c++) {
        if (!base.isFunction[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, base.size, mask);
    const score = evaluatePenalty(candidate, base.size);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestModules = candidate;
    }
  }

  return { size: base.size, version, modules: bestModules };
}

export function renderQrSvg(text, { quietZone = 4, darkColor = '#18120d', lightColor = '#fffaf0' } = {}) {
  const { size, modules } = generateQrMatrix(text);
  const dim = size + quietZone * 2;
  const parts = [];

  for (let r = 0; r < size; r++) {
    let runStart = -1;
    for (let c = 0; c <= size; c++) {
      const dark = c < size && modules[r][c] === 1;
      if (dark && runStart === -1) {
        runStart = c;
      } else if (!dark && runStart !== -1) {
        parts.push(`M${runStart + quietZone},${r + quietZone}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="개인 역할 QR 코드">
    <rect width="${dim}" height="${dim}" fill="${lightColor}" rx="2"/>
    <path d="${parts.join('')}" fill="${darkColor}"/>
  </svg>`;
}
