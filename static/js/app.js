const form = document.getElementById("pension-form");
const submitBtn = document.getElementById("submit-btn");
const btnText = submitBtn.querySelector(".btn-text");
const spinner = submitBtn.querySelector(".spinner");
const loadingIndicator = document.getElementById("loading-indicator");
const loadingOverlay = document.getElementById("loading-overlay");
const loadingTipText = document.getElementById("loading-tip-text");
const errorBox = document.getElementById("error-box");
const emptyState = document.getElementById("empty-state");
const resultsArea = document.getElementById("results-area");
const copyBtn = document.getElementById("copy-btn");
const downloadBtn = document.getElementById("download-btn");
const themeToggleBtn = document.getElementById("theme-toggle");
const themeIcon = document.getElementById("theme-icon");
const themeLabel = document.getElementById("theme-label");

let latestResult = null;
let isSubmitting = false;
let selectedDepletionMonthlyAdd = 300000;
let valueMode = "real"; // "real" (물가반영 실질가치, 기본) | "nominal" (명목가치)
let npsCalcMode = "formula"; // "formula" (법정산식) | "actual" (원자료 실제 평균)

const targetLivingInput = document.getElementById("target_monthly_living");
const targetLivingDial = document.getElementById("target_living_dial");
const dialValueDisplay = document.getElementById("dial-value-display");

function getPrivateMonthlyAdd() {
  return Math.max(0, parseNumberInput(document.getElementById("custom_monthly_add")?.value) || 0);
}

function formatManWon(val) {
  const man = Math.round(val / 10000);
  return `${man.toLocaleString("ko-KR")}만 원`;
}

function formatAxisEok(val) {
  if (Math.abs(val) < 10000) return "0만";
  if (Math.abs(val) >= 100000000) return `${(val / 100000000).toFixed(1)}억`;
  return `${Math.round(val / 10000).toLocaleString("ko-KR")}만`;
}

function parseNumberInput(rawVal) {
  if (rawVal === null || rawVal === undefined) return NaN;
  const cleaned = String(rawVal).replace(/,/g, "").trim();
  if (cleaned === "") return NaN;
  return Number(cleaned);
}

function formatNumberWithCommas(val) {
  const num = parseNumberInput(val);
  if (Number.isNaN(num)) return String(val ?? "");
  const rawStr = String(val).replace(/,/g, "").trim();
  if (rawStr.includes(".")) {
    const [intPart, decPart] = rawStr.split(".");
    const intNum = Number(intPart || "0");
    return `${intNum.toLocaleString("ko-KR")}.${decPart}`;
  }
  return num.toLocaleString("ko-KR");
}

function setNumericInputValue(inputEl, val) {
  if (!inputEl) return;
  const rawStr = String(val ?? "").replace(/,/g, "").trim();
  if (document.activeElement === inputEl) {
    inputEl.value = rawStr;
  } else {
    inputEl.value = inputEl.dataset.commaInput === "true" && rawStr !== ""
      ? formatNumberWithCommas(rawStr)
      : rawStr;
  }
}

function initCommaFormattedInputs() {
  document.querySelectorAll('input[data-comma-input="true"]').forEach((input) => {
    const isDecimal = input.getAttribute("inputmode") === "decimal";

    if (input.value.trim() !== "") {
      input.value = formatNumberWithCommas(input.value);
    }

    input.addEventListener("focus", () => {
      input.value = input.value.replace(/,/g, "");
    });

    input.addEventListener("input", () => {
      const cleaned = isDecimal
        ? input.value.replace(/[^0-9.]/g, "").replace(/(\..*?)\..*/g, "$1")
        : input.value.replace(/[^0-9]/g, "");
      if (input.value !== cleaned) {
        input.value = cleaned;
      }
    });

    input.addEventListener("blur", () => {
      if (input.value.trim() !== "" && !Number.isNaN(parseNumberInput(input.value))) {
        input.value = formatNumberWithCommas(input.value);
      }
    });
  });
}

initCommaFormattedInputs();

function syncLivingCostUI(rawVal, source) {
  const num = parseNumberInput(rawVal);
  if (Number.isNaN(num)) return;

  if (source !== "input") setNumericInputValue(targetLivingInput, num);
  const clamped = Math.min(10000000, Math.max(500000, num));
  if (source !== "formDial") targetLivingDial.value = clamped;

  dialValueDisplay.textContent = formatManWon(num);

  document.querySelectorAll(".preset-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.target) === num);
  });

  // 이미 분석 결과가 있으면 고갈 시점과 기준선 즉시 반영
  if (latestResult && num >= 500000 && num <= 30000000) {
    latestResult.inputs.target_monthly_living = num;
    const m = latestResult.core_metrics;
    const nps = m.nps_monthly;
    const shortfall = Math.max(0, num - nps);
    const covPct = Number(((nps / num) * 100).toFixed(1));
    const totalShortfall = Math.round(shortfall * m.retire_months);
    const futureShortfall = Math.round(shortfall * Math.pow(1 + latestResult.inputs.inflation_rate / 100, m.years_to_retire));

    document.getElementById("m-nps-coverage").textContent = `${covPct}%`;
    document.getElementById("m-monthly-shortfall").textContent = `매월 ${formatWon(shortfall)} 부족`;
    document.getElementById("m-total-shortfall").textContent = formatWon(totalShortfall);
    document.getElementById("m-future-shortfall").textContent = `물가반영 은퇴시점 월 부족분 ${formatWon(futureShortfall)}`;

    updateLiveCompareAndCharts();
  }
}

targetLivingDial.addEventListener("input", (e) => syncLivingCostUI(e.target.value, "formDial"));
targetLivingInput.addEventListener("input", (e) => syncLivingCostUI(e.target.value, "input"));

document.querySelectorAll(".mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    valueMode = btn.dataset.mode;
    document.querySelectorAll(".mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
    const desc = document.getElementById("value-mode-desc");
    if (valueMode === "real") {
      desc.innerHTML = "물가상승률을 할인한 <strong>오늘의 구매력(실질가치)</strong> 기준으로 과대 평가를 방지합니다.";
    } else {
      desc.innerHTML = "물가 할인 전 <strong>은퇴 시점 명목 화폐액</strong> 기준입니다. (실질 구매력은 더 낮을 수 있습니다)";
    }
    updateLiveCompareAndCharts();
  });
});

const LEVEL_NAMES = {
  beginner: "초급 (초등학생 눈높이)",
  intermediate: "중급 (고등학생 눈높이)",
  advanced: "고급 (성인·전문가)",
};

// ---------------------------------------------------------------------------
// 1. 다크모드 설정 (localStorage 저장)
// ---------------------------------------------------------------------------
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("ypp_theme", theme);
  if (theme === "dark") {
    themeIcon.textContent = "☀️";
    themeLabel.textContent = "라이트모드";
  } else {
    themeIcon.textContent = "🌙";
    themeLabel.textContent = "다크모드";
  }
}

const savedTheme = localStorage.getItem("ypp_theme") ||
  (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
applyTheme(savedTheme);

themeToggleBtn.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme");
  applyTheme(current === "dark" ? "light" : "dark");
  if (latestResult) updateLiveCompareAndCharts();
});

// 기타정보 보기 토글 (왼쪽 1번 아래 4종 핵심 지표)
const extraInfoToggle = document.getElementById("extra-info-toggle");
const extraInfoPanel = document.getElementById("extra-info-panel");
if (extraInfoToggle && extraInfoPanel) {
  extraInfoToggle.addEventListener("click", () => {
    const willOpen = extraInfoPanel.classList.contains("hidden");
    extraInfoPanel.classList.toggle("hidden", !willOpen);
    extraInfoToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
    extraInfoToggle.textContent = willOpen ? "📊 기타정보 접기 ▴" : "📊 기타정보 보기 ▾";
  });
}

// ---------------------------------------------------------------------------
// 2. 원자료 바로가기 키보드 단축키 (Alt + 1 ~ 2)
// ---------------------------------------------------------------------------
document.addEventListener("keydown", (e) => {
  if (e.altKey && ["1", "2"].includes(e.key)) {
    const link = document.querySelector(`.shortcut-pill[data-shortcut="${e.key}"]`);
    if (link) {
      e.preventDefault();
      window.open(link.href, "_blank", "noopener,noreferrer");
    }
  }
});

// ⓘ 계산 근거 팝오버 토글 (3대 연금 카드 + 3번 가이드)
function setFormulaParentOpenState(el, isOpen) {
  if (!el) return;
  el.closest(".pillar-card")?.classList.toggle("is-formula-open", isOpen);
  el.closest(".pension-overview-wrap")?.classList.toggle("is-formula-open", isOpen);
  el.closest(".guide-card-section")?.classList.toggle("is-formula-open", isOpen);
}

function closeAllFormulaPopovers(exceptPanelId = null) {
  document.querySelectorAll(".formula-toggle-btn").forEach((b) => {
    const tid = b.dataset.ftarget;
    if (tid === exceptPanelId) return;
    const p = document.getElementById(tid);
    if (p) p.classList.add("hidden");
    b.classList.remove("open");
    b.setAttribute("aria-expanded", "false");
    const base = b.textContent.replace(/[▾▴]/g, "").trim();
    b.textContent = `${base} ▾`;
    setFormulaParentOpenState(b, false);
  });
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest(".formula-toggle-btn");
  if (btn) {
    const targetId = btn.dataset.ftarget;
    const panel = document.getElementById(targetId);
    if (!panel) return;
    const willOpen = panel.classList.contains("hidden");
    closeAllFormulaPopovers(willOpen ? targetId : null);
    panel.classList.toggle("hidden", !willOpen);
    btn.classList.toggle("open", willOpen);
    btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    const baseText = btn.textContent.replace(/[▾▴]/g, "").trim();
    btn.textContent = `${baseText} ${willOpen ? "▴" : "▾"}`;
    setFormulaParentOpenState(btn, willOpen);
    return;
  }
  if (!e.target.closest(".formula-detail-box")) {
    closeAllFormulaPopovers();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeAllFormulaPopovers();
  }
});

// ---------------------------------------------------------------------------
// 2-1. 연령·상황별 빠른 프리셋 (통계청 임금근로일자리 소득 · 가계금융복지조사 · 생명표 기반)
// ---------------------------------------------------------------------------
const PERSONA_PRESETS = {
  "20s": {
    current_age: 25,
    retirement_age: 65,
    life_expectancy_age: 87, // 2024 생명표 65세 기대여명(21.7년) 기준
    target_monthly_living: 2530000, // 통계청 가계금융복지조사 노후 최소 생활비
    inflation_rate: 2.0,
    nps_months: 360,
    avg_monthly_income: 2710000, // 통계청 2024 임금근로일자리 20대 월평균 소득
    nps_mode: "normal",
    irp_current_balance: 3000000,
    irp_return_rate: 4.5,
    irp_mode: "annuity",
    irp_payout_years: 22,
    private_current_balance: 3000000,
    custom_monthly_add: 150000,
    annual_return_rate: 5.5,
    insurance_balance: 0,
    private_payout_years: 22,
  },
  "30s": {
    current_age: 34,
    retirement_age: 65,
    life_expectancy_age: 87, // 2024 생명표 65세 기대여명(21.7년) 기준
    target_monthly_living: 2530000, // 통계청 가계금융복지조사 노후 최소 생활비
    inflation_rate: 2.0,
    nps_months: 324,
    avg_monthly_income: 3970000, // 통계청 2024 임금근로일자리 30대 월평균 소득
    nps_mode: "normal",
    irp_current_balance: 20000000,
    irp_return_rate: 4.5,
    irp_mode: "annuity",
    irp_payout_years: 22,
    private_current_balance: 15000000,
    custom_monthly_add: 300000,
    annual_return_rate: 5.0,
    insurance_balance: 0,
    private_payout_years: 22,
  },
  "40s": {
    current_age: 44,
    retirement_age: 63, // 통계청 가계금융복지조사 실제 은퇴 평균 63.1세
    life_expectancy_age: 86,
    target_monthly_living: 3540000, // 통계청 가계금융복지조사 노후 적정 생활비
    inflation_rate: 2.0,
    nps_months: 300,
    avg_monthly_income: 4690000, // 통계청 2024 임금근로일자리 40대 월평균 소득
    nps_mode: "normal",
    irp_current_balance: 55000000,
    irp_return_rate: 4.0,
    irp_mode: "annuity",
    irp_payout_years: 23,
    private_current_balance: 24000000, // 금감원 연금저축 1인당 평균(약 2,359만 원) 수준
    custom_monthly_add: 450000,
    annual_return_rate: 4.5,
    insurance_balance: 0,
    private_payout_years: 23,
  },
  "50s": {
    current_age: 54,
    retirement_age: 63, // 통계청 가계금융복지조사 실제 은퇴 평균 63.1세
    life_expectancy_age: 86,
    target_monthly_living: 3540000, // 통계청 가계금융복지조사 노후 적정 생활비
    inflation_rate: 2.0,
    nps_months: 288,
    avg_monthly_income: 4450000, // 통계청 2024 임금근로일자리 50대 월평균 소득
    nps_mode: "normal",
    irp_current_balance: 95000000,
    irp_return_rate: 3.5,
    irp_mode: "annuity",
    irp_payout_years: 23,
    private_current_balance: 45000000,
    custom_monthly_add: 500000,
    annual_return_rate: 4.0,
    insurance_balance: 0,
    private_payout_years: 23,
  },
};

function applyPersonaPreset(key) {
  const cfg = PERSONA_PRESETS[key];
  if (!cfg) return;

  document.querySelectorAll(".persona-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.persona === key);
  });

  const setPair = (inputId, dialId, val) => {
    const inp = document.getElementById(inputId);
    const dial = document.getElementById(dialId);
    if (inp) setNumericInputValue(inp, val);
    if (dial) dial.value = Math.min(Number(dial.max), Math.max(Number(dial.min), val));
  };

  setPair("current_age", "current_age_dial", cfg.current_age);
  setPair("retirement_age", "retirement_age_dial", cfg.retirement_age);
  setPair("life_expectancy_age", "life_expectancy_dial", cfg.life_expectancy_age);
  setPair("inflation_rate", "inflation_rate_dial", cfg.inflation_rate);
  if (inflationToggle && inflationControls) {
    inflationToggle.checked = true;
    inflationControls.classList.remove("hidden");
  }
  syncLivingCostUI(cfg.target_monthly_living, "preset");

  setPair("avg_monthly_income", "avg_income_dial", cfg.avg_monthly_income);
  document.querySelectorAll(".receive-mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === cfg.nps_mode);
  });
  syncNpsMonths(cfg.nps_months);

  setPair("irp_current_balance", "irp_balance_dial", cfg.irp_current_balance);
  setPair("irp_return_rate", "irp_return_dial", cfg.irp_return_rate);
  setPair("irp_payout_years", "irp_years_dial", cfg.irp_payout_years);
  document.querySelectorAll(".irp-mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.irpmode === cfg.irp_mode);
  });

  setPair("private_current_balance", "private_balance_dial", cfg.private_current_balance);
  setPair("custom_monthly_add", "custom_monthly_dial", cfg.custom_monthly_add);
  setPair("annual_return_rate", "annual_return_dial", cfg.annual_return_rate);
  setPair("insurance_balance", "insurance_balance_dial", cfg.insurance_balance);
  setPair("private_payout_years", "private_years_dial", cfg.private_payout_years);
  selectedDepletionMonthlyAdd = cfg.custom_monthly_add;

  document.querySelectorAll(".rate-preset-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.rate) === cfg.annual_return_rate);
  });
  document.querySelectorAll(".income-preset-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.income) === cfg.avg_monthly_income);
  });

  // 이미 결과 화면이 열려 있으면 새 프리셋으로 즉시 다시 계산
  if (latestResult && !resultsArea.classList.contains("hidden")) {
    form.dispatchEvent(new Event("submit", { cancelable: true }));
  }
}

document.querySelectorAll(".persona-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyPersonaPreset(btn.dataset.persona));
});

// ---------------------------------------------------------------------------
// 3. 입력 폼 4개 탭 전환 & 숫자 입력칸별 다이얼 양방향 동기화
// ---------------------------------------------------------------------------
document.querySelectorAll(".form-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    const target = tab.dataset.tab;
    document.querySelectorAll(".form-tab").forEach((t) => {
      const active = t === tab;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.id !== `tab-${target}`);
    });
  });
});

function bindDialPair(dialId, inputId, badgeId, formatter, onAfterSync) {
  const dial = document.getElementById(dialId);
  const input = document.getElementById(inputId);
  const badge = document.getElementById(badgeId);
  if (!dial || !input) return;

  const updateBadge = (val) => {
    if (badge) badge.textContent = formatter(val);
  };

  dial.addEventListener("input", () => {
    setNumericInputValue(input, dial.value);
    updateBadge(Number(dial.value));
    if (onAfterSync) onAfterSync(Number(dial.value));
  });

  input.addEventListener("input", () => {
    const v = parseNumberInput(input.value);
    if (!Number.isNaN(v)) {
      const min = Number(dial.min);
      const max = Number(dial.max);
      dial.value = Math.min(max, Math.max(min, v));
      updateBadge(v);
      if (onAfterSync) onAfterSync(v);
    }
  });
}

function handleAnnualReturnChange(rate) {
  document.querySelectorAll(".rate-preset-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.rate) === rate);
  });
  if (latestResult && !Number.isNaN(rate) && rate >= 0 && rate <= 30) {
    latestResult.inputs.annual_return_rate = rate;
    updateLiveCompareAndCharts();
  }
}

function handleInflationChange(inf) {
  if (latestResult && !Number.isNaN(inf) && inf >= 0 && inf <= 10) {
    latestResult.inputs.inflation_rate = inf;
    const m = latestResult.core_metrics;
    const infFactor = Math.pow(1 + inf / 100, m.years_to_retire);
    m.future_nps_monthly = Math.round(m.nps_monthly * infFactor);
    m.future_target_living = Math.round(latestResult.inputs.target_monthly_living * infFactor);
    m.future_monthly_shortfall = Math.round(m.monthly_shortfall * infFactor);
    document.getElementById("m-future-shortfall").textContent = `물가반영 은퇴시점 월 부족분 ${formatWon(m.future_monthly_shortfall)}`;
    updateLiveCompareAndCharts();
  }
}

function getExtraAssetConfig() {
  const irpBalance = Math.max(0, parseNumberInput(document.getElementById("irp_current_balance")?.value) || 0);
  const irpRateRaw = parseNumberInput(document.getElementById("irp_return_rate")?.value);
  const irpRate = Math.max(0, Number.isNaN(irpRateRaw) ? 4.0 : irpRateRaw);
  const irpYears = Math.max(5, parseNumberInput(document.getElementById("irp_payout_years")?.value) || 15);
  const irpMode = document.querySelector(".irp-mode-btn.active")?.dataset.irpmode || "annuity";

  const privBalance = Math.max(0, parseNumberInput(document.getElementById("private_current_balance")?.value) || 0);
  const insBalance = Math.max(0, parseNumberInput(document.getElementById("insurance_balance")?.value) || 0);
  const privYears = Math.max(5, parseNumberInput(document.getElementById("private_payout_years")?.value) || 20);
  return { irpBalance, irpRate, irpYears, irpMode, privBalance, insBalance, privYears };
}

function handleExtraAssetChange() {
  if (latestResult) {
    updateLiveCompareAndCharts();
  }
}

function getLifeTableInfo(retireAge, gender) {
  const table = window.LIFE_EXPECTANCY_TABLE || {};
  const gMap = table[gender] || table["전체"] || {};
  const raw = gMap[String(retireAge)] ?? gMap[retireAge] ?? 22.15;
  const exactYears = Number(raw) || 22.15;
  const payoutYears = Math.min(40, Math.max(5, Math.round(exactYears)));
  const expectedAge = Math.min(105, Math.max(65, Math.round(retireAge + exactYears)));
  return { exactYears, payoutYears, expectedAge };
}

function getSurvivalProbAtEnd(retireAge, payoutYears, gender) {
  const sTable = window.LIFE_SURVIVORS_TABLE || {};
  const gMap = sTable[gender] || sTable["전체"] || {};
  const lRetire = Number(gMap[String(retireAge)] ?? gMap[retireAge] ?? gMap["65"] ?? 91814);
  const endAge = retireAge + payoutYears;
  if (lRetire <= 0) return { endAge, probPct: 0 };
  if (endAge > 100) return { endAge, probPct: 0 };
  const lEnd = Number(gMap[String(endAge)] ?? gMap[endAge] ?? 0);
  const probPct = Number(((lEnd / lRetire) * 100).toFixed(1));
  return { endAge, probPct };
}

function updatePayoutLifeHints() {
  const retireAge = parseNumberInput(document.getElementById("retirement_age")?.value) || 65;
  const gender = document.getElementById("gender")?.value || "전체";
  const info = getLifeTableInfo(retireAge, gender);

  const pairs = [
    ["irp_payout_years", "irp_sync_life", "irp-life-hint"],
    ["private_payout_years", "private_sync_life", "private-life-hint"],
  ];

  pairs.forEach(([inputId, syncId, hintId]) => {
    const hintEl = document.getElementById(hintId);
    if (!hintEl) return;
    const years = parseNumberInput(document.getElementById(inputId)?.value) || info.payoutYears;
    const isSynced = Boolean(document.getElementById(syncId)?.checked);
    const { endAge, probPct } = getSurvivalProbAtEnd(retireAge, years, gender);
    const endLabel = endAge > 100 ? "100세 초과" : `만 ${endAge}세`;
    hintEl.innerHTML = isSynced
      ? `📊 2024 생명표 기본값 <strong>${info.payoutYears}년</strong> 적용 중 (${info.exactYears.toFixed(1)}년) · ${endLabel} 생존확률 <strong>${probPct}%</strong>`
      : `📊 2024 생명표 기본값 ${info.payoutYears}년 · 현재 ${years}년(${endLabel} 종료) 생존확률 <strong>${probPct}%</strong>`;
  });
}

function syncLifeExpectancyToPayouts(recalc = true) {
  const retireAge = parseNumberInput(document.getElementById("retirement_age")?.value) || 65;
  const gender = document.getElementById("gender")?.value || "전체";
  const info = getLifeTableInfo(retireAge, gender);

  const lifeInp = document.getElementById("life_expectancy_age");
  const lifeDial = document.getElementById("life_expectancy_dial");
  if (lifeInp) setNumericInputValue(lifeInp, info.expectedAge);
  if (lifeDial) lifeDial.value = info.expectedAge;

  const irpSync = document.getElementById("irp_sync_life");
  if (irpSync?.checked) {
    setNumericInputValue(document.getElementById("irp_payout_years"), info.payoutYears);
    const d = document.getElementById("irp_years_dial");
    if (d) d.value = info.payoutYears;
  }

  const privSync = document.getElementById("private_sync_life");
  if (privSync?.checked) {
    setNumericInputValue(document.getElementById("private_payout_years"), info.payoutYears);
    const d = document.getElementById("private_years_dial");
    if (d) d.value = info.payoutYears;
  }

  updatePayoutLifeHints();

  if (recalc) {
    recalculateNpsLive();
  }
}

bindDialPair("current_age_dial", "current_age", null, (v) => `${v}세`);
bindDialPair("retirement_age_dial", "retirement_age", null, (v) => `${v}세`, () => syncLifeExpectancyToPayouts(true));
bindDialPair("life_expectancy_dial", "life_expectancy_age", null, (v) => `${v}세`, () => {
  if (latestResult) updateLiveCompareAndCharts();
});
bindDialPair("inflation_rate_dial", "inflation_rate", null, (v) => `${Number(v).toFixed(1)}%`, handleInflationChange);
bindDialPair("annual_return_dial", "annual_return_rate", null, (v) => `${Number(v).toFixed(1)}%`, handleAnnualReturnChange);
bindDialPair("custom_monthly_dial", "custom_monthly_add", null, (v) => `${v}`, (v) => {
  selectedDepletionMonthlyAdd = v;
  if (latestResult) renderDepletionTabs();
  handleExtraAssetChange();
});
bindDialPair("irp_balance_dial", "irp_current_balance", null, (v) => `${v}`, handleExtraAssetChange);
bindDialPair("irp_return_dial", "irp_return_rate", null, (v) => `${v}`, handleExtraAssetChange);
bindDialPair("irp_years_dial", "irp_payout_years", null, (v) => `${v}`, () => {
  const irpSync = document.getElementById("irp_sync_life");
  if (irpSync) irpSync.checked = false;
  updatePayoutLifeHints();
  handleExtraAssetChange();
});
bindDialPair("private_balance_dial", "private_current_balance", null, (v) => `${v}`, handleExtraAssetChange);
bindDialPair("insurance_balance_dial", "insurance_balance", null, (v) => `${v}`, handleExtraAssetChange);
bindDialPair("private_years_dial", "private_payout_years", null, (v) => `${v}`, () => {
  const privSync = document.getElementById("private_sync_life");
  if (privSync) privSync.checked = false;
  updatePayoutLifeHints();
  handleExtraAssetChange();
});

document.getElementById("gender")?.addEventListener("change", () => syncLifeExpectancyToPayouts(true));
document.getElementById("irp_sync_life")?.addEventListener("change", (e) => {
  if (e.target.checked) {
    syncLifeExpectancyToPayouts(true);
  } else {
    updatePayoutLifeHints();
  }
});
document.getElementById("private_sync_life")?.addEventListener("change", (e) => {
  if (e.target.checked) {
    syncLifeExpectancyToPayouts(true);
  } else {
    updatePayoutLifeHints();
  }
});

syncLifeExpectancyToPayouts(false);

// 물가상승률 반영 토글 스위치
const inflationToggle = document.getElementById("inflation_toggle");
const inflationControls = document.getElementById("inflation_controls");
if (inflationToggle && inflationControls) {
  inflationToggle.addEventListener("change", () => {
    const enabled = inflationToggle.checked;
    inflationControls.classList.toggle("hidden", !enabled);
    const rateInput = document.getElementById("inflation_rate");
    const rateDial = document.getElementById("inflation_rate_dial");
    if (!enabled) {
      rateInput.dataset.prevRate = rateInput.value;
      setNumericInputValue(rateInput, 0);
      rateDial.value = 0;
      handleInflationChange(0);
    } else {
      const restored = parseNumberInput(rateInput.dataset.prevRate || 2.0) || 2.0;
      setNumericInputValue(rateInput, restored);
      rateDial.value = restored;
      handleInflationChange(restored);
    }
  });
}

// 퇴직연금 수령방식 버튼 (연금수령 / 일시금)
document.querySelectorAll(".irp-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".irp-mode-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    handleExtraAssetChange();
  });
});

const NPS_A_VALUE_2026 = 3089062;
const NPS_STATUTORY_COEFF = 1.29; // 국민연금법 제51조 (2026년 개정 소득대체율 43% 기준)
const NPS_B_MIN = 390000;
const NPS_B_MAX = 6370000;

const npsMonthsSlider = document.getElementById("nps_months_slider");
const npsMonthsInput = document.getElementById("nps_months_input");
const npsMonthsDisplay = document.getElementById("nps-months-display");
const pensionTypeInput = document.getElementById("pension_type");
const avgIncomeInput = document.getElementById("avg_monthly_income");
const avgIncomeDial = document.getElementById("avg_income_dial");
const npsAmountBadge = document.getElementById("nps-amount-badge");

const npsActualSelect = document.getElementById("nps_actual_type_select");
const npsActualBox = document.getElementById("nps-actual-box");
const npsFormulaFields = document.getElementById("nps-formula-fields");
const npsActualMeta = document.getElementById("nps-actual-type-meta");

function getActualTypeMeta(typeName) {
  const allTypes = latestResult?.demographic_insights?.nps_benchmark?.all_types;
  if (allTypes) {
    const found = allTypes.find((t) => t.name === typeName);
    if (found) return found;
  }
  const opt = Array.from(npsActualSelect?.options || []).find((o) => o.value === typeName);
  if (opt) {
    return {
      name: opt.value,
      avg_monthly: Number(opt.dataset.avg || 0),
      recipients: Number(opt.dataset.recipients || 0),
      share_pct: Number(opt.dataset.share || 0),
      growth_pct: Number(opt.dataset.growth || 0),
    };
  }
  return { name: "완전노령연금", avg_monthly: 1110000, recipients: 0, share_pct: 0, growth_pct: 0 };
}

function updateActualTypeMetaUI() {
  if (!npsActualSelect || !npsActualMeta) return;
  const info = getActualTypeMeta(npsActualSelect.value);
  const manCnt = Math.round(info.recipients / 10000).toLocaleString("ko-KR");
  const sign = info.growth_pct >= 0 ? "+" : "";
  npsActualMeta.textContent = `수급자 ${manCnt}만 명(${info.share_pct}%) · 1년 증감 ${sign}${info.growth_pct}% · 월평균 ${formatWon(info.avg_monthly)}`;
}

function setNpsCalcMode(mode, syncOnly = false) {
  npsCalcMode = mode === "actual" ? "actual" : "formula";
  document.querySelectorAll(".nps-calc-mode-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.npscalc === npsCalcMode);
  });
  if (npsActualBox) npsActualBox.classList.toggle("hidden", npsCalcMode !== "actual");
  if (npsFormulaFields) npsFormulaFields.classList.toggle("hidden", npsCalcMode === "actual");
  updateActualTypeMetaUI();
  if (!syncOnly) recalculateNpsLive();
}

document.querySelectorAll(".nps-calc-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => setNpsCalcMode(btn.dataset.npscalc));
});

if (npsActualSelect) {
  npsActualSelect.addEventListener("change", () => {
    updateActualTypeMetaUI();
    if (npsCalcMode === "actual") recalculateNpsLive();
  });
  updateActualTypeMetaUI();
}

const npsTypesHelpBtn = document.getElementById("nps-types-help-btn");
const npsTypesHelpPopover = document.getElementById("nps-types-help-popover");
const npsTypesHelpClose = document.getElementById("nps-types-help-close");

function toggleNpsTypesHelp(forceOpen = null) {
  if (!npsTypesHelpBtn || !npsTypesHelpPopover) return;
  const isHidden = npsTypesHelpPopover.classList.contains("hidden");
  const willOpen = forceOpen !== null ? forceOpen : isHidden;
  npsTypesHelpPopover.classList.toggle("hidden", !willOpen);
  npsTypesHelpBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
}

npsTypesHelpBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleNpsTypesHelp();
});
npsTypesHelpClose?.addEventListener("click", () => toggleNpsTypesHelp(false));
document.addEventListener("click", (e) => {
  if (npsTypesHelpPopover && !npsTypesHelpPopover.classList.contains("hidden")) {
    if (!e.target.closest("#nps-types-help-popover") && !e.target.closest("#nps-types-help-btn")) {
      toggleNpsTypesHelp(false);
    }
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") toggleNpsTypesHelp(false);
});

function getNpsFormulaParams() {
  const bParsed = parseNumberInput(avgIncomeInput?.value);
  const bRaw = Math.max(0, Number.isNaN(bParsed) ? 3500000 : bParsed);
  const bVal = Math.min(NPS_B_MAX, Math.max(NPS_B_MIN, bRaw));
  const months = Math.min(480, Math.max(120, parseNumberInput(npsMonthsInput?.value) || 240));
  const years = months / 12;
  const baseRetireAge = parseNumberInput(document.getElementById("retirement_age")?.value) || 65;
  const curAge = parseNumberInput(document.getElementById("current_age")?.value) || 28;
  const retireAge = Math.max(curAge + 1, baseRetireAge);
  const mode = document.querySelector(".receive-mode-btn.active")?.dataset.mode || "normal";

  let payRate = 1.0;
  if (months >= 240) {
    payRate = 1.0 + 0.05 * ((months - 240) / 12);
  } else {
    payRate = 0.5 + 0.05 * (Math.max(0, months - 120) / 12);
  }

  let modeFactor = 1.0;
  let npsStartAge = 65;
  let shiftYears = 0;
  if (mode === "early") {
    shiftYears = retireAge < 65 ? Math.min(5, Math.max(1, 65 - retireAge)) : 5;
    modeFactor = 1.0 - 0.06 * shiftYears;
    npsStartAge = 65 - shiftYears;
  } else if (mode === "deferred") {
    shiftYears = retireAge > 65 ? Math.min(5, retireAge - 65) : 5;
    modeFactor = 1.0 + 0.072 * shiftYears;
    npsStartAge = 65 + shiftYears;
  }

  let selectedType = pensionTypeInput?.value || "완전노령연금";
  const annualBasic = NPS_STATUTORY_COEFF * (NPS_A_VALUE_2026 + bVal) * payRate;
  let npsMonthly = Math.round((annualBasic / 12) * modeFactor);

  if (npsCalcMode === "actual" && npsActualSelect) {
    selectedType = npsActualSelect.value;
    const actualInfo = getActualTypeMeta(selectedType);
    npsMonthly = actualInfo.avg_monthly;
    npsStartAge = selectedType.includes("조기") ? 60 : 65;
  }

  return { bRaw, bVal, months, years, payRate, mode, modeFactor, shiftYears, npsStartAge, npsMonthly, selectedType, retireAge };
}

function recalculateNpsLive() {
  const { bVal, npsMonthly } = getNpsFormulaParams();
  document.querySelectorAll(".income-preset-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.income) === bVal);
  });

  if (latestResult) {
    const m = latestResult.core_metrics;
    m.nps_monthly = npsMonthly;
    const target = latestResult.inputs.target_monthly_living;
    m.nps_coverage_pct = Number(((npsMonthly / target) * 100).toFixed(1));
    m.monthly_shortfall = Math.max(0, target - npsMonthly);
    m.total_shortfall_today = Math.round(m.monthly_shortfall * m.retire_months);
    const infFactor = Math.pow(1 + latestResult.inputs.inflation_rate / 100, m.years_to_retire);
    m.future_nps_monthly = Math.round(npsMonthly * infFactor);
    m.future_monthly_shortfall = Math.round(m.monthly_shortfall * infFactor);

    document.getElementById("m-nps-coverage").textContent = `${m.nps_coverage_pct}%`;
    document.getElementById("m-monthly-shortfall").textContent =
      `${formatWon(target)} - ${formatWon(npsMonthly)} = ${formatWon(m.monthly_shortfall)} 부족`;
    document.getElementById("m-total-shortfall").textContent = formatWon(m.total_shortfall_today);
    document.getElementById("m-future-shortfall").textContent =
      `${formatWon(m.monthly_shortfall)} × ${m.retire_months}개월 = ${formatWon(m.total_shortfall_today)}`;
    updateLiveCompareAndCharts();
  }
}

bindDialPair("avg_income_dial", "avg_monthly_income", null, (v) => `${v}`, recalculateNpsLive);

document.querySelectorAll(".income-preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const val = Number(btn.dataset.income);
    if (avgIncomeInput) setNumericInputValue(avgIncomeInput, val);
    if (avgIncomeDial) avgIncomeDial.value = Math.min(7000000, val);
    recalculateNpsLive();
  });
});

function syncNpsMonths(months) {
  const clamped = Math.min(480, Math.max(120, parseNumberInput(months) || 240));
  if (npsMonthsSlider) npsMonthsSlider.value = clamped;
  if (npsMonthsInput) setNumericInputValue(npsMonthsInput, clamped);
  if (npsMonthsDisplay) npsMonthsDisplay.textContent = `${Math.round(clamped / 12)}년 가입`;
  const activeMode = document.querySelector(".receive-mode-btn.active")?.dataset.mode || "normal";
  if (pensionTypeInput) {
    pensionTypeInput.value = activeMode === "early"
      ? "조기노령연금"
      : (clamped >= 240 ? "완전노령연금" : "감액노령연금");
  }
  recalculateNpsLive();
}

if (npsMonthsSlider) npsMonthsSlider.addEventListener("input", () => syncNpsMonths(npsMonthsSlider.value));
if (npsMonthsInput) npsMonthsInput.addEventListener("input", () => syncNpsMonths(npsMonthsInput.value));

document.querySelectorAll(".receive-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".receive-mode-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const modeLabel = btn.dataset.mode === "early" ? "조기수령 (-30%)" : btn.dataset.mode === "deferred" ? "연기수령 (+36%)" : "정상수령";
    if (npsAmountBadge) npsAmountBadge.textContent = modeLabel;
    if (pensionTypeInput) {
      const months = Number(npsMonthsSlider?.value || 240);
      pensionTypeInput.value = btn.dataset.mode === "early"
        ? "조기노령연금"
        : (months >= 240 ? "완전노령연금" : "감액노령연금");
    }
    recalculateNpsLive();
  });
});

const resetFormBtn = document.getElementById("reset-form-btn");
if (resetFormBtn) {
  resetFormBtn.addEventListener("click", () => {
    const resetPairs = [
      ["current_age", "current_age_dial", 28],
      ["retirement_age", "retirement_age_dial", 65],
      ["life_expectancy_age", "life_expectancy_dial", 87],
      ["inflation_rate", "inflation_rate_dial", 2.0],
      ["annual_return_rate", "annual_return_dial", 4.5],
      ["custom_monthly_add", "custom_monthly_dial", 300000],
      ["irp_current_balance", "irp_balance_dial", 0],
      ["irp_return_rate", "irp_return_dial", 4.0],
      ["irp_payout_years", "irp_years_dial", 15],
      ["private_current_balance", "private_balance_dial", 0],
      ["insurance_balance", "insurance_balance_dial", 0],
      ["private_payout_years", "private_years_dial", 20],
    ];
    resetPairs.forEach(([inputId, dialId, val]) => {
      const inp = document.getElementById(inputId);
      const dial = document.getElementById(dialId);
      if (inp) setNumericInputValue(inp, val);
      if (dial) dial.value = val;
    });
    document.getElementById("gender").value = "전체";
    document.getElementById("pension_type").value = "완전노령연금";
    if (inflationToggle) {
      inflationToggle.checked = true;
      inflationControls.classList.remove("hidden");
    }
    syncNpsMonths(240);
    syncLivingCostUI(2500000, "preset");
    document.querySelectorAll(".rate-preset-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.rate) === 4.5);
    });
  });
}

// 수익률 프리셋 버튼
const annualReturnInput = document.getElementById("annual_return_rate");

document.querySelectorAll(".rate-preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".rate-preset-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    setNumericInputValue(annualReturnInput, btn.dataset.rate);
    document.getElementById("annual_return_dial").value = btn.dataset.rate;
    handleAnnualReturnChange(Number(btn.dataset.rate));
  });
});

// 생활비 프리셋 버튼
document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    syncLivingCostUI(btn.dataset.target, "preset");
  });
});

// ---------------------------------------------------------------------------
// 4. 유틸리티 및 렌더링
// ---------------------------------------------------------------------------
function formatWon(num) {
  return `${Math.round(num).toLocaleString("ko-KR")}원`;
}

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove("hidden");
}

function clearError() {
  errorBox.textContent = "";
  errorBox.classList.add("hidden");
}

const APP_USAGE_TIPS = [
  "🌙 우측 상단의 다크 모드를 이용해 눈의 피로를 줄여 보세요!",
  "🤖 화면 맨 아래 'AI 질문창' 바를 클릭하거나 위로 드래그하면 연금 계산·원자료 궁금증을 바로 물어볼 수 있어요.",
  "💾 나만의 시뮬레이션 설정을 최대 5개까지 저장해 두고 버튼 한 번으로 불러와 비교할 수 있습니다.",
  "📊 'CSV 실제 평균값 사용'을 켜면 국민연금공단 실제 성별·연령대별 평균 가입기간과 기준소득월액이 자동 적용됩니다.",
  "🧬 은퇴·기대수명 연동 버튼을 누르면 통계청 생명표 기준 예상 수령기간이 퇴직·개인연금에 자동 반영됩니다.",
  "🔍 각 입력칸 옆 'ⓘ 계산 근거'를 누르면 해당 항목의 계산식과 원자료 출처를 바로 확인할 수 있어요.",
  "📚 좌측 상단 '☰ 메뉴 → 원자료 인사이트'에서 시뮬레이션에 쓰인 통계와 출처 해설을 한눈에 볼 수 있습니다.",
  "💡 실질가치·명목가치 전환 버튼으로 물가상승이 반영된 오늘의 구매력을 확인해 보세요.",
  "🔗 상단 바로가기(Alt+1, Alt+2)로 국민연금공단·통계청 원자료를 바로 열 수 있습니다.",
  "✨ 로고 옆 '!' 느낌표를 눌러 숨겨진 제작진 비하인드 스토리도 구경해 보세요!",
];
let tipIntervalId = null;
let tipIndex = 0;

function setLoading(loading) {
  isSubmitting = loading;
  submitBtn.disabled = loading;
  btnText.textContent = loading ? "원자료 계산 및 AI 분석 중..." : "원자료 기반 시뮬레이션 실행";
  spinner.classList.toggle("hidden", !loading);
  loadingIndicator.classList.toggle("hidden", !loading);
  loadingOverlay.classList.toggle("hidden", !loading);

  if (loading) {
    tipIndex = Math.floor(Math.random() * APP_USAGE_TIPS.length);
    loadingTipText.textContent = APP_USAGE_TIPS[tipIndex];
    if (tipIntervalId) clearInterval(tipIntervalId);
    tipIntervalId = setInterval(() => {
      tipIndex = (tipIndex + 1) % APP_USAGE_TIPS.length;
      loadingTipText.style.animation = "none";
      void loadingTipText.offsetWidth; // reflow to restart fade
      loadingTipText.style.animation = "";
      loadingTipText.textContent = APP_USAGE_TIPS[tipIndex];
    }, 10000);
  } else if (tipIntervalId) {
    clearInterval(tipIntervalId);
    tipIntervalId = null;
  }
}

function validateFrontend(data) {
  if (Number.isNaN(data.current_age) || data.current_age < 18 || data.current_age > 75) {
    return "현재 나이는 만 18세 이상 75세 이하로 입력해 주세요.";
  }
  if (Number.isNaN(data.retirement_age) || data.retirement_age <= data.current_age || data.retirement_age > 80) {
    return "은퇴 희망 나이는 현재 나이보다 크고 80세 이하로 입력해 주세요.";
  }
  if (Number.isNaN(data.target_monthly_living) || data.target_monthly_living < 500000 || data.target_monthly_living > 30000000) {
    return "희망 노후 월 생활비는 50만 원 이상 3,000만 원 이하로 입력해 주세요.";
  }
  if (Number.isNaN(data.annual_return_rate) || data.annual_return_rate < 0 || data.annual_return_rate > 30) {
    return "개인연금 예상 연 수익률은 0% 이상 30% 이하로 입력해 주세요.";
  }
  if (Number.isNaN(data.inflation_rate) || data.inflation_rate < 0 || data.inflation_rate > 10) {
    return "예상 물가상승률은 0% 이상 10% 이하로 입력해 주세요.";
  }
  return null;
}

function calcClientScenario(monthlyAdd) {
  const p = latestResult.inputs;
  const m = latestResult.core_metrics;
  const extra = getExtraAssetConfig();
  const npsF = getNpsFormulaParams();
  const npsReal = npsF.npsMonthly;
  const effYearsToRetire = Math.max(1, npsF.retireAge - p.current_age);

  const inf = p.inflation_rate / 100;
  const infFactor = Math.pow(1 + inf, effYearsToRetire);
  const npsNom = Math.round(npsReal * infFactor);
  const futureTarget = Math.round(p.target_monthly_living * infFactor);

  const accumMonths = effYearsToRetire * 12;
  const rAcc = (p.annual_return_rate / 100) / 12;
  const rIrp = (extra.irpRate / 100) / 12;
  const payoutNomM = 0.025 / 12;
  const payoutRealM = (((1 + 0.025) / (1 + inf)) - 1) / 12;

  // 1) 개인연금 (연금저축 적립금 + 연금보험 적립금 + 월 추가 납입)
  let privNest = (extra.privBalance + extra.insBalance) * Math.pow(1 + rAcc, accumMonths);
  if (monthlyAdd > 0) {
    privNest += rAcc > 0
      ? monthlyAdd * ((Math.pow(1 + rAcc, accumMonths) - 1) / rAcc)
      : monthlyAdd * accumMonths;
  }
  privNest = Math.round(privNest);

  // 2) 퇴직연금 (IRP 현재 적립금 복리)
  const irpNest = extra.irpMode === "lumpsum" ? 0 : Math.round(extra.irpBalance * Math.pow(1 + rIrp, accumMonths));

  const privMonths = extra.privYears * 12;
  const irpMonths = extra.irpYears * 12;

  const calcMonthly = (nest, months, rateM) => {
    if (nest <= 0 || months <= 0) return 0;
    const gross = Math.abs(rateM) > 1e-9
      ? nest * (rateM / (1 - Math.pow(1 + rateM, -months)))
      : nest / months;
    return Math.round(gross * 0.945);
  };

  const privNomOnly = calcMonthly(privNest, privMonths, payoutNomM);
  const privRealOnly = calcMonthly(Math.round(privNest / infFactor), privMonths, payoutRealM);
  const irpNomOnly = calcMonthly(irpNest, irpMonths, payoutNomM);
  const irpRealOnly = calcMonthly(Math.round(irpNest / infFactor), irpMonths, payoutRealM);

  const privNom = privNomOnly + irpNomOnly;
  const privReal = privRealOnly + irpRealOnly;

  const totalNom = npsNom + privNom;
  const totalReal = npsReal + privReal;
  return {
    label: `내 슬라이더 (월 ${(monthlyAdd / 10000).toLocaleString("ko-KR")}만)`,
    isCustom: true,
    monthly_add: monthlyAdd,
    private_monthly_fixed: privNom,
    real_private_monthly: privReal,
    priv_nest_nom: privNest,
    priv_nest_real: Math.round(privNest / infFactor),
    irp_nest_nom: irpNest,
    irp_nest_real: Math.round(irpNest / infFactor),
    priv_only_nom: privNomOnly,
    priv_only_real: privRealOnly,
    irp_only_nom: irpNomOnly,
    irp_only_real: irpRealOnly,
    total_monthly_cashflow: totalNom,
    real_total_cashflow: totalReal,
    coverage_pct: futureTarget > 0 ? Number(((totalNom / futureTarget) * 100).toFixed(1)) : 0,
    real_coverage_pct: Number(((totalReal / p.target_monthly_living) * 100).toFixed(1)),
  };
}

function updateLiveCompareAndCharts() {
  if (!latestResult) return;
  const p = latestResult.inputs;
  const m = latestResult.core_metrics;
  const infFactor = Math.pow(1 + p.inflation_rate / 100, m.years_to_retire);
  const npsReal = m.nps_monthly;
  const npsNom = Math.round(npsReal * infFactor);
  const npsDisplay = valueMode === "real" ? npsReal : npsNom;
  const targetDisplay = valueMode === "real" ? p.target_monthly_living : Math.round(p.target_monthly_living * infFactor);

  // 상단 국민연금 카드도 가치 기준에 맞춰 물가연동 표시 + 계산식
  document.getElementById("m-nps-monthly").textContent = formatWon(npsDisplay);
  document.getElementById("m-nps-type").textContent = valueMode === "real"
    ? `${p.pension_type} · 원자료 ${formatWon(npsReal)} (물가 ${p.inflation_rate}% 시 ${formatManWon(npsNom)})`
    : `${formatWon(npsReal)} × (1+${p.inflation_rate}%)^${m.years_to_retire}년 = ${formatWon(npsNom)}`;

  const sliderVal = getPrivateMonthlyAdd();
  const customSc = calcClientScenario(sliderVal);

  const privDisplay = valueMode === "real" ? customSc.real_private_monthly : customSc.private_monthly_fixed;

  // 오른쪽 상단 히어로 요약 카드 & 3대 연금 카드(주택연금 제외) 업데이트 + 계산식 표시
  const extraCfg = getExtraAssetConfig();
  const npsF = getNpsFormulaParams();
  const npsStartAge = npsF.npsStartAge;
  const retireAge = npsF.retireAge;
  const baseLifeAge = parseNumberInput(document.getElementById("life_expectancy_age")?.value) || Math.round(retireAge + m.life_expectancy_years);
  const endAge = Math.max(retireAge + 1, baseLifeAge);
  const effLifeExp = Math.max(1, endAge - retireAge);
  const retireImmediateMonthly = retireAge < npsStartAge ? privDisplay : (npsDisplay + privDisplay);
  const npsMonths = Math.max(0, endAge - Math.max(retireAge, npsStartAge)) * 12;
  const irpMonthly = valueMode === "real" ? customSc.irp_only_real : customSc.irp_only_nom;
  const pensionSavingsMonthly = valueMode === "real" ? customSc.priv_only_real : customSc.priv_only_nom;
  const maxAliveMonths = Math.max(0, endAge - retireAge) * 12;
  const irpMonths = extraCfg.irpMode === "lumpsum" ? 0 : Math.min(maxAliveMonths, extraCfg.irpYears * 12);
  const privMonths = Math.min(maxAliveMonths, extraCfg.privYears * 12);
  const lifetimeTotal = (npsDisplay * npsMonths) + (irpMonthly * irpMonths) + (pensionSavingsMonthly * privMonths);

  document.getElementById("hero-retire-monthly").textContent = formatManWon(retireImmediateMonthly);
  document.getElementById("hero-retire-sub").textContent = retireAge < npsStartAge
    ? `${retireAge}세 시점 = 개인·퇴직 ${formatManWon(privDisplay)} (국민연금 ${npsStartAge}세 개시)`
    : `${retireAge}세 시점 = 국민 ${formatManWon(npsDisplay)} + 개인·퇴직 ${formatManWon(privDisplay)}`;
  document.getElementById("hero-lifetime-total").textContent = `${(lifetimeTotal / 100000000).toFixed(1)}억 원`;
  document.getElementById("hero-lifetime-sub").textContent =
    `국민(${formatManWon(npsDisplay)}×${npsMonths}월) + 퇴직·개인(${formatManWon(irpMonthly)}×${irpMonths}월 + ${formatManWon(pensionSavingsMonthly)}×${privMonths}월)`;

  const gapYears = Math.max(0, npsStartAge - retireAge);
  const gapTitleEl = document.getElementById("hero-gap-title");
  const gapDescEl = document.getElementById("hero-gap-desc");
  if (gapYears > 0) {
    const gapDeficit = Math.max(0, targetDisplay - privDisplay) * gapYears * 12;
    gapTitleEl.textContent = `⚠️ 소득공백기 ${gapYears}년 발생`;
    gapDescEl.textContent = `(${formatManWon(targetDisplay)} - ${formatManWon(privDisplay)}) × ${gapYears}년 × 12개월 = 부족 약 ${(gapDeficit / 100000000).toFixed(1)}억 원`;
  } else {
    gapTitleEl.textContent = `✅ 소득공백기 없음 (${retireAge}세 은퇴 · 국민연금 동시 개시)`;
    gapDescEl.textContent = `은퇴 직후(${retireAge}세)부터 국민연금 + 개인연금 동시 수령 (기대여명 ${m.life_expectancy_years}년)`;
  }

  // 3대 연금 카드: 국민연금법 제51조 범용 기본연금액 산식 표시
  const modeStr = npsF.modeFactor !== 1 ? ` × ${npsF.modeFactor.toFixed(3)}` : "";
  const modeKorean = npsF.mode === "early"
    ? `${npsF.shiftYears}년 조기수령(-${npsF.shiftYears * 6}%)`
    : npsF.mode === "deferred"
      ? `${npsF.shiftYears}년 연기수령(+${(npsF.shiftYears * 7.2).toFixed(1)}%)`
      : "정상수령";

  document.getElementById("pillar-nps-val").textContent = formatManWon(npsDisplay);
  if (npsCalcMode === "actual") {
    document.getElementById("pillar-nps-sub").textContent =
      `${npsStartAge}세 개시 · ${npsF.selectedType} (원자료)`;
  } else {
    document.getElementById("pillar-nps-sub").textContent = valueMode === "real"
      ? `${npsStartAge}세 개시 · ${modeKorean}`
      : `${npsStartAge}세 개시 · 물가 ${p.inflation_rate}% 연동`;
  }

  const benchEl = document.getElementById("pillar-nps-benchmark");
  const bench = latestResult.demographic_insights?.nps_benchmark;
  if (benchEl && bench) {
    if (npsCalcMode === "actual") {
      const info = getActualTypeMeta(npsF.selectedType);
      const sign = info.growth_pct >= 0 ? "+" : "";
      benchEl.textContent = `수급자 ${Math.round(info.recipients / 10000).toLocaleString("ko-KR")}만명(${info.share_pct}%) · 1년 ${sign}${info.growth_pct}%`;
    } else {
      const refAvg = bench.full_type_avg || bench.overall_avg;
      const ratioPct = refAvg > 0 ? Math.round((npsReal / refAvg) * 100) : 0;
      benchEl.textContent = `실제 완전노령 평균(${formatManWon(refAvg)})의 ${ratioPct}%`;
    }
  }

  const privLifeSub = document.getElementById("pillar-priv-life-sub");
  const lon = latestResult.demographic_insights?.longevity;
  if (privLifeSub && lon) {
    privLifeSub.textContent = lon.life_monthly_real > 0
      ? `생명표 종신형 환산 시 월 ${formatManWon(lon.life_monthly_real)}`
      : "생명표 종신형 비교 가능";
  }

  const npsDetail = document.getElementById("pillar-nps-detail");
  if (npsDetail) {
    if (npsCalcMode === "actual") {
      const info = getActualTypeMeta(npsF.selectedType);
      const manCnt = Math.round(info.recipients / 10000).toLocaleString("ko-KR");
      const sign = (info.growth_pct || 0) >= 0 ? "+" : "";
      const actualEq = valueMode === "real"
        ? `${npsF.selectedType} 원자료 월평균 ${formatWon(info.avg_monthly)}`
        : `${formatWon(npsReal)} × (1+${p.inflation_rate}%)^${m.years_to_retire}년 = ${formatWon(npsNom)}`;
      npsDetail.innerHTML = `
        <p><b>출처:</b> ${latestResult.verification?.nps_source || "국민연금공단 노령종류별 지급현황"} (${latestResult.verification?.nps_latest_period || "최신월"} 기준)</p>
        <code>${actualEq}</code>
        <p>별도 산식 계산 없이 실제 수급자 <strong>${manCnt}만 명(${info.share_pct}%)</strong>의 통계 평균값(1년 증감 ${sign}${info.growth_pct}%)을 그대로 반영했어요.</p>
      `;
    } else {
      const payLabel = npsF.months >= 240
        ? `(1 + 0.05×${(npsF.years - 20).toFixed(1)}년)`
        : `(0.5 + 0.05×${Math.max(0, npsF.years - 10).toFixed(1)}년)`;
      const baseEq = `1.29 × (A ${formatManWon(NPS_A_VALUE_2026)} + B ${formatManWon(npsF.bVal)}) × ${payLabel} ÷ 12${modeStr} = ${formatWon(npsReal)}`;
      npsDetail.innerHTML = `
        <p><b>출처:</b> 국민연금법 제51조 기본연금액 산식 (2026년 개정 소득대체율 43%·계수 1.29, B값 상하한 39만~637만 적용)</p>
        <code>${valueMode === "real" ? baseEq : `${formatWon(npsReal)} × (1+${p.inflation_rate}%)^${m.years_to_retire}년 = ${formatWon(npsNom)}`}</code>
        <p>2026년 개정 기준 계수 1.29에 (A+B)와 가입기간 지급률(${(npsF.payRate * 100).toFixed(0)}%)을 곱하고 12개월로 나눈 법정 산식이에요.</p>
      `;
    }
  }

  const irpNestDisp = valueMode === "real" ? customSc.irp_nest_real : customSc.irp_nest_nom;
  document.getElementById("pillar-irp-val").textContent = formatManWon(irpMonthly);
  document.getElementById("pillar-irp-sub").textContent = extraCfg.irpMode === "lumpsum"
    ? "일시금 수령 선택"
    : (irpMonthly > 0 ? `${extraCfg.irpYears}년 분할 수령` : "적립금 0원 (퇴직연금 탭 입력)");

  const irpDetail = document.getElementById("pillar-irp-detail");
  if (irpDetail) {
    if (extraCfg.irpMode === "lumpsum") {
      irpDetail.innerHTML = `<p><b>출처:</b> 퇴직연금 탭 설정</p><p>일시금 수령을 선택해 매달 받는 연금액은 0원으로 계산됩니다.</p>`;
    } else if (irpMonthly > 0) {
      irpDetail.innerHTML = `
        <p><b>출처:</b> 입력한 IRP 적립금 월복리 적립 + 연 2.5% 안정 운용 균등 인출(연금소득세 5.5% 차감)</p>
        <code>${formatManWon(extraCfg.irpBalance)} × 연 ${extraCfg.irpRate}% 복리(${m.years_to_retire}년) = ${formatManWon(irpNestDisp)} → ${extraCfg.irpYears}년 분할 × 94.5% = ${formatManWon(irpMonthly)}/월</code>
        <p>은퇴 시점까지 불어난 돈을 수령기간 동안 매달 나누어 받고 세금(5.5%)을 뺀 금액이에요.</p>
      `;
    } else {
      irpDetail.innerHTML = `<p><b>안내:</b> 퇴직연금 탭에서 현재 적립금(DB+DC+IRP)을 입력하면 자동 계산됩니다.</p>`;
    }
  }

  const privInitTotal = extraCfg.privBalance + extraCfg.insBalance;
  const privNestDisp = valueMode === "real" ? customSc.priv_nest_real : customSc.priv_nest_nom;
  document.getElementById("pillar-priv-val").textContent = formatManWon(pensionSavingsMonthly);
  document.getElementById("pillar-priv-sub").textContent = pensionSavingsMonthly > 0
    ? `${extraCfg.privYears}년 분할 수령`
    : "미사용 (개인연금 탭 입력)";

  const privDetail = document.getElementById("pillar-priv-detail");
  if (privDetail) {
    if (pensionSavingsMonthly > 0) {
      privDetail.innerHTML = `
        <p><b>출처:</b> 개인연금 탭 적립금·납입액 월복리 + 연 2.5% 안정 운용 인출(연금소득세 5.5% 차감)</p>
        <code>(원금 ${formatManWon(privInitTotal)} + 월 ${formatManWon(sliderVal)}×${m.years_to_retire * 12}개월, 연 ${p.annual_return_rate}%) = ${formatManWon(privNestDisp)} → ${extraCfg.privYears}년 분할 × 94.5% = ${formatManWon(pensionSavingsMonthly)}/월</code>
        <p>기존 적립금과 매달 넣는 돈이 복리로 불어난 뒤, 은퇴 후 매달 세후로 받는 금액이에요.</p>
      `;
    } else {
      privDetail.innerHTML = `<p><b>안내:</b> 개인연금 탭에서 적립금이나 월 추가 납입액을 입력하면 자동 계산됩니다.</p>`;
    }
  }

  const npsOnlyRaw = latestResult.scenarios.find((s) => s.monthly_add === 0) || calcClientScenario(0);
  const npsOnlySc = { ...npsOnlyRaw, label: "국민연금 단독", isCustom: false };
  const extraScenarios = latestResult.scenarios
    .filter((s) => s.monthly_add > 0 && s.monthly_add !== sliderVal)
    .map((s) => ({ ...s, ...calcClientScenario(s.monthly_add), label: s.label, isCustom: false }));

  const compareList = [npsOnlySc, customSc, ...extraScenarios];
  renderTimelineChart(customSc, npsDisplay, npsStartAge, targetDisplay);
  renderPensionGuide();
}

function renderTimelineChart(customSc, npsDisplay, npsStartAge, targetDisplay) {
  const svg = document.getElementById("timeline-svg");
  if (!svg || !latestResult) return;

  const p = latestResult.inputs;
  const extra = getExtraAssetConfig();
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";

  const irpMonthly = valueMode === "real" ? customSc.irp_only_real : customSc.irp_only_nom;
  const privMonthly = valueMode === "real" ? customSc.priv_only_real : customSc.priv_only_nom;

  const effRetireAge = getNpsFormulaParams().retireAge;
  const startAge = Math.min(effRetireAge, npsStartAge);
  const lifeAgeInput = parseNumberInput(document.getElementById("life_expectancy_age")?.value) || Math.round(effRetireAge + latestResult.core_metrics.life_expectancy_years);
  const endAge = Math.max(startAge + 1, lifeAgeInput);

  const timeline = [];
  for (let age = startAge; age <= endAge; age++) {
    const nps = age >= npsStartAge ? npsDisplay : 0;
    const irp = (extra.irpMode !== "lumpsum" && age >= effRetireAge && age < effRetireAge + extra.irpYears) ? irpMonthly : 0;
    const priv = (age >= effRetireAge && age < effRetireAge + extra.privYears) ? privMonthly : 0;
    timeline.push({ age, nps, irp, priv, total: nps + irp + priv });
  }

  const maxVal = Math.max(1_000_000, targetDisplay || 0, ...timeline.map((t) => t.total)) * 1.12;
  const W = 740;
  const H = 280;
  const padL = 60;
  const padR = 24;
  const padT = 20;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xPos = (age) => padL + ((age - startAge) / Math.max(1, endAge - startAge)) * plotW;
  const yPos = (val) => padT + ((maxVal - val) / maxVal) * plotH;

  const gridColor = isDark ? "#2b3a55" : "#e2e8f0";
  const axisTextColor = isDark ? "#94a3b8" : "#64748b";
  const totalColor = isDark ? "#f8fafc" : "#0f172a";

  const yTicks = [0, maxVal * 0.25, maxVal * 0.5, maxVal * 0.75, maxVal];
  const gridLines = yTicks
    .map((v) => {
      const y = yPos(v).toFixed(1);
      const label = v === 0 ? "0" : `${Math.round(v / 10000).toLocaleString("ko-KR")}만`;
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${gridColor}" stroke-width="1" />
        <text x="${padL - 8}" y="${Number(y) + 4}" fill="${axisTextColor}" font-size="11" text-anchor="end">${label}</text>
      `;
    })
    .join("");

  const xLabels = [];
  for (let a = startAge; a <= endAge; a += 5) {
    xLabels.push(`<text x="${xPos(a).toFixed(1)}" y="${H - 10}" fill="${axisTextColor}" font-size="11" text-anchor="middle">${a}세</text>`);
  }

  const makePath = (key) => "M " + timeline.map((pt) => `${xPos(pt.age).toFixed(1)},${yPos(pt[key]).toFixed(1)}`).join(" L ");

  // 범례에 각 그래프의 월 수령액 표시
  const peakTotal = Math.max(...timeline.map((t) => t.total));
  const setLeg = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val > 0 ? `(${formatManWon(val)})` : "(0원)";
  };
  setLeg("tl-leg-total", peakTotal);
  setLeg("tl-leg-nps", npsDisplay);
  setLeg("tl-leg-irp", extra.irpMode === "lumpsum" ? 0 : irpMonthly);
  setLeg("tl-leg-priv", privMonthly);
  setLeg("tl-leg-target", targetDisplay);

  // 희망 노후 생활비 기준선 (합계액에 포함되지 않음)
  const targetYNum = yPos(targetDisplay);
  const targetY = targetYNum.toFixed(1);
  const targetLineSvg = `
    <line x1="${padL}" y1="${targetY}" x2="${W - padR}" y2="${targetY}" stroke="#ef4444" stroke-width="2" stroke-dasharray="7 4" />
    <text x="${W - padR - 4}" y="${(targetYNum - 6).toFixed(1)}" fill="#ef4444" font-size="11" font-weight="800" text-anchor="end">희망 생활비 ${Math.round(targetDisplay / 10000).toLocaleString("ko-KR")}만</text>
  `;

  // 전체 합계와 희망 생활비 간극(부족=빨간 빗금, 초과=파란 빗금) 폴리곤 생성
  const hatchDefs = `
    <defs>
      <pattern id="tl-hatch-deficit" width="9" height="9" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
        <rect width="9" height="9" fill="#ef4444" fill-opacity="${isDark ? "0.10" : "0.07"}" />
        <line x1="0" y1="0" x2="0" y2="9" stroke="#ef4444" stroke-width="2.2" stroke-opacity="${isDark ? "0.38" : "0.30"}" />
      </pattern>
      <pattern id="tl-hatch-surplus" width="9" height="9" patternTransform="rotate(-45 0 0)" patternUnits="userSpaceOnUse">
        <rect width="9" height="9" fill="#3b82f6" fill-opacity="${isDark ? "0.10" : "0.07"}" />
        <line x1="0" y1="0" x2="0" y2="9" stroke="#3b82f6" stroke-width="2.2" stroke-opacity="${isDark ? "0.38" : "0.30"}" />
      </pattern>
    </defs>
  `;

  const buildGapPolygons = () => {
    if (!timeline.length || targetDisplay <= 0) return "";
    const polys = [];
    const pts = timeline.map((pt) => ({
      x: xPos(pt.age),
      y: yPos(pt.total),
      diff: pt.total - targetDisplay,
    }));

    let seg = [];
    let segSign = 0; // 1 = 초과(파랑), -1 = 부족(빨강)

    const flushSeg = () => {
      if (seg.length < 2 || segSign === 0) {
        seg = [];
        return;
      }
      const first = seg[0];
      const last = seg[seg.length - 1];
      const topPts = seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const d = `M ${first.x.toFixed(1)},${targetY} L ${topPts} L ${last.x.toFixed(1)},${targetY} Z`;
      const fillUrl = segSign > 0 ? "url(#tl-hatch-surplus)" : "url(#tl-hatch-deficit)";
      polys.push(`<path d="${d}" fill="${fillUrl}" />`);
      seg = [];
    };

    for (let i = 0; i < pts.length; i += 1) {
      const cur = pts[i];
      const curSign = cur.diff > 0 ? 1 : (cur.diff < 0 ? -1 : 0);

      if (seg.length === 0) {
        seg.push(cur);
        segSign = curSign;
      } else {
        const prev = pts[i - 1];
        if (segSign === 0 && curSign !== 0) {
          segSign = curSign;
          seg.push(cur);
        } else if (curSign !== 0 && segSign !== 0 && curSign !== segSign) {
          const t = Math.abs(prev.diff) / (Math.abs(prev.diff) + Math.abs(cur.diff));
          const cx = prev.x + (cur.x - prev.x) * t;
          const crossPt = { x: cx, y: targetYNum, diff: 0 };
          seg.push(crossPt);
          flushSeg();
          seg = [crossPt, cur];
          segSign = curSign;
        } else {
          seg.push(cur);
        }
      }
    }
    flushSeg();
    return polys.join("");
  };
  const gapHatchesSvg = buildGapPolygons();

  // 그래프 선 위에 직접 금액 라벨 표시 (최대 합계, 국민연금, 퇴직연금, 개인연금)
  const valueAnnotations = [];
  const peakPt = timeline.find((t) => t.total === peakTotal);
  if (peakPt && peakTotal > 0) {
    const px = Math.min(W - padR - 36, Math.max(padL + 36, xPos(peakPt.age) + 28));
    const py = Math.max(padT + 14, yPos(peakTotal) - 8);
    valueAnnotations.push(`<text x="${px.toFixed(1)}" y="${py.toFixed(1)}" fill="${totalColor}" font-size="11.5" font-weight="800" text-anchor="middle">합계 ${Math.round(peakTotal / 10000).toLocaleString("ko-KR")}만</text>`);
  }
  if (npsDisplay > 0) {
    const npsPt = timeline.find((t) => t.nps > 0);
    if (npsPt) {
      const nx = Math.min(W - padR - 42, xPos(npsPt.age) + 46);
      const ny = yPos(npsDisplay) + 14;
      valueAnnotations.push(`<text x="${nx.toFixed(1)}" y="${ny.toFixed(1)}" fill="#10b981" font-size="11" font-weight="700" text-anchor="middle">국민 ${Math.round(npsDisplay / 10000).toLocaleString("ko-KR")}만</text>`);
    }
  }
  if (irpMonthly > 0 && extra.irpMode !== "lumpsum") {
    const ix = padL + 38;
    const iy = Math.max(padT + 14, yPos(irpMonthly) - 6);
    valueAnnotations.push(`<text x="${ix.toFixed(1)}" y="${iy.toFixed(1)}" fill="#3b82f6" font-size="10.5" font-weight="700" text-anchor="start">IRP ${Math.round(irpMonthly / 10000).toLocaleString("ko-KR")}만</text>`);
  }
  if (privMonthly > 0) {
    const prx = padL + 115;
    const pry = Math.max(padT + 14, yPos(privMonthly) + 13);
    valueAnnotations.push(`<text x="${prx.toFixed(1)}" y="${pry.toFixed(1)}" fill="#f59e0b" font-size="10.5" font-weight="700" text-anchor="start">개인 ${Math.round(privMonthly / 10000).toLocaleString("ko-KR")}만</text>`);
  }

  svg.innerHTML = `
    ${hatchDefs}
    ${gridLines}
    ${gapHatchesSvg}
    ${targetLineSvg}
    <path d="${makePath("nps")}" fill="none" stroke="#10b981" stroke-width="2.2" stroke-dasharray="5 4" />
    <path d="${makePath("irp")}" fill="none" stroke="#3b82f6" stroke-width="2.2" stroke-dasharray="5 4" />
    <path d="${makePath("priv")}" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-dasharray="5 4" />
    <path d="${makePath("total")}" fill="none" stroke="${totalColor}" stroke-width="3.2" stroke-linejoin="round" stroke-linecap="round" />
    ${valueAnnotations.join("")}
    ${xLabels.join("")}
  `;

  // 마우스/터치 호버 시 해당 나이의 각 연금 금액 툴팁 표시
  const tooltip = document.getElementById("timeline-tooltip");
  if (tooltip) {
    svg.onmousemove = (evt) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((evt.clientX - rect.left) / rect.width) * W;
      const ratio = Math.min(1, Math.max(0, (relX - padL) / plotW));
      const idx = Math.min(timeline.length - 1, Math.max(0, Math.round(ratio * (timeline.length - 1))));
      const pt = timeline[idx];
      tooltip.innerHTML = `
        <strong>만 ${pt.age}세 월 수령액</strong>
        전체 합계: <b>${formatManWon(pt.total)}</b><br />
        국민연금: ${formatManWon(pt.nps)}<br />
        퇴직연금(IRP): ${formatManWon(pt.irp)}<br />
        개인연금: ${formatManWon(pt.priv)}<br />
        <span style="color:#ef4444;">희망 생활비(기준): ${formatManWon(targetDisplay)}</span>
      `;
      tooltip.classList.remove("hidden");
    };
    svg.onmouseleave = () => tooltip.classList.add("hidden");
  }

  const noteEl = document.getElementById("timeline-note");
  if (noteEl) {
    noteEl.textContent = `점선: 각 연금 소스 / 굵은 실선: 합계 (세후, ${valueMode === "real" ? "실질가치" : "명목가치"} 기준)`;
  }
}

function calcRequiredMonthlyFromShortfall(shortfallReal) {
  if (!latestResult || shortfallReal <= 0) return 0;
  const p = latestResult.inputs;
  const m = latestResult.core_metrics;
  const extra = getExtraAssetConfig();
  const inf = p.inflation_rate / 100;
  const infFactor = Math.pow(1 + inf, m.years_to_retire);
  const accumMonths = m.years_to_retire * 12;
  const rAcc = (p.annual_return_rate / 100) / 12;
  const payoutRealM = (((1 + 0.025) / (1 + inf)) - 1) / 12;

  const privMonths = extra.privYears * 12;
  const grossNeeded = shortfallReal / 0.945;
  const pvNeededReal = Math.abs(payoutRealM) > 1e-9
    ? grossNeeded * ((1 - Math.pow(1 + payoutRealM, -privMonths)) / payoutRealM)
    : grossNeeded * privMonths;
  const fvFactor = rAcc > 0
    ? (Math.pow(1 + rAcc, accumMonths) - 1) / rAcc
    : accumMonths;
  return Math.round(((pvNeededReal * infFactor) / fvFactor) / 10000) * 10000;
}

function renderPensionGuide() {
  if (!latestResult) return;
  const p = latestResult.inputs;
  const m = latestResult.core_metrics;
  const extra = getExtraAssetConfig();
  const customSc = calcClientScenario(getPrivateMonthlyAdd());

  const npsReal = m.nps_monthly;
  const irpReal = customSc.irp_only_real;
  const privReal = customSc.priv_only_real;
  const totalPensionReal = npsReal + irpReal + privReal;
  const finalShortfall = Math.max(0, p.target_monthly_living - totalPensionReal);
  const extraNeeded = calcRequiredMonthlyFromShortfall(finalShortfall);

  const shortfallEl = document.getElementById("guide-shortfall-val");
  if (finalShortfall > 0) {
    shortfallEl.textContent = `월 ${formatManWon(finalShortfall)} 부족`;
    shortfallEl.classList.add("warn");
    shortfallEl.classList.remove("accent");
  } else {
    shortfallEl.textContent = "0원 (목표 달성! 🎉)";
    shortfallEl.classList.remove("warn");
    shortfallEl.classList.add("accent");
  }

  document.getElementById("guide-required-val").textContent = extraNeeded > 0
    ? `월 ${formatManWon(extraNeeded)} 더 저축`
    : "추가 저축 불필요";

  const rate = p.annual_return_rate;
  let recKey = "irp";
  let recName = "IRP (개인형 퇴직연금)";
  if (rate >= 6.0) {
    recKey = "fund";
    recName = "연금저축펀드";
  } else if (rate < 3.5) {
    recKey = "insurance_saving";
    recName = "연금저축보험";
  }
  document.getElementById("guide-best-type").textContent = recName;

  const guidePanel = document.getElementById("guide-formula-panel");
  if (guidePanel) {
    const surplus = Math.max(0, totalPensionReal - p.target_monthly_living);
    guidePanel.innerHTML = `
      <p><b>① 은퇴 후 최종 부족분 출처:</b> 희망 월 생활비 - (국민연금 + 퇴직연금 IRP + 개인연금 합계)</p>
      <code>${formatManWon(p.target_monthly_living)} - (국민 ${formatManWon(npsReal)} + 퇴직 ${formatManWon(irpReal)} + 개인 ${formatManWon(privReal)}) = ${finalShortfall > 0 ? `월 ${formatManWon(finalShortfall)} 부족` : `부족 없음 (월 ${formatManWon(surplus)} 여유)`}</code>
      <p><b>② 목표 100% 채우기 위한 추가 저축액 계산 원리:</b> 위 최종 부족분(${formatManWon(finalShortfall)})을 은퇴 후 ${extra.privYears}년 동안 세후(94.5%)로 메우기 위해, 남은 ${m.years_to_retire}년 동안 연 ${p.annual_return_rate}% 복리(물가 ${p.inflation_rate}% 반영)로 매달 추가로 더 넣어야 하는 금액입니다.</p>
      <code>${extraNeeded > 0 ? `최종 부족 월 ${formatManWon(finalShortfall)} ÷ 94.5% (${extra.privYears}년 인출) → ${m.years_to_retire}년 적립(연 ${p.annual_return_rate}%) 역산 = 현재보다 월 ${formatManWon(extraNeeded)} 더 저축` : "현재 설정한 국민연금 + 퇴직연금 + 개인연금만으로 목표 생활비 100%를 달성합니다."}</code>
    `;
  }

  document.querySelectorAll(".ptype-card").forEach((card) => {
    const isRec = card.dataset.ptype === recKey;
    card.classList.toggle("recommended", isRec);
    const badge = card.querySelector(".ptype-badge");
    if (badge) {
      if (!badge.dataset.orig) badge.dataset.orig = badge.textContent;
      badge.textContent = isRec ? `★ 추천 (${badge.dataset.orig})` : badge.dataset.orig;
    }
  });
}

function renderChart(scenarios, npsMonthly, targetLiving) {
  const container = document.getElementById("chart-container");
  container.innerHTML = "";

  const getPriv = (s) => (valueMode === "real" ? s.real_private_monthly : s.private_monthly_fixed);
  const getTotal = (s) => (valueMode === "real" ? s.real_total_cashflow : s.total_monthly_cashflow);
  const getCov = (s) => (valueMode === "real" ? s.real_coverage_pct : s.coverage_pct);

  const maxVal = Math.max(
    targetLiving * 1.1,
    ...scenarios.map((s) => getTotal(s))
  );
  const targetPct = Math.min(100, (targetLiving / maxVal) * 100);

  scenarios.forEach((s) => {
    const priv = getPriv(s);
    const total = getTotal(s);
    const cov = getCov(s);
    const npsPct = (npsMonthly / maxVal) * 100;
    const privPct = (priv / maxVal) * 100;

    const row = document.createElement("div");
    row.className = `chart-row ${s.isCustom ? "is-custom" : ""}`;
    row.innerHTML = `
      <div class="chart-label">${s.label}</div>
      <div class="bar-track" title="총 ${formatWon(total)} (충족률 ${cov}%)">
        <div class="bar-nps ${priv === 0 ? "only" : ""}" style="width: ${npsPct.toFixed(2)}%"></div>
        ${priv > 0 ? `<div class="bar-private" style="width: ${privPct.toFixed(2)}%"></div>` : ""}
        <div class="target-line" style="left: ${targetPct.toFixed(2)}%" title="희망 생활비 ${formatWon(targetLiving)}"></div>
      </div>
      <div class="chart-value">${formatWon(total)} (${cov}%)</div>
    `;
    container.appendChild(row);
  });
}

function renderTable(scenarios) {
  const container = document.getElementById("pension-summary-cards");
  if (!container || !latestResult) return;
  container.innerHTML = "";

  const infRate = latestResult.inputs.inflation_rate;
  scenarios.forEach((s) => {
    const card = document.createElement("article");
    card.className = `summary-mini-card ${s.isCustom ? "is-custom" : ""}`;
    card.innerHTML = `
      <span class="summary-mini-title">${s.label}</span>
      <strong class="summary-mini-val">${formatManWon(s.real_total_cashflow)}</strong>
      <small class="summary-mini-sub">실질 충족률 ${s.real_coverage_pct}% (물가 ${infRate}% 명목 ${formatManWon(s.total_monthly_cashflow)})</small>
    `;
    container.appendChild(card);
  });
}

function renderVerification(v) {
  const list = document.getElementById("verification-list");
  list.innerHTML = `
    <li><strong>국민연금 원자료:</strong> ${v.nps_source} (${v.nps_period_range}, 최신월: ${v.nps_latest_period})</li>
    <li><strong>기대여명 원자료:</strong> ${v.life_source} — ${v.life_age_gender} 기준 기대여명 <strong>${v.life_expectancy_years}년</strong></li>
    <li><strong>국민연금 계산식:</strong> <code>1.29 × (A + B) × 가입기간 지급률 ÷ 12</code> <small>(조기 연 -6% · 연기 연 +7.2% 반영)</small></li>
    <li><strong>퇴직연금(IRP) 계산식:</strong> <code>(적립금 × 연 수익률 월복리) → 수령기간(연 2.5% 운용) 균등 인출 × 94.5%</code> <small>(연금소득세 5.5% 차감)</small></li>
    <li><strong>개인연금 계산식:</strong> <code>(원금 + 월 적립액 × n개월, 연 예상 수익률 월복리) → 수령기간(연 2.5% 운용) 균등 인출 × 94.5%</code> <small>(연금소득세 5.5% 차감)</small></li>
  `;
}

function renderNpsTrendSvg(trend) {
  const svg = document.getElementById("nps-trend-svg");
  if (!svg || !trend || trend.length < 2) return;

  const W = 360;
  const H = 115;
  const padL = 42;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = trend.map((d) => d.recipients);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);

  const pts = trend.map((d, idx) => {
    const x = padL + (idx / (trend.length - 1)) * plotW;
    const y = padT + plotH - ((d.recipients - minV) / span) * plotH;
    return { x, y, d };
  });

  const linePath = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  const firstLabel = trend[0].period.replace("년 ", ".").replace("월", "");
  const lastLabel = trend[trend.length - 1].period.replace("년 ", ".").replace("월", "");
  const minMan = `${Math.round(minV / 10000).toLocaleString("ko-KR")}만`;
  const maxMan = `${Math.round(maxV / 10000).toLocaleString("ko-KR")}만`;

  svg.innerHTML = `
    <defs>
      <linearGradient id="npsTrendFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#2563eb" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#2563eb" stop-opacity="0.02" />
      </linearGradient>
    </defs>
    <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--border)" />
    <path d="${areaPath}" fill="url(#npsTrendFill)" />
    <path d="${linePath}" fill="none" stroke="var(--primary)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="${pts[0].x.toFixed(1)}" cy="${pts[0].y.toFixed(1)}" r="3.2" fill="var(--primary)" />
    <circle cx="${pts[pts.length - 1].x.toFixed(1)}" cy="${pts[pts.length - 1].y.toFixed(1)}" r="3.8" fill="var(--accent)" />
    <text x="${padL - 5}" y="${padT + 4}" text-anchor="end" font-size="9.5" fill="var(--muted)">${maxMan}</text>
    <text x="${padL - 5}" y="${padT + plotH + 3}" text-anchor="end" font-size="9.5" fill="var(--muted)">${minMan}</text>
    <text x="${padL}" y="${H - 6}" text-anchor="start" font-size="9.5" fill="var(--muted)">${firstLabel}</text>
    <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="var(--muted)">${lastLabel}</text>
  `;
}

function renderNpsAvgTrendSvg(trend) {
  const svg = document.getElementById("nps-avg-trend-svg");
  if (!svg || !trend || trend.length < 2) return;

  const W = 360;
  const H = 115;
  const padL = 46;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const vals = trend.map((d) => d.avg_monthly);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);

  const pts = trend.map((d, idx) => {
    const x = padL + (idx / (trend.length - 1)) * plotW;
    const y = padT + plotH - ((d.avg_monthly - minV) / span) * plotH;
    return { x, y, d };
  });

  const linePath = pts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  const firstLabel = trend[0].period.replace("년 ", ".").replace("월", "");
  const lastLabel = trend[trend.length - 1].period.replace("년 ", ".").replace("월", "");
  const minLabel = `${(minV / 10000).toFixed(1)}만`;
  const maxLabel = `${(maxV / 10000).toFixed(1)}만`;

  svg.innerHTML = `
    <defs>
      <linearGradient id="npsAvgFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0f9d7a" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#0f9d7a" stop-opacity="0.02" />
      </linearGradient>
    </defs>
    <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--border)" stroke-dasharray="3 3" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--border)" />
    <path d="${areaPath}" fill="url(#npsAvgFill)" />
    <path d="${linePath}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="${pts[0].x.toFixed(1)}" cy="${pts[0].y.toFixed(1)}" r="3.2" fill="var(--accent)" />
    <circle cx="${pts[pts.length - 1].x.toFixed(1)}" cy="${pts[pts.length - 1].y.toFixed(1)}" r="3.8" fill="var(--primary)" />
    <text x="${padL - 5}" y="${padT + 4}" text-anchor="end" font-size="9.5" fill="var(--muted)">${maxLabel}</text>
    <text x="${padL - 5}" y="${padT + plotH + 3}" text-anchor="end" font-size="9.5" fill="var(--muted)">${minLabel}</text>
    <text x="${padL}" y="${H - 6}" text-anchor="start" font-size="9.5" fill="var(--muted)">${firstLabel}</text>
    <text x="${W - padR}" y="${H - 6}" text-anchor="end" font-size="9.5" fill="var(--muted)">${lastLabel}</text>
  `;
}

function renderDemographicInsights(res) {
  const ins = res?.demographic_insights;
  if (!ins) return;

  const bench = ins.nps_benchmark;
  const lon = ins.longevity;

  if (bench) {
    const growthMan = Math.round(bench.recipient_growth_count / 10000);
    document.getElementById("nps-growth-badge").textContent =
      `1년 새 +${growthMan.toLocaleString("ko-KR")}만 명 (+${bench.recipient_growth_pct}%)`;
    document.getElementById("nps-growth-summary").textContent =
      `${bench.period_range} 원자료 기준 노령연금 수급자가 ${Math.round(bench.total_recipients / 10000).toLocaleString("ko-KR")}만 명에 달하며, 월 지급총액도 같은 기간 ${bench.amount_growth_pct}% 증가했습니다.`;

    renderNpsTrendSvg(bench.overall_trend);

    const barsEl = document.getElementById("nps-type-bars");
    const storyEl = document.getElementById("nps-selected-story");
    const typeList = bench.all_types || bench.type_comparison || [];
    const activeTypeName = npsCalcMode === "actual" && npsActualSelect
      ? npsActualSelect.value
      : (pensionTypeInput?.value || "완전노령연금");

    if (storyEl && typeList.length > 0) {
      const activeInfo = typeList.find((t) => t.name === activeTypeName) || typeList[0];
      const manCnt = Math.round(activeInfo.recipients / 10000).toLocaleString("ko-KR");
      const sign = (activeInfo.growth_pct || 0) >= 0 ? "+" : "";
      const fullAvg = bench.full_type_avg || activeInfo.avg_monthly;
      const diffMan = Math.round((activeInfo.avg_monthly - fullAvg) / 10000);
      const diffTxt = activeInfo.name === "완전노령연금"
        ? "가장 높은 수급 그룹"
        : `완전노령 대비 ${diffMan >= 0 ? "+" : ""}${diffMan.toLocaleString("ko-KR")}만 원`;
      storyEl.innerHTML = `<strong>${activeInfo.name}</strong> · 수급자 <b>${manCnt}만명(${activeInfo.share_pct ?? "-"}%)</b> · 1년 <b>${sign}${activeInfo.growth_pct ?? 0}%</b> · 월 <b>${formatManWon(activeInfo.avg_monthly)}</b> (${diffTxt})`;
      if (npsCalcMode === "actual" && activeInfo.trend && activeInfo.trend.length >= 2) {
        renderNpsTrendSvg(activeInfo.trend);
      }
    }

    if (barsEl && typeList.length > 0) {
      const maxAvg = Math.max(...typeList.map((t) => t.avg_monthly), 1);
      barsEl.innerHTML = typeList
        .map((t) => {
          const wPct = Math.round((t.avg_monthly / maxAvg) * 100);
          const isSelected = npsCalcMode === "actual" && t.name === activeTypeName;
          const sign = (t.growth_pct || 0) >= 0 ? "+" : "";
          const manCnt = Math.round(t.recipients / 10000).toLocaleString("ko-KR");
          const appliedBadge = isSelected
            ? `<em class="type-applied-pill">✓ 적용됨</em>`
            : "";
          return `
            <button type="button" class="type-bar-row is-clickable ${isSelected ? "is-selected" : ""}" data-type="${t.name}">
              <div class="type-bar-meta">
                <span>${t.name} <em class="type-growth-pill">${sign}${t.growth_pct ?? 0}%</em>${appliedBadge}</span>
                <strong>월 ${formatManWon(t.avg_monthly)} <small>(${manCnt}만명 · ${t.share_pct ?? 0}%)</small></strong>
              </div>
              <div class="type-bar-track">
                <div class="type-bar-fill ${t.name === "완전노령연금" ? "is-full" : ""}" style="width: ${wPct}%"></div>
              </div>
            </button>
          `;
        })
        .join("");

      barsEl.querySelectorAll(".type-bar-row").forEach((rowBtn) => {
        rowBtn.addEventListener("click", () => {
          const chosen = rowBtn.dataset.type;
          if (npsActualSelect) npsActualSelect.value = chosen;
          setNpsCalcMode("actual");
          renderDemographicInsights(latestResult || { demographic_insights: window.INITIAL_INSIGHTS });
        });
      });
    }
  }

  if (lon) {
    document.getElementById("longevity-badge").textContent =
      `${lon.gender} 기대수명 약 ${lon.expected_death_age}세`;

    const survEl = document.getElementById("survival-milestones");
    if (survEl) {
      survEl.innerHTML = lon.survival_milestones
        .map(
          (m) => `
          <div class="survival-row">
            <span class="survival-age">만 ${m.age}세 생존확률</span>
            <div class="survival-track">
              <div class="survival-fill" style="width: ${m.prob_pct}%"></div>
            </div>
            <strong class="survival-pct">${m.prob_pct}%</strong>
          </div>
        `
        )
        .join("");
    }

    const warnEl = document.getElementById("longevity-warning-box");
    if (warnEl) {
      const endAge = lon.private_end_age;
      const pct = lon.survive_past_payout_pct;
      warnEl.innerHTML =
        endAge < lon.expected_death_age
          ? `⚠️ <strong>장수 리스크 알림:</strong> 현재 개인연금 수령 종료(${endAge}세) 이후에도 ${lon.gender} 은퇴자의 <strong>${pct}%</strong>가 생존합니다. 기대수명(${lon.expected_death_age}세)까지 노후 공백을 점검해 보세요.`
          : `✅ <strong>장수 대비 양호:</strong> 설정한 개인연금 수령 종료(${endAge}세)가 통계청 기대수명(${lon.expected_death_age}세) 이상으로 설계되어 있습니다.`;
    }
  }

  // 상단 KPI 4종 & 하단 확장 인사이트(지급총액 비중, 1인당 평균 추이, 생명표 비교표, 출처)
  if (bench) {
    const kpiRec = document.getElementById("ins-kpi-recipients");
    const kpiRecSub = document.getElementById("ins-kpi-recipients-sub");
    const kpiAmt = document.getElementById("ins-kpi-amount");
    const kpiAmtSub = document.getElementById("ins-kpi-amount-sub");
    const kpiGap = document.getElementById("ins-kpi-gap");
    const kpiGapSub = document.getElementById("ins-kpi-gap-sub");

    if (kpiRec) kpiRec.textContent = `${(bench.total_recipients / 10000).toFixed(1)}만 명`;
    if (kpiRecSub) kpiRecSub.textContent = `1년 새 +${Math.round(bench.recipient_growth_count / 10000).toLocaleString("ko-KR")}만 명 (+${bench.recipient_growth_pct}%)`;

    if (kpiAmt && bench.total_amount) {
      const jo = (bench.total_amount / 1000000000000).toFixed(2);
      kpiAmt.textContent = `약 ${jo}조 원`;
    }
    if (kpiAmtSub) kpiAmtSub.textContent = `${bench.latest_period} 기준 · 1년 +${bench.amount_growth_pct}%`;

    const ratioGap = bench.overall_avg > 0 ? (bench.full_type_avg / bench.overall_avg).toFixed(2) : "-";
    if (kpiGap) kpiGap.textContent = `${ratioGap}배 격차`;
    if (kpiGapSub) kpiGapSub.textContent = `완전 ${formatManWon(bench.full_type_avg)} vs 평균 ${formatManWon(bench.overall_avg)}`;
  }

  if (lon && lon.gender_age_matrix) {
    const row65 = lon.gender_age_matrix.find((r) => r.age === 65);
    const kpiLife = document.getElementById("ins-kpi-life");
    const kpiLifeSub = document.getElementById("ins-kpi-life-sub");
    if (kpiLife && row65) {
      const mLe = row65.genders["남자"]?.life_expectancy;
      const fLe = row65.genders["여자"]?.life_expectancy;
      kpiLife.textContent = `남 ${mLe}년 · 여 ${fLe}년`;
      if (kpiLifeSub) kpiLifeSub.textContent = `65세 기준 여성 +${(fLe - mLe).toFixed(1)}년 더 생존`;
    }
  }

  const srcList = document.getElementById("ins-source-list");
  if (srcList && bench && lon) {
    srcList.innerHTML = `
      <li><strong>국민연금공단 노령종류별 지급현황:</strong> ${bench.period_range} (최신월: ${bench.latest_period}, 총 8개 노령급여 유형 · 수급자 ${bench.total_recipients.toLocaleString("ko-KR")}명)</li>
      <li><strong>통계청 생명표 (2024년 기준):</strong> 0세~100세 이상 성별(전체·남자·여자) 기대여명 및 생존자 수(l<sub>x</sub>) 원자료</li>
      <li><strong>법정 계산 기준:</strong> 국민연금법 제51조 2026년 개정 기본연금액 산식(계수 1.29 · 소득대체율 43% · A값 3,089,062원)</li>
    `;
  }
}

function buildMarkdownReport(res) {
  const m = res.core_metrics;
  const p = res.inputs;
  const v = res.verification;

  const rows = res.scenarios
    .map(
      (s) =>
        `| ${s.label} | ${formatWon(s.real_nest_egg)} | ${formatWon(s.real_private_monthly)} | ${formatWon(s.real_total_cashflow)} (${s.real_coverage_pct}%) |`
    )
    .join("\n");

  return `# 청년 노후 연금 비교 시뮬레이션 결과

## 1. 입력 조건
- 현재 나이: 만 ${p.current_age}세 / 은퇴 희망 나이: 만 ${p.retirement_age}세 (적립 기간 ${m.years_to_retire}년)
- 성별 기준: ${p.gender} (기대여명 ${m.life_expectancy_years}년)
- 예상 국민연금 유형: ${p.pension_type}
- 희망 노후 월 생활비: ${formatWon(p.target_monthly_living)}
- 개인연금 예상 수익률: ${p.annual_return_rate}% / 물가상승률: ${p.inflation_rate}%

## 2. 원자료 기반 핵심 지표
- 국민연금 1인당 월평균 수령액: **${formatWon(m.nps_monthly)}**
- 국민연금 단독 생활비 충족률: **${m.nps_coverage_pct}%** (월 부족분 ${formatWon(m.monthly_shortfall)})
- 목표 100% 달성 필요 월 납입액: **${formatWon(m.required_monthly_for_100pct)}**
- 기대여명 기준 총 부족 자금(현재가치): **${formatWon(m.total_shortfall_today)}**

## 3. 기준 시나리오별 실질가치 비교
| 시나리오 | 예상 적립금(실질) | 개인연금 월 수령(실질) | 총 월 현금흐름 (실질 충족률) |
| :--- | ---: | ---: | ---: |
${rows}

---
*원자료 출처: ${v.nps_source} (${v.nps_latest_period}), ${v.life_source}*
`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatInlineMarkdown(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function renderMarkdown(md) {
  const lines = escapeHtml(md || "").split(/\r?\n/);
  const html = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push("</ul>");
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    if (line.startsWith("### ")) {
      closeList();
      html.push(`<h3>${formatInlineMarkdown(line.slice(4))}</h3>`);
    } else if (line.startsWith("## ")) {
      closeList();
      html.push(`<h3>${formatInlineMarkdown(line.slice(3))}</h3>`);
    } else if (line.startsWith("# ")) {
      closeList();
      html.push(`<h3>${formatInlineMarkdown(line.slice(2))}</h3>`);
    } else if (/^[-*]\s+/.test(line)) {
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${formatInlineMarkdown(line.replace(/^[-*]\s+/, ""))}</li>`);
    } else {
      closeList();
      html.push(`<p>${formatInlineMarkdown(line)}</p>`);
    }
  }
  closeList();
  return html.join("\n");
}

function computeDepletionCurve(currentAge, retirementAge, annualReturnPct, inflationPct, monthlyAdd, npsMonthly, targetLiving, includeInitialAssets = true) {
  const maxAge = 100;
  const inf = inflationPct / 100;
  const rNomAccM = (annualReturnPct / 100) / 12;
  const rNomPayM = 0.025 / 12;
  const baseNetWithdraw = Math.max(0, targetLiving - npsMonthly);

  const extra = getExtraAssetConfig();
  let balance = includeInitialAssets
    ? (extra.privBalance + extra.insBalance + (extra.irpMode === "lumpsum" ? 0 : extra.irpBalance))
    : 0;
  const points = [{ age: currentAge, balance }];
  let depletionExactAge = null;

  for (let age = currentAge; age < maxAge; age++) {
    for (let m = 0; m < 12; m++) {
      const yearsPassed = (age - currentAge) + m / 12;
      if (age < retirementAge) {
        balance = balance * (1 + rNomAccM) + monthlyAdd;
      } else {
        const prevBalance = balance;
        // 은퇴 후 인출액은 물가상승을 반영하여 명목 금액이 증가
        const withdrawNom = baseNetWithdraw * Math.pow(1 + inf, yearsPassed);
        balance = balance * (1 + rNomPayM) - withdrawNom;
        if (depletionExactAge === null && withdrawNom > 0 && balance <= 0 && (prevBalance > 0 || (age === retirementAge && m === 0))) {
          depletionExactAge = age + (m + 1) / 12;
        }
      }
    }
    const yearsEnd = age + 1 - currentAge;
    const displayBal = valueMode === "real" ? balance / Math.pow(1 + inf, yearsEnd) : balance;
    points.push({ age: age + 1, balance: displayBal });
  }

  return { points, depletionExactAge };
}

function renderDepletionTabs() {
  const tabsWrap = document.getElementById("depletion-scenario-tabs");
  if (!latestResult || !tabsWrap) return;
  tabsWrap.innerHTML = "";
  const sliderVal = getPrivateMonthlyAdd();
  const candidates = [
    { label: `내 슬라이더 (${(sliderVal / 10000).toLocaleString("ko-KR")}만)`, monthly_add: sliderVal },
    ...latestResult.scenarios.filter((s) => s.monthly_add > 0 && s.monthly_add !== sliderVal),
  ];

  candidates.forEach((s) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `scenario-tab ${s.monthly_add === selectedDepletionMonthlyAdd ? "active" : ""}`;
    btn.textContent = s.label;
    btn.addEventListener("click", () => {
      selectedDepletionMonthlyAdd = s.monthly_add;
      renderDepletionTabs();
      renderDepletionChart();
    });
    tabsWrap.appendChild(btn);
  });
}

function renderDepletionChart() {
  if (!latestResult) return;
  const p = latestResult.inputs;
  const npsMonthly = latestResult.core_metrics.nps_monthly;
  const withPrivate = computeDepletionCurve(
    p.current_age,
    p.retirement_age,
    p.annual_return_rate,
    p.inflation_rate,
    selectedDepletionMonthlyAdd,
    npsMonthly,
    p.target_monthly_living
  );
  const npsOnly = computeDepletionCurve(
    p.current_age,
    p.retirement_age,
    p.annual_return_rate,
    p.inflation_rate,
    0,
    npsMonthly,
    p.target_monthly_living,
    false
  );

  const points = withPrivate.points;
  const depletionExactAge = withPrivate.depletionExactAge;
  const npsOnlyDepletionAge = npsOnly.depletionExactAge;

  const topBanner = document.getElementById("top-depletion-banner");
  const topAgeEl = document.getElementById("top-depletion-age");
  const topScenarioEl = document.getElementById("top-depletion-scenario");
  const topSubEl = document.getElementById("top-depletion-sub");

  const scenarioLabel = `월 ${(selectedDepletionMonthlyAdd / 10000).toLocaleString("ko-KR")}만 원 추가 납입`;
  if (topScenarioEl) topScenarioEl.textContent = `${scenarioLabel} 기준`;

  if (depletionExactAge !== null) {
    const ageLabel = Math.round(depletionExactAge);
    const gainedYears = Math.max(0, ageLabel - p.retirement_age);
    if (topBanner) topBanner.classList.remove("safe");
    if (topAgeEl) topAgeEl.textContent = `만 ${ageLabel}세 고갈 예상`;
    if (topSubEl) {
      topSubEl.textContent = npsOnlyDepletionAge !== null
        ? `국민연금 단독 시 ${p.retirement_age}세부터 부족 → 병행 시 ${ageLabel}세까지(+${gainedYears}년) 유지`
        : `희망 월 생활비 ${formatManWon(p.target_monthly_living)} 유지 시 (물가 연 ${p.inflation_rate}% 반영)`;
    }
  } else {
    const endBal = points[points.length - 1].balance;
    const gainedYears = 100 - p.retirement_age;
    if (topBanner) topBanner.classList.add("safe");
    if (topAgeEl) topAgeEl.textContent = `100세까지 고갈 없음`;
    if (topSubEl) {
      topSubEl.textContent = npsOnlyDepletionAge !== null
        ? `국민연금 단독 시 ${p.retirement_age}세부터 부족 → 병행 시 100세까지(+${gainedYears}년 이상) 유지 (잔액 ${formatAxisEok(endBal)})`
        : `만 100세 시점 예상 잔액 ${formatAxisEok(endBal)} (${valueMode === "real" ? "실질가치" : "명목가치"} 기준)`;
    }
  }

  const svg = document.getElementById("depletion-svg");
  if (!svg) return;
  const W = 740;
  const H = 280;
  const padL = 62;
  const padR = 26;
  const padT = 26;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const balances = points.map((pt) => pt.balance);
  const maxBal = Math.max(10_000_000, ...balances) * 1.08;
  const minBal = Math.min(0, ...balances, ...npsOnly.points.map((pt) => pt.balance));
  // 음수 영역이 너무 크지 않게 바닥 제한
  const clampedMinBal = Math.max(minBal, -maxBal * 0.28);

  const xMin = points[0].age;
  const xMax = points[points.length - 1].age;
  const xPos = (age) => padL + ((age - xMin) / (xMax - xMin)) * plotW;
  const yPos = (bal) => {
    const clamped = Math.max(clampedMinBal, bal);
    return padT + ((maxBal - clamped) / (maxBal - clampedMinBal)) * plotH;
  };

  const zeroY = yPos(0);

  // Y축 눈금 (0, maxBal의 25%, 50%, 75%, 100%)
  const yTicks = [0, maxBal * 0.25, maxBal * 0.5, maxBal * 0.75, maxBal];
  const gridLines = yTicks
    .map((val) => {
      const y = yPos(val).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#2b3a55" stroke-dasharray="4 4" stroke-width="1" />
        <text x="${padL - 10}" y="${Number(y) + 4}" fill="#94a3b8" font-size="11" text-anchor="end">${formatAxisEok(val)}</text>
      `;
    })
    .join("");

  // X축 눈금 (10년 단위)
  const xTicks = [];
  for (let a = Math.ceil(xMin / 10) * 10; a <= xMax; a += 10) {
    if (a - xMin >= 3) xTicks.push(a);
  }
  const xLabels = [xMin, ...xTicks]
    .map((a) => {
      const x = xPos(a).toFixed(1);
      return `<text x="${x}" y="${H - 12}" fill="#94a3b8" font-size="11" text-anchor="middle">${a}세</text>`;
    })
    .join("");

  // 1) 국민연금 + 개인연금 병행 라인 & 면적 패스
  const linePts = points.map((pt) => `${xPos(pt.age).toFixed(1)},${yPos(pt.balance).toFixed(1)}`);
  const linePath = `M ${linePts.join(" L ")}`;
  const areaPath = `${linePath} L ${xPos(xMax).toFixed(1)},${zeroY.toFixed(1)} L ${xPos(xMin).toFixed(1)},${zeroY.toFixed(1)} Z`;

  // 2) 국민연금 단독 라인 패스 (점선)
  const npsPts = npsOnly.points.map((pt) => `${xPos(pt.age).toFixed(1)},${yPos(pt.balance).toFixed(1)}`);
  const npsPath = `M ${npsPts.join(" L ")}`;

  // 고갈 시점 마커 (병행 + 단독)
  let depletionMarker = "";
  if (depletionExactAge !== null && depletionExactAge <= xMax) {
    const dx = xPos(depletionExactAge);
    const labelX = Math.min(W - padR - 48, Math.max(padL + 48, dx));
    depletionMarker += `
      <circle cx="${dx.toFixed(1)}" cy="${zeroY.toFixed(1)}" r="6" fill="#ef4444" stroke="#ffffff" stroke-width="2" />
      <text x="${labelX.toFixed(1)}" y="${(zeroY - 13).toFixed(1)}" fill="#f87171" font-size="12" font-weight="700" text-anchor="middle">병행 고갈 (${Math.round(depletionExactAge)}세)</text>
    `;
  }
  if (npsOnlyDepletionAge !== null && npsOnlyDepletionAge <= xMax) {
    const nx = xPos(p.retirement_age);
    const nLabelX = Math.min(W - padR - 55, Math.max(padL + 55, nx));
    depletionMarker += `
      <circle cx="${nx.toFixed(1)}" cy="${zeroY.toFixed(1)}" r="5" fill="#f59e0b" stroke="#ffffff" stroke-width="1.8" />
      <text x="${nLabelX.toFixed(1)}" y="${(zeroY + 18).toFixed(1)}" fill="#fbbf24" font-size="11" font-weight="700" text-anchor="middle">단독 부족 (${p.retirement_age}세)</text>
    `;
  }

  svg.innerHTML = `
    <defs>
      <linearGradient id="depletionGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#6366f1" stop-opacity="0.45" />
        <stop offset="100%" stop-color="#6366f1" stop-opacity="0.06" />
      </linearGradient>
    </defs>
    ${gridLines}
    <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="#475569" stroke-width="1.2" />
    <path d="${areaPath}" fill="url(#depletionGrad)" />
    <path d="${npsPath}" fill="none" stroke="#f59e0b" stroke-width="2.4" stroke-dasharray="6 4" stroke-linejoin="round" />
    <path d="${linePath}" fill="none" stroke="#6d78ff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" />
    ${depletionMarker}
    ${xLabels}
  `;
}

function renderResults(res) {
  latestResult = res;
  const m = res.core_metrics;
  const p = res.inputs;

  document.getElementById("m-nps-monthly").textContent = formatWon(m.nps_monthly);
  document.getElementById("m-nps-type").textContent = `${p.pension_type} (${res.verification.nps_latest_period} 기준)`;

  document.getElementById("m-nps-coverage").textContent = `${m.nps_coverage_pct}%`;
  document.getElementById("m-monthly-shortfall").textContent =
    `${formatWon(p.target_monthly_living)} - ${formatWon(m.nps_monthly)} = ${formatWon(m.monthly_shortfall)} 부족`;

  document.getElementById("m-life-exp").textContent = `${m.life_expectancy_years}년`;
  document.getElementById("m-accum-years").textContent =
    `적립 ${m.years_to_retire}년(${p.retirement_age}-${p.current_age}) · 인출 ${m.retire_months}개월(${m.life_expectancy_years}×12)`;

  document.getElementById("m-total-shortfall").textContent = formatWon(m.total_shortfall_today);
  document.getElementById("m-future-shortfall").textContent =
    `${formatWon(m.monthly_shortfall)} × ${m.retire_months}개월 = ${formatWon(m.total_shortfall_today)}`;

  selectedDepletionMonthlyAdd = getPrivateMonthlyAdd();
  renderDepletionTabs();
  updateLiveCompareAndCharts();
  renderDemographicInsights(res);
  renderVerification(res.verification);

  emptyState.classList.add("hidden");
  resultsArea.classList.remove("hidden", "is-revealing");
  void resultsArea.offsetWidth;
  resultsArea.classList.add("is-revealing");
}

let manualSubmitClicked = false;
submitBtn?.addEventListener("click", () => {
  manualSubmitClicked = true;
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isSubmitting) return;
  const isManualButtonTrigger = e.submitter === submitBtn || manualSubmitClicked;
  manualSubmitClicked = false;
  clearError();

  const npsF = getNpsFormulaParams();
  const extra = getExtraAssetConfig();
  const payload = {
    current_age: parseNumberInput(document.getElementById("current_age").value),
    retirement_age: parseNumberInput(document.getElementById("retirement_age").value),
    gender: document.getElementById("gender").value,
    pension_type: npsF.selectedType,
    avg_monthly_income: npsF.bVal,
    nps_months: npsF.months,
    nps_receive_mode: npsF.mode,
    nps_calc_mode: npsCalcMode,
    irp_current_balance: extra.irpBalance,
    irp_return_rate: extra.irpRate,
    irp_payout_years: extra.irpYears,
    irp_receive_mode: extra.irpMode,
    private_current_balance: extra.privBalance,
    insurance_balance: extra.insBalance,
    private_payout_years: extra.privYears,
    target_monthly_living: parseNumberInput(document.getElementById("target_monthly_living").value),
    salary_bracket: "5500_under",
    explanation_level: "intermediate",
    annual_return_rate: parseNumberInput(document.getElementById("annual_return_rate").value),
    inflation_rate: parseNumberInput(document.getElementById("inflation_rate").value),
    custom_monthly_add: parseNumberInput(document.getElementById("custom_monthly_add").value) || 0,
  };

  const clientErr = validateFrontend(payload);
  if (clientErr) {
    showError(clientErr);
    return;
  }

  setLoading(true);
  const minDelayPromise = isManualButtonTrigger
    ? new Promise((resolve) => setTimeout(resolve, 3000))
    : Promise.resolve();
  try {
    const [resp] = await Promise.all([
      fetch("/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
      minDelayPromise,
    ]);
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      showError(data.error || "분석 요청 중 오류가 발생했습니다.");
      return;
    }
    renderResults(data);
  } catch (err) {
    showError("서버와 통신하는 중 오류가 발생했습니다. 서버 실행 상태를 확인해 주세요.");
  } finally {
    setLoading(false);
  }
});

copyBtn.addEventListener("click", async () => {
  if (!latestResult) return;
  const md = buildMarkdownReport(latestResult);
  try {
    await navigator.clipboard.writeText(md);
    copyBtn.textContent = "복사 완료!";
    setTimeout(() => (copyBtn.textContent = "결과 복사"), 1800);
  } catch {
    showError("클립보드 복사에 실패했습니다. 브라우저 권한을 확인해 주세요.");
  }
});

downloadBtn.addEventListener("click", () => {
  if (!latestResult) return;
  const md = buildMarkdownReport(latestResult);
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pension-report-${latestResult.inputs.pension_type}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// ---------------------------------------------------------------------------
// 인트로 스플래시 (블러 배경 + 중앙 이미지 축소 등장 -> 3초 후 축소 퇴장)
// ---------------------------------------------------------------------------
(function initIntroSplash() {
  const splash = document.getElementById("intro-splash");
  const closeBtn = document.getElementById("intro-close-btn");
  if (!splash) {
    document.body.classList.remove("intro-active");
    return;
  }

  let leaving = false;

  const dismissIntro = () => {
    if (leaving) return;
    leaving = true;
    splash.classList.add("is-leaving");
    document.body.classList.remove("intro-active");
    setTimeout(() => {
      splash.remove();
    }, 850);
  };

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      splash.classList.add("is-visible");
    });
  });

  closeBtn?.addEventListener("click", dismissIntro);
})();

// ---------------------------------------------------------------------------
// 우측 끝 이스터에그 ! 버튼 팝업
// ---------------------------------------------------------------------------
(function initEasterEgg() {
  const btn = document.getElementById("easter-egg-btn");
  const modal = document.getElementById("easter-egg-modal");
  const closeBtn = document.getElementById("easter-egg-close");
  if (!btn || !modal) return;

  const setOpen = (open) => {
    modal.classList.toggle("hidden", !open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  };

  btn.addEventListener("click", () => setOpen(true));
  closeBtn?.addEventListener("click", () => setOpen(false));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) {
      setOpen(false);
    }
  });
})();

// ---------------------------------------------------------------------------
// 내 자율 프리셋 (최대 5개, localStorage 저장)
// ---------------------------------------------------------------------------
(function initCustomPresets() {
  const STORAGE_KEY = "ypp_custom_presets_v1";
  const MAX_PRESETS = 5;
  const listEl = document.getElementById("custom-preset-list");
  const countEl = document.getElementById("custom-preset-count");
  const saveBtn = document.getElementById("save-custom-preset-btn");
  if (!listEl || !saveBtn) return;

  let activeCustomId = null;

  const loadPresets = () => {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.slice(0, MAX_PRESETS) : [];
    } catch {
      return [];
    }
  };

  const savePresets = (items) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_PRESETS)));
  };

  const captureCurrentConfig = () => ({
    current_age: parseNumberInput(document.getElementById("current_age")?.value) || 28,
    retirement_age: parseNumberInput(document.getElementById("retirement_age")?.value) || 65,
    gender: document.getElementById("gender")?.value || "전체",
    life_expectancy_age: parseNumberInput(document.getElementById("life_expectancy_age")?.value) || 87,
    target_monthly_living: parseNumberInput(document.getElementById("target_monthly_living")?.value) || 2500000,
    inflation_toggle: Boolean(document.getElementById("inflation_toggle")?.checked),
    inflation_rate: parseNumberInput(document.getElementById("inflation_rate")?.value) ?? 2.0,
    nps_calc_mode: npsCalcMode,
    nps_actual_type: document.getElementById("nps_actual_type_select")?.value || "완전노령연금",
    nps_months: parseNumberInput(document.getElementById("nps_months_input")?.value) || 240,
    avg_monthly_income: parseNumberInput(document.getElementById("avg_monthly_income")?.value) || 3500000,
    nps_mode: document.querySelector(".receive-mode-btn.active")?.dataset.mode || "normal",
    irp_current_balance: parseNumberInput(document.getElementById("irp_current_balance")?.value) || 0,
    irp_return_rate: parseNumberInput(document.getElementById("irp_return_rate")?.value) ?? 4.0,
    irp_mode: document.querySelector(".irp-mode-btn.active")?.dataset.irpmode || "annuity",
    irp_payout_years: parseNumberInput(document.getElementById("irp_payout_years")?.value) || 22,
    irp_sync_life: Boolean(document.getElementById("irp_sync_life")?.checked),
    private_current_balance: parseNumberInput(document.getElementById("private_current_balance")?.value) || 0,
    custom_monthly_add: parseNumberInput(document.getElementById("custom_monthly_add")?.value) || 0,
    annual_return_rate: parseNumberInput(document.getElementById("annual_return_rate")?.value) ?? 4.5,
    insurance_balance: parseNumberInput(document.getElementById("insurance_balance")?.value) || 0,
    private_payout_years: parseNumberInput(document.getElementById("private_payout_years")?.value) || 22,
    private_sync_life: Boolean(document.getElementById("private_sync_life")?.checked),
    value_mode: valueMode,
  });

  const applyCustomConfig = (cfg) => {
    document.querySelectorAll(".persona-btn").forEach((b) => b.classList.remove("active"));

    const setPairVal = (inputId, dialId, val) => {
      const inp = document.getElementById(inputId);
      const dial = document.getElementById(dialId);
      if (inp) setNumericInputValue(inp, val);
      if (dial) dial.value = Math.min(Number(dial.max), Math.max(Number(dial.min), val));
    };

    if (document.getElementById("gender")) document.getElementById("gender").value = cfg.gender || "전체";
    setPairVal("current_age", "current_age_dial", cfg.current_age);
    setPairVal("retirement_age", "retirement_age_dial", cfg.retirement_age);
    setPairVal("life_expectancy_age", "life_expectancy_dial", cfg.life_expectancy_age);
    syncLivingCostUI(cfg.target_monthly_living, "preset");

    if (inflationToggle && inflationControls) {
      inflationToggle.checked = Boolean(cfg.inflation_toggle);
      inflationControls.classList.toggle("hidden", !cfg.inflation_toggle);
    }
    setPairVal("inflation_rate", "inflation_rate_dial", cfg.inflation_rate);

    if (npsActualSelect && cfg.nps_actual_type) npsActualSelect.value = cfg.nps_actual_type;
    setPairVal("avg_monthly_income", "avg_income_dial", cfg.avg_monthly_income);
    document.querySelectorAll(".receive-mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === (cfg.nps_mode || "normal"));
    });
    syncNpsMonths(cfg.nps_months);
    setNpsCalcMode(cfg.nps_calc_mode || "formula", true);

    setPairVal("irp_current_balance", "irp_balance_dial", cfg.irp_current_balance);
    setPairVal("irp_return_rate", "irp_return_dial", cfg.irp_return_rate);
    document.querySelectorAll(".irp-mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.irpmode === (cfg.irp_mode || "annuity"));
    });
    const irpSyncEl = document.getElementById("irp_sync_life");
    if (irpSyncEl) irpSyncEl.checked = Boolean(cfg.irp_sync_life);
    setPairVal("irp_payout_years", "irp_years_dial", cfg.irp_payout_years);

    setPairVal("private_current_balance", "private_balance_dial", cfg.private_current_balance);
    setPairVal("custom_monthly_add", "custom_monthly_dial", cfg.custom_monthly_add);
    setPairVal("annual_return_rate", "annual_return_dial", cfg.annual_return_rate);
    setPairVal("insurance_balance", "insurance_balance_dial", cfg.insurance_balance);
    const privSyncEl = document.getElementById("private_sync_life");
    if (privSyncEl) privSyncEl.checked = Boolean(cfg.private_sync_life);
    setPairVal("private_payout_years", "private_years_dial", cfg.private_payout_years);

    selectedDepletionMonthlyAdd = cfg.custom_monthly_add;
    updatePayoutLifeHints();

    if (cfg.value_mode && cfg.value_mode !== valueMode) {
      document.querySelector(`.mode-btn[data-mode="${cfg.value_mode}"]`)?.click();
    }

    document.querySelectorAll(".rate-preset-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.rate) === cfg.annual_return_rate);
    });
    document.querySelectorAll(".income-preset-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.income) === cfg.avg_monthly_income);
    });

    if (latestResult && !resultsArea.classList.contains("hidden")) {
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    }
  };

  const renderPresets = () => {
    const items = loadPresets();
    if (countEl) countEl.textContent = String(items.length);
    saveBtn.disabled = items.length >= MAX_PRESETS;
    saveBtn.textContent = items.length >= MAX_PRESETS ? "최대 5개 저장됨" : "+ 현재 설정 저장";

    if (items.length === 0) {
      listEl.innerHTML = `<span class="custom-preset-empty">아직 저장된 자율 프리셋이 없습니다.</span>`;
      return;
    }

    listEl.innerHTML = items
      .map(
        (item) => `
        <div class="custom-preset-chip ${item.id === activeCustomId ? "active" : ""}">
          <button type="button" class="custom-preset-apply" data-cid="${item.id}" title="클릭하여 설정 불러오기">${escapeHtml(item.name)}</button>
          <button type="button" class="custom-preset-del" data-del="${item.id}" aria-label="${escapeHtml(item.name)} 삭제" title="삭제">✕</button>
        </div>
      `
      )
      .join("");

    listEl.querySelectorAll(".custom-preset-apply").forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = loadPresets().find((p) => p.id === btn.dataset.cid);
        if (!found) return;
        activeCustomId = found.id;
        applyCustomConfig(found.config);
        renderPresets();
      });
    });

    listEl.querySelectorAll(".custom-preset-del").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = loadPresets().filter((p) => p.id !== btn.dataset.del);
        if (activeCustomId === btn.dataset.del) activeCustomId = null;
        savePresets(next);
        renderPresets();
      });
    });
  };

  saveBtn.addEventListener("click", () => {
    const items = loadPresets();
    if (items.length >= MAX_PRESETS) return;
    const cfg = captureCurrentConfig();
    const defaultName = `내 설정 ${items.length + 1} (${cfg.current_age}세 · ${Math.round(cfg.target_monthly_living / 10000)}만)`;
    const inputName = window.prompt("저장할 자율 프리셋 이름을 입력하세요:", defaultName);
    if (inputName === null) return;
    const finalName = inputName.trim() || defaultName;
    const id = `cp_${Date.now()}`;
    items.push({ id, name: finalName, config: cfg });
    activeCustomId = id;
    savePresets(items);
    renderPresets();
  });

  renderPresets();
})();

// ---------------------------------------------------------------------------
// 초기 화면 인터랙티브 인구 피라미드 (1990 ~ 2050 변화 시각화)
// ---------------------------------------------------------------------------
(function initDemographicPyramid() {
  const svgDyn = document.getElementById("pyramid-svg-dynamic");
  const slider = document.getElementById("pyramid-year-slider");
  if (!svgDyn || !slider) return;

  const series = Array.isArray(window.LIFE_PYRAMID_SERIES) && window.LIFE_PYRAMID_SERIES.length
    ? [...window.LIFE_PYRAMID_SERIES].sort((a, b) => a.year - b.year)
    : [];
  if (!series.length) return;

  const AGE_BANDS = ["0~9세", "10대", "20대", "30대", "40대", "50대", "60대", "70대", "80대", "90세+"];
  const baseSnap = series[0];
  const latestSnap = series[series.length - 1];
  slider.min = String(baseSnap.year);
  slider.max = String(latestSnap.year);
  slider.value = String(latestSnap.year);

  const getLifeSnapshot = (year) => {
    const y = Math.min(latestSnap.year, Math.max(baseSnap.year, Number(year) || latestSnap.year));
    const exact = series.find((s) => s.year === y);
    if (exact) {
      return { ...exact, isExact: true };
    }
    let prev = baseSnap;
    let next = latestSnap;
    for (let i = 0; i < series.length - 1; i += 1) {
      if (y >= series[i].year && y <= series[i + 1].year) {
        prev = series[i];
        next = series[i + 1];
        break;
      }
    }
    const span = Math.max(1, next.year - prev.year);
    const t = (y - prev.year) / span;
    const lerp = (a, b) => a + (b - a) * t;
    return {
      year: y,
      e0: Number(lerp(prev.e0, next.e0).toFixed(1)),
      e65: Number(lerp(prev.e65, next.e65).toFixed(1)),
      surv80_pct: Number(lerp(prev.surv80_pct, next.surv80_pct).toFixed(1)),
      male: prev.male.map((v, idx) => Number(lerp(v, next.male[idx]).toFixed(1))),
      female: prev.female.map((v, idx) => Number(lerp(v, next.female[idx]).toFixed(1))),
      isExact: false,
    };
  };

  const renderPyramidSvg = (svgEl, snap) => {
    const W = 560;
    const H = 236;
    const cx = W / 2;
    const centerGap = 24;
    const maxBarW = 196;
    const rowH = 16;
    const topPad = 24;
    const maxVal = 100;

    const header = `
      <text x="${cx - centerGap - 6}" y="14" text-anchor="end" font-size="11" font-weight="700" fill="#3b82f6">◀ 남자 정지인구 (%)</text>
      <text x="${cx}" y="14" text-anchor="middle" font-size="10.5" font-weight="700" fill="var(--muted)">연령대</text>
      <text x="${cx + centerGap + 6}" y="14" text-anchor="start" font-size="11" font-weight="700" fill="#fb7185">여자 정지인구 (%) ▶</text>
    `;

    const bars = snap.male
      .map((_, idx) => {
        const revIdx = snap.male.length - 1 - idx; // 위쪽이 고령층(90세+), 아래쪽이 0~9세
        const y = topPad + idx * (rowH + 4.5);
        const mVal = snap.male[revIdx];
        const fVal = snap.female[revIdx];
        const wMale = Math.max(4, Math.min(maxBarW, (mVal / maxVal) * maxBarW));
        const wFemale = Math.max(4, Math.min(maxBarW, (fVal / maxVal) * maxBarW));
        const isSenior = revIdx >= 7; // 70대 이상 강조
        const isMidOld = revIdx === 6; // 60대
        const leftColor = isSenior ? "#0ea5e9" : (isMidOld ? "#3b82f6" : "#60a5fa");
        const rightColor = isSenior ? "#f43f5e" : (isMidOld ? "#fb7185" : "#fda4af");

        const maleX = cx - centerGap - wMale;
        const femX = cx + centerGap;

        return `
          <rect x="${maleX.toFixed(1)}" y="${y.toFixed(1)}" width="${wMale.toFixed(1)}" height="${rowH}" rx="4" fill="${leftColor}" opacity="${isSenior ? "0.96" : "0.84"}" />
          <text x="${(maleX - 5).toFixed(1)}" y="${(y + 12).toFixed(1)}" text-anchor="end" font-size="10" font-weight="${isSenior ? "800" : "600"}" fill="var(--text)">${mVal.toFixed(1)}%</text>
          <text x="${cx}" y="${(y + 12).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="${isSenior ? "800" : "700"}" fill="${isSenior ? "var(--text)" : "var(--muted)"}">${AGE_BANDS[revIdx]}</text>
          <rect x="${femX.toFixed(1)}" y="${y.toFixed(1)}" width="${wFemale.toFixed(1)}" height="${rowH}" rx="4" fill="${rightColor}" opacity="${isSenior ? "0.96" : "0.84"}" />
          <text x="${(femX + wFemale + 5).toFixed(1)}" y="${(y + 12).toFixed(1)}" text-anchor="start" font-size="10" font-weight="${isSenior ? "800" : "600"}" fill="var(--text)">${fVal.toFixed(1)}%</text>
        `;
      })
      .join("");

    svgEl.innerHTML = `
      ${header}
      <line x1="${cx - centerGap}" y1="20" x2="${cx - centerGap}" y2="${H - 6}" stroke="var(--border)" stroke-width="1" />
      <line x1="${cx + centerGap}" y1="20" x2="${cx + centerGap}" y2="${H - 6}" stroke="var(--border)" stroke-width="1" />
      ${bars}
    `;
  };

  const updateDynamicYear = (year) => {
    const snap = getLifeSnapshot(year);
    renderPyramidSvg(svgDyn, snap);

    const tag = snap.isExact ? "실측" : "구간 보간";
    const titleEl = document.getElementById("pyr-dynamic-title");
    const capEl = document.getElementById("pyr-dynamic-caption");
    const pillEl = document.getElementById("pyr-year-pill");
    const kpiE0 = document.getElementById("pyr-kpi-elderly");
    const kpiE65 = document.getElementById("pyr-kpi-support");

    if (titleEl) titleEl.textContent = `${snap.year}년 생명표 (${snap.year === latestSnap.year ? "최신 실측" : tag})`;
    if (capEl) capEl.textContent = `${snap.year}년 ${tag} · 기대여명 ${snap.e0.toFixed(1)}세 (80세 생존 ${snap.surv80_pct.toFixed(1)}%)`;
    if (pillEl) pillEl.textContent = `${snap.year}년 ${tag}`;
    if (kpiE0) kpiE0.textContent = `${snap.e0.toFixed(1)}세`;
    if (kpiE65) kpiE65.textContent = `${snap.e65.toFixed(1)}년 (${snap.surv80_pct.toFixed(1)}%)`;

    document.querySelectorAll(".pyr-year-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.year) === snap.year);
    });
  };

  updateDynamicYear(slider.value);

  slider.addEventListener("input", () => updateDynamicYear(slider.value));
  document.querySelectorAll(".pyr-year-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      slider.value = btn.dataset.year;
      updateDynamicYear(btn.dataset.year);
    });
  });
})();

// ---------------------------------------------------------------------------
// 우측 상단 메뉴 슬라이드 드로어 & 멀티 페이지 전환 (입력 상태 유지)
// ---------------------------------------------------------------------------
(function initNavigationDrawer() {
  const menuBtn = document.getElementById("menu-toggle-btn");
  const drawer = document.getElementById("nav-drawer");
  const backdrop = document.getElementById("nav-drawer-backdrop");
  const closeBtn = document.getElementById("nav-drawer-close");
  const navItems = document.querySelectorAll(".nav-drawer-item");

  const pages = {
    simulator: document.getElementById("page-simulator"),
    insights: document.getElementById("page-insights"),
    passion: document.getElementById("page-passion"),
  };

  if (!menuBtn || !drawer || !backdrop) return;

  const openDrawer = () => {
    backdrop.classList.remove("hidden");
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      drawer.classList.add("is-open");
    });
    drawer.setAttribute("aria-hidden", "false");
    menuBtn.setAttribute("aria-expanded", "true");
  };

  const closeDrawer = () => {
    drawer.classList.remove("is-open");
    backdrop.classList.remove("is-open");
    drawer.setAttribute("aria-hidden", "true");
    menuBtn.setAttribute("aria-expanded", "false");
    setTimeout(() => {
      if (!drawer.classList.contains("is-open")) {
        backdrop.classList.add("hidden");
      }
    }, 360);
  };

  const replayReveal = (el) => {
    if (!el) return;
    el.classList.remove("is-revealing");
    void el.offsetWidth;
    el.classList.add("is-revealing");
  };

  const switchPage = (pageKey) => {
    if (!pages[pageKey]) return;
    Object.entries(pages).forEach(([key, el]) => {
      if (el) el.classList.toggle("hidden", key !== pageKey);
    });
    navItems.forEach((item) => {
      item.classList.toggle("active", item.dataset.page === pageKey);
    });
    if (pageKey === "insights") {
      renderDemographicInsights(latestResult || { demographic_insights: window.INITIAL_INSIGHTS });
      replayReveal(pages.insights);
    } else if (pageKey === "simulator") {
      replayReveal(pages.simulator);
      if (resultsArea && !resultsArea.classList.contains("hidden")) {
        replayReveal(resultsArea);
      }
    }
    closeDrawer();
  };

  menuBtn.addEventListener("click", () => {
    if (drawer.classList.contains("is-open")) closeDrawer();
    else openDrawer();
  });
  closeBtn?.addEventListener("click", closeDrawer);
  backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drawer.classList.contains("is-open")) {
      closeDrawer();
    }
  });

  navItems.forEach((item) => {
    item.addEventListener("click", () => switchPage(item.dataset.page));
  });

  if (window.INITIAL_INSIGHTS) {
    renderDemographicInsights({ demographic_insights: window.INITIAL_INSIGHTS });
  }
})();

// ---------------------------------------------------------------------------
// 하단 고정 AI 질문 바 & 카카오톡 스타일 챗봇 (드래그·대화 저장·원자료 연동)
// ---------------------------------------------------------------------------
(function initChatbotDock() {
  const STORAGE_KEY = "ypp_chatbot_history_v1";
  const dock = document.getElementById("chatbot-dock");
  const bar = document.getElementById("chatbot-bar");
  const panel = document.getElementById("chatbot-panel");
  const closeBtn = document.getElementById("chatbot-close-btn");
  const clearBtn = document.getElementById("chatbot-clear-btn");
  const msgList = document.getElementById("chatbot-messages");
  const formEl = document.getElementById("chatbot-form");
  const inputEl = document.getElementById("chatbot-input");
  const sendBtn = document.getElementById("chatbot-send-btn");
  if (!dock || !bar || !panel || !msgList || !formEl || !inputEl) return;

  const DEFAULT_WELCOME =
    "안녕하세요! 국민연금공단(2025.07~2026.06) 원자료와 통계청 2024년 생명표, 그리고 현재 입력하신 조건을 바탕으로 궁금한 점을 알려드릴게요.";

  const loadHistory = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(arr) && arr.length > 0 ? arr : [{ role: "bot", text: DEFAULT_WELCOME }];
    } catch {
      return [{ role: "bot", text: DEFAULT_WELCOME }];
    }
  };

  const saveHistory = (items) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(-30)));
  };

  let history = loadHistory();

  const formatBubbleText = (raw) => {
    return escapeHtml(raw)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\n/g, "<br>");
  };

  const renderMessages = () => {
    msgList.innerHTML = history
      .map((item) => {
        if (item.role === "user") {
          return `
            <div class="chat-msg-row is-user">
              <div class="chat-bubble">${formatBubbleText(item.text)}</div>
            </div>
          `;
        }
        return `
          <div class="chat-msg-row is-bot">
            <img src="/static/img/ai-bot-avatar.svg" alt="AI 로봇" class="chat-bot-avatar" />
            <div class="chat-bot-col">
              <span class="chat-bot-name">연금 도우미 AI</span>
              <div class="chat-bubble">${formatBubbleText(item.text)}</div>
            </div>
          </div>
        `;
      })
      .join("");
    msgList.scrollTop = msgList.scrollHeight;
  };

  const panelHandle = document.getElementById("chatbot-panel-handle");
  const setOpen = (open) => {
    if (open) {
      // 닫혔다 다시 열 때는 항상 원래 기본 크기(54vh)로 복원
      panel.style.height = "";
    }
    dock.classList.toggle("is-open", open);
    bar.setAttribute("aria-expanded", open ? "true" : "false");
    panel.setAttribute("aria-hidden", open ? "false" : "true");
    if (open) {
      renderMessages();
      setTimeout(() => inputEl.focus(), 180);
    }
  };

  // 열린 창 상단 헤더를 잡고 위/아래로 드래그해 높이 조절
  if (panelHandle) {
    let resizeStartY = null;
    let resizeStartH = 0;

    panelHandle.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      resizeStartY = e.clientY;
      resizeStartH = panel.getBoundingClientRect().height;
      panel.classList.add("is-resizing");
      panelHandle.setPointerCapture?.(e.pointerId);
    });

    panelHandle.addEventListener("pointermove", (e) => {
      if (resizeStartY === null) return;
      const minH = 320;
      const maxH = Math.round(window.innerHeight * 0.9);
      const nextH = Math.min(maxH, Math.max(minH, resizeStartH + (resizeStartY - e.clientY)));
      panel.style.height = `${nextH}px`;
    });

    const endResize = () => {
      if (resizeStartY === null) return;
      resizeStartY = null;
      panel.classList.remove("is-resizing");
    };

    panelHandle.addEventListener("pointerup", endResize);
    panelHandle.addEventListener("pointercancel", endResize);
  }

  // 클릭 또는 위로 드래그해서 챗봇 열기
  let dragStartY = null;
  let draggedOpen = false;

  bar.addEventListener("pointerdown", (e) => {
    dragStartY = e.clientY;
    draggedOpen = false;
    bar.setPointerCapture?.(e.pointerId);
  });

  bar.addEventListener("pointermove", (e) => {
    if (dragStartY === null) return;
    if (e.clientY - dragStartY < -18) {
      draggedOpen = true;
      dragStartY = null;
      setOpen(true);
    }
  });

  bar.addEventListener("pointerup", () => {
    dragStartY = null;
  });

  bar.addEventListener("click", () => {
    if (!draggedOpen) setOpen(true);
    draggedOpen = false;
  });

  bar.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    }
  });

  closeBtn?.addEventListener("click", () => setOpen(false));

  // 바깥 화면 클릭 시 부드럽게 아래로 내려가 바 형태로 숨김
  document.addEventListener("click", (e) => {
    if (dock.classList.contains("is-open") && !e.target.closest("#chatbot-dock")) {
      setOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && dock.classList.contains("is-open")) {
      setOpen(false);
    }
  });

  clearBtn?.addEventListener("click", () => {
    history = [{ role: "bot", text: DEFAULT_WELCOME }];
    saveHistory(history);
    renderMessages();
  });

  const buildContext = () => {
    const npsF = getNpsFormulaParams();
    let irpM = 0;
    let privM = 0;
    let totalM = 0;
    if (latestResult) {
      const sc = calcClientScenario(getPrivateMonthlyAdd());
      irpM = sc.irp_only_real || 0;
      privM = sc.priv_only_real || 0;
      totalM = (npsF.retireAge < npsF.npsStartAge ? 0 : npsF.npsMonthly) + irpM + privM;
    }
    const extra = getExtraAssetConfig();
    return {
      current_age: parseNumberInput(document.getElementById("current_age")?.value) || 28,
      retirement_age: npsF.retireAge,
      gender: document.getElementById("gender")?.value || "전체",
      target_monthly_living: parseNumberInput(document.getElementById("target_monthly_living")?.value) || 2500000,
      avg_monthly_income: parseNumberInput(document.getElementById("avg_monthly_income")?.value) || 3500000,
      nps_months: npsF.npsMonths,
      annual_return_rate: Number(document.getElementById("annual_return_rate")?.value) || 4.5,
      inflation_rate: Number(document.getElementById("inflation_rate")?.value) || 2.0,
      custom_monthly_add: getPrivateMonthlyAdd(),
      private_payout_years: extra.privYears,
      irp_payout_years: extra.irpYears,
      nps_calc_mode: npsCalcMode,
      pension_type: npsF.selectedType,
      nps_monthly: npsF.npsMonthly,
      irp_monthly: irpM,
      priv_monthly: privM,
      total_monthly: totalM,
      required_monthly_for_100pct: latestResult?.core_metrics?.required_monthly_for_100pct || 0,
    };
  };

  const sendQuestion = async (text) => {
    const q = text.trim();
    if (!q) return;

    history.push({ role: "user", text: q });
    saveHistory(history);
    renderMessages();

    inputEl.value = "";
    sendBtn.disabled = true;

    history.push({ role: "bot", text: "원자료와 계산식을 확인하고 있어요..." });
    renderMessages();

    try {
      const resp = await fetch("/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: q,
          history: history.slice(-8, -1),
          context: buildContext(),
        }),
      });
      const data = await resp.json();
      history.pop();
      history.push({
        role: "bot",
        text: resp.ok && data.ok ? data.reply : (data.error || "답변을 불러오지 못했습니다."),
      });
    } catch {
      history.pop();
      history.push({ role: "bot", text: "서버와 연결하지 못했습니다. 잠시 후 다시 시도해 주세요." });
    } finally {
      sendBtn.disabled = false;
      saveHistory(history);
      renderMessages();
      inputEl.focus();
    }
  };

  formEl.addEventListener("submit", (e) => {
    e.preventDefault();
    sendQuestion(inputEl.value);
  });

  document.querySelectorAll(".chatbot-chip").forEach((chip) => {
    chip.addEventListener("click", () => sendQuestion(chip.dataset.q || chip.textContent));
  });

  renderMessages();
})();


// ---------------------------------------------------------------------------
// 화려한 VIP 보안 잠금 화면 (비밀번호: 2424) + 자물쇠 해제 & 폭죽/이펙트 엔진
// ---------------------------------------------------------------------------
(function initAuthGate() {
  const gate = document.getElementById("auth-gate");
  if (!gate) {
    document.body.classList.remove("auth-locked");
    return;
  }

  const PASSCODE = "2424";
  const canvas = document.getElementById("auth-fx-canvas");
  const ctx = canvas ? canvas.getContext("2d") : null;
  const form = document.getElementById("auth-form");
  const input = document.getElementById("auth-pin-input");
  const slotsWrap = document.getElementById("auth-pin-boxes");
  const slots = Array.from(document.querySelectorAll("#auth-pin-boxes .auth-pin-slot"));
  const statusMsg = document.getElementById("auth-status-msg");
  const subtitle = document.getElementById("auth-subtitle");
  const lockSvg = document.getElementById("auth-lock-svg");
  const keys = Array.from(document.querySelectorAll(".auth-key"));

  let unlocked = false;
  let animId = null;
  const ambientStars = [];
  const burstParticles = [];

  const resizeCanvas = () => {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  resizeCanvas();
  window.addEventListener("resize", resizeCanvas);

  // 배경 반짝임 파티클 초기화
  for (let i = 0; i < 65; i += 1) {
    ambientStars.push({
      x: Math.random() * (canvas?.width || window.innerWidth),
      y: Math.random() * (canvas?.height || window.innerHeight),
      r: 0.9 + Math.random() * 2.1,
      vy: -0.15 - Math.random() * 0.45,
      vx: (Math.random() - 0.5) * 0.25,
      alpha: 0.2 + Math.random() * 0.7,
      phase: Math.random() * Math.PI * 2,
      color: ["#fde68a", "#38bdf8", "#6ee7b7", "#f472b6"][i % 4],
    });
  }

  const getLockCenter = () => {
    if (!lockSvg) return { x: window.innerWidth / 2, y: window.innerHeight / 2 - 80 };
    const rect = lockSvg.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };

  const spawnBurst = (count, palette, speedMul = 1) => {
    const origin = getLockCenter();
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (2.8 + Math.random() * 11.5) * speedMul;
      const isRibbon = Math.random() < 0.35;
      burstParticles.push({
        x: origin.x + (Math.random() - 0.5) * 26,
        y: origin.y + (Math.random() - 0.5) * 26,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 1.5,
        size: isRibbon ? 4 + Math.random() * 5 : 2.2 + Math.random() * 3.8,
        isRibbon,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.28,
        gravity: 0.14 + Math.random() * 0.08,
        drag: 0.975,
        life: 1,
        decay: 0.011 + Math.random() * 0.012,
        color: palette[Math.floor(Math.random() * palette.length)],
      });
    }
  };

  const renderFx = () => {
    if (!ctx || !canvas) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 1. 배경 별빛 파티클
    for (const s of ambientStars) {
      s.x += s.vx;
      s.y += s.vy;
      s.phase += 0.04;
      if (s.y < -10) s.y = canvas.height + 10;
      if (s.x < -10) s.x = canvas.width + 10;
      if (s.x > canvas.width + 10) s.x = -10;

      const a = Math.max(0.1, Math.min(1, s.alpha + Math.sin(s.phase) * 0.25));
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = s.color;
      ctx.shadowColor = s.color;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. 해제/오류 폭발 파티클
    for (let i = burstParticles.length - 1; i >= 0; i -= 1) {
      const p = burstParticles[i];
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + p.gravity;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vRot;
      p.life -= p.decay;

      if (p.life <= 0) {
        burstParticles.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 14;

      if (p.isRibbon) {
        ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    animId = requestAnimationFrame(renderFx);
  };
  animId = requestAnimationFrame(renderFx);

  const syncSlots = () => {
    const val = (input?.value || "").replace(/\D/g, "").slice(0, 4);
    if (input && input.value !== val) input.value = val;
    slots.forEach((slot, idx) => {
      slot.classList.toggle("is-filled", idx < val.length);
      slot.classList.toggle("is-active", idx === Math.min(val.length, 3));
    });
  };

  const triggerUnlock = () => {
    if (unlocked) return;
    unlocked = true;
    gate.classList.remove("is-wrong");
    gate.classList.add("is-unlocking");
    if (statusMsg) {
      statusMsg.classList.add("is-success");
      statusMsg.textContent = "✨ ACCESS GRANTED! 금고가 열립니다...";
    }
    if (subtitle) {
      subtitle.textContent = "인증 완료 · 화려하게 입장합니다!";
    }

    const celebrationColors = ["#fde047", "#fbbf24", "#38bdf8", "#34d399", "#f472b6", "#ffffff"];
    spawnBurst(110, celebrationColors, 1.15);
    setTimeout(() => spawnBurst(95, celebrationColors, 1.35), 190);
    setTimeout(() => spawnBurst(80, celebrationColors, 0.95), 410);

    setTimeout(() => {
      gate.classList.add("is-leaving");
      document.body.classList.remove("auth-locked");
    }, 1450);

    setTimeout(() => {
      if (animId) cancelAnimationFrame(animId);
      window.removeEventListener("resize", resizeCanvas);
      gate.remove();
    }, 2150);
  };

  const triggerWrong = () => {
    gate.classList.remove("is-wrong");
    void gate.offsetWidth;
    gate.classList.add("is-wrong");
    if (statusMsg) {
      statusMsg.classList.remove("is-success");
      statusMsg.textContent = "⚠️ 비밀번호가 올바르지 않습니다. 다시 입력하세요.";
    }
    spawnBurst(30, ["#f87171", "#fb7185", "#fbbf24"], 0.65);

    setTimeout(() => {
      if (unlocked) return;
      gate.classList.remove("is-wrong");
      if (input) input.value = "";
      syncSlots();
      input?.focus();
    }, 520);
  };

  const verifyPin = () => {
    if (unlocked || !input) return;
    const val = input.value.replace(/\D/g, "");
    if (val === PASSCODE) {
      triggerUnlock();
    } else {
      triggerWrong();
    }
  };

  input?.addEventListener("input", () => {
    if (unlocked) return;
    if (statusMsg) statusMsg.textContent = "";
    syncSlots();
    if (input.value.length === 4) {
      verifyPin();
    }
  });

  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    verifyPin();
  });

  slotsWrap?.addEventListener("click", () => input?.focus());

  keys.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (unlocked || !input) return;
      const key = btn.dataset.key;
      if (statusMsg) statusMsg.textContent = "";
      if (key === "clear") {
        input.value = "";
      } else if (key === "back") {
        input.value = input.value.slice(0, -1);
      } else if (input.value.length < 4) {
        input.value += key;
      }
      syncSlots();
      input.focus();
      if (input.value.length === 4) {
        verifyPin();
      }
    });
  });

  // 화면 어디서든 숫자키/백스페이스를 누르면 바로 입력되도록 지원
  document.addEventListener("keydown", (e) => {
    if (unlocked || !document.body.contains(gate)) return;
    if (document.activeElement !== input) {
      if (/^[0-9]$/.test(e.key) && input && input.value.length < 4) {
        input.value += e.key;
        syncSlots();
        input.focus();
        if (input.value.length === 4) verifyPin();
      } else if (e.key === "Backspace" && input) {
        input.value = input.value.slice(0, -1);
        syncSlots();
        input.focus();
      } else if (e.key === "Enter") {
        verifyPin();
      }
    }
  });

  syncSlots();
  setTimeout(() => input?.focus(), 80);
})();