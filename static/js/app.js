const form = document.getElementById("pension-form");
const submitBtn = document.getElementById("submit-btn");
const btnText = submitBtn.querySelector(".btn-text");
const spinner = submitBtn.querySelector(".spinner");
const loadingIndicator = document.getElementById("loading-indicator");
const errorBox = document.getElementById("error-box");
const emptyState = document.getElementById("empty-state");
const resultsArea = document.getElementById("results-area");
const copyBtn = document.getElementById("copy-btn");
const downloadBtn = document.getElementById("download-btn");
const themeToggleBtn = document.getElementById("theme-toggle");
const themeIcon = document.getElementById("theme-icon");
const themeLabel = document.getElementById("theme-label");
const resetUnpinnedBtn = document.getElementById("reset-unpinned-btn");

let latestResult = null;
let isSubmitting = false;

const DEFAULTS = {
  current_age: "28",
  retirement_age: "65",
  gender: "전체",
  salary_bracket: "5500_under",
  pension_type: "완전노령연금",
  target_monthly_living: "2500000",
  annual_return_rate: "4.5",
  inflation_rate: "2.0",
  custom_monthly_add: "0",
  explanation_level: "intermediate",
};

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
});

// ---------------------------------------------------------------------------
// 2. 원자료 바로가기 키보드 단축키 (Alt + 1 ~ 4)
// ---------------------------------------------------------------------------
document.addEventListener("keydown", (e) => {
  if (e.altKey && ["1", "2", "3", "4"].includes(e.key)) {
    const link = document.querySelector(`.shortcut-pill[data-shortcut="${e.key}"]`);
    if (link) {
      e.preventDefault();
      window.open(link.href, "_blank", "noopener,noreferrer");
    }
  }
});

// ---------------------------------------------------------------------------
// 3. 고정 항목 (Pin) 관리 (localStorage 저장)
// ---------------------------------------------------------------------------
function getPinnedMap() {
  try {
    return JSON.parse(localStorage.getItem("ypp_pinned") || "{}");
  } catch {
    return {};
  }
}

function savePinnedMap(map) {
  localStorage.setItem("ypp_pinned", JSON.stringify(map));
}

function getFieldValue(fieldId) {
  if (fieldId === "explanation_level") {
    const checked = document.querySelector('input[name="explanation_level"]:checked');
    return checked ? checked.value : "intermediate";
  }
  const el = document.getElementById(fieldId);
  return el ? el.value : "";
}

function setFieldValue(fieldId, value) {
  if (fieldId === "explanation_level") {
    const radio = document.querySelector(`input[name="explanation_level"][value="${value}"]`);
    if (radio) radio.checked = true;
    return;
  }
  const el = document.getElementById(fieldId);
  if (el) el.value = value;
}

function syncPinUI() {
  const pinned = getPinnedMap();
  document.querySelectorAll(".pin-btn").forEach((btn) => {
    const fieldId = btn.dataset.pin;
    const isPinned = Object.prototype.hasOwnProperty.call(pinned, fieldId);
    btn.classList.toggle("pinned", isPinned);
    btn.setAttribute("aria-pressed", isPinned ? "true" : "false");
    btn.title = isPinned ? "고정 해제하기" : "이 항목 고정하기";
    const el = document.getElementById(fieldId);
    if (el) el.classList.toggle("is-pinned", isPinned);
  });
}

function restorePinnedValues() {
  const pinned = getPinnedMap();
  Object.entries(pinned).forEach(([fieldId, val]) => {
    setFieldValue(fieldId, val);
  });
  syncPinUI();
}

document.querySelectorAll(".pin-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const fieldId = btn.dataset.pin;
    const pinned = getPinnedMap();
    if (Object.prototype.hasOwnProperty.call(pinned, fieldId)) {
      delete pinned[fieldId];
    } else {
      pinned[fieldId] = getFieldValue(fieldId);
    }
    savePinnedMap(pinned);
    syncPinUI();
  });
});

// 고정된 항목 값이 변경되면 저장된 고정값도 최신화
Object.keys(DEFAULTS).forEach((fieldId) => {
  if (fieldId === "explanation_level") {
    document.querySelectorAll('input[name="explanation_level"]').forEach((r) => {
      r.addEventListener("change", () => {
        const pinned = getPinnedMap();
        if (Object.prototype.hasOwnProperty.call(pinned, fieldId)) {
          pinned[fieldId] = r.value;
          savePinnedMap(pinned);
        }
      });
    });
  } else {
    const el = document.getElementById(fieldId);
    if (el) {
      el.addEventListener("change", () => {
        const pinned = getPinnedMap();
        if (Object.prototype.hasOwnProperty.call(pinned, fieldId)) {
          pinned[fieldId] = el.value;
          savePinnedMap(pinned);
        }
      });
    }
  }
});

resetUnpinnedBtn.addEventListener("click", () => {
  const pinned = getPinnedMap();
  Object.entries(DEFAULTS).forEach(([fieldId, defVal]) => {
    if (!Object.prototype.hasOwnProperty.call(pinned, fieldId)) {
      setFieldValue(fieldId, defVal);
    }
  });
});

restorePinnedValues();

// 생활비 프리셋 버튼
document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".preset-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const targetInput = document.getElementById("target_monthly_living");
    targetInput.value = btn.dataset.target;
    targetInput.dispatchEvent(new Event("change"));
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

function setLoading(loading) {
  isSubmitting = loading;
  submitBtn.disabled = loading;
  btnText.textContent = loading ? "원자료 계산 및 AI 분석 중..." : "원자료 기반 시뮬레이션 실행";
  spinner.classList.toggle("hidden", !loading);
  loadingIndicator.classList.toggle("hidden", !loading);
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
  if (Number.isNaN(data.annual_return_rate) || data.annual_return_rate < 0 || data.annual_return_rate > 15) {
    return "개인연금 예상 연 수익률은 0% 이상 15% 이하로 입력해 주세요.";
  }
  if (Number.isNaN(data.inflation_rate) || data.inflation_rate < 0 || data.inflation_rate > 10) {
    return "예상 물가상승률은 0% 이상 10% 이하로 입력해 주세요.";
  }
  return null;
}

function renderChart(scenarios, npsMonthly, targetLiving) {
  const container = document.getElementById("chart-container");
  container.innerHTML = "";

  const maxVal = Math.max(
    targetLiving * 1.1,
    ...scenarios.map((s) => s.total_monthly_cashflow)
  );
  const targetPct = Math.min(100, (targetLiving / maxVal) * 100);

  scenarios.forEach((s) => {
    const npsPct = (npsMonthly / maxVal) * 100;
    const privPct = (s.private_monthly_fixed / maxVal) * 100;

    const row = document.createElement("div");
    row.className = "chart-row";
    row.innerHTML = `
      <div class="chart-label">${s.label}</div>
      <div class="bar-track" title="총 ${formatWon(s.total_monthly_cashflow)} (충족률 ${s.coverage_pct}%)">
        <div class="bar-nps ${s.private_monthly_fixed === 0 ? "only" : ""}" style="width: ${npsPct.toFixed(2)}%"></div>
        ${s.private_monthly_fixed > 0 ? `<div class="bar-private" style="width: ${privPct.toFixed(2)}%"></div>` : ""}
        <div class="target-line" style="left: ${targetPct.toFixed(2)}%" title="희망 생활비 ${formatWon(targetLiving)}"></div>
      </div>
      <div class="chart-value">${formatWon(s.total_monthly_cashflow)} (${s.coverage_pct}%)</div>
    `;
    container.appendChild(row);
  });
}

function renderTable(scenarios) {
  const tbody = document.querySelector("#scenario-table tbody");
  tbody.innerHTML = "";

  scenarios.forEach((s) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${s.label}</td>
      <td>${formatWon(s.estimated_nest_egg)}</td>
      <td>${formatWon(s.private_monthly_fixed)} / <small>${formatWon(s.private_monthly_life)}</small></td>
      <td><strong>${formatWon(s.total_monthly_cashflow)}</strong> (${s.coverage_pct}%)</td>
      <td>${formatWon(s.annual_tax_refund)}</td>
      <td>${formatWon(s.effective_monthly_cost)}</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderVerification(v) {
  const list = document.getElementById("verification-list");
  list.innerHTML = `
    <li><strong>국민연금 원자료:</strong> ${v.nps_source} (${v.nps_period_range}, 최신월: ${v.nps_latest_period})</li>
    <li><strong>선택 유형 검산 (${v.nps_type_name}):</strong> ${v.nps_type_avg_formula}</li>
    <li><strong>전체 노령연금 가중평균 참고치:</strong> 월 ${formatWon(v.nps_overall_avg)}</li>
    <li><strong>기대여명 원자료:</strong> ${v.life_source} — ${v.life_age_gender} 기준 기대여명 <strong>${v.life_expectancy_years}년</strong></li>
  `;
}

function buildMarkdownReport(res) {
  const m = res.core_metrics;
  const p = res.inputs;
  const v = res.verification;

  const rows = res.scenarios
    .map(
      (s) =>
        `| ${s.label} | ${formatWon(s.estimated_nest_egg)} | ${formatWon(s.private_monthly_fixed)} | ${formatWon(s.total_monthly_cashflow)} (${s.coverage_pct}%) | ${formatWon(s.annual_tax_refund)} |`
    )
    .join("\n");

  return `# 청년 노후 연금 비교 시뮬레이션 리포트

## 1. 입력 조건
- 현재 나이: 만 ${p.current_age}세 / 은퇴 희망 나이: 만 ${p.retirement_age}세 (적립 기간 ${m.years_to_retire}년)
- 성별 기준: ${p.gender} (기대여명 ${m.life_expectancy_years}년)
- 예상 국민연금 유형: ${p.pension_type}
- 희망 노후 월 생활비: ${formatWon(p.target_monthly_living)}
- 개인연금 예상 수익률: ${p.annual_return_rate}% / 물가상승률: ${p.inflation_rate}%
- 설명 수준: ${LEVEL_NAMES[p.explanation_level] || p.explanation_level}

## 2. 원자료 기반 핵심 지표
- 국민연금 1인당 월평균 수령액: **${formatWon(m.nps_monthly)}**
- 국민연금 단독 생활비 충족률: **${m.nps_coverage_pct}%** (월 부족분 ${formatWon(m.monthly_shortfall)})
- 기대여명 기준 총 부족 자금(현재가치): **${formatWon(m.total_shortfall_today)}**

## 3. 시나리오별 비교
| 시나리오 | 예상 적립금 | 개인연금 월 수령(확정형) | 총 월 현금흐름 (충족률) | 연 세액공제 환급 |
| :--- | ---: | ---: | ---: | ---: |
${rows}

## 4. 맞춤형 해석 리포트
${res.ai_report}

---
*원자료 출처: ${v.nps_source} (${v.nps_latest_period}), ${v.life_source} | 검산: ${v.nps_type_avg_formula}*
`;
}

function renderResults(res) {
  latestResult = res;
  const m = res.core_metrics;
  const p = res.inputs;

  document.getElementById("m-nps-monthly").textContent = formatWon(m.nps_monthly);
  document.getElementById("m-nps-type").textContent = `${p.pension_type} (${res.verification.nps_latest_period} 기준)`;

  document.getElementById("m-nps-coverage").textContent = `${m.nps_coverage_pct}%`;
  document.getElementById("m-monthly-shortfall").textContent = `매월 ${formatWon(m.monthly_shortfall)} 부족`;

  document.getElementById("m-life-exp").textContent = `${m.life_expectancy_years}년`;
  document.getElementById("m-accum-years").textContent = `적립 ${m.years_to_retire}년 · 인출 ${m.retire_months}개월`;

  document.getElementById("m-total-shortfall").textContent = formatWon(m.total_shortfall_today);
  document.getElementById("m-future-shortfall").textContent = `물가반영 은퇴시점 월 부족분 ${formatWon(m.future_monthly_shortfall)}`;

  renderChart(res.scenarios, m.nps_monthly, p.target_monthly_living);
  renderTable(res.scenarios);
  renderVerification(res.verification);

  const badge = document.getElementById("ai-badge");
  const levelText = LEVEL_NAMES[p.explanation_level] || "중급";
  badge.textContent = `${levelText} · ${res.ai_status === "gemini" ? "Gemini AI" : "요약 리포트"}`;
  document.getElementById("ai-report-body").textContent = res.ai_report;

  emptyState.classList.add("hidden");
  resultsArea.classList.remove("hidden");
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isSubmitting) return;
  clearError();

  const levelEl = document.querySelector('input[name="explanation_level"]:checked');
  const payload = {
    current_age: Number(document.getElementById("current_age").value),
    retirement_age: Number(document.getElementById("retirement_age").value),
    gender: document.getElementById("gender").value,
    pension_type: document.getElementById("pension_type").value,
    target_monthly_living: Number(document.getElementById("target_monthly_living").value),
    salary_bracket: document.getElementById("salary_bracket").value,
    explanation_level: levelEl ? levelEl.value : "intermediate",
    annual_return_rate: Number(document.getElementById("annual_return_rate").value),
    inflation_rate: Number(document.getElementById("inflation_rate").value),
    custom_monthly_add: Number(document.getElementById("custom_monthly_add").value || 0),
  };

  const clientErr = validateFrontend(payload);
  if (clientErr) {
    showError(clientErr);
    return;
  }

  setLoading(true);
  try {
    const resp = await fetch("/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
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
