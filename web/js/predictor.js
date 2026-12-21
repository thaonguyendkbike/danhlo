/**
 * XSMB Multi-Factor Quantitative Analyzer & Top-2 Predictor
 * Phân tích 7 nhóm quy luật độc lập (Cầu vị trí & Pascal, Bạc nhớ Markov,
 * Hồi quy tần suất 30/60 kỳ, Chu kỳ lượt & Lô gan, Lô rơi, Đầu/Đuôi câm,
 * Chu kỳ thứ trong tuần) + Kiểm chứng lịch sử Walk-Forward không rò rỉ dữ liệu.
 */

(function () {
  'use strict';

  const THEORETICAL_SINGLE_P = 1 - Math.pow(0.99, 27); // 23.7656%
  const THEORETICAL_ANY2_P = 1 - Math.pow(0.98, 27);   // 42.0543%
  const THEORETICAL_BOTH2_P = 1 - 2 * Math.pow(0.99, 27) + Math.pow(0.98, 27); // 5.4770%
  const THEORETICAL_AVG_NHAY = 0.54;

  const DAY_NAMES_VN = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

  const PROFILES = {
    balanced: {
      id: 'balanced',
      name: 'Tổng hợp 7 tiêu chí',
      shortName: 'Cân bằng',
      desc: 'Kết hợp hài hòa cả 7 nhóm quy luật: Hồi quy tần suất, Bạc nhớ, Cầu vị trí, Nhịp & Gan, Lô rơi, Câm, Thứ tuần.',
      weights: {
        hoiQuy: 0.22,
        bacNho: 0.20,
        cau: 0.20,
        nhipGan: 0.16,
        loRoi: 0.10,
        dauDuoiCam: 0.06,
        thuTuan: 0.06,
      },
    },
    cau_chay: {
      id: 'cau_chay',
      name: 'Thiên về Cầu Chạy & Pascal',
      shortName: 'Cầu chạy',
      desc: 'Ưu tiên các cặp vị trí đang chạy thông nhiều kỳ liên tiếp (3-7+ ngày) kết hợp Cầu Pascal GĐB + G1.',
      weights: {
        cau: 0.44,
        bacNho: 0.14,
        loRoi: 0.12,
        hoiQuy: 0.10,
        nhipGan: 0.10,
        dauDuoiCam: 0.05,
        thuTuan: 0.05,
      },
    },
    bac_nho: {
      id: 'bac_nho',
      name: 'Thiên về Bạc Nhớ & Lô Rơi',
      shortName: 'Bạc nhớ',
      desc: 'Ưu tiên ma trận chuyển tiếp Markov theo kết quả kỳ trước kết hợp xu hướng lô rơi từ ĐB và lô 2-3 nháy.',
      weights: {
        bacNho: 0.38,
        loRoi: 0.20,
        cau: 0.12,
        hoiQuy: 0.10,
        nhipGan: 0.10,
        dauDuoiCam: 0.05,
        thuTuan: 0.05,
      },
    },
    chu_ky: {
      id: 'chu_ky',
      name: 'Thiên về Hồi Quy & Chu Kỳ Gan',
      shortName: 'Chu kỳ / Gan',
      desc: 'Ưu tiên các số đang thiếu tần suất trong 30-60 kỳ gần nhất và đang khớp nhịp chu kỳ xuất hiện.',
      weights: {
        hoiQuy: 0.38,
        nhipGan: 0.28,
        bacNho: 0.12,
        cau: 0.08,
        dauDuoiCam: 0.05,
        thuTuan: 0.05,
        loRoi: 0.04,
      },
    },
  };

  const FACTOR_META = [
    { key: 'cau', label: 'Cầu Vị Trí & Pascal', short: 'Cầu' },
    { key: 'bacNho', label: 'Bạc Nhớ (Markov)', short: 'Bạc nhớ' },
    { key: 'hoiQuy', label: 'Hồi Quy 30/60 Kỳ', short: 'Hồi quy' },
    { key: 'nhipGan', label: 'Nhịp Lô & Lô Gan', short: 'Nhịp/Gan' },
    { key: 'loRoi', label: 'Lô Rơi & Đảo Chiều', short: 'Lô rơi' },
    { key: 'dauDuoiCam', label: 'Đầu / Đuôi Câm', short: 'Câm' },
    { key: 'thuTuan', label: 'Chu Kỳ Thứ Tuần', short: 'Thứ tuần' },
  ];

  // Build 107 human-readable digit slot labels for XSMB
  const DIGIT_LABELS = (() => {
    const labels = [];
    const pushSlots = (prefix, count, len) => {
      for (let i = 1; i <= count; i++) {
        for (let d = 1; d <= len; d++) {
          labels.push(count === 1 ? `${prefix}[${d}]` : `${prefix}.${i}[${d}]`);
        }
      }
    };
    pushSlots('GĐB', 1, 5);  // 0..4
    pushSlots('G1', 1, 5);   // 5..9
    pushSlots('G2', 2, 5);   // 10..19
    pushSlots('G3', 6, 5);   // 20..49
    pushSlots('G4', 4, 4);   // 50..65
    pushSlots('G5', 6, 4);   // 66..89
    pushSlots('G6', 3, 3);   // 90..98
    pushSlots('G7', 4, 2);   // 99..106
    return labels;
  })();

  // Precompute all 5,671 unordered pairs (i < j) of the 107 positions
  const PAIR_COUNT = (107 * 106) / 2;
  const PAIR_I = new Uint8Array(PAIR_COUNT);
  const PAIR_J = new Uint8Array(PAIR_COUNT);
  (() => {
    let idx = 0;
    for (let i = 0; i < 107; i++) {
      for (let j = i + 1; j < 107; j++) {
        PAIR_I[idx] = i;
        PAIR_J[idx] = j;
        idx++;
      }
    }
  })();

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function mirrorNum(n) {
    return (n % 10) * 10 + Math.floor(n / 10);
  }

  function addDaysIso(isoDate, deltaDays) {
    const parts = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getDowFromIso(isoDate) {
    const parts = isoDate.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return dt.getUTCDay(); // 0=Sun..6=Sat
  }

  function formatDateVNLocal(iso) {
    if (!iso) return '--/--/----';
    const parts = iso.split('-');
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function isCompleteRecord(rec) {
    if (!rec) return false;
    if (rec.status === 'drawing' || rec.status === 'waiting') return false;
    if (!rec.special || rec.special.length < 5) return false;
    if (!rec.p1 || rec.p1.length < 5) return false;
    if (!Array.isArray(rec.loto) || rec.loto.length < 27) return false;
    return true;
  }

  function extractDigits107(rec) {
    const pad = (val, len) => String(val || '').trim().padStart(len, '0').slice(-len);
    const arr = [
      pad(rec.special, 5),
      pad(rec.p1, 5),
      ...(rec.p2 || []).slice(0, 2).map(v => pad(v, 5)),
      ...(rec.p3 || []).slice(0, 6).map(v => pad(v, 5)),
      ...(rec.p4 || []).slice(0, 4).map(v => pad(v, 4)),
      ...(rec.p5 || []).slice(0, 6).map(v => pad(v, 4)),
      ...(rec.p6 || []).slice(0, 3).map(v => pad(v, 3)),
      ...(rec.p7 || []).slice(0, 4).map(v => pad(v, 2)),
    ];
    const str = arr.join('');
    const out = new Uint8Array(107);
    for (let i = 0; i < 107; i++) {
      const code = str.charCodeAt(i) - 48;
      out[i] = code >= 0 && code <= 9 ? code : 0;
    }
    return out;
  }

  function computePascalTriangle(special, p1) {
    const baseStr = String(special || '00000').padStart(5, '0') + String(p1 || '00000').padStart(5, '0');
    let row = [];
    for (let i = 0; i < baseStr.length; i++) {
      row.push(parseInt(baseStr[i], 10) || 0);
    }
    const levels = [row.join('')];
    while (row.length > 2) {
      const next = [];
      for (let i = 0; i < row.length - 1; i++) {
        next.push((row[i] + row[i + 1]) % 10);
      }
      row = next;
      levels.push(row.join(''));
    }
    const n1 = row[0] * 10 + row[1];
    const n2 = row[1] * 10 + row[0];
    return { n1, n2, levels };
  }

  /**
   * Winsorized Z-score (clamped to [-2.5, +2.5]) so no single extreme outlier factor
   * hijacks the multi-factor ensemble.
   */
  function winsorizedZ(arr) {
    const n = arr.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += arr[i];
    const mean = sum / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const d = arr[i] - mean;
      sq += d * d;
    }
    const std = Math.sqrt(sq / n);
    const out = new Float64Array(n);
    if (std < 1e-9) return out;
    for (let i = 0; i < n; i++) {
      let z = (arr[i] - mean) / std;
      if (z > 2.5) z = 2.5;
      else if (z < -2.5) z = -2.5;
      out[i] = z;
    }
    return out;
  }

  function zToScore100(z) {
    // Map [-2.5, +2.5] -> [0, 100]
    const v = Math.round(((z + 2.5) / 5.0) * 100);
    return Math.max(0, Math.min(100, v));
  }

  /**
   * Preprocess chronological completed records (oldest -> newest)
   */
  function prepareChronological(recordsDesc) {
    const list = [];
    for (let i = recordsDesc.length - 1; i >= 0; i--) {
      const rec = recordsDesc[i];
      if (!isCompleteRecord(rec)) continue;
      const counts = new Uint8Array(100);
      const present = new Uint8Array(100);
      const unique = [];
      for (let k = 0; k < rec.loto.length; k++) {
        const val = parseInt(rec.loto[k], 10);
        if (val >= 0 && val <= 99) {
          counts[val]++;
          if (present[val] === 0) {
            present[val] = 1;
            unique.push(val);
          }
        }
      }
      const sp2 = parseInt(rec.special.slice(-2), 10) || 0;
      const p1_2 = parseInt(rec.p1.slice(-2), 10) || 0;
      list.push({
        date: rec.date,
        dow: getDowFromIso(rec.date),
        special: rec.special,
        p1: rec.p1,
        sp2,
        p1_2,
        counts,
        present,
        unique,
        digits: extractDigits107(rec),
        raw: rec,
      });
    }
    return list;
  }

  /**
   * Analyze and predict Top 2 numbers for the draw IMMEDIATELY FOLLOWING `refIndexDesc`
   * in `recordsDesc` (which is sorted newest-first).
   */
  function analyzeForNextDraw(recordsDesc, refIndexDesc = 0, profileKey = 'balanced') {
    if (!recordsDesc || recordsDesc.length < 15) return null;

    // Find first completed record at or after refIndexDesc
    let actualRefIdx = refIndexDesc;
    while (actualRefIdx < recordsDesc.length && !isCompleteRecord(recordsDesc[actualRefIdx])) {
      actualRefIdx++;
    }
    if (actualRefIdx >= recordsDesc.length) return null;

    // Strictly past records (no future leakage!)
    const sliceDesc = recordsDesc.slice(actualRefIdx);
    const chrono = prepareChronological(sliceDesc);
    const N = chrono.length;
    if (N < 15) return null;

    const refDraw = chrono[N - 1];
    // Check if actual next draw exists in recordsDesc (for automatic verification when browsing past dates)
    let actualNextRec = null;
    if (actualRefIdx > 0 && isCompleteRecord(recordsDesc[actualRefIdx - 1])) {
      actualNextRec = recordsDesc[actualRefIdx - 1];
    }

    const targetDate = actualNextRec ? actualNextRec.date : addDaysIso(refDraw.date, 1);
    const targetDow = getDowFromIso(targetDate);
    const profile = PROFILES[profileKey] || PROFILES.balanced;

    // =================================================================
    // FACTOR 1: Hồi quy tần suất 30 & 60 kỳ (Mean Reversion)
    // =================================================================
    const freq30 = new Float64Array(100);
    const freq60 = new Float64Array(100);
    const freq7 = new Float64Array(100);
    const start30 = Math.max(0, N - 30);
    const start60 = Math.max(0, N - 60);
    const start7 = Math.max(0, N - 7);
    for (let t = start60; t < N; t++) {
      const c = chrono[t].counts;
      for (let x = 0; x < 100; x++) {
        const v = c[x];
        if (v > 0) {
          freq60[x] += v;
          if (t >= start30) freq30[x] += v;
          if (t >= start7) freq7[x] += v;
        }
      }
    }
    const negF30 = new Float64Array(100);
    const negF60 = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      negF30[x] = -freq30[x];
      negF60[x] = -freq60[x];
    }
    const zF30 = winsorizedZ(negF30);
    const zF60 = winsorizedZ(negF60);
    const rawHoiQuy = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      rawHoiQuy[x] = 0.65 * zF30[x] + 0.35 * zF60[x];
    }
    const zHoiQuy = winsorizedZ(rawHoiQuy);

    // =================================================================
    // FACTOR 2: Nhịp Lô & Lô Gan (Current Gap + Historical Cycle Rhythm)
    // =================================================================
    const lastSeen = new Int32Array(100).fill(-1);
    const gapHist = Array.from({ length: 100 }, () => []);
    const maxGapEver = new Int32Array(100);
    for (let t = 0; t < N; t++) {
      const u = chrono[t].unique;
      for (let k = 0; k < u.length; k++) {
        const x = u[k];
        if (lastSeen[x] !== -1) {
          const g = t - lastSeen[x];
          gapHist[x].push(g);
          if (g > maxGapEver[x]) maxGapEver[x] = g;
        }
        lastSeen[x] = t;
      }
    }
    const curGap = new Int32Array(100);
    const meanGap = new Float64Array(100);
    const rhythmMatch = new Float64Array(100);
    const rawGan = new Float64Array(100);
    const rawNhip = new Float64Array(100);

    for (let x = 0; x < 100; x++) {
      const gap = lastSeen[x] === -1 ? N : (N - 1 - lastSeen[x]);
      curGap[x] = gap;
      rawGan[x] = gap;
      const gh = gapHist[x];
      if (gh.length >= 4) {
        let sum = 0;
        for (let i = 0; i < gh.length; i++) sum += gh[i];
        const mg = sum / gh.length;
        meanGap[x] = mg;
        const nextInterval = gap + 1;
        const recentStart = Math.max(0, gh.length - 12);
        const recentCount = gh.length - recentStart;
        let matches = 0;
        for (let i = recentStart; i < gh.length; i++) {
          if (Math.abs(gh[i] - nextInterval) <= 1) matches++;
        }
        const mRatio = matches / recentCount;
        rhythmMatch[x] = mRatio;
        const cycRatio = nextInterval / Math.max(mg, 1.0);
        const bell = Math.exp(-0.5 * Math.pow((cycRatio - 1.1) / 0.42, 2));
        rawNhip[x] = 0.55 * mRatio + 0.45 * bell;
      } else {
        meanGap[x] = 4.2;
      }
    }
    const zGan = winsorizedZ(rawGan);
    const zNhip = winsorizedZ(rawNhip);
    const rawNhipGan = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      rawNhipGan[x] = 0.55 * zGan[x] + 0.45 * zNhip[x];
    }
    const zNhipGan = winsorizedZ(rawNhipGan);

    // =================================================================
    // FACTOR 3: Cầu Vị Trí (5,671 pairs) & Cầu Pascal
    // =================================================================
    const stExact = new Uint8Array(PAIR_COUNT);
    const stPair = new Uint8Array(PAIR_COUNT);
    const bridgeWindowStart = Math.max(1, N - 14);
    for (let t = bridgeWindowStart; t < N; t++) {
      const dPrev = chrono[t - 1].digits;
      const curPres = chrono[t].present;
      for (let p = 0; p < PAIR_COUNT; p++) {
        const a = dPrev[PAIR_I[p]];
        const b = dPrev[PAIR_J[p]];
        const ab = a * 10 + b;
        const ba = b * 10 + a;
        const hitEx = curPres[ab] === 1;
        const hitPr = hitEx || curPres[ba] === 1;
        stExact[p] = hitEx ? stExact[p] + 1 : 0;
        stPair[p] = hitPr ? stPair[p] + 1 : 0;
      }
    }

    const rawCau = new Float64Array(100);
    const exactBridgeCount = new Int32Array(100);
    const maxBridgeStreak = new Int32Array(100);
    const activeBridges = [];
    const dLast = refDraw.digits;

    for (let p = 0; p < PAIR_COUNT; p++) {
      const se = stExact[p];
      const sp = stPair[p];
      if (se >= 3 || sp >= 4) {
        const i = PAIR_I[p];
        const j = PAIR_J[p];
        const a = dLast[i];
        const b = dLast[j];
        const ab = a * 10 + b;
        const ba = b * 10 + a;
        if (se >= 3) {
          rawCau[ab] += Math.pow(se - 2, 1.55);
          exactBridgeCount[ab]++;
          if (se > maxBridgeStreak[ab]) maxBridgeStreak[ab] = se;
          if (se >= 4) {
            activeBridges.push({
              type: 'exact',
              streak: se,
              num: pad2(ab),
              mirror: pad2(ba),
              posA: DIGIT_LABELS[i],
              posB: DIGIT_LABELS[j],
              digitA: a,
              digitB: b,
            });
          }
        }
        if (sp >= 4) {
          const w = (sp - 3) * 0.48;
          rawCau[ab] += w;
          rawCau[ba] += w * 0.78;
          if (sp > maxBridgeStreak[ab]) maxBridgeStreak[ab] = sp;
          if (sp > maxBridgeStreak[ba]) maxBridgeStreak[ba] = sp;
          if (sp >= 6) {
            activeBridges.push({
              type: 'pair',
              streak: sp,
              num: pad2(ab),
              mirror: pad2(ba),
              posA: DIGIT_LABELS[i],
              posB: DIGIT_LABELS[j],
              digitA: a,
              digitB: b,
            });
          }
        }
      }
    }

    // Cầu Pascal (GĐB + G1)
    const pascal = computePascalTriangle(refDraw.special, refDraw.p1);
    rawCau[pascal.n1] += 2.2;
    if (pascal.n2 !== pascal.n1) rawCau[pascal.n2] += 1.2;

    const zCau = winsorizedZ(rawCau);

    // Sort top active bridges for UI showcase
    activeBridges.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'exact' ? -1 : 1;
      return b.streak - a.streak;
    });

    // =================================================================
    // FACTOR 4: Bạc Nhớ (Bayesian-Smoothed Markov Transition)
    // =================================================================
    const prevUnique = refDraw.unique;
    const prevLookup = new Uint8Array(100);
    for (let i = 0; i < prevUnique.length; i++) prevLookup[prevUnique[i]] = 1;

    // Only compute transitions FROM yesterday's numbers & yesterday's Special (super fast!)
    const transHits = Array.from({ length: prevUnique.length }, () => new Float64Array(100));
    const transTotals = new Float64Array(prevUnique.length);
    const numToSlot = new Int8Array(100).fill(-1);
    for (let i = 0; i < prevUnique.length; i++) numToSlot[prevUnique[i]] = i;

    const spTransHits = new Float64Array(100);
    let spTransTotal = 0;

    for (let t = 1; t < N; t++) {
      const prevU = chrono[t - 1].unique;
      const curP = chrono[t].present;
      for (let k = 0; k < prevU.length; k++) {
        const slot = numToSlot[prevU[k]];
        if (slot !== -1) {
          transTotals[slot]++;
          const th = transHits[slot];
          for (let x = 0; x < 100; x++) {
            if (curP[x]) th[x]++;
          }
        }
      }
      if (chrono[t - 1].sp2 === refDraw.sp2) {
        spTransTotal++;
        for (let x = 0; x < 100; x++) {
          if (curP[x]) spTransHits[x]++;
        }
      }
    }

    const markovProb = new Float64Array(100);
    const spCondProb = new Float64Array(100);
    const alphaY = 38.0;
    const alphaSp = 15.0;
    const bestTriggerNum = new Int32Array(100).fill(-1);
    const bestTriggerProb = new Float64Array(100);

    for (let x = 0; x < 100; x++) {
      let sumP = 0;
      for (let s = 0; s < prevUnique.length; s++) {
        const pCond = (transHits[s][x] + alphaY * THEORETICAL_SINGLE_P) / (transTotals[s] + alphaY);
        sumP += pCond;
        if (pCond > bestTriggerProb[x]) {
          bestTriggerProb[x] = pCond;
          bestTriggerNum[x] = prevUnique[s];
        }
      }
      markovProb[x] = prevUnique.length > 0 ? sumP / prevUnique.length : THEORETICAL_SINGLE_P;
      spCondProb[x] = (spTransHits[x] + alphaSp * THEORETICAL_SINGLE_P) / (spTransTotal + alphaSp);
    }

    const zMarkov = winsorizedZ(markovProb);
    const zSpCond = winsorizedZ(spCondProb);
    const rawBacNho = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      rawBacNho[x] = 0.70 * zMarkov[x] + 0.30 * zSpCond[x];
    }
    const zBacNho = winsorizedZ(rawBacNho);

    // =================================================================
    // FACTOR 5: Lô Rơi & Đảo Chiều (Carry-over from Special, 2+/3+ nháy, Mirror)
    // =================================================================
    const rawLoRoi = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      const c = refDraw.counts[x];
      if (c >= 3) {
        rawLoRoi[x] += 4.2;
        rawLoRoi[mirrorNum(x)] += 1.4;
      } else if (c === 2) {
        rawLoRoi[x] += 2.2;
        rawLoRoi[mirrorNum(x)] += 0.9;
      } else if (c === 1) {
        rawLoRoi[x] += 0.35;
      }
    }
    rawLoRoi[refDraw.sp2] += 2.6;
    rawLoRoi[mirrorNum(refDraw.sp2)] += 1.3;
    rawLoRoi[refDraw.p1_2] += 0.8;
    const zLoRoi = winsorizedZ(rawLoRoi);

    // =================================================================
    // FACTOR 6: Đầu Câm / Đuôi Câm (Silent Head & Tail Bounce)
    // =================================================================
    const headCount = new Int32Array(10);
    const tailCount = new Int32Array(10);
    for (let i = 0; i < prevUnique.length; i++) {
      const x = prevUnique[i];
      headCount[Math.floor(x / 10)]++;
      tailCount[x % 10]++;
    }
    const silentHeads = [];
    const silentTails = [];
    for (let d = 0; d < 10; d++) {
      if (headCount[d] === 0) silentHeads.push(d);
      if (tailCount[d] === 0) silentTails.push(d);
    }
    const rawCam = new Float64Array(100);
    for (let i = 0; i < silentHeads.length; i++) {
      const d = silentHeads[i];
      for (let u = 0; u < 10; u++) {
        rawCam[d * 10 + u] += 0.7;
      }
      rawCam[d * 10] += 1.2;
      rawCam[d * 11] += 1.5;
    }
    for (let i = 0; i < silentTails.length; i++) {
      const d = silentTails[i];
      for (let h = 0; h < 10; h++) {
        rawCam[h * 10 + d] += 0.7;
      }
      rawCam[d] += 1.0;
      rawCam[d * 11] += 1.4;
    }
    const zCam = winsorizedZ(rawCam);

    // =================================================================
    // FACTOR 7: Chu Kỳ Thứ Trong Tuần (Day-of-Week Seasonality)
    // =================================================================
    const dowHits = new Float64Array(100);
    let dowTotal = 0;
    for (let t = 0; t < N; t++) {
      if (chrono[t].dow === targetDow) {
        dowTotal++;
        const p = chrono[t].present;
        for (let x = 0; x < 100; x++) {
          if (p[x]) dowHits[x]++;
        }
      }
    }
    const dowProb = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      dowProb[x] = (dowHits[x] + 25.0 * THEORETICAL_SINGLE_P) / (dowTotal + 25.0);
    }
    const zDow = winsorizedZ(dowProb);

    // =================================================================
    // COMBINE ALL 7 FACTORS -> FINAL SCORE & CANDIDATE DETAILS
    // =================================================================
    const w = profile.weights;
    const rawFinal = new Float64Array(100);
    for (let x = 0; x < 100; x++) {
      rawFinal[x] =
        w.cau * zCau[x] +
        w.bacNho * zBacNho[x] +
        w.hoiQuy * zHoiQuy[x] +
        w.nhipGan * zNhipGan[x] +
        w.loRoi * zLoRoi[x] +
        w.dauDuoiCam * zCam[x] +
        w.thuTuan * zDow[x];
    }

    // Normalize composite score into an intuitive 0..99 display index (min-max stretched around 40..96)
    let minF = Infinity;
    let maxF = -Infinity;
    for (let x = 0; x < 100; x++) {
      if (rawFinal[x] < minF) minF = rawFinal[x];
      if (rawFinal[x] > maxF) maxF = rawFinal[x];
    }
    const spanF = Math.max(maxF - minF, 1e-6);

    const candidates = [];
    for (let x = 0; x < 100; x++) {
      const norm01 = (rawFinal[x] - minF) / spanF;
      const displayScore = Math.round(45 + norm01 * 51); // 45..96 (realistic, never claims 100%)
      const factors = {
        cau: zToScore100(zCau[x]),
        bacNho: zToScore100(zBacNho[x]),
        hoiQuy: zToScore100(zHoiQuy[x]),
        nhipGan: zToScore100(zNhipGan[x]),
        loRoi: zToScore100(zLoRoi[x]),
        dauDuoiCam: zToScore100(zCam[x]),
        thuTuan: zToScore100(zDow[x]),
      };

      // Build concise Vietnamese reasons explaining WHY this number scored high
      const reasons = [];
      if (maxBridgeStreak[x] >= 3) {
        const extra = exactBridgeCount[x] > 0 ? `${exactBridgeCount[x]} cầu bạch thủ` : 'cầu song thủ';
        reasons.push(`Có ${extra} đang chạy thông (max ${maxBridgeStreak[x]} kỳ)`);
      }
      if (x === pascal.n1 || x === pascal.n2) {
        reasons.push(`Trùng Cầu Pascal GĐB+G1 (${pad2(pascal.n1)}/${pad2(pascal.n2)})`);
      }
      if (factors.hoiQuy >= 68) {
        reasons.push(`Tần suất 30 kỳ thấp (${freq30[x]} lần vs TB 8.1) — áp lực hồi quy`);
      }
      if (curGap[x] >= 7) {
        reasons.push(`Đang gan ${curGap[x]} kỳ (chu kỳ TB ${meanGap[x].toFixed(1)} kỳ)`);
      } else if (factors.nhipGan >= 68) {
        reasons.push(`Khớp nhịp lô gần đây (nghỉ ${curGap[x]} kỳ, TB ${meanGap[x].toFixed(1)})`);
      }
      if (factors.bacNho >= 68 && bestTriggerNum[x] !== -1) {
        reasons.push(`Bạc nhớ mạnh theo lô ${pad2(bestTriggerNum[x])} kỳ trước (${(markovProb[x] * 100).toFixed(1)}%)`);
      }
      if (refDraw.sp2 === x) {
        reasons.push(`Lô rơi trực tiếp từ Giải Đặc Biệt kỳ trước (${refDraw.special})`);
      } else if (refDraw.counts[x] >= 2) {
        reasons.push(`Lô rơi sau khi về ${refDraw.counts[x]} nháy kỳ trước`);
      } else if (mirrorNum(refDraw.sp2) === x) {
        reasons.push(`Cặp lộn từ 2 số cuối ĐB kỳ trước (${pad2(refDraw.sp2)})`);
      }
      if (silentHeads.includes(Math.floor(x / 10))) {
        reasons.push(`Thuộc Đầu ${Math.floor(x / 10)} câm kỳ trước — dễ bật lại`);
      } else if (silentTails.includes(x % 10)) {
        reasons.push(`Thuộc Đuôi ${x % 10} câm kỳ trước — dễ bật lại`);
      }
      if (factors.thuTuan >= 72) {
        reasons.push(`Tỷ lệ về cao vào ${DAY_NAMES_VN[targetDow]} (${(dowProb[x] * 100).toFixed(1)}%)`);
      }
      if (reasons.length === 0) {
        reasons.push(`Điểm tổng hợp ổn định trên nhiều tiêu chí thống kê`);
      }

      candidates.push({
        numInt: x,
        num: pad2(x),
        mirror: pad2(mirrorNum(x)),
        rawScore: rawFinal[x],
        score: displayScore,
        factors,
        gap: curGap[x],
        meanGap: meanGap[x],
        maxGapEver: maxGapEver[x],
        freq7: freq7[x],
        freq30: freq30[x],
        freq60: freq60[x],
        exactBridgeCount: exactBridgeCount[x],
        maxBridgeStreak: maxBridgeStreak[x],
        markovPct: markovProb[x] * 100,
        dowPct: dowProb[x] * 100,
        prevHits: refDraw.counts[x],
        reasons,
      });
    }

    candidates.sort((a, b) => b.rawScore - a.rawScore);

    const top2 = [candidates[0], candidates[1]];
    const top10 = candidates.slice(0, 10);

    // Verification if actual next draw exists
    let verification = null;
    if (actualNextRec) {
      const nextLoto = actualNextRec.loto || [];
      const countHits = (numStr) => nextLoto.filter(v => v === numStr).length;
      const h1 = countHits(top2[0].num);
      const h2 = countHits(top2[1].num);
      const sp2Next = actualNextRec.special.slice(-2);
      verification = {
        date: actualNextRec.date,
        special: actualNextRec.special,
        special2D: sp2Next,
        hits: [h1, h2],
        totalNhay: h1 + h2,
        hitNumbersCount: (h1 > 0 ? 1 : 0) + (h2 > 0 ? 1 : 0),
        hitSpecial: sp2Next === top2[0].num || sp2Next === top2[1].num,
      };
    }

    return {
      profile,
      refDate: refDraw.date,
      refSpecial: refDraw.special,
      refP1: refDraw.p1,
      targetDate,
      targetDow,
      targetDowName: DAY_NAMES_VN[targetDow],
      historyCount: N,
      isLatestForecast: actualRefIdx === 0 && !actualNextRec,
      top2,
      top10,
      allCandidates: candidates,
      pascal,
      silentHeads,
      silentTails,
      activeBridges: activeBridges.slice(0, 12),
      verification,
    };
  }

  /**
   * Strict Out-of-Sample Walk-Forward Backtest on the latest `testDays` completed draws
   * using incremental state updates (zero future data leakage).
   */
  function runWalkForwardBacktest(recordsDesc, profileKey = 'balanced', testDays = 90) {
    const chrono = prepareChronological(recordsDesc);
    const N = chrono.length;
    const maxTest = Math.min(testDays, Math.max(10, N - 80));
    if (N < 90) return null;

    const tStart = N - maxTest;
    const profile = PROFILES[profileKey] || PROFILES.balanced;
    const w = profile.weights;

    // Incremental states
    const transHits = new Float64Array(100 * 100); // y*100 + x
    const yTotals = new Float64Array(100);
    const spTransHits = new Float64Array(100 * 100);
    const spTotals = new Float64Array(100);
    const dowHits = new Float64Array(7 * 100);
    const dowTotals = new Float64Array(7);
    const lastSeen = new Int32Array(100).fill(-1);
    const gapHist = Array.from({ length: 100 }, () => []);
    const freq30 = new Float64Array(100);
    const freq60 = new Float64Array(100);

    // Warm-up up to tStart - 1
    for (let t = 0; t < tStart; t++) {
      const cur = chrono[t];
      if (t >= 1) {
        const prev = chrono[t - 1];
        const prevU = prev.unique;
        for (let k = 0; k < prevU.length; k++) {
          const y = prevU[k];
          yTotals[y]++;
          const base = y * 100;
          for (let j = 0; j < cur.unique.length; j++) {
            transHits[base + cur.unique[j]]++;
          }
        }
        spTotals[prev.sp2]++;
        const spBase = prev.sp2 * 100;
        for (let j = 0; j < cur.unique.length; j++) {
          spTransHits[spBase + cur.unique[j]]++;
        }
      }
      dowTotals[cur.dow]++;
      const dBase = cur.dow * 100;
      for (let j = 0; j < cur.unique.length; j++) {
        const x = cur.unique[j];
        dowHits[dBase + x]++;
        if (lastSeen[x] !== -1) {
          gapHist[x].push(t - lastSeen[x]);
          if (gapHist[x].length > 15) gapHist[x].shift();
        }
        lastSeen[x] = t;
      }
      if (t >= tStart - 60) {
        for (let x = 0; x < 100; x++) {
          freq60[x] += cur.counts[x];
          if (t >= tStart - 30) freq30[x] += cur.counts[x];
        }
      }
    }

    // Warm-up positional bridge streaks
    const stExact = new Uint8Array(PAIR_COUNT);
    const stPair = new Uint8Array(PAIR_COUNT);
    for (let t = Math.max(1, tStart - 14); t < tStart; t++) {
      const dPrev = chrono[t - 1].digits;
      const curP = chrono[t].present;
      for (let p = 0; p < PAIR_COUNT; p++) {
        const a = dPrev[PAIR_I[p]];
        const b = dPrev[PAIR_J[p]];
        const ab = a * 10 + b;
        const ba = b * 10 + a;
        const he = curP[ab] === 1;
        const hp = he || curP[ba] === 1;
        stExact[p] = he ? stExact[p] + 1 : 0;
        stPair[p] = hp ? stPair[p] + 1 : 0;
      }
    }

    let anyHitDays = 0;
    let bothHitDays = 0;
    let totalNhay = 0;
    let curMiss = 0;
    let maxMiss = 0;
    let curHit = 0;
    let maxHit = 0;
    const recentLog = [];

    const negF30 = new Float64Array(100);
    const negF60 = new Float64Array(100);
    const rawHoiQuy = new Float64Array(100);
    const rawGan = new Float64Array(100);
    const rawNhip = new Float64Array(100);
    const rawNhipGan = new Float64Array(100);
    const rawCau = new Float64Array(100);
    const markovProb = new Float64Array(100);
    const spCondProb = new Float64Array(100);
    const rawBacNho = new Float64Array(100);
    const rawLoRoi = new Float64Array(100);
    const rawCam = new Float64Array(100);
    const dowProb = new Float64Array(100);

    for (let t = tStart; t < N; t++) {
      const prev = chrono[t - 1];
      const cur = chrono[t];
      const dPrev = prev.digits;

      // 1. Hoi Quy
      for (let x = 0; x < 100; x++) {
        negF30[x] = -freq30[x];
        negF60[x] = -freq60[x];
      }
      const zF30 = winsorizedZ(negF30);
      const zF60 = winsorizedZ(negF60);
      for (let x = 0; x < 100; x++) rawHoiQuy[x] = 0.65 * zF30[x] + 0.35 * zF60[x];
      const zHoiQuy = winsorizedZ(rawHoiQuy);

      // 2. Nhip & Gan
      for (let x = 0; x < 100; x++) {
        const gap = lastSeen[x] === -1 ? t : (t - 1 - lastSeen[x]);
        rawGan[x] = gap;
        const gh = gapHist[x];
        if (gh.length >= 4) {
          let s = 0;
          for (let i = 0; i < gh.length; i++) s += gh[i];
          const mg = s / gh.length;
          const nxt = gap + 1;
          let m = 0;
          for (let i = 0; i < gh.length; i++) if (Math.abs(gh[i] - nxt) <= 1) m++;
          const ratio = nxt / Math.max(mg, 1.0);
          rawNhip[x] = 0.55 * (m / gh.length) + 0.45 * Math.exp(-0.5 * Math.pow((ratio - 1.1) / 0.42, 2));
        } else {
          rawNhip[x] = 0;
        }
      }
      const zGan = winsorizedZ(rawGan);
      const zNhip = winsorizedZ(rawNhip);
      for (let x = 0; x < 100; x++) rawNhipGan[x] = 0.55 * zGan[x] + 0.45 * zNhip[x];
      const zNhipGan = winsorizedZ(rawNhipGan);

      // 3. Cau Vi Tri + Pascal
      rawCau.fill(0);
      for (let p = 0; p < PAIR_COUNT; p++) {
        const se = stExact[p];
        const sp = stPair[p];
        if (se >= 3 || sp >= 4) {
          const a = dPrev[PAIR_I[p]];
          const b = dPrev[PAIR_J[p]];
          const ab = a * 10 + b;
          const ba = b * 10 + a;
          if (se >= 3) rawCau[ab] += Math.pow(se - 2, 1.55);
          if (sp >= 4) {
            const ww = (sp - 3) * 0.48;
            rawCau[ab] += ww;
            rawCau[ba] += ww * 0.78;
          }
        }
      }
      const pas = computePascalTriangle(prev.special, prev.p1);
      rawCau[pas.n1] += 2.2;
      if (pas.n2 !== pas.n1) rawCau[pas.n2] += 1.2;
      const zCau = winsorizedZ(rawCau);

      // 4. Bac Nho
      const prevU = prev.unique;
      const invU = prevU.length > 0 ? 1 / prevU.length : 1;
      const spBase = prev.sp2 * 100;
      const spDenom = spTotals[prev.sp2] + 15.0;
      for (let x = 0; x < 100; x++) {
        let sumP = 0;
        for (let k = 0; k < prevU.length; k++) {
          const y = prevU[k];
          sumP += (transHits[y * 100 + x] + 38.0 * THEORETICAL_SINGLE_P) / (yTotals[y] + 38.0);
        }
        markovProb[x] = sumP * invU;
        spCondProb[x] = (spTransHits[spBase + x] + 15.0 * THEORETICAL_SINGLE_P) / spDenom;
      }
      const zM = winsorizedZ(markovProb);
      const zS = winsorizedZ(spCondProb);
      for (let x = 0; x < 100; x++) rawBacNho[x] = 0.70 * zM[x] + 0.30 * zS[x];
      const zBacNho = winsorizedZ(rawBacNho);

      // 5. Lo Roi
      rawLoRoi.fill(0);
      for (let k = 0; k < prevU.length; k++) {
        const x = prevU[k];
        const c = prev.counts[x];
        if (c >= 3) {
          rawLoRoi[x] += 4.2;
          rawLoRoi[mirrorNum(x)] += 1.4;
        } else if (c === 2) {
          rawLoRoi[x] += 2.2;
          rawLoRoi[mirrorNum(x)] += 0.9;
        } else {
          rawLoRoi[x] += 0.35;
        }
      }
      rawLoRoi[prev.sp2] += 2.6;
      rawLoRoi[mirrorNum(prev.sp2)] += 1.3;
      rawLoRoi[prev.p1_2] += 0.8;
      const zLoRoi = winsorizedZ(rawLoRoi);

      // 6. Dau/Duoi Cam
      rawCam.fill(0);
      const hCnt = new Uint8Array(10);
      const tCnt = new Uint8Array(10);
      for (let k = 0; k < prevU.length; k++) {
        hCnt[Math.floor(prevU[k] / 10)] = 1;
        tCnt[prevU[k] % 10] = 1;
      }
      for (let d = 0; d < 10; d++) {
        if (!hCnt[d]) {
          for (let u = 0; u < 10; u++) rawCam[d * 10 + u] += 0.7;
          rawCam[d * 10] += 1.2;
          rawCam[d * 11] += 1.5;
        }
        if (!tCnt[d]) {
          for (let h = 0; h < 10; h++) rawCam[h * 10 + d] += 0.7;
          rawCam[d] += 1.0;
          rawCam[d * 11] += 1.4;
        }
      }
      const zCam = winsorizedZ(rawCam);

      // 7. Day of week
      const dBase = cur.dow * 100;
      const dDenom = dowTotals[cur.dow] + 25.0;
      for (let x = 0; x < 100; x++) {
        dowProb[x] = (dowHits[dBase + x] + 25.0 * THEORETICAL_SINGLE_P) / dDenom;
      }
      const zDow = winsorizedZ(dowProb);

      // Find top 2 numbers
      let best1 = 0, best1Val = -Infinity;
      let best2 = 1, best2Val = -Infinity;
      for (let x = 0; x < 100; x++) {
        const sc =
          w.cau * zCau[x] +
          w.bacNho * zBacNho[x] +
          w.hoiQuy * zHoiQuy[x] +
          w.nhipGan * zNhipGan[x] +
          w.loRoi * zLoRoi[x] +
          w.dauDuoiCam * zCam[x] +
          w.thuTuan * zDow[x];
        if (sc > best1Val) {
          best2 = best1;
          best2Val = best1Val;
          best1 = x;
          best1Val = sc;
        } else if (sc > best2Val) {
          best2 = x;
          best2Val = sc;
        }
      }

      const h1 = cur.counts[best1];
      const h2 = cur.counts[best2];
      const nh = h1 + h2;
      totalNhay += nh;
      if (h1 > 0 || h2 > 0) {
        anyHitDays++;
        curHit++;
        if (curHit > maxHit) maxHit = curHit;
        curMiss = 0;
      } else {
        curMiss++;
        if (curMiss > maxMiss) maxMiss = curMiss;
        curHit = 0;
      }
      if (h1 > 0 && h2 > 0) bothHitDays++;

      if (t >= N - 15) {
        recentLog.push({
          date: cur.date,
          picks: [pad2(best1), pad2(best2)],
          hits: [h1, h2],
          totalNhay: nh,
          special2D: pad2(cur.sp2),
        });
      }

      // === UPDATE INCREMENTAL STATES WITH DAY t's ACTUAL RESULT ===
      for (let k = 0; k < prevU.length; k++) {
        const y = prevU[k];
        yTotals[y]++;
        const base = y * 100;
        for (let j = 0; j < cur.unique.length; j++) {
          transHits[base + cur.unique[j]]++;
        }
      }
      spTotals[prev.sp2]++;
      for (let j = 0; j < cur.unique.length; j++) {
        spTransHits[spBase + cur.unique[j]]++;
      }
      dowTotals[cur.dow]++;
      for (let j = 0; j < cur.unique.length; j++) {
        const x = cur.unique[j];
        dowHits[dBase + x]++;
        if (lastSeen[x] !== -1) {
          gapHist[x].push(t - lastSeen[x]);
          if (gapHist[x].length > 15) gapHist[x].shift();
        }
        lastSeen[x] = t;
      }

      // Rolling 30 / 60 frequency update
      const drop30 = t >= 30 ? chrono[t - 30].counts : null;
      const drop60 = t >= 60 ? chrono[t - 60].counts : null;
      for (let x = 0; x < 100; x++) {
        freq30[x] += cur.counts[x] - (drop30 ? drop30[x] : 0);
        freq60[x] += cur.counts[x] - (drop60 ? drop60[x] : 0);
      }

      // Bridge streak update
      const curP = cur.present;
      for (let p = 0; p < PAIR_COUNT; p++) {
        const a = dPrev[PAIR_I[p]];
        const b = dPrev[PAIR_J[p]];
        const ab = a * 10 + b;
        const ba = b * 10 + a;
        const he = curP[ab] === 1;
        const hp = he || curP[ba] === 1;
        stExact[p] = he ? stExact[p] + 1 : 0;
        stPair[p] = hp ? stPair[p] + 1 : 0;
      }
    }

    recentLog.reverse(); // newest first

    return {
      profileKey,
      profileName: profile.name,
      days: maxTest,
      anyHitDays,
      anyHitRate: (anyHitDays / maxTest) * 100,
      bothHitDays,
      bothHitRate: (bothHitDays / maxTest) * 100,
      totalNhay,
      avgNhay: totalNhay / maxTest,
      maxMissStreak: maxMiss,
      maxHitStreak: maxHit,
      baselineAnyRate: THEORETICAL_ANY2_P * 100,
      baselineBothRate: THEORETICAL_BOTH2_P * 100,
      baselineAvgNhay: THEORETICAL_AVG_NHAY,
      recentLog,
    };
  }

  // ===================================================================
  // UI Controller for Predictor Tab & Home Quick Card
  // ===================================================================
  const predictorState = {
    profileKey: 'balanced',
    backtestDays: 90,
    lastResult: null,
    backtestCache: {},
    activeDetailIdx: 0,
  };

  function getRecords() {
    if (window.state && Array.isArray(window.state.records)) return window.state.records;
    if (Array.isArray(window.LOTTERY_HISTORY)) return window.LOTTERY_HISTORY;
    return [];
  }

  function getCurrentIndex() {
    if (window.state && typeof window.state.currentIndex === 'number') return window.state.currentIndex;
    return 0;
  }

  function renderPredictorAll() {
    const records = getRecords();
    if (!records || records.length < 15) return;

    const currentIndex = getCurrentIndex();
    const result = analyzeForNextDraw(records, currentIndex, predictorState.profileKey);
    if (!result) return;
    predictorState.lastResult = result;

    renderHomeQuickCard(result);
    renderPredictorTab(result);
  }

  function renderHomeQuickCard(result) {
    const container = document.getElementById('home-predict-quick-card');
    if (!container) return;

    const [p1, p2] = result.top2;
    const isLatest = result.isLatestForecast;
    const labelText = isLatest
      ? `Dự đoán kỳ tới (${formatDateVNLocal(result.targetDate)} • ${result.targetDowName})`
      : `Phân tích cho kỳ ${formatDateVNLocal(result.targetDate)} (từ dữ liệu đến ${formatDateVNLocal(result.refDate)})`;

    let verifyPill = '';
    if (result.verification) {
      const v = result.verification;
      if (v.hitNumbersCount === 2) {
        verifyPill = `<span class="predict-verify-pill is-win">🎯 Thực tế: Trúng cả 2 số (${v.totalNhay} nháy)</span>`;
      } else if (v.hitNumbersCount === 1) {
        verifyPill = `<span class="predict-verify-pill is-win">✅ Thực tế: Trúng 1 số (${v.totalNhay} nháy)</span>`;
      } else {
        verifyPill = `<span class="predict-verify-pill is-miss">❌ Thực tế: Chưa về</span>`;
      }
    }

    container.innerHTML = `
      <div class="home-predict-inner">
        <div class="home-predict-left">
          <div class="home-predict-eyebrow">
            <span class="predict-tag-badge">🔮 Soi Cầu 7 Tiêu Chí</span>
            <span class="home-predict-date">${labelText}</span>
            ${verifyPill}
          </div>
          <div class="home-predict-desc">
            Chế độ: <strong>${result.profile.name}</strong> • Tổng hợp Cầu vị trí, Bạc nhớ Markov, Hồi quy 30/60 kỳ, Nhịp &amp; Gan trên ${result.historyCount} kỳ quay.
          </div>
        </div>

        <div class="home-predict-numbers">
          <div class="quick-pick-ball primary" style="cursor:pointer" onclick="inspectLotoNumber('${p1.num}')" title="Bấm để xem hồ sơ lịch sử số ${p1.num}">
            <span class="quick-pick-rank">#1</span>
            <span class="quick-pick-val">${p1.num}</span>
            <span class="quick-pick-score">${p1.score}đ</span>
          </div>
          <div class="quick-pick-ball secondary" style="cursor:pointer" onclick="inspectLotoNumber('${p2.num}')" title="Bấm để xem hồ sơ lịch sử số ${p2.num}">
            <span class="quick-pick-rank">#2</span>
            <span class="quick-pick-val">${p2.num}</span>
            <span class="quick-pick-score">${p2.score}đ</span>
          </div>
        </div>

        <div class="home-predict-actions">
          <button type="button" class="board-action-btn predict-cta-btn" onclick="switchTab('predict')">
            📊 Xem phân tích chi tiết →
          </button>
          <button type="button" class="board-action-btn" onclick="window.XSMBPredictor.sendTop2ToNotes()">
            📝 Ghi 2 số này
          </button>
        </div>
      </div>
    `;
  }

  function renderPredictorTab(result) {
    const targetBadge = document.getElementById('predict-target-meta');
    if (targetBadge) {
      const modeNote = result.isLatestForecast
        ? `Dựa trên dữ liệu mới nhất đến <strong>${formatDateVNLocal(result.refDate)}</strong> (${result.historyCount} kỳ hoàn chỉnh)`
        : `Chế độ xem lại lịch sử: Chỉ dùng dữ liệu đến <strong>${formatDateVNLocal(result.refDate)}</strong> (không rò rỉ tương lai)`;
      targetBadge.innerHTML = `
        <span>🎯 Kỳ dự đoán: <strong>${result.targetDowName}, ${formatDateVNLocal(result.targetDate)}</strong></span>
        <span class="predict-meta-sep">•</span>
        <span>${modeNote}</span>
      `;
    }

    // Profile buttons active state
    document.querySelectorAll('.predict-profile-btn').forEach(btn => {
      const key = btn.getAttribute('data-profile');
      const isActive = key === predictorState.profileKey;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    const profileDescEl = document.getElementById('predict-profile-desc');
    if (profileDescEl) {
      profileDescEl.textContent = result.profile.desc;
    }

    // Verification banner if viewing past date
    const verifyBanner = document.getElementById('predict-verify-banner');
    if (verifyBanner) {
      if (result.verification) {
        const v = result.verification;
        const [p1, p2] = result.top2;
        const cls = v.hitNumbersCount > 0 ? 'is-win' : 'is-miss';
        const icon = v.hitNumbersCount === 2 ? '🏆' : (v.hitNumbersCount === 1 ? '✅' : 'ℹ️');
        const msg =
          v.hitNumbersCount === 2
            ? `TRÚNG CẢ 2 SỐ (${p1.num}: ${v.hits[0]} nháy, ${p2.num}: ${v.hits[1]} nháy — Tổng ${v.totalNhay} nháy)`
            : v.hitNumbersCount === 1
            ? `TRÚNG 1 SỐ (${v.hits[0] > 0 ? p1.num + ': ' + v.hits[0] + ' nháy' : p2.num + ': ' + v.hits[1] + ' nháy'})`
            : `CHƯA VỀ (GĐB ngày ${formatDateVNLocal(v.date)}: ${v.special})`;
        verifyBanner.className = `predict-verify-banner ${cls}`;
        verifyBanner.style.display = 'flex';
        verifyBanner.innerHTML = `
          <div>
            <strong>${icon} Đối chiếu kết quả thực tế ngày ${formatDateVNLocal(v.date)}:</strong> ${msg}
            ${v.hitSpecial ? ' <span class="predict-special-hit">👑 TRÚNG ĐỀ ĐẶC BIỆT!</span>' : ''}
          </div>
          <button type="button" class="date-chip" onclick="jumpToDate('${v.date}')">Xem bảng ${formatDateVNLocal(v.date)}</button>
        `;
      } else {
        verifyBanner.style.display = 'none';
      }
    }

    // Render Top 2 Spotlight Numbers (Big & Centered — details revealed on click)
    const heroGrid = document.getElementById('predict-top2-grid');
    if (heroGrid) {
      heroGrid.innerHTML = result.top2.map((item, idx) => {
        const isFirst = idx === 0;
        const hitInfo = result.verification ? result.verification.hits[idx] : null;
        const hitBadge =
          hitInfo !== null
            ? (hitInfo > 0
                ? `<span class="spotlight-hit-badge win">✅ Về ${hitInfo} nháy</span>`
                : `<span class="spotlight-hit-badge miss">Chưa về</span>`)
            : '';

        return `
          <button
            type="button"
            class="predict-spotlight-card ${isFirst ? 'is-primary' : 'is-secondary'}"
            data-pick-index="${idx}"
            onclick="window.XSMBPredictor.openPickDetail(${idx})"
            aria-label="Số chốt ${idx + 1}: ${item.num}. Bấm để xem chi tiết thông tin và 7 tiêu chí"
          >
            <span class="spotlight-rank-label">${isFirst ? '🥇 Số #1' : '🥈 Số #2'}</span>
            <span class="spotlight-big-number">${item.num}</span>
            ${hitBadge}
            <span class="spotlight-tap-cue">Xem tiêu chí →</span>
          </button>
        `;
      }).join('');
    }

    // Refresh open detail dialog if strategy or date changed while open
    const detailDialog = document.getElementById('predict-detail-dialog');
    if (detailDialog && detailDialog.open) {
      renderPickDetailDialog(predictorState.activeDetailIdx || 0);
    }

    // Compact Quick Actions below the 2 spotlight numbers
    const pairSummaryEl = document.getElementById('predict-pair-summary');
    if (pairSummaryEl) {
      pairSummaryEl.innerHTML = `
        <div class="pair-summary-actions">
          <button type="button" class="btn-primary predict-btn-sm" onclick="window.XSMBPredictor.sendTop2ToNotes()">
            📝 Ghi 2 số vào Sổ Ghi
          </button>
          <button type="button" class="board-action-btn" onclick="window.XSMBPredictor.copyTop2()">
            📋 Sao chép chốt số
          </button>
        </div>
      `;
    }

    // Render Top 10 Ranking Table
    const top10Body = document.getElementById('predict-top10-body');
    if (top10Body) {
      top10Body.innerHTML = result.top10.map((item, idx) => {
        const isTop2 = idx < 2;
        const bridgeLabel = item.maxBridgeStreak >= 3
          ? `<span class="bridge-streak-chip">Thông ${item.maxBridgeStreak} kỳ</span>`
          : '<span class="muted-dash">—</span>';
        const topReason = item.reasons[0] || '';
        return `
          <tr class="${isTop2 ? 'is-top2-row' : ''}">
            <th scope="row" class="col-rank-num">
              <span class="rank-index">#${idx + 1}</span>
              <span class="table-loto-badge ${isTop2 ? 'top2' : ''}" style="cursor:pointer" onclick="inspectLotoNumber('${item.num}')" title="Bấm để xem hồ sơ lịch sử số ${item.num}">${item.num}</span>
            </th>
            <td><strong class="score-cell-val">${item.score}</strong></td>
            <td>${item.gap} kỳ <small class="cell-sub">(TB ${item.meanGap.toFixed(1)})</small></td>
            <td>${item.freq30} lần <small class="cell-sub">(7k: ${item.freq7})</small></td>
            <td>${bridgeLabel}</td>
            <td>${item.markovPct.toFixed(1)}%</td>
            <td class="col-reason">${topReason}</td>
          </tr>
        `;
      }).join('');
    }

    // Render Active Bridges & Pascal Box
    const bridgesContainer = document.getElementById('predict-bridges-content');
    if (bridgesContainer) {
      const pascal = result.pascal;
      const p1Str = pad2(pascal.n1);
      const p2Str = pad2(pascal.n2);
      const pascalHtml = `
        <div class="pascal-mini-card">
          <div class="pascal-mini-header">
            <strong>🔺 Cầu Pascal (GĐB ${result.refSpecial} + G1 ${result.refP1})</strong>
            <span class="pascal-result-pill">${p1Str}${p1Str !== p2Str ? ' — ' + p2Str : ' (Kép)'}</span>
          </div>
          <div class="pascal-pyramid" aria-label="Tháp cộng Cầu Pascal">
            ${pascal.levels.slice(0, 4).map(lv => `<div class="pascal-line">${lv}</div>`).join('')}
            <div class="pascal-line dots">⋮</div>
            <div class="pascal-line final">${pascal.levels[pascal.levels.length - 1]}</div>
          </div>
          <div class="cam-summary-row">
            <span>🚫 Đầu câm kỳ trước: <strong>${result.silentHeads.length ? result.silentHeads.join(', ') : 'Không có'}</strong></span>
            <span>🚫 Đuôi câm kỳ trước: <strong>${result.silentTails.length ? result.silentTails.join(', ') : 'Không có'}</strong></span>
          </div>
        </div>
      `;

      const bridgesListHtml = result.activeBridges.length > 0
        ? `
          <div class="bridges-grid">
            ${result.activeBridges.slice(0, 8).map(b => `
              <div class="bridge-item-card">
                <div class="bridge-item-top">
                  <span class="bridge-num-pill">${b.num}${b.type === 'pair' && b.num !== b.mirror ? ' / ' + b.mirror : ''}</span>
                  <span class="bridge-streak-chip ${b.type === 'exact' ? 'exact' : 'pair'}">
                    ${b.type === 'exact' ? 'Bạch thủ' : 'Song thủ'} • Thông ${b.streak} kỳ
                  </span>
                </div>
                <div class="bridge-pos-detail">
                  Vị trí: <code>${b.posA}</code> (${b.digitA}) + <code>${b.posB}</code> (${b.digitB})
                </div>
              </div>
            `).join('')}
          </div>
        `
        : `<p class="empty-bridge-note">Không có cầu vị trí chạy thông dài (≥4 kỳ bạch thủ / ≥6 kỳ song thủ) ở kỳ này.</p>`;

      bridgesContainer.innerHTML = pascalHtml + bridgesListHtml;
    }

    // Render Backtest panel only if advanced disclosure is open or cached
    const advDisclosure = document.getElementById('predict-advanced-disclosure');
    if (advDisclosure && advDisclosure.open) {
      renderBacktestSection(false);
    }
  }

  function renderPickDetailDialog(idx) {
    const result = predictorState.lastResult;
    if (!result || !result.top2 || !result.top2[idx]) return;

    predictorState.activeDetailIdx = idx;
    const item = result.top2[idx];
    const isFirst = idx === 0;
    const hitInfo = result.verification ? result.verification.hits[idx] : null;
    const hitBadge =
      hitInfo !== null
        ? (hitInfo > 0
            ? `<span class="hero-hit-tag win">✅ Thực tế: Về ${hitInfo} nháy</span>`
            : `<span class="hero-hit-tag miss">Thực tế: Chưa về</span>`)
        : '';

    const titleEl = document.getElementById('predict-detail-title');
    if (titleEl) {
      titleEl.innerHTML = `
        <span class="detail-title-ball ${isFirst ? 'primary' : 'secondary'}">${item.num}</span>
        <span>${isFirst ? 'Số #1 • Ưu tiên cao nhất' : 'Số #2 • Song thủ bổ trợ'}</span>
      `;
    }

    const switcherEl = document.getElementById('predict-detail-switcher');
    if (switcherEl) {
      switcherEl.innerHTML = result.top2.map((pick, i) => `
        <button
          type="button"
          class="detail-switch-btn ${i === idx ? 'active' : ''}"
          onclick="window.XSMBPredictor.openPickDetail(${i})"
          aria-pressed="${i === idx ? 'true' : 'false'}"
        >
          #${i + 1}: ${pick.num}
        </button>
      `).join('');
    }

    const factorBarsHtml = FACTOR_META.map(f => {
      const val = item.factors[f.key];
      const tone = val >= 70 ? 'high' : (val >= 45 ? 'mid' : 'low');
      return `
        <div class="factor-bar-row detail-factor-row">
          <span class="factor-bar-label">${f.label}</span>
          <div class="factor-bar-track" aria-hidden="true">
            <div class="factor-bar-fill ${tone}" style="width:${val}%"></div>
          </div>
          <span class="factor-bar-val">${val}</span>
        </div>
      `;
    }).join('');

    const relatedBridges = (result.activeBridges || []).filter(
      b => b.num === item.num || (b.type === 'pair' && b.mirror === item.num)
    );
    const bridgesHtml = relatedBridges.length > 0
      ? `
        <div class="detail-section-block">
          <div class="hero-sub-heading">🔗 Cầu vị trí đang ăn thông liên quan (${relatedBridges.length}):</div>
          <div class="detail-bridges-list">
            ${relatedBridges.slice(0, 4).map(b => `
              <div class="bridge-item-card">
                <div class="bridge-item-top">
                  <span class="bridge-num-pill">${b.num}${b.type === 'pair' && b.num !== b.mirror ? ' / ' + b.mirror : ''}</span>
                  <span class="bridge-streak-chip ${b.type === 'exact' ? 'exact' : 'pair'}">
                    ${b.type === 'exact' ? 'Bạch thủ' : 'Song thủ'} • Thông ${b.streak} kỳ
                  </span>
                </div>
                <div class="bridge-pos-detail">
                  Vị trí: <code>${b.posA}</code> (${b.digitA}) + <code>${b.posB}</code> (${b.digitB})
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `
      : '';

    const bodyEl = document.getElementById('predict-detail-body');
    if (bodyEl) {
      bodyEl.innerHTML = `
        <div class="detail-hero-strip">
          <div class="detail-hero-left">
            <div class="hero-big-ball ${isFirst ? 'primary' : 'secondary'}">${item.num}</div>
            <div>
              <div class="detail-meta-line">
                Chiến lược: <strong>${result.profile.name}</strong> ${hitBadge}
              </div>
              <div class="detail-meta-sub">
                Kỳ dự đoán: <strong>${result.targetDowName}, ${formatDateVNLocal(result.targetDate)}</strong> • Dữ liệu ${result.historyCount} kỳ
              </div>
            </div>
          </div>
          <div class="hero-composite-badge detail-score-badge" title="Điểm tổng hợp chuẩn hóa từ 7 tiêu chí">
            <span class="hero-score-num">${item.score}</span>
            <span class="hero-score-max">/100đ</span>
          </div>
        </div>

        <div class="detail-stats-grid">
          <div class="hero-stat-pill"><span>Đang gan:</span> <strong>${item.gap} kỳ</strong></div>
          <div class="hero-stat-pill"><span>Chu kỳ TB:</span> <strong>${item.meanGap.toFixed(1)} kỳ</strong></div>
          <div class="hero-stat-pill"><span>30 kỳ gần nhất:</span> <strong>${item.freq30} lần</strong></div>
          <div class="hero-stat-pill"><span>7 kỳ gần nhất:</span> <strong>${item.freq7} lần</strong></div>
          <div class="hero-stat-pill"><span>Cặp lộn:</span> <strong>${item.mirror}</strong></div>
          <div class="hero-stat-pill"><span>Gan cực đại:</span> <strong>${item.maxGapEver} kỳ</strong></div>
        </div>

        <div class="detail-section-block">
          <div class="hero-sub-heading">📌 Cơ sở thống kê nổi bật:</div>
          <ul class="hero-reasons-list">
            ${item.reasons.map(r => `<li>${r}</li>`).join('')}
          </ul>
        </div>

        <div class="detail-section-block">
          <div class="hero-sub-heading">📊 Điểm thành phần 7 tiêu chí:</div>
          <div class="factor-bars-grid">${factorBarsHtml}</div>
        </div>

        ${bridgesHtml}

        <div class="detail-footer-actions">
          <button type="button" class="btn-primary predict-btn-sm" onclick="window.XSMBPredictor.sendSingleToNotes('${item.num}', ${item.score})">
            📝 Ghi số ${item.num} vào Sổ Ghi
          </button>
          <button type="button" class="board-action-btn" onclick="window.XSMBPredictor.inspectFromDetail('${item.num}')">
            📊 Xem toàn bộ hồ sơ lịch sử số ${item.num}
          </button>
        </div>
      `;
    }
  }

  function openPickDetail(idx) {
    const dialog = document.getElementById('predict-detail-dialog');
    if (!dialog || !predictorState.lastResult) return;
    renderPickDetailDialog(idx);
    if (window.soundEngine) window.soundEngine.playTick();
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function inspectFromDetail(numStr) {
    const dialog = document.getElementById('predict-detail-dialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
    if (typeof window.inspectLotoNumber === 'function') {
      window.inspectLotoNumber(numStr);
    }
  }

  function sendSingleToNotes(numStr, score) {
    const res = predictorState.lastResult;
    if (!res) return;
    const dialog = document.getElementById('predict-detail-dialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
    if (window.betNotesManager) {
      window.betNotesManager.openForDate(res.targetDate);
      const numInput = document.getElementById('note-input-numbers');
      const descInput = document.getElementById('note-input-desc');
      const loRadio = document.querySelector('input[name="bet-type"][value="lo"]');
      if (loRadio) {
        loRadio.checked = true;
        loRadio.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (numInput) {
        numInput.value = numStr;
        numInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (descInput) {
        descInput.value = `Chốt số 7 tiêu chí (${res.profile.shortName}): ${numStr} (${score}đ)`;
      }
      if (window.betNotesManager.showToast) {
        window.betNotesManager.showToast(`📝 Đã điền sẵn số ${numStr} cho ngày ${formatDateVNLocal(res.targetDate)}!`, 'success');
      }
    } else if (window.switchTab) {
      window.switchTab('notes');
    }
  }

  function renderBacktestSection(forceRun = false) {
    const container = document.getElementById('predict-backtest-body');
    if (!container) return;

    const records = getRecords();
    if (!records || records.length < 90) {
      container.innerHTML = '<p class="empty-bridge-note">Cần tối thiểu 90 kỳ quay để chạy kiểm chứng Walk-Forward.</p>';
      return;
    }

    const cacheKey = `${records.length}_${records[0].date}_${predictorState.profileKey}_${predictorState.backtestDays}`;

    // Update active period buttons
    document.querySelectorAll('.backtest-days-btn').forEach(btn => {
      const d = Number(btn.getAttribute('data-days'));
      btn.classList.toggle('active', d === predictorState.backtestDays);
      btn.setAttribute('aria-pressed', d === predictorState.backtestDays ? 'true' : 'false');
    });

    const cached = predictorState.backtestCache[cacheKey];
    if (!cached && !forceRun) {
      // Auto-run lightweight 90-day backtest on first open of Predict tab, or show instant button
      if (window.state && window.state.activeTab === 'predict') {
        const bt = runWalkForwardBacktest(records, predictorState.profileKey, predictorState.backtestDays);
        if (bt) {
          predictorState.backtestCache[cacheKey] = bt;
          paintBacktestHTML(container, bt);
        }
      }
      return;
    }

    const bt = cached || runWalkForwardBacktest(records, predictorState.profileKey, predictorState.backtestDays);
    if (!bt) return;
    predictorState.backtestCache[cacheKey] = bt;
    paintBacktestHTML(container, bt);
  }

  function paintBacktestHTML(container, bt) {
    const diffAny = bt.anyHitRate - bt.baselineAnyRate;
    const diffSign = diffAny >= 0 ? '+' : '';
    const diffCls = diffAny >= 0 ? 'pos' : 'neg';

    container.innerHTML = `
      <div class="bt-kpi-grid">
        <div class="bt-kpi-card">
          <div class="bt-kpi-label">Tỷ lệ trúng ≥1 trong 2 số</div>
          <div class="bt-kpi-value">${bt.anyHitRate.toFixed(1)}%</div>
          <div class="bt-kpi-sub ${diffCls}">
            ${bt.anyHitDays}/${bt.days} kỳ (${diffSign}${diffAny.toFixed(1)}% so với ngẫu nhiên ${bt.baselineAnyRate.toFixed(1)}%)
          </div>
        </div>
        <div class="bt-kpi-card">
          <div class="bt-kpi-label">Trúng cả 2 số (Xiên 2)</div>
          <div class="bt-kpi-value">${bt.bothHitRate.toFixed(1)}%</div>
          <div class="bt-kpi-sub">
            ${bt.bothHitDays}/${bt.days} kỳ (Lý thuyết: ${bt.baselineBothRate.toFixed(1)}%)
          </div>
        </div>
        <div class="bt-kpi-card">
          <div class="bt-kpi-label">Trung bình số nháy / kỳ</div>
          <div class="bt-kpi-value">${bt.avgNhay.toFixed(2)}</div>
          <div class="bt-kpi-sub">
            Tổng ${bt.totalNhay} nháy (Lý thuyết: ${bt.baselineAvgNhay.toFixed(2)})
          </div>
        </div>
        <div class="bt-kpi-card">
          <div class="bt-kpi-label">Chuỗi thông / trượt tối đa</div>
          <div class="bt-kpi-value">${bt.maxHitStreak} / ${bt.maxMissStreak}</div>
          <div class="bt-kpi-sub">Chuỗi trúng dài nhất / Trượt dài nhất</div>
        </div>
      </div>

      <div class="bt-recent-section">
        <div class="bt-recent-title">🗓️ Diễn biến đối chiếu 15 kỳ gần nhất (${bt.profileName}):</div>
        <div class="bt-recent-strip">
          ${bt.recentLog.map(row => {
            const hitCount = (row.hits[0] > 0 ? 1 : 0) + (row.hits[1] > 0 ? 1 : 0);
            const cls = hitCount === 2 ? 'both' : (hitCount === 1 ? 'one' : 'miss');
            return `
              <button type="button" class="bt-day-chip ${cls}" onclick="jumpToDate('${row.date}')" title="Ngày ${formatDateVNLocal(row.date)}: Chốt ${row.picks.join('-')} | Thực tế ${row.totalNhay} nháy (ĐB: ${row.special2D})">
                <span class="bt-day-date">${row.date.slice(5)}</span>
                <span class="bt-day-picks">
                  <b class="${row.hits[0] > 0 ? 'hit' : ''}">${row.picks[0]}</b>-<b class="${row.hits[1] > 0 ? 'hit' : ''}">${row.picks[1]}</b>
                </span>
                <span class="bt-day-res">${hitCount === 2 ? '🎯 2/2' : (hitCount === 1 ? `✅ ${row.totalNhay}n` : '✕')}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function sendTop2ToNotes() {
    const res = predictorState.lastResult;
    if (!res) return;
    const [p1, p2] = res.top2;
    if (window.betNotesManager) {
      window.betNotesManager.openForDate(res.targetDate);
      const numInput = document.getElementById('note-input-numbers');
      const descInput = document.getElementById('note-input-desc');
      const loRadio = document.querySelector('input[name="bet-type"][value="lo"]');
      if (loRadio) {
        loRadio.checked = true;
        loRadio.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (numInput) {
        numInput.value = `${p1.num}, ${p2.num}`;
        numInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (descInput) {
        descInput.value = `Soi cầu 7 tiêu chí (${res.profile.shortName}): ${p1.num} (${p1.score}đ), ${p2.num} (${p2.score}đ)`;
      }
      if (window.betNotesManager.showToast) {
        window.betNotesManager.showToast(`📝 Đã điền sẵn 2 số ${p1.num}, ${p2.num} cho ngày ${formatDateVNLocal(res.targetDate)}!`, 'success');
      }
    } else if (window.switchTab) {
      window.switchTab('notes');
    }
  }

  function copyTop2() {
    const res = predictorState.lastResult;
    if (!res) return;
    const [p1, p2] = res.top2;
    const text = [
      `🔮 PHÂN TÍCH XSMB 7 TIÊU CHÍ — ${res.targetDowName} ${formatDateVNLocal(res.targetDate)}`,
      `📊 Chế độ: ${res.profile.name} (${res.historyCount} kỳ)`,
      `🥇 Số #1: ${p1.num} (${p1.score}/100đ) — ${p1.reasons[0]}`,
      `🥈 Số #2: ${p2.num} (${p2.score}/100đ) — ${p2.reasons[0]}`,
      `🔺 Cầu Pascal: ${pad2(res.pascal.n1)} - ${pad2(res.pascal.n2)}`,
      `⚠️ Lưu ý: Số liệu thống kê tham khảo, XSMB quay ngẫu nhiên độc lập.`,
    ].join('\n');

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        alert(`📋 Đã sao chép cặp số tham khảo ${p1.num} - ${p2.num}!`);
      }).catch(() => {
        alert(text);
      });
    } else {
      alert(text);
    }
  }

  function bindPredictorEvents() {
    document.querySelectorAll('.predict-profile-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-profile');
        if (PROFILES[key] && key !== predictorState.profileKey) {
          predictorState.profileKey = key;
          if (window.soundEngine) window.soundEngine.playTick();
          renderPredictorAll();
          renderBacktestSection(true);
        }
      });
    });

    document.querySelectorAll('.backtest-days-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const d = Number(btn.getAttribute('data-days'));
        if (d && d !== predictorState.backtestDays) {
          predictorState.backtestDays = d;
          if (window.soundEngine) window.soundEngine.playTick();
          renderBacktestSection(true);
        }
      });
    });
    const advDisclosure = document.getElementById('predict-advanced-disclosure');
    if (advDisclosure) {
      advDisclosure.addEventListener('toggle', () => {
        if (advDisclosure.open) {
          renderBacktestSection(true);
        }
      });
    }

    const detailDialog = document.getElementById('predict-detail-dialog');
    if (detailDialog) {
      detailDialog.addEventListener('close', () => {
        detailDialog.returnValue = '';
      });
      // Light-dismiss fallback for browsers without native <dialog closedby="any">
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        const isOutside = (e, dlg) => {
          const r = dlg.getBoundingClientRect();
          return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        };
        let pressedOutside = false;
        detailDialog.addEventListener('pointerdown', (e) => {
          pressedOutside = isOutside(e, detailDialog);
        });
        detailDialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutside(e, detailDialog)) {
            detailDialog.close();
          }
        });
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindPredictorEvents();
    // Wait a tick if app.js loads data synchronously in its own DOMContentLoaded
    setTimeout(() => {
      if (getRecords().length >= 15) {
        renderPredictorAll();
      }
    }, 50);
  });

  window.XSMBPredictor = {
    PROFILES,
    analyzeForNextDraw,
    runWalkForwardBacktest,
    render: renderPredictorAll,
    renderBacktest: renderBacktestSection,
    openPickDetail,
    inspectFromDetail,
    sendSingleToNotes,
    sendTop2ToNotes,
    copyTop2,
  };
})();
