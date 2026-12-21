/**
 * XSMB Historical Number Inspector (Tra Cứu Hồ Sơ Lịch Sử Lô Tô 00 - 99)
 * Thay thế tính năng tô sáng trên bảng hiện tại bằng hộp thoại tra cứu lịch sử toàn diện:
 * số lượt (nháy), tỷ lệ, lô gan hiện tại & cực đại, chu kỳ/nhịp về, ngày về gần nhất,
 * thống kê Giải Đặc Biệt, phân bố theo giải & thứ trong tuần, cặp lộn, bạc nhớ, và danh sách ngày về.
 */

(function () {
  'use strict';

  const THEORETICAL_SINGLE_P = (1 - Math.pow(0.99, 27)) * 100; // 23.7656%
  const DAY_NAMES_VN = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
  const DAY_SHORT_VN = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const PRIZE_LABELS = [
    { key: 'special', label: 'ĐB' },
    { key: 'p1', label: 'G1' },
    { key: 'p2', label: 'G2' },
    { key: 'p3', label: 'G3' },
    { key: 'p4', label: 'G4' },
    { key: 'p5', label: 'G5' },
    { key: 'p6', label: 'G6' },
    { key: 'p7', label: 'G7' },
  ];

  const inspectorState = {
    currentNum: null,
    scope: 'loaded', // '30' | '90' | '365' | 'loaded' | 'all_csv'
    hitFilter: 'all', // 'all' | 'special' | 'multi'
    visibleRows: 20,
    fullCsvRecords: null,
    isLoadingCsv: false,
    csvLoadFailed: false,
    lastStats: null,
    forecastCacheKey: null,
    forecastCacheResult: null,
  };

  function getVietnamTodayIso() {
    const now = new Date();
    const utc = now.getTime() + now.getTimezoneOffset() * 60000;
    const vn = new Date(utc + 7 * 3600000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${vn.getFullYear()}-${pad(vn.getMonth() + 1)}-${pad(vn.getDate())}`;
  }

  /**
   * Compute today's/next draw estimated hit probability for `numStr`
   * using the 7-factor quantitative model from XSMBPredictor (cached per dataset).
   */
  function getCalculatedTodayProb(numStr) {
    if (!window.XSMBPredictor || typeof window.XSMBPredictor.analyzeForNextDraw !== 'function') {
      return null;
    }
    const loaded = getLoadedRecords();
    if (!loaded || loaded.length < 15) return null;

    const cacheKey = `${loaded.length}_${loaded[0].date}_${loaded[0].status || 'ok'}_${loaded[0].prizes_count || (loaded[0].loto ? loaded[0].loto.length : 0)}`;
    let analysis = inspectorState.forecastCacheResult;
    if (inspectorState.forecastCacheKey !== cacheKey || !analysis) {
      analysis = window.XSMBPredictor.analyzeForNextDraw(loaded, 0, 'balanced');
      if (!analysis || !Array.isArray(analysis.allCandidates)) return null;
      inspectorState.forecastCacheKey = cacheKey;
      inspectorState.forecastCacheResult = analysis;
    }

    const candidates = analysis.allCandidates;
    const rankIdx = candidates.findIndex(c => c.num === numStr);
    if (rankIdx === -1) return null;
    const cand = candidates[rankIdx];

    // Standardize rawScore across all 100 numbers to calibrate probability around 23.77% baseline
    let sum = 0;
    for (let i = 0; i < candidates.length; i++) sum += candidates[i].rawScore;
    const mean = sum / candidates.length;
    let sq = 0;
    for (let i = 0; i < candidates.length; i++) {
      const d = candidates[i].rawScore - mean;
      sq += d * d;
    }
    const std = Math.sqrt(sq / candidates.length);
    const zTotal = std > 1e-9 ? Math.max(-2.5, Math.min(2.5, (cand.rawScore - mean) / std)) : 0;

    // Calibrated estimated hit rate for next draw around 23.77% theoretical baseline
    const estProbPct = Math.max(12.0, Math.min(38.5, THEORETICAL_SINGLE_P + zTotal * 4.2));
    const diffVsTheory = estProbPct - THEORETICAL_SINGLE_P;
    const todayIso = getVietnamTodayIso();
    const isToday = analysis.targetDate === todayIso;

    return {
      estProbPct,
      diffVsTheory,
      rank: rankIdx + 1,
      score: cand.score,
      targetDate: analysis.targetDate,
      targetDowName: analysis.targetDowName,
      isToday,
      topReason: cand.reasons && cand.reasons[0] ? cand.reasons[0] : '',
    };
  }

  function pad2(val) {
    const clean = String(val || '').replace(/\D/g, '');
    if (!clean) return null;
    return clean.padStart(2, '0').slice(-2);
  }

  function mirrorStr(numStr) {
    return numStr[1] + numStr[0];
  }

  function formatDateVN(iso) {
    if (!iso) return '--/--/----';
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function getDow(iso) {
    const parts = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return dt.getUTCDay(); // 0=Sun..6=Sat
  }

  function isCompleteRecord(rec) {
    if (!rec) return false;
    if (rec.status === 'waiting') return false;
    if (!Array.isArray(rec.loto) || rec.loto.length === 0) return false;
    return true;
  }

  function getLoadedRecords() {
    if (window.state && Array.isArray(window.state.records) && window.state.records.length > 0) {
      return window.state.records;
    }
    if (Array.isArray(window.LOTTERY_HISTORY) && window.LOTTERY_HISTORY.length > 0) {
      return window.LOTTERY_HISTORY;
    }
    return [];
  }

  function parseFullCsvText(csvText) {
    const lines = csvText.trim().split('\n');
    if (lines.length <= 1) return [];
    const pad = (val, len) => String(val).trim().padStart(len, '0');
    const records = [];
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(',').map(s => s.trim());
      if (parts.length < 28) continue;
      const d = parts[0];
      const sp = pad(parts[1], 5);
      const p1 = pad(parts[2], 5);
      const p2 = [pad(parts[3], 5), pad(parts[4], 5)];
      const p3 = [pad(parts[5], 5), pad(parts[6], 5), pad(parts[7], 5), pad(parts[8], 5), pad(parts[9], 5), pad(parts[10], 5)];
      const p4 = [pad(parts[11], 4), pad(parts[12], 4), pad(parts[13], 4), pad(parts[14], 4)];
      const p5 = [pad(parts[15], 4), pad(parts[16], 4), pad(parts[17], 4), pad(parts[18], 4), pad(parts[19], 4), pad(parts[20], 4)];
      const p6 = [pad(parts[21], 3), pad(parts[22], 3), pad(parts[23], 3)];
      const p7 = [pad(parts[24], 2), pad(parts[25], 2), pad(parts[26], 2), pad(parts[27], 2)];
      const allNums = [sp, p1, ...p2, ...p3, ...p4, ...p5, ...p6, ...p7];
      const loto = allNums.map(n => n.slice(-2));
      records.push({ date: d, special: sp, p1, p2, p3, p4, p5, p6, p7, loto });
    }
    records.sort((a, b) => b.date.localeCompare(a.date));
    return records;
  }

  async function ensureFullCsvLoaded() {
    if (inspectorState.fullCsvRecords) return inspectorState.fullCsvRecords;
    if (inspectorState.isLoadingCsv) return null;
    inspectorState.isLoadingCsv = true;
    inspectorState.csvLoadFailed = false;
    try {
      const res = await fetch('data/xsmb.csv');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const text = await res.text();
      const parsed = parseFullCsvText(text);
      if (parsed.length > 0) {
        // Merge any newer records already in window.state.records
        const loaded = getLoadedRecords();
        if (loaded.length > 0 && loaded[0].date > parsed[0].date) {
          const existingDates = new Set(parsed.map(r => r.date));
          const extra = loaded.filter(r => !existingDates.has(r.date) && isCompleteRecord(r));
          inspectorState.fullCsvRecords = [...extra, ...parsed].sort((a, b) => b.date.localeCompare(a.date));
        } else {
          inspectorState.fullCsvRecords = parsed;
        }
      }
      return inspectorState.fullCsvRecords;
    } catch (err) {
      console.warn('Could not load full CSV:', err);
      inspectorState.csvLoadFailed = true;
      return null;
    } finally {
      inspectorState.isLoadingCsv = false;
    }
  }

  function getActiveDataset() {
    const loaded = getLoadedRecords().filter(isCompleteRecord);
    if (inspectorState.scope === 'all_csv' && inspectorState.fullCsvRecords) {
      return inspectorState.fullCsvRecords;
    }
    if (inspectorState.scope === '30') return loaded.slice(0, 30);
    if (inspectorState.scope === '90') return loaded.slice(0, 90);
    if (inspectorState.scope === '365') return loaded.slice(0, 365);
    return loaded;
  }

  /**
   * Find exact prize slots where `numStr` appeared in a single record.
   */
  function findPrizeMatches(rec, numStr) {
    const matches = [];
    const checkVal = (val, prizeKey, prizeLabel) => {
      if (val && String(val).slice(-2) === numStr) {
        matches.push({ prizeKey, prizeLabel, fullVal: String(val) });
      }
    };
    checkVal(rec.special, 'special', 'ĐB');
    checkVal(rec.p1, 'p1', 'G1');
    (rec.p2 || []).forEach(v => checkVal(v, 'p2', 'G2'));
    (rec.p3 || []).forEach(v => checkVal(v, 'p3', 'G3'));
    (rec.p4 || []).forEach(v => checkVal(v, 'p4', 'G4'));
    (rec.p5 || []).forEach(v => checkVal(v, 'p5', 'G5'));
    (rec.p6 || []).forEach(v => checkVal(v, 'p6', 'G6'));
    (rec.p7 || []).forEach(v => checkVal(v, 'p7', 'G7'));
    return matches;
  }

  /**
   * Compute full historical statistics for a 2-digit loto number `numStr`
   * over `recordsDesc` (newest-first).
   */
  function computeNumberStats(numStr, recordsDesc) {
    const totalDraws = recordsDesc.length;
    if (totalDraws === 0) return null;

    const mirror = mirrorStr(numStr);
    const isKep = numStr === mirror;

    let totalHits = 0;       // tổng số nháy
    let hitDraws = 0;        // số kỳ có xuất hiện (>=1 nháy)
    let hit1Count = 0;
    let hit2Count = 0;
    let hit3PlusCount = 0;
    let maxHitsInOneDraw = 0;
    let maxHitsDate = null;

    // Special (Đề) stats
    let specialHits = 0;
    let lastSpecialDate = null;
    let specialGan = totalDraws;

    // Mirror stats
    let mirrorTotalHits = 0;
    let mirrorHitDraws = 0;
    let mirrorCurrentGan = totalDraws;
    let bothPairDraws = 0;

    // Prize tier counts
    const prizeCounts = {
      special: 0, p1: 0, p2: 0, p3: 0, p4: 0, p5: 0, p6: 0, p7: 0,
    };

    // Day-of-week stats (0=Sun..6=Sat)
    const dowTotal = new Int32Array(7);
    const dowHits = new Int32Array(7);

    // Co-occurrence & Next-day Markov followers
    const coOccur = new Int32Array(100);
    const nextDayFollow = new Int32Array(100);
    let nextDayOpportunities = 0;
    let repeatNextDayCount = 0;

    // Chronological scan (oldest -> newest) for exact gaps, max gan, streaks, and hit history
    const hitEvents = []; // will store oldest->newest, then reverse
    let currentGap = 0;
    let maxGap = 0;
    let maxGapStart = null;
    let maxGapEnd = null;
    let gapRunStartDate = null;
    const intervals = []; // days/draws between consecutive hits
    let lastHitChronoIdx = -1;

    let curHitStreak = 0;
    let maxHitStreak = 0;
    let maxStreakEnd = null;

    for (let chronoIdx = 0; chronoIdx < totalDraws; chronoIdx++) {
      const descIdx = totalDraws - 1 - chronoIdx;
      const rec = recordsDesc[descIdx];
      const dow = getDow(rec.date);
      dowTotal[dow]++;

      const lotoList = rec.loto || [];
      let hitsToday = 0;
      let mirrorHitsToday = 0;
      const uniqueToday = new Set();

      for (let k = 0; k < lotoList.length; k++) {
        const v = lotoList[k];
        uniqueToday.add(v);
        if (v === numStr) hitsToday++;
        if (v === mirror) mirrorHitsToday++;
      }

      const sp2 = rec.special ? rec.special.slice(-2) : '';
      const isSpecialToday = sp2 === numStr;

      if (mirrorHitsToday > 0) {
        mirrorTotalHits += mirrorHitsToday;
        mirrorHitDraws++;
        mirrorCurrentGan = descIdx;
      }

      if (hitsToday > 0 && mirrorHitsToday > 0 && !isKep) {
        bothPairDraws++;
      }

      if (isSpecialToday) {
        specialHits++;
        lastSpecialDate = rec.date;
        specialGan = descIdx;
      }

      if (hitsToday > 0) {
        totalHits += hitsToday;
        hitDraws++;
        dowHits[dow]++;

        if (hitsToday === 1) hit1Count++;
        else if (hitsToday === 2) hit2Count++;
        else hit3PlusCount++;

        if (hitsToday > maxHitsInOneDraw) {
          maxHitsInOneDraw = hitsToday;
          maxHitsDate = rec.date;
        }

        // Update streak
        curHitStreak++;
        if (curHitStreak > maxHitStreak) {
          maxHitStreak = curHitStreak;
          maxStreakEnd = rec.date;
        }

        // Record interval since previous hit
        const gapBeforeThisHit = lastHitChronoIdx === -1 ? null : (chronoIdx - lastHitChronoIdx - 1);
        if (lastHitChronoIdx !== -1) {
          intervals.push(chronoIdx - lastHitChronoIdx);
        }
        lastHitChronoIdx = chronoIdx;

        // Close gap run
        currentGap = 0;
        gapRunStartDate = null;

        // Prize breakdown
        const matches = findPrizeMatches(rec, numStr);
        for (let m = 0; m < matches.length; m++) {
          prizeCounts[matches[m].prizeKey]++;
        }

        // Co-occurrence
        uniqueToday.forEach(other => {
          if (other !== numStr) {
            const idx = parseInt(other, 10);
            if (idx >= 0 && idx <= 99) coOccur[idx]++;
          }
        });

        // Next-day followers (if descIdx > 0, i.e., there is a next draw chronologically)
        if (descIdx > 0) {
          nextDayOpportunities++;
          const nextRec = recordsDesc[descIdx - 1];
          const nextSet = new Set(nextRec.loto || []);
          if (nextSet.has(numStr)) repeatNextDayCount++;
          nextSet.forEach(nStr => {
            const idx = parseInt(nStr, 10);
            if (idx >= 0 && idx <= 99) nextDayFollow[idx]++;
          });
        }

        hitEvents.push({
          date: rec.date,
          dowName: DAY_NAMES_VN[dow],
          hits: hitsToday,
          isSpecial: isSpecialToday,
          matches,
          gapBefore: gapBeforeThisHit, // số kỳ nghỉ trước khi về hôm nay
        });
      } else {
        curHitStreak = 0;
        if (currentGap === 0) gapRunStartDate = rec.date;
        currentGap++;
        if (currentGap > maxGap) {
          maxGap = currentGap;
          maxGapStart = gapRunStartDate;
          maxGapEnd = rec.date;
        }
      }
    }

    hitEvents.reverse(); // newest first

    const latestHit = hitEvents.length > 0 ? hitEvents[0] : null;
    const hitRate = (hitDraws / totalDraws) * 100;
    const specialRate = (specialHits / totalDraws) * 100;
    const avgHitsPerDraw = totalHits / totalDraws;
    const avgInterval = intervals.length > 0
      ? intervals.reduce((a, b) => a + b, 0) / intervals.length
      : (hitDraws > 0 ? totalDraws / hitDraws : 0);

    // Recent 10 intervals (newest first -> reverse for timeline left-to-right)
    const recentIntervals = intervals.slice(-10);

    // Gap bucket distribution
    let bucketShort = 0; // 1..3
    let bucketMid = 0;   // 4..7
    let bucketLong = 0;  // 8+
    for (let i = 0; i < intervals.length; i++) {
      const iv = intervals[i];
      if (iv <= 3) bucketShort++;
      else if (iv <= 7) bucketMid++;
      else bucketLong++;
    }

    // Top 5 co-occurring & top 5 next-day followers
    const rankTop5 = (arr, denom) => {
      const list = [];
      for (let i = 0; i < 100; i++) {
        if (arr[i] > 0) {
          list.push({
            num: i < 10 ? '0' + i : String(i),
            count: arr[i],
            rate: denom > 0 ? (arr[i] / denom) * 100 : 0,
          });
        }
      }
      list.sort((a, b) => b.count - a.count);
      return list.slice(0, 5);
    };

    const topCoOccur = rankTop5(coOccur, hitDraws);
    const topNextDay = rankTop5(nextDayFollow, nextDayOpportunities);

    // Day-of-week summary ordered Mon(1)..Sat(6), Sun(0)
    const dowOrder = [1, 2, 3, 4, 5, 6, 0];
    const dowStats = dowOrder.map(d => ({
      dow: d,
      short: DAY_SHORT_VN[d],
      name: DAY_NAMES_VN[d],
      hits: dowHits[d],
      total: dowTotal[d],
      rate: dowTotal[d] > 0 ? (dowHits[d] / dowTotal[d]) * 100 : 0,
    }));

    return {
      num: numStr,
      mirror,
      isKep,
      totalDraws,
      dateFrom: recordsDesc[totalDraws - 1].date,
      dateTo: recordsDesc[0].date,
      totalHits,
      hitDraws,
      hitRate,
      rateDiffVsTheory: hitRate - THEORETICAL_SINGLE_P,
      avgHitsPerDraw,
      hit1Count,
      hit2Count,
      hit3PlusCount,
      maxHitsInOneDraw,
      maxHitsDate,
      currentGan: currentGap,
      maxGan: maxGap,
      maxGanStart: maxGapStart,
      maxGanEnd: maxGapEnd,
      avgInterval,
      recentIntervals,
      intervalBuckets: {
        total: intervals.length,
        short: bucketShort,
        mid: bucketMid,
        long: bucketLong,
      },
      latestHit,
      specialHits,
      specialRate,
      lastSpecialDate,
      specialGan,
      maxHitStreak,
      maxStreakEnd,
      repeatNextDayRate: nextDayOpportunities > 0 ? (repeatNextDayCount / nextDayOpportunities) * 100 : 0,
      repeatNextDayCount,
      nextDayOpportunities,
      prizeCounts,
      dowStats,
      topCoOccur,
      topNextDay,
      mirrorSummary: {
        num: mirror,
        totalHits: mirrorTotalHits,
        hitDraws: mirrorHitDraws,
        hitRate: (mirrorHitDraws / totalDraws) * 100,
        currentGan: mirrorCurrentGan,
        bothPairDraws,
      },
      hitEvents,
    };
  }

  // ===================================================================
  // Dialog DOM Rendering & Interactions
  // ===================================================================
  function getDialogEl() {
    return document.getElementById('loto-inspector-dialog');
  }

  function openInspector(numInput) {
    const clean = pad2(numInput);
    if (!clean) return;

    inspectorState.currentNum = clean;
    inspectorState.hitFilter = 'all';
    inspectorState.visibleRows = 20;

    if (window.soundEngine) window.soundEngine.playTick();

    const dialog = getDialogEl();
    if (!dialog) return;

    renderDialogContent();

    if (!dialog.open) {
      dialog.showModal();
    } else {
      const body = dialog.querySelector('.loto-dialog-body');
      if (body) body.scrollTop = 0;
    }
  }

  function closeInspector() {
    const dialog = getDialogEl();
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  function renderDialogContent() {
    const dialog = getDialogEl();
    if (!dialog || !inspectorState.currentNum) return;

    const dataset = getActiveDataset();
    const stats = computeNumberStats(inspectorState.currentNum, dataset);
    inspectorState.lastStats = stats;

    const titleEl = document.getElementById('loto-inspector-title');
    const quickInput = document.getElementById('loto-dialog-quick-input');
    const bodyEl = document.getElementById('loto-inspector-body');
    if (!bodyEl) return;

    if (titleEl) {
      titleEl.innerHTML = `Hồ Sơ Lịch Sử Lô <span class="inspector-title-num">${inspectorState.currentNum}</span>`;
    }
    if (quickInput && document.activeElement !== quickInput) {
      quickInput.value = inspectorState.currentNum;
    }

    if (!stats) {
      bodyEl.innerHTML = `<div class="inspector-empty">Chưa có dữ liệu kỳ quay để thống kê số <strong>${inspectorState.currentNum}</strong>.</div>`;
      return;
    }

    const loadedCount = getLoadedRecords().filter(isCompleteRecord).length;
    const allCsvCount = inspectorState.fullCsvRecords ? inspectorState.fullCsvRecords.length : null;
    const scopeButtons = [
      { id: '30', label: '30 kỳ' },
      { id: '90', label: '90 kỳ' },
      { id: '365', label: '365 kỳ' },
      { id: 'loaded', label: `${loadedCount.toLocaleString('vi-VN')} kỳ` },
      {
        id: 'all_csv',
        label: inspectorState.isLoadingCsv
          ? '⏳ Đang tải...'
          : (allCsvCount ? `Toàn lịch sử (${allCsvCount.toLocaleString('vi-VN')} kỳ)` : '📂 Toàn lịch sử (2005–2026)'),
      },
    ];

    const diffSign = stats.rateDiffVsTheory >= 0 ? '+' : '';
    const diffCls = stats.rateDiffVsTheory >= 0 ? 'pos' : 'neg';

    const todayCalc = getCalculatedTodayProb(stats.num);
    const todayProbHtml = todayCalc
      ? (() => {
          const cDiffSign = todayCalc.diffVsTheory >= 0 ? '+' : '';
          const toneCls = todayCalc.estProbPct >= THEORETICAL_SINGLE_P + 2
            ? 'is-high'
            : (todayCalc.estProbPct <= THEORETICAL_SINGLE_P - 2 ? 'is-low' : 'is-mid');
          const dayLabel = todayCalc.isToday
            ? `hôm nay (${formatDateVN(todayCalc.targetDate)})`
            : `kỳ tới (${todayCalc.targetDowName}, ${formatDateVN(todayCalc.targetDate)})`;
          return `
            <div class="inspector-today-prob-bar ${toneCls}" role="status">
              <div class="today-prob-main">
                <span class="today-prob-icon" aria-hidden="true">🔮</span>
                <span>Tỉ lệ về <strong>${dayLabel}</strong> theo tính toán 7 tiêu chí:</span>
                <strong class="today-prob-value">${todayCalc.estProbPct.toFixed(2)}%</strong>
              </div>
              <div class="today-prob-meta">
                <span>${cDiffSign}${todayCalc.diffVsTheory.toFixed(2)}% so với chuẩn ${THEORETICAL_SINGLE_P.toFixed(2)}%</span>
                <span>•</span>
                <span>Hạng <strong>#${todayCalc.rank}/100</strong></span>
                <span>•</span>
                <span>Điểm <strong>${todayCalc.score}/100đ</strong></span>
              </div>
            </div>
          `;
        })()
      : '';

    const ganStatusHtml = stats.currentGan === 0
      ? `<span class="kpi-badge win">Vừa về kỳ mới nhất!</span>`
      : (stats.currentGan >= 10
          ? `<span class="kpi-badge hot">Đang gan cao</span>`
          : `<span class="kpi-badge neutral">TB ${stats.avgInterval.toFixed(1)} kỳ/lần</span>`);

    const latestHitHtml = stats.latestHit
      ? `
        <div class="kpi-value-md">${formatDateVN(stats.latestHit.date)}</div>
        <div class="kpi-sub">
          ${stats.latestHit.dowName} • <strong>${stats.latestHit.hits} nháy</strong>
          (${stats.latestHit.matches.map(m => `${m.prizeLabel}: ${m.fullVal}`).join(', ')})
        </div>
        <button type="button" class="inspector-link-btn" data-jump-date="${stats.latestHit.date}">
          🎯 Mở bảng ngày ${formatDateVN(stats.latestHit.date)} →
        </button>
      `
      : `<div class="kpi-value-md">Chưa xuất hiện</div><div class="kpi-sub">Không về trong ${stats.totalDraws} kỳ đang xét</div>`;

    const maxGanSub = stats.maxGan > 0 && stats.maxGanStart
      ? `${formatDateVN(stats.maxGanStart)} → ${formatDateVN(stats.maxGanEnd)}`
      : 'Chưa có chuỗi gan';

    const specialSub = stats.specialHits > 0
      ? `Tỷ lệ ${stats.specialRate.toFixed(2)}% • Gần nhất: ${formatDateVN(stats.lastSpecialDate)} (Gan ĐB: ${stats.specialGan} kỳ)`
      : `Chưa về Đề ĐB trong ${stats.totalDraws} kỳ (Gan ĐB ≥ ${stats.specialGan} kỳ)`;

    // Prize distribution bars
    const maxPrizeCount = Math.max(...PRIZE_LABELS.map(p => stats.prizeCounts[p.key]), 1);
    const prizeBarsHtml = PRIZE_LABELS.map(p => {
      const cnt = stats.prizeCounts[p.key];
      const pct = Math.round((cnt / maxPrizeCount) * 100);
      return `
        <div class="dist-bar-row">
          <span class="dist-label ${p.key === 'special' ? 'is-sp' : ''}">${p.label}</span>
          <div class="dist-track"><div class="dist-fill ${p.key === 'special' ? 'is-sp' : ''}" style="width:${pct}%"></div></div>
          <span class="dist-val">${cnt}</span>
        </div>
      `;
    }).join('');

    // Day of week bars
    const maxDowRate = Math.max(...stats.dowStats.map(d => d.rate), 1);
    const bestDow = stats.dowStats.reduce((best, cur) => (cur.rate > best.rate ? cur : best), stats.dowStats[0]);
    const dowBarsHtml = stats.dowStats.map(d => {
      const pct = Math.round((d.rate / maxDowRate) * 100);
      const isBest = d.dow === bestDow.dow && d.hits > 0;
      return `
        <div class="dist-bar-row">
          <span class="dist-label ${isBest ? 'is-best' : ''}">${d.short}</span>
          <div class="dist-track"><div class="dist-fill ${isBest ? 'is-best' : ''}" style="width:${pct}%"></div></div>
          <span class="dist-val">${d.rate.toFixed(1)}% <small>(${d.hits})</small></span>
        </div>
      `;
    }).join('');

    // Recent intervals timeline
    const intervalsHtml = stats.recentIntervals.length > 0
      ? stats.recentIntervals.map(iv => {
          const cls = iv <= 3 ? 'short' : (iv <= 7 ? 'mid' : 'long');
          return `<span class="interval-chip ${cls}" title="Cách nhau ${iv} kỳ">${iv}k</span>`;
        }).join('<span class="interval-arrow">→</span>')
      : '<span class="muted-text">Chưa đủ dữ liệu nhịp</span>';

    // Gap bucket summary
    const bTot = Math.max(stats.intervalBuckets.total, 1);
    const bShortPct = ((stats.intervalBuckets.short / bTot) * 100).toFixed(0);
    const bMidPct = ((stats.intervalBuckets.mid / bTot) * 100).toFixed(0);
    const bLongPct = ((stats.intervalBuckets.long / bTot) * 100).toFixed(0);

    // Filtered hit history
    const filteredEvents = stats.hitEvents.filter(ev => {
      if (inspectorState.hitFilter === 'special') return ev.isSpecial;
      if (inspectorState.hitFilter === 'multi') return ev.hits >= 2;
      return true;
    });
    const shownEvents = filteredEvents.slice(0, inspectorState.visibleRows);
    const remainingCount = filteredEvents.length - shownEvents.length;

    const historyRowsHtml = shownEvents.length > 0
      ? shownEvents.map(ev => `
          <tr class="${ev.isSpecial ? 'row-special-hit' : ''}">
            <th scope="row">
              <strong>${formatDateVN(ev.date)}</strong>
              <span class="row-dow">${ev.dowName}</span>
            </th>
            <td>
              <span class="hit-count-pill ${ev.hits >= 2 ? 'multi' : ''}">${ev.hits} nháy</span>
              ${ev.isSpecial ? '<span class="hit-sp-pill">👑 Đề ĐB</span>' : ''}
            </td>
            <td class="col-prizes">
              ${ev.matches.map(m => `<span class="prize-match-chip ${m.prizeKey === 'special' ? 'sp' : ''}">${m.prizeLabel}: <b>${m.fullVal}</b></span>`).join(' ')}
            </td>
            <td>
              ${ev.gapBefore !== null ? `Sau <strong>${ev.gapBefore}</strong> kỳ` : '<span class="muted-text">—</span>'}
            </td>
            <td>
              <button type="button" class="inspector-mini-btn" data-jump-date="${ev.date}">Xem bảng</button>
            </td>
          </tr>
        `).join('')
      : `<tr><td colspan="5" style="text-align:center; padding:1.25rem; color:var(--text-muted);">Không có kỳ nào khớp bộ lọc trong phạm vi đang chọn.</td></tr>`;

    bodyEl.innerHTML = `
      <!-- Scope Bar & Metadata -->
      <div class="inspector-scope-bar">
        <div class="inspector-scope-pills" role="group" aria-label="Chọn phạm vi lịch sử">
          ${scopeButtons.map(b => `
            <button type="button" class="inspector-scope-btn ${inspectorState.scope === b.id ? 'active' : ''}" data-scope="${b.id}" aria-pressed="${inspectorState.scope === b.id ? 'true' : 'false'}">${b.label}</button>
          `).join('')}
        </div>
        <div class="inspector-range-meta">
          Phạm vi: <strong>${formatDateVN(stats.dateFrom)} → ${formatDateVN(stats.dateTo)}</strong> (${stats.totalDraws.toLocaleString('vi-VN')} kỳ)
        </div>
      </div>

      ${todayProbHtml}

      ${inspectorState.csvLoadFailed ? `<div class="inspector-warn-note">Không thể tải file toàn lịch sử CSV; đang hiển thị dữ liệu ${loadedCount} kỳ đã nạp sẵn.</div>` : ''}

      <!-- 6 Core KPI Cards -->
      <section class="inspector-kpi-grid" aria-label="Tổng quan lịch sử số ${stats.num}">
        <div class="inspector-kpi-card highlight">
          <div class="kpi-label">Tổng số lượt về (Nháy)</div>
          <div class="kpi-value">${stats.totalHits.toLocaleString('vi-VN')} <small>lượt</small></div>
          <div class="kpi-sub">Về trong <strong>${stats.hitDraws.toLocaleString('vi-VN')}/${stats.totalDraws.toLocaleString('vi-VN')}</strong> kỳ (TB ${stats.avgHitsPerDraw.toFixed(2)} nháy/kỳ)</div>
        </div>

        <div class="inspector-kpi-card">
          <div class="kpi-label">Tỷ lệ xuất hiện / kỳ</div>
          <div class="kpi-value">${stats.hitRate.toFixed(2)}%</div>
          <div class="kpi-sub ${diffCls}">${diffSign}${stats.rateDiffVsTheory.toFixed(2)}% so với lý thuyết (${THEORETICAL_SINGLE_P.toFixed(2)}%)</div>
        </div>

        <div class="inspector-kpi-card ${stats.currentGan >= 10 ? 'is-gan-hot' : ''}">
          <div class="kpi-label">Lô Gan hiện tại</div>
          <div class="kpi-value">${stats.currentGan} <small>kỳ</small></div>
          <div class="kpi-sub">${ganStatusHtml}</div>
        </div>

        <div class="inspector-kpi-card">
          <div class="kpi-label">Lô Gan cực đại (Max Gan)</div>
          <div class="kpi-value">${stats.maxGan} <small>kỳ</small></div>
          <div class="kpi-sub">${maxGanSub}</div>
        </div>

        <div class="inspector-kpi-card">
          <div class="kpi-label">Ngày về gần nhất</div>
          ${latestHitHtml}
        </div>

        <div class="inspector-kpi-card">
          <div class="kpi-label">Về Giải Đặc Biệt (Đề)</div>
          <div class="kpi-value">${stats.specialHits} <small>lần</small></div>
          <div class="kpi-sub">${specialSub}</div>
        </div>
      </section>

      <!-- Multi-hit, Streaks & Rhythm Section -->
      <section class="inspector-section-card">
        <h2 class="inspector-sec-title">⏱️ Nhịp Về, Số Nháy &amp; Lô Rơi</h2>
        <div class="inspector-mini-stats-row">
          <div class="mini-stat-box">
            <span>Về 1 nháy</span>
            <strong>${stats.hit1Count} kỳ</strong>
          </div>
          <div class="mini-stat-box">
            <span>Về 2 nháy</span>
            <strong>${stats.hit2Count} kỳ</strong>
          </div>
          <div class="mini-stat-box">
            <span>Về ≥3 nháy</span>
            <strong>${stats.hit3PlusCount} kỳ</strong>
          </div>
          <div class="mini-stat-box">
            <span>Kỷ lục 1 kỳ</span>
            <strong>${stats.maxHitsInOneDraw} nháy${stats.maxHitsDate ? ` (${formatDateVN(stats.maxHitsDate).slice(0, 5)}/${stats.maxHitsDate.slice(2, 4)})` : ''}</strong>
          </div>
          <div class="mini-stat-box">
            <span>Chuỗi thông dài nhất</span>
            <strong>${stats.maxHitStreak} kỳ liên tiếp</strong>
          </div>
          <div class="mini-stat-box">
            <span>Tỷ lệ rơi hôm sau</span>
            <strong>${stats.repeatNextDayRate.toFixed(1)}% (${stats.repeatNextDayCount}/${stats.nextDayOpportunities})</strong>
          </div>
        </div>

        <div class="inspector-rhythm-box">
          <div class="rhythm-row">
            <span class="rhythm-label">10 nhịp gần nhất (cũ → mới):</span>
            <div class="rhythm-chips">${intervalsHtml}</div>
          </div>
          <div class="rhythm-row muted">
            <span>Phân bổ khoảng cách về: <strong>1–3 kỳ:</strong> ${bShortPct}% • <strong>4–7 kỳ:</strong> ${bMidPct}% • <strong>≥8 kỳ:</strong> ${bLongPct}% (Chu kỳ TB: <strong>${stats.avgInterval.toFixed(2)} kỳ</strong>)</span>
          </div>
        </div>
      </section>

      <!-- 2-Column Distributions: Prize Tiers & Day of Week -->
      <div class="inspector-2col-grid">
        <section class="inspector-section-card">
          <h2 class="inspector-sec-title">🏆 Phân Bố Theo Giải (Tổng ${stats.totalHits} nháy)</h2>
          <div class="dist-bars-list">${prizeBarsHtml}</div>
        </section>

        <section class="inspector-section-card">
          <h2 class="inspector-sec-title">📅 Tỷ Lệ Về Theo Thứ Trong Tuần</h2>
          <div class="dist-bars-list">${dowBarsHtml}</div>
        </section>
      </div>

      <!-- Mirror, Co-occurrence & Next-day Bac Nho -->
      <section class="inspector-section-card">
        <h2 class="inspector-sec-title">🔗 Cặp Lộn, Số Hay Về Cùng &amp; Bạc Nhớ Hôm Sau</h2>
        <div class="inspector-relations-grid">
          <div class="relation-box">
            <div class="relation-label">${stats.isKep ? '💎 Số Kép Bằng' : `🔄 So sánh Cặp Lộn (${stats.mirror})`}</div>
            ${stats.isKep
              ? `<div class="relation-text"><strong>${stats.num}</strong> là lô kép bằng (không có số lộn khác).</div>`
              : `
                <div class="relation-text">
                  Số lộn <button type="button" class="rel-num-chip primary" data-inspect-num="${stats.mirror}">${stats.mirror}</button>:
                  về <strong>${stats.mirrorSummary.totalHits} lượt</strong> (${stats.mirrorSummary.hitRate.toFixed(1)}%), gan <strong>${stats.mirrorSummary.currentGan} kỳ</strong>.
                  Về cả đôi <strong>${stats.num}-${stats.mirror}</strong> trong <strong>${stats.mirrorSummary.bothPairDraws} kỳ</strong>.
                </div>
              `
            }
          </div>

          <div class="relation-box">
            <div class="relation-label">🤝 Top 5 hay về CÙNG KỲ với ${stats.num}</div>
            <div class="rel-chips-wrap">
              ${stats.topCoOccur.map(item => `
                <button type="button" class="rel-num-chip" data-inspect-num="${item.num}" title="Về cùng ${stats.num} trong ${item.count}/${stats.hitDraws} kỳ">
                  <b>${item.num}</b> <span>${item.rate.toFixed(0)}%</span>
                </button>
              `).join('') || '<span class="muted-text">—</span>'}
            </div>
          </div>

          <div class="relation-box">
            <div class="relation-label">⏭️ Bạc nhớ: Top 5 hay về HÔM SAU khi có ${stats.num}</div>
            <div class="rel-chips-wrap">
              ${stats.topNextDay.map(item => `
                <button type="button" class="rel-num-chip" data-inspect-num="${item.num}" title="Về vào kỳ kế tiếp sau ${stats.num}: ${item.count}/${stats.nextDayOpportunities} lần">
                  <b>${item.num}</b> <span>${item.rate.toFixed(0)}%</span>
                </button>
              `).join('') || '<span class="muted-text">—</span>'}
            </div>
          </div>
        </div>
      </section>

      <!-- Detailed Hit Dates Table -->
      <section class="inspector-section-card">
        <div class="inspector-history-head">
          <h2 class="inspector-sec-title">📜 Danh Sách Các Ngày Về (${filteredEvents.length} kỳ)</h2>
          <div class="inspector-filter-group" role="group" aria-label="Lọc danh sách ngày về">
            <button type="button" class="inspector-filter-btn ${inspectorState.hitFilter === 'all' ? 'active' : ''}" data-hit-filter="all">Tất cả (${stats.hitEvents.length})</button>
            <button type="button" class="inspector-filter-btn ${inspectorState.hitFilter === 'special' ? 'active' : ''}" data-hit-filter="special">Đề ĐB (${stats.specialHits})</button>
            <button type="button" class="inspector-filter-btn ${inspectorState.hitFilter === 'multi' ? 'active' : ''}" data-hit-filter="multi">2+ nháy (${stats.hit2Count + stats.hit3PlusCount})</button>
          </div>
        </div>

        <div tabindex="0" role="region" aria-label="Danh sách các ngày về của số ${stats.num}" class="inspector-table-wrap">
          <table class="inspector-history-table">
            <thead>
              <tr>
                <th scope="col">Ngày về</th>
                <th scope="col">Số nháy</th>
                <th scope="col">Các giải đã về</th>
                <th scope="col">Nhịp nghỉ</th>
                <th scope="col">Thao tác</th>
              </tr>
            </thead>
            <tbody>${historyRowsHtml}</tbody>
          </table>
        </div>

        ${remainingCount > 0 ? `
          <div class="inspector-load-more">
            <button type="button" class="date-chip" data-load-more="30">Xem thêm 30 kỳ (còn ${remainingCount} kỳ)</button>
            <button type="button" class="date-chip" data-load-more="all">Hiển thị tất cả (${filteredEvents.length})</button>
          </div>
        ` : ''}
      </section>
    `;
  }

  function sendCurrentNumToNotes() {
    const num = inspectorState.currentNum;
    if (!num) return;
    closeInspector();
    if (window.betNotesManager) {
      const targetDate = window.betNotesManager.getTodayDateStr();
      window.betNotesManager.openForDate(targetDate);
      const numInput = document.getElementById('note-input-numbers');
      const descInput = document.getElementById('note-input-desc');
      const loRadio = document.querySelector('input[name="bet-type"][value="lo"]');
      if (loRadio) {
        loRadio.checked = true;
        loRadio.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (numInput) {
        numInput.value = num;
        numInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (descInput && inspectorState.lastStats) {
        const s = inspectorState.lastStats;
        descInput.value = `Tra cứu lô ${num}: ${s.totalHits} lượt (${s.hitRate.toFixed(1)}%), gan ${s.currentGan} kỳ`;
      }
      if (window.betNotesManager.showToast) {
        window.betNotesManager.showToast(`📝 Đã điền sẵn lô ${num} vào Sổ Ghi!`, 'success');
      }
    }
  }

  function initInspectorEvents() {
    const dialog = getDialogEl();
    if (!dialog) return;

    // Reset returnValue on close per Modern Web Guidance
    dialog.addEventListener('close', () => {
      dialog.returnValue = '';
    });

    // Fallback light-dismiss when native closedby="any" is unsupported (e.g., Safari)
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e); });
      dialog.addEventListener('pointerup', (e) => { if (pressedOutside && isOutside(e)) dialog.close(); });
    }

    // Quick-switch input inside dialog header
    const quickInput = document.getElementById('loto-dialog-quick-input');
    const quickGoBtn = document.getElementById('loto-dialog-quick-go');
    if (quickInput) {
      quickInput.addEventListener('input', (e) => {
        const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
        e.target.value = digits;
        if (digits.length === 2 && digits !== inspectorState.currentNum) {
          openInspector(digits);
        }
      });
      quickInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const v = pad2(quickInput.value);
          if (v) openInspector(v);
        }
      });
    }
    if (quickGoBtn) {
      quickGoBtn.addEventListener('click', () => {
        const v = pad2(quickInput ? quickInput.value : '');
        if (v) openInspector(v);
      });
    }

    const btnSendNote = document.getElementById('loto-dialog-send-note');
    if (btnSendNote) {
      btnSendNote.addEventListener('click', sendCurrentNumToNotes);
    }

    // Delegate clicks inside dynamic dialog body
    const bodyEl = document.getElementById('loto-inspector-body');
    if (bodyEl) {
      bodyEl.addEventListener('click', async (e) => {
        const scopeBtn = e.target.closest('[data-scope]');
        if (scopeBtn) {
          const nextScope = scopeBtn.getAttribute('data-scope');
          if (nextScope === 'all_csv' && !inspectorState.fullCsvRecords) {
            inspectorState.scope = 'all_csv';
            renderDialogContent();
            await ensureFullCsvLoaded();
            if (!inspectorState.fullCsvRecords) inspectorState.scope = 'loaded';
            renderDialogContent();
          } else {
            inspectorState.scope = nextScope;
            inspectorState.visibleRows = 20;
            renderDialogContent();
          }
          return;
        }

        const filterBtn = e.target.closest('[data-hit-filter]');
        if (filterBtn) {
          inspectorState.hitFilter = filterBtn.getAttribute('data-hit-filter');
          inspectorState.visibleRows = 20;
          renderDialogContent();
          return;
        }

        const loadMoreBtn = e.target.closest('[data-load-more]');
        if (loadMoreBtn) {
          const mode = loadMoreBtn.getAttribute('data-load-more');
          inspectorState.visibleRows = mode === 'all' ? 99999 : inspectorState.visibleRows + 30;
          renderDialogContent();
          return;
        }

        const inspectBtn = e.target.closest('[data-inspect-num]');
        if (inspectBtn) {
          const targetNum = inspectBtn.getAttribute('data-inspect-num');
          openInspector(targetNum);
          return;
        }

        const jumpBtn = e.target.closest('[data-jump-date]');
        if (jumpBtn) {
          const targetDate = jumpBtn.getAttribute('data-jump-date');
          closeInspector();
          if (window.jumpToDate) {
            // If the date is older than the 1000-record loaded array, check if we have it in fullCsvRecords
            const loaded = getLoadedRecords();
            const foundIdx = loaded.findIndex(r => r.date === targetDate);
            if (foundIdx === -1 && inspectorState.fullCsvRecords && window.state) {
              window.state.records = inspectorState.fullCsvRecords;
            }
            window.jumpToDate(targetDate);
          }
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', initInspectorEvents);

  window.LotoInspector = {
    open: openInspector,
    close: closeInspector,
    computeNumberStats,
  };
})();
