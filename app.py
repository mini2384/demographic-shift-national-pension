import logging
import math
import os
from pathlib import Path

import pandas as pd
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from google import genai

# ---------------------------------------------------------------------------
# 1. 환경변수 및 로깅 설정
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
)
logger = logging.getLogger("youth-pension-planner")

app = Flask(__name__)

NPS_CSV_PATH = BASE_DIR / "data" / "노령종류별 지급현황(202507~202606).csv"
LIFE_TABLE_CSV_PATH = BASE_DIR / "data" / "101_DT_1B42_Y_20261201144746.csv"

PENSION_TYPE_DESCRIPTIONS = {
    "완전노령연금": "가입기간 20년 이상을 채우고 정해진 나이부터 100% 정상 수령하는 가장 대표적인 노령연금입니다.",
    "감액노령연금": "최소 가입기간(10년)은 채웠지만 10~19년만 가입해, 가입기간이 짧은 만큼 20년 기준보다 적게 받는 연금입니다.",
    "조기노령연금": "정해진 나이보다 최대 5년 앞당겨(만 60세부터) 미리 받는 대신, 1년당 연 6%(최대 30%)가 평생 깎여서 나오는 연금입니다.",
    "특례노령연금": "국민연금 도입 초기에 이미 나이가 많았던 세대가 5년 이상만 납입해도 받을 수 있도록 예외를 둔 연금으로, 가입기간이 짧아 금액이 적습니다.",
    "분할연금": "혼인 기간(5년 이상) 동안 배우자가 쌓은 노령연금을 이혼 후 수급 나이가 되었을 때 일정 비율(원칙 50%)로 나누어 받는 연금입니다.",
    "완전재직자노령연금": "20년 이상 가입했지만 은퇴 후에도 기준 이상의 근로·사업소득이 있어, 수령 초기 일정 기간 연금 일부가 감액되어 나오는 연금입니다.",
    "감액재직자노령연금": "10~19년 가입자가 연금을 받는 중에 기준 이상의 소득 활동을 하고 있어, 가입기간 감액에 소득 감액이 추가로 적용된 연금입니다.",
    "조기재직자노령연금": "조기노령연금을 신청해 받던 중 다시 기준 이상의 소득 활동을 시작하게 되어 연금액이 조정되는 연금입니다.",
    "전체 평균": "전체 노령연금 수급자 가중평균",
}

TAX_CREDIT_LIMIT_WON = 9_000_000  # 연금저축(600만) + IRP 합산 세액공제 한도
PENSION_INCOME_TAX_RATE = 0.055  # 연금소득세 5.5% (만 55~69세 기준)
NPS_A_VALUE_2026 = 3_089_062  # 국민연금 A값 (전체 가입자 평균소득월액)
NPS_STATUTORY_COEFF = 1.29  # 국민연금법 제51조 기본연금액 계수 (2026년 개정 소득대체율 43% 기준)
NPS_B_MIN = 390_000  # 기준소득월액 하한
NPS_B_MAX = 6_370_000  # 기준소득월액 상한


def calc_statutory_nps_monthly(b_val: int, nps_months: int, receive_mode: str, retirement_age: int) -> int:
    """국민연금법 제51조 범용 기본연금액 산식 (2026년 개정 소득대체율 43%, 계수 1.29, B값 상하한, 조기/연기 년수 반영)."""
    b_clamped = min(NPS_B_MAX, max(NPS_B_MIN, b_val))
    if nps_months >= 240:
        pay_rate = 1.0 + 0.05 * ((nps_months - 240) / 12.0)
    else:
        pay_rate = 0.5 + 0.05 * (max(0, nps_months - 120) / 12.0)

    annual_basic = NPS_STATUTORY_COEFF * (NPS_A_VALUE_2026 + b_clamped) * pay_rate
    if receive_mode == "early":
        early_years = min(5, max(1, 65 - retirement_age)) if retirement_age < 65 else 5
        mode_factor = 1.0 - 0.06 * early_years
    elif receive_mode == "deferred":
        defer_years = min(5, retirement_age - 65) if retirement_age > 65 else 5
        mode_factor = 1.0 + 0.072 * defer_years
    else:
        mode_factor = 1.0

    return round((annual_basic / 12.0) * mode_factor)


# ---------------------------------------------------------------------------
# 2. 원자료 CSV 로드 및 전처리 (pandas)
# ---------------------------------------------------------------------------
def load_nps_summary() -> dict:
    """국민연금공단 노령종류별 지급현황 CSV(cp949, 2줄 헤더)를 pandas로 계산."""
    df = pd.read_csv(NPS_CSV_PATH, encoding="cp949", header=[0, 1])

    # 병합된 월 헤더(Unnamed: ..._level_0)를 직전 월 이름으로 채움
    cleaned_cols = []
    last_month = ""
    for i, (col_top, col_sub) in enumerate(df.columns):
        if i == 0:
            cleaned_cols.append(("구분", "통계급여세부종류"))
            continue
        top_str = str(col_top).strip()
        if not top_str.startswith("Unnamed"):
            last_month = top_str
        cleaned_cols.append((last_month, str(col_sub).strip()))
    df.columns = pd.MultiIndex.from_tuples(cleaned_cols)

    # 기간 목록 추출 (예: '2025년 07월' ~ '2026년 06월')
    periods = []
    for top, _ in df.columns:
        if top != "구분" and top not in periods:
            periods.append(top)

    latest_period = periods[-1]
    earliest_period = periods[0]

    latest_cnt_series = pd.to_numeric(df[(latest_period, "수급자수")], errors="coerce").fillna(0)
    latest_amt_series = pd.to_numeric(df[(latest_period, "금액")], errors="coerce").fillna(0)
    names = df[("구분", "통계급여세부종류")].astype(str).str.strip()

    records = {}
    total_cnt = 0
    total_amt = 0.0

    for idx, name in enumerate(names):
        cnt = int(latest_cnt_series.iloc[idx])
        amt = float(latest_amt_series.iloc[idx])
        avg_monthly = round(amt / cnt) if cnt > 0 else 0
        total_cnt += cnt
        total_amt += amt

        # 최근 12개월 추이 계산
        trend = []
        for p in periods:
            p_cnt = float(pd.to_numeric(df[(p, "수급자수")].iloc[idx], errors="coerce") or 0)
            p_amt = float(pd.to_numeric(df[(p, "금액")].iloc[idx], errors="coerce") or 0)
            trend.append({
                "period": p,
                "recipients": int(p_cnt),
                "total_amount": int(p_amt),
                "avg_monthly": round(p_amt / p_cnt) if p_cnt > 0 else 0,
            })

        first_cnt = trend[0]["recipients"] if trend else cnt
        last_cnt = trend[-1]["recipients"] if trend else cnt
        g_cnt = last_cnt - first_cnt
        g_pct = round((g_cnt / first_cnt) * 100, 1) if first_cnt > 0 else 0.0

        records[name] = {
            "name": name,
            "description": PENSION_TYPE_DESCRIPTIONS.get(name, ""),
            "recipients": cnt,
            "total_amount": int(amt),
            "avg_monthly": avg_monthly,
            "growth_count": g_cnt,
            "growth_pct": g_pct,
            "trend": trend,
        }

    for rec in records.values():
        rec["share_pct"] = round((rec["recipients"] / total_cnt) * 100, 1) if total_cnt > 0 else 0.0

    overall_trend = []
    for p in periods:
        p_total_cnt = int(pd.to_numeric(df[(p, "수급자수")], errors="coerce").fillna(0).sum())
        p_total_amt = float(pd.to_numeric(df[(p, "금액")], errors="coerce").fillna(0).sum())
        overall_trend.append({
            "period": p,
            "recipients": p_total_cnt,
            "total_amount": int(p_total_amt),
            "avg_monthly": round(p_total_amt / p_total_cnt) if p_total_cnt > 0 else 0,
        })

    first_pt = overall_trend[0] if overall_trend else {"recipients": total_cnt, "total_amount": int(total_amt)}
    last_pt = overall_trend[-1] if overall_trend else {"recipients": total_cnt, "total_amount": int(total_amt)}
    recipient_growth_count = last_pt["recipients"] - first_pt["recipients"]
    recipient_growth_pct = round((recipient_growth_count / first_pt["recipients"]) * 100, 2) if first_pt["recipients"] > 0 else 0.0
    amount_growth_pct = round(((last_pt["total_amount"] - first_pt["total_amount"]) / first_pt["total_amount"]) * 100, 2) if first_pt["total_amount"] > 0 else 0.0

    records["전체 평균"] = {
        "name": "전체 평균",
        "description": PENSION_TYPE_DESCRIPTIONS["전체 평균"],
        "recipients": total_cnt,
        "total_amount": int(total_amt),
        "avg_monthly": round(total_amt / total_cnt) if total_cnt > 0 else 0,
        "growth_count": recipient_growth_count,
        "growth_pct": recipient_growth_pct,
        "share_pct": 100.0,
        "trend": overall_trend,
    }

    return {
        "source": "국민연금공단 노령종류별 지급현황",
        "period_range": f"{earliest_period} ~ {latest_period}",
        "earliest_period": earliest_period,
        "latest_period": latest_period,
        "total_recipients": total_cnt,
        "total_amount": int(total_amt),
        "overall_avg_monthly": records["전체 평균"]["avg_monthly"],
        "overall_trend": overall_trend,
        "recipient_growth_count": recipient_growth_count,
        "recipient_growth_pct": recipient_growth_pct,
        "amount_growth_pct": amount_growth_pct,
        "records": records,
    }


def load_life_table_summary() -> dict:
    """통계청 생명표 CSV(2004~2024년)에서 연령별 기대여명, 생존자 수 및 연도별 정지인구 시계열 로드."""
    df = pd.read_csv(LIFE_TABLE_CSV_PATH, encoding="utf-8-sig")
    df["연령별"] = df["연령별"].astype(str).str.strip()
    df["항목"] = df["항목"].astype(str).str.strip()
    df["val_2024"] = pd.to_numeric(df["2024 년"], errors="coerce")

    def parse_age(age_label: str) -> int:
        if "100세" in age_label:
            return 100
        return int(age_label.replace("세", "").strip())

    df["age_num"] = df["연령별"].apply(parse_age)

    life_expectancy = {}
    survivors = {}

    for gender in ("전체", "남자", "여자"):
        le_rows = df[df["항목"] == f"기대여명({gender})[년]"]
        life_expectancy[gender] = {
            int(row["age_num"]): float(row["val_2024"])
            for _, row in le_rows.iterrows()
            if pd.notna(row["val_2024"])
        }
        sv_rows = df[df["항목"] == f"생존자({gender})"]
        survivors[gender] = {
            int(row["age_num"]): float(row["val_2024"])
            for _, row in sv_rows.iterrows()
            if pd.notna(row["val_2024"])
        }

    # 연도별 생명표 피라미드 시계열 (정지인구 Lx 10세 구간별 남자/여자 + e0, e65, 80세 생존확률)
    year_cols = []
    for col in df.columns:
        col_s = str(col).strip()
        if col_s.endswith("년") and col_s[:-1].strip().isdigit():
            year_cols.append((int(col_s[:-1].strip()), col))
    year_cols.sort(key=lambda x: x[0])

    pyramid_series = []
    for yr_num, yr_col in year_cols:
        yr_vals = pd.to_numeric(df[yr_col], errors="coerce")
        df_yr = df.assign(_v=yr_vals)

        e0_row = df_yr[(df_yr["항목"] == "기대여명(전체)[년]") & (df_yr["age_num"] == 0)]["_v"]
        e65_row = df_yr[(df_yr["항목"] == "기대여명(전체)[년]") & (df_yr["age_num"] == 65)]["_v"]
        s80_row = df_yr[(df_yr["항목"] == "생존자(전체)") & (df_yr["age_num"] == 80)]["_v"]

        e0 = round(float(e0_row.iloc[0]), 1) if len(e0_row) and pd.notna(e0_row.iloc[0]) else 0.0
        e65 = round(float(e65_row.iloc[0]), 1) if len(e65_row) and pd.notna(e65_row.iloc[0]) else 0.0
        surv80_pct = round(float(s80_row.iloc[0]) / 1000.0, 1) if len(s80_row) and pd.notna(s80_row.iloc[0]) else 0.0

        male_bands = []
        female_bands = []
        for start_age in range(0, 100, 10):
            end_age = start_age + 9 if start_age < 90 else 100
            m_sum = df_yr[(df_yr["항목"] == "정지인구(남자)") & (df_yr["age_num"].between(start_age, end_age))]["_v"].sum()
            f_sum = df_yr[(df_yr["항목"] == "정지인구(여자)") & (df_yr["age_num"].between(start_age, end_age))]["_v"].sum()
            # 10세 구간 기준 100만 인년(10 * 100,000) 대비 % (실제 생존 유지 비율)
            male_bands.append(round(float(m_sum) / 10000.0, 1))
            female_bands.append(round(float(f_sum) / 10000.0, 1))

        pyramid_series.append({
            "year": yr_num,
            "e0": e0,
            "e65": e65,
            "surv80_pct": surv80_pct,
            "male": male_bands,
            "female": female_bands,
        })

    return {
        "source": "통계청 생명표 (2024년 기준)",
        "life_expectancy": life_expectancy,
        "survivors": survivors,
        "pyramid_series": pyramid_series,
    }


NPS_DATA = load_nps_summary()
LIFE_DATA = load_life_table_summary()


# ---------------------------------------------------------------------------
# 3. 입력 검증 및 시뮬레이션 계산 로직
# ---------------------------------------------------------------------------
def validate_inputs(payload: dict) -> tuple[dict | None, str | None]:
    """사용자 입력값을 검증하고 정제된 dict 또는 오류 메시지를 반환."""
    if not isinstance(payload, dict):
        return None, "요청 형식이 올바르지 않습니다. JSON 데이터를 전송해 주세요."

    try:
        current_age = int(payload.get("current_age", 0))
        retirement_age = int(payload.get("retirement_age", 0))
        target_monthly_living = int(payload.get("target_monthly_living", 0))
        annual_return_rate = float(payload.get("annual_return_rate", 4.5))
        inflation_rate = float(payload.get("inflation_rate", 2.0))
        custom_monthly_add = int(payload.get("custom_monthly_add", 0) or 0)
        raw_nps_custom = payload.get("custom_nps_monthly", None)
        custom_nps_monthly = int(raw_nps_custom) if raw_nps_custom is not None and str(raw_nps_custom).strip() != "" else None
        raw_avg_income = payload.get("avg_monthly_income", None)
        avg_monthly_income = int(raw_avg_income) if raw_avg_income is not None and str(raw_avg_income).strip() != "" else None
        nps_months = int(payload.get("nps_months", 240) or 240)
        nps_receive_mode = str(payload.get("nps_receive_mode", "normal")).strip()
        irp_current_balance = int(payload.get("irp_current_balance", 0) or 0)
        irp_return_rate = float(payload.get("irp_return_rate", 4.0) or 4.0)
        irp_payout_years = int(payload.get("irp_payout_years", 15) or 15)
        irp_receive_mode = str(payload.get("irp_receive_mode", "annuity")).strip()
        private_current_balance = int(payload.get("private_current_balance", 0) or 0)
        insurance_balance = int(payload.get("insurance_balance", 0) or 0)
        private_payout_years = int(payload.get("private_payout_years", 20) or 20)
    except (TypeError, ValueError):
        return None, "나이, 생활비, 수익률 등 숫자 입력칸에 올바른 숫자를 입력해 주세요."

    gender = str(payload.get("gender", "전체")).strip()
    pension_type = str(payload.get("pension_type", "완전노령연금")).strip()
    if pension_type not in NPS_DATA["records"]:
        pension_type = "완전노령연금"
    if nps_receive_mode not in ("early", "normal", "deferred"):
        nps_receive_mode = "normal"
    nps_calc_mode = str(payload.get("nps_calc_mode", "formula")).strip()
    if nps_calc_mode not in ("formula", "actual"):
        nps_calc_mode = "formula"
    salary_bracket = str(payload.get("salary_bracket", "5500_under")).strip()
    explanation_level = str(payload.get("explanation_level", "intermediate")).strip()

    if not (18 <= current_age <= 75):
        return None, "현재 나이는 만 18세 이상 75세 이하로 입력해 주세요."
    if not (current_age < retirement_age <= 80):
        return None, "은퇴 희망 나이는 현재 나이보다 크고 80세 이하로 입력해 주세요."
    if gender not in ("전체", "남자", "여자"):
        return None, "성별 기준은 전체, 남자, 여자 중 하나를 선택해 주세요."
    if custom_nps_monthly is not None and not (0 <= custom_nps_monthly <= 10_000_000):
        return None, "예상 국민연금 월 수령액은 0원 이상 1,000만 원 이하로 입력해 주세요."
    if avg_monthly_income is not None and not (0 <= avg_monthly_income <= 20_000_000):
        return None, "평균 소득월액(B값)은 0원 이상 2,000만 원 이하로 입력해 주세요."
    if not (120 <= nps_months <= 480):
        return None, "국민연금 가입월수는 120개월 이상 480개월 이하로 입력해 주세요."
    if not (500_000 <= target_monthly_living <= 30_000_000):
        return None, "희망 노후 월 생활비는 50만 원 이상 3,000만 원 이하로 입력해 주세요."
    if salary_bracket not in ("5500_under", "5500_over"):
        return None, "총급여 구간 선택값이 올바르지 않습니다."
    if explanation_level not in ("beginner", "intermediate", "advanced"):
        return None, "설명 수준은 초급, 중급, 고급 중 하나를 선택해 주세요."
    if not (0.0 <= annual_return_rate <= 30.0):
        return None, "개인연금 예상 연 수익률은 0% 이상 30% 이하로 입력해 주세요."
    if not (0.0 <= inflation_rate <= 10.0):
        return None, "예상 물가상승률은 0% 이상 10% 이하로 입력해 주세요."
    if custom_monthly_add < 0 or custom_monthly_add > 5_000_000:
        return None, "직접 입력 월 납입액은 0원 이상 500만 원 이하로 입력해 주세요."

    return {
        "current_age": current_age,
        "retirement_age": retirement_age,
        "gender": gender,
        "pension_type": pension_type,
        "custom_nps_monthly": custom_nps_monthly,
        "avg_monthly_income": avg_monthly_income,
        "nps_months": nps_months,
        "nps_receive_mode": nps_receive_mode,
        "nps_calc_mode": nps_calc_mode,
        "target_monthly_living": target_monthly_living,
        "salary_bracket": salary_bracket,
        "explanation_level": explanation_level,
        "annual_return_rate": annual_return_rate,
        "inflation_rate": inflation_rate,
        "custom_monthly_add": custom_monthly_add,
        "irp_current_balance": max(0, irp_current_balance),
        "irp_return_rate": max(0.0, min(30.0, irp_return_rate)),
        "irp_payout_years": max(5, min(40, irp_payout_years)),
        "irp_receive_mode": irp_receive_mode if irp_receive_mode in ("annuity", "lumpsum") else "annuity",
        "private_current_balance": max(0, private_current_balance),
        "insurance_balance": max(0, insurance_balance),
        "private_payout_years": max(5, min(40, private_payout_years)),
    }, None


def calc_life_annuity_monthly(nest_egg: float, retirement_age: int, gender: str, payout_rate: float = 0.025) -> int:
    """생명표 생존자 수(l_x)를 이용해 종신형 월 수령액(세후) 근사 계산."""
    if nest_egg <= 0:
        return 0
    sv_map = LIFE_DATA["survivors"][gender]
    l_retire = sv_map.get(retirement_age, sv_map.get(65, 91814.0))
    if l_retire <= 0:
        return 0

    # 은퇴 나이부터 100세까지 생존확률 가중 연금현가계수(월 분할 수령 근사: 연중앙 t-0.5 할인)
    pv_factor_years = 0.0
    for age in range(retirement_age + 1, 101):
        t = age - retirement_age
        l_age = sv_map.get(age, 0.0)
        prob_survive = l_age / l_retire
        pv_factor_years += prob_survive / ((1.0 + payout_rate) ** (t - 0.5))

    if pv_factor_years <= 0:
        return 0
    annual_gross = nest_egg / pv_factor_years
    monthly_after_tax = (annual_gross / 12.0) * (1.0 - PENSION_INCOME_TAX_RATE)
    return round(monthly_after_tax)


def calc_survival_milestones(retirement_age: int, gender: str) -> list[dict]:
    """생명표 생존자 수(l_x)를 이용해 은퇴 시점 대비 주요 연령대별 생존확률(%) 계산."""
    sv_map = LIFE_DATA["survivors"][gender]
    l_retire = sv_map.get(retirement_age, sv_map.get(65, 91814.0))
    if l_retire <= 0:
        return []

    milestones = []
    for age in (80, 85, 90, 95, 100):
        if age <= retirement_age:
            continue
        l_age = sv_map.get(age, 0.0)
        milestones.append({
            "age": age,
            "prob_pct": round((l_age / l_retire) * 100, 1),
        })
    return milestones


def run_simulation(params: dict) -> dict:
    """원자료 기반 핵심 지표 및 개인연금 납입 시나리오 계산."""
    current_age = params["current_age"]
    retirement_age = params["retirement_age"]
    gender = params["gender"]
    pension_type = params["pension_type"]
    target_living = params["target_monthly_living"]
    salary_bracket = params["salary_bracket"]
    annual_return = params["annual_return_rate"] / 100.0
    inflation = params["inflation_rate"] / 100.0

    # 1) 국민연금 수령액 (원자료 실제 평균 모드 vs 국민연금법 제51조 법정 산식)
    nps_record = NPS_DATA["records"][pension_type]
    if params.get("nps_calc_mode") == "actual":
        nps_monthly = nps_record["avg_monthly"]
    elif params.get("avg_monthly_income") is not None:
        nps_monthly = calc_statutory_nps_monthly(
            params["avg_monthly_income"],
            params["nps_months"],
            params["nps_receive_mode"],
            retirement_age,
        )
    elif params["custom_nps_monthly"] is not None:
        nps_monthly = params["custom_nps_monthly"]
    else:
        nps_monthly = nps_record["avg_monthly"]
    nps_coverage_pct = round((nps_monthly / target_living) * 100, 1)
    monthly_shortfall = max(0, target_living - nps_monthly)

    # 2) 생명표 기반 은퇴 후 기대여명 & 총 부족 자금
    life_exp_map = LIFE_DATA["life_expectancy"][gender]
    life_expectancy_years = round(life_exp_map.get(retirement_age, 21.71), 2)
    retire_months = max(12, round(life_expectancy_years * 12))
    years_to_retire = retirement_age - current_age
    accum_months = years_to_retire * 12

    total_shortfall_today = round(monthly_shortfall * retire_months)
    inflation_factor = (1.0 + inflation) ** years_to_retire
    future_nps_monthly = round(nps_monthly * inflation_factor)
    future_target_living = round(target_living * inflation_factor)
    future_monthly_shortfall = round(monthly_shortfall * inflation_factor)

    # 3) 세액공제율
    tax_credit_rate = 0.165 if salary_bracket == "5500_under" else 0.132

    r_m = annual_return / 12.0
    # 은퇴 후 인출기 보수적 운용이율 (연 2.5% 공시이율 기준)
    payout_r_annual = 0.025
    payout_r_m = payout_r_annual / 12.0
    # 물가반영 실질 수익률 (피셔 방정식)
    real_acc_annual = ((1.0 + annual_return) / (1.0 + inflation)) - 1.0
    real_acc_m = real_acc_annual / 12.0
    real_payout_annual = ((1.0 + payout_r_annual) / (1.0 + inflation)) - 1.0
    real_payout_m = real_payout_annual / 12.0

    # 기존 적립금(IRP + 연금저축 + 연금보험)이 만들어내는 실질 월 수령액 반영
    r_irp_m = (params["irp_return_rate"] / 100.0) / 12.0
    irp_nest = 0.0 if params["irp_receive_mode"] == "lumpsum" else params["irp_current_balance"] * ((1.0 + r_irp_m) ** accum_months)
    priv_init_nest = (params["private_current_balance"] + params["insurance_balance"]) * ((1.0 + r_m) ** accum_months)

    def calc_real_monthly_payout(nom_nest: float, payout_years: int) -> int:
        months = payout_years * 12
        if nom_nest <= 0 or months <= 0:
            return 0
        real_nest = nom_nest / inflation_factor
        if abs(real_payout_m) > 1e-9:
            gross = real_nest * (real_payout_m / (1.0 - (1.0 + real_payout_m) ** (-months)))
        else:
            gross = real_nest / months
        return round(gross * (1.0 - PENSION_INCOME_TAX_RATE))

    existing_irp_real = calc_real_monthly_payout(irp_nest, params["irp_payout_years"])
    existing_priv_real = calc_real_monthly_payout(priv_init_nest, params["private_payout_years"])
    net_monthly_shortfall = max(0, monthly_shortfall - existing_irp_real - existing_priv_real)

    # 목표 생활비(실질 구매력) 100% 달성을 위한 필요 월 추가 납입액 역산 (개인연금 수령기간 & 기존 적립금 반영)
    priv_months = params["private_payout_years"] * 12
    if net_monthly_shortfall <= 0:
        required_monthly_for_100pct = 0
    else:
        gross_needed_monthly = net_monthly_shortfall / (1.0 - PENSION_INCOME_TAX_RATE)
        if abs(real_payout_m) > 1e-9:
            pv_needed_real = gross_needed_monthly * ((1.0 - (1.0 + real_payout_m) ** (-priv_months)) / real_payout_m)
        else:
            pv_needed_real = gross_needed_monthly * priv_months

        if r_m > 0:
            fv_factor = ((1.0 + r_m) ** accum_months - 1.0) / r_m
        else:
            fv_factor = float(accum_months)
        required_monthly_for_100pct = round((pv_needed_real * inflation_factor) / fv_factor / 10_000) * 10_000

    # 4) 국민연금 단독 시나리오 (+ 직접 입력이 있을 때만 추가)
    scenario_specs = [
        ("국민연금 단독", 0, "추가 납입 없음"),
    ]
    if params["custom_monthly_add"] > 0:
        c_amt = params["custom_monthly_add"]
        scenario_specs.append((f"직접 입력 (월 {c_amt // 10_000:,}만)", c_amt, "사용자 지정"))

    scenarios = []
    for label, add_monthly, desc in scenario_specs:
        if add_monthly == 0:
            nest_egg = 0
            real_nest_egg = 0
            private_fixed_after_tax = 0
            real_private_monthly = 0
            private_life_after_tax = 0
            real_private_life = 0
            annual_tax_refund = 0
        else:
            if r_m > 0:
                nest_egg = round(add_monthly * (((1.0 + r_m) ** accum_months - 1.0) / r_m))
            else:
                nest_egg = round(add_monthly * accum_months)

            real_nest_egg = round(nest_egg / inflation_factor)

            # 확정기간형 명목 월 수령액 (기대여명 기간 인출, 연금소득세 5.5% 차감)
            if payout_r_m > 0:
                gross_fixed = nest_egg * (payout_r_m / (1.0 - (1.0 + payout_r_m) ** (-retire_months)))
            else:
                gross_fixed = nest_egg / retire_months
            private_fixed_after_tax = round(gross_fixed * (1.0 - PENSION_INCOME_TAX_RATE))

            # 확정기간형 실질 월 수령액 (물가반영 오늘의 구매력)
            if abs(real_payout_m) > 1e-9:
                gross_real_fixed = real_nest_egg * (real_payout_m / (1.0 - (1.0 + real_payout_m) ** (-retire_months)))
            else:
                gross_real_fixed = real_nest_egg / retire_months
            real_private_monthly = round(gross_real_fixed * (1.0 - PENSION_INCOME_TAX_RATE))

            # 종신형 (생명표 생존확률 반영, 명목/실질 각각 동일 인출 수익률 기준 적용)
            private_life_after_tax = calc_life_annuity_monthly(nest_egg, retirement_age, gender, payout_r_annual)
            real_private_life = calc_life_annuity_monthly(real_nest_egg, retirement_age, gender, real_payout_annual)

            # 연말정산 세액공제 환급액
            annual_contrib = add_monthly * 12
            eligible_contrib = min(annual_contrib, TAX_CREDIT_LIMIT_WON)
            annual_tax_refund = round(eligible_contrib * tax_credit_rate)

        total_monthly_cashflow = future_nps_monthly + private_fixed_after_tax
        real_total_cashflow = nps_monthly + real_private_monthly
        coverage_pct = round((total_monthly_cashflow / future_target_living) * 100, 1) if future_target_living > 0 else 0.0
        real_coverage_pct = round((real_total_cashflow / target_living) * 100, 1)
        remaining_shortfall = max(0, target_living - real_total_cashflow)

        scenarios.append({
            "label": label,
            "description": desc,
            "monthly_add": add_monthly,
            "total_principal": add_monthly * accum_months,
            "estimated_nest_egg": nest_egg,
            "real_nest_egg": real_nest_egg,
            "private_monthly_fixed": private_fixed_after_tax,
            "real_private_monthly": real_private_monthly,
            "private_monthly_life": private_life_after_tax,
            "real_private_life": real_private_life,
            "total_monthly_cashflow": total_monthly_cashflow,
            "real_total_cashflow": real_total_cashflow,
            "coverage_pct": coverage_pct,
            "real_coverage_pct": real_coverage_pct,
            "remaining_shortfall": remaining_shortfall,
            "annual_tax_refund": annual_tax_refund,
            "effective_monthly_cost": max(0, add_monthly - round(annual_tax_refund / 12)),
        })

    # 원자료 기반 인구구조·장수 리스크 인사이트 (국민연금 CSV + 통계청 생명표 CSV)
    custom_sc = scenarios[-1]
    user_priv_nest_nom = priv_init_nest + custom_sc["estimated_nest_egg"]
    user_priv_real_nest = user_priv_nest_nom / inflation_factor
    user_priv_fixed_real = existing_priv_real + calc_real_monthly_payout(custom_sc["estimated_nest_egg"], params["private_payout_years"])
    user_priv_life_nom = calc_life_annuity_monthly(user_priv_nest_nom, retirement_age, gender, payout_r_annual)
    user_priv_life_real = calc_life_annuity_monthly(user_priv_real_nest, retirement_age, gender, real_payout_annual)

    all_types = [
        {
            "name": rec["name"],
            "description": rec["description"],
            "avg_monthly": rec["avg_monthly"],
            "recipients": rec["recipients"],
            "total_amount": rec["total_amount"],
            "amount_share_pct": round((rec["total_amount"] / NPS_DATA["total_amount"]) * 100, 1) if NPS_DATA["total_amount"] > 0 else 0.0,
            "share_pct": rec["share_pct"],
            "growth_count": rec["growth_count"],
            "growth_pct": rec["growth_pct"],
            "trend": rec["trend"],
        }
        for k, rec in NPS_DATA["records"].items()
        if k != "전체 평균"
    ]
    all_types.sort(key=lambda x: x["recipients"], reverse=True)

    compare_types = all_types[:4]

    gender_age_matrix = []
    for m_age in (55, 60, 65, 70):
        row = {"age": m_age, "genders": {}}
        for g_name in ("전체", "남자", "여자"):
            g_le = round(LIFE_DATA["life_expectancy"][g_name].get(m_age, 20.0), 1)
            g_sv = LIFE_DATA["survivors"][g_name]
            l_base = g_sv.get(m_age, 1.0)
            l_90 = g_sv.get(90, 0.0)
            surv_90 = round((l_90 / l_base) * 100, 1) if l_base > 0 else 0.0
            row["genders"][g_name] = {
                "life_expectancy": g_le,
                "expected_age": round(m_age + g_le, 1),
                "survive_90_pct": surv_90,
            }
        gender_age_matrix.append(row)

    survival_milestones = calc_survival_milestones(retirement_age, gender)
    priv_end_age = retirement_age + params["private_payout_years"]
    sv_map = LIFE_DATA["survivors"][gender]
    l_retire = sv_map.get(retirement_age, sv_map.get(65, 91814.0))
    l_end = sv_map.get(min(100, priv_end_age), 0.0)
    survive_past_payout_pct = round((l_end / l_retire) * 100, 1) if l_retire > 0 and priv_end_age <= 100 else 0.0

    return {
        "inputs": params,
        "core_metrics": {
            "nps_monthly": nps_monthly,
            "future_nps_monthly": future_nps_monthly,
            "future_target_living": future_target_living,
            "nps_coverage_pct": nps_coverage_pct,
            "monthly_shortfall": monthly_shortfall,
            "future_monthly_shortfall": future_monthly_shortfall,
            "years_to_retire": years_to_retire,
            "life_expectancy_years": life_expectancy_years,
            "retire_months": retire_months,
            "total_shortfall_today": total_shortfall_today,
            "tax_credit_rate_pct": round(tax_credit_rate * 100, 1),
            "required_monthly_for_100pct": required_monthly_for_100pct,
        },
        "scenarios": scenarios,
        "demographic_insights": {
            "nps_benchmark": {
                "selected_type": pension_type,
                "selected_type_avg": nps_record["avg_monthly"],
                "full_type_avg": NPS_DATA["records"]["완전노령연금"]["avg_monthly"],
                "overall_avg": NPS_DATA["overall_avg_monthly"],
                "total_recipients": NPS_DATA["total_recipients"],
                "total_amount": NPS_DATA["total_amount"],
                "recipient_growth_count": NPS_DATA["recipient_growth_count"],
                "recipient_growth_pct": NPS_DATA["recipient_growth_pct"],
                "amount_growth_pct": NPS_DATA["amount_growth_pct"],
                "period_range": NPS_DATA["period_range"],
                "earliest_period": NPS_DATA["earliest_period"],
                "latest_period": NPS_DATA["latest_period"],
                "overall_trend": NPS_DATA["overall_trend"],
                "type_comparison": compare_types,
                "all_types": all_types,
            },
            "longevity": {
                "gender": gender,
                "retirement_age": retirement_age,
                "life_expectancy_years": life_expectancy_years,
                "expected_death_age": round(retirement_age + life_expectancy_years, 1),
                "survival_milestones": survival_milestones,
                "private_end_age": priv_end_age,
                "survive_past_payout_pct": survive_past_payout_pct,
                "fixed_monthly_real": user_priv_fixed_real,
                "life_monthly_real": user_priv_life_real,
                "payout_years": params["private_payout_years"],
                "gender_age_matrix": gender_age_matrix,
            },
        },
        "verification": {
            "nps_source": NPS_DATA["source"],
            "nps_period_range": NPS_DATA["period_range"],
            "nps_latest_period": NPS_DATA["latest_period"],
            "nps_type_name": pension_type,
            "nps_type_recipients": nps_record["recipients"],
            "nps_type_total_amount": nps_record["total_amount"],
            "nps_type_avg_formula": f"{nps_record['total_amount']:,}원 ÷ {nps_record['recipients']:,}명 = {nps_monthly:,}원",
            "nps_overall_avg": NPS_DATA["overall_avg_monthly"],
            "life_source": LIFE_DATA["source"],
            "life_age_gender": f"{retirement_age}세 ({gender})",
            "life_expectancy_years": life_expectancy_years,
        },
    }


# ---------------------------------------------------------------------------
# 4. Gemini API 맞춤형 해석 리포트 생성
# ---------------------------------------------------------------------------
LEVEL_GUIDES = {
    "beginner": {
        "label": "초급 (초등학생 눈높이)",
        "instruction": "초등학생도 바로 이해할 수 있도록 '용돈 저금통', '돼지저금통 이자' 같은 쉬운 비유를 쓰고, 어려운 금융 용어(세액공제, 연금현가, 실질수익률 등)는 쉬운 말로 풀어서 다정하게 설명하세요.",
    },
    "intermediate": {
        "label": "중급 (고등학생 눈높이)",
        "instruction": "고등학생 경제·금융 수업 수준으로, 복리 효과·물가상승률·세액공제 개념을 명확하고 논리적으로 이해하기 쉽게 설명하세요.",
    },
    "advanced": {
        "label": "고급 (성인 및 전문가 수준)",
        "instruction": "성인 투자자 및 재무 전문가 수준으로, 명목/실질 구매력 괴리, 확정기간형과 생명표 생존율 기반 종신형 현금흐름 비교, 세제적격 연금계좌(연금저축·IRP 900만 원 한도) 세액공제 및 연금소득세(5.5%) 절세 효과를 정량적이고 전문적으로 분석하세요.",
    },
}


def build_fallback_report(sim_result: dict) -> str:
    """Gemini API 키가 없거나 호출 실패 시 설명 수준(초급/중급/고급)에 맞춘 기본 리포트 반환."""
    m = sim_result["core_metrics"]
    p = sim_result["inputs"]
    scenarios = sim_result["scenarios"]
    level = p.get("explanation_level", "intermediate")

    best_mid = next((s for s in scenarios if s["monthly_add"] == 375_000), scenarios[-1])
    best_max = next((s for s in scenarios if s["monthly_add"] == 750_000), scenarios[-1])
    req_100 = m.get("required_monthly_for_100pct", 0)

    if level == "beginner":
        return (
            f"### 1. 나라에서 주는 연금(국민연금)만으로는 얼마나 부족할까?\n"
            f"- 어른이 되어 일을 쉬게 될 때 나라에서 매달 **약 {m['nps_monthly']:,}원**을 줘요. "
            f"({p['pension_type']} 기준이에요!)\n"
            f"- 하지만 내가 쓰고 싶은 한 달 생활비 **{p['target_monthly_living']:,}원**을 채우기엔 "
            f"**{m['nps_coverage_pct']}%**만 모여서, 매달 **{m['monthly_shortfall']:,}원**이 더 필요해요.\n\n"
            f"### 2. 개인 저금통(개인연금)을 하나 더 만들면 어떻게 될까?\n"
            f"- 물가가 오르는 것까지 계산했을 때, 오늘 돈 가치로 목표 생활비 100%를 채우려면 매달 약 **{req_100:,}원**씩 모으면 돼요.\n"
            f"- 예를 들어 매달 **37.5만 원**씩 모으면 오늘 가치로 매달 **{best_mid['real_total_cashflow']:,}원**(목표의 {best_mid['real_coverage_pct']}%)을 쓸 수 있어요.\n\n"
            f"### 3. 세금 보너스(연말정산 환급)까지 챙겨요!\n"
            f"- 저축을 열심히 하면 나라에서 매년 세금을 돌려주는데, 세액공제 한도를 꽉 채워(월 75만 원) 모으면 1년에 약 **{best_max['annual_tax_refund']:,}원**을 보너스처럼 돌려받을 수 있답니다!"
        )

    if level == "advanced":
        return (
            f"### 1. 국민연금 단독 수령 기준 노후 현금흐름 갭(Gap) 분석\n"
            f"- {sim_result['verification']['nps_latest_period']} 원자료 기준 **{p['pension_type']}**의 1인당 월평균 급여는 "
            f"**{m['nps_monthly']:,}원**으로, 목표 월 생활비 **{p['target_monthly_living']:,}원** 대비 소득대체 충족률은 **{m['nps_coverage_pct']}%**입니다.\n"
            f"- 명목금액으로만 비교하면 미래 화폐가치가 과대평가되므로, 연 {p['inflation_rate']}% 물가상승을 할인한 **실질 구매력(현재가치)** 기준으로 평가해야 정확합니다.\n\n"
            f"### 2. 의미 있는 기준 시나리오 비교 (실질가치 vs 명목가치)\n"
            f"- **세액공제 50% (월 37.5만 원)** 적립 시: 명목 적립금 **{best_mid['estimated_nest_egg']:,}원**(실질 가치 **{best_mid['real_nest_egg']:,}원**), "
            f"합산 월 현금흐름은 **실질 {best_mid['real_total_cashflow']:,}원({best_mid['real_coverage_pct']}%)** / 명목 {best_mid['total_monthly_cashflow']:,}원({best_mid['coverage_pct']}%)입니다.\n"
            f"- **실질 구매력 100% 달성 필요 납입액**: 현재가치 기준 부족분({m['monthly_shortfall']:,}원)을 완전히 메우려면 월 약 **{req_100:,}원** 납입이 필요합니다.\n\n"
            f"### 3. 세제 최적화 및 포트폴리오 운용 제언\n"
            f"- 적용 세액공제율 **{m['tax_credit_rate_pct']}%**(연금저축·IRP 합산 연 900만 원 한도) 기준, 월 75만 원(한도 100%) 납입 시 연 **{best_max['annual_tax_refund']:,}원**(실질 월 부담 **{best_max['effective_monthly_cost']:,}원**)의 절세 효과가 발생합니다."
        )

    # default: intermediate (고등학생 수준)
    return (
        f"### 1. 국민연금 단독 수령 시 노후 진단\n"
        f"- 선택하신 **{p['pension_type']}**의 최신 원자료({sim_result['verification']['nps_latest_period']}) 기준 "
        f"1인당 월평균 수령액은 **{m['nps_monthly']:,}원**입니다.\n"
        f"- 희망 노후 월 생활비 **{p['target_monthly_living']:,}원** 대비 충족률은 **{m['nps_coverage_pct']}%**로, "
        f"매월 **{m['monthly_shortfall']:,}원**이 부족합니다.\n\n"
        f"### 2. 물가 반영(실질가치) 기준 개인연금 비교\n"
        f"- 미래의 돈은 물가상승률(연 {p['inflation_rate']}%) 때문에 가치가 줄어들므로, 오늘의 구매력(실질가치)으로 비교하는 것이 중요합니다.\n"
        f"- **세액공제 50% 구간(월 37.5만 원)**을 납입하면 명목상 총 **{best_mid['total_monthly_cashflow']:,}원**이지만, 물가를 반영한 **실질 구매력 기준으로는 월 {best_mid['real_total_cashflow']:,}원(충족률 {best_mid['real_coverage_pct']}%)** 수준입니다.\n"
        f"- 실질 구매력 기준으로 목표 생활비 100%를 채우려면 매월 약 **{req_100:,}원**의 추가 납입이 필요합니다.\n\n"
        f"### 3. 연말정산 세액공제 활용 전략\n"
        f"- 세액공제 최대 한도(연 900만 원 = 월 75만 원)를 채우면 매년 약 **{best_max['annual_tax_refund']:,}원**의 세금을 돌려받아 실질 부담을 줄일 수 있습니다."
    )


def generate_ai_report(sim_result: dict) -> tuple[str, str]:
    """계산된 수치를 바탕으로 Gemini API에 맞춤형 해석 리포트 요청."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model_name = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
    if model_name == "gemini-2.5-flash":
        model_name = "gemini-3.5-flash-lite"

    if not api_key or api_key == "your_gemini_api_key_here":
        logger.info("GEMINI_API_KEY가 설정되지 않아 계산 기반 기본 해석 리포트를 사용합니다.")
        return build_fallback_report(sim_result), "fallback_no_key"

    m = sim_result["core_metrics"]
    p = sim_result["inputs"]
    level_info = LEVEL_GUIDES.get(p.get("explanation_level", "intermediate"), LEVEL_GUIDES["intermediate"])
    scenario_lines = "\n".join(
        f"- {s['label']}: 예상 적립금 {s['estimated_nest_egg']:,}원 / 세후 개인연금(확정형) 월 {s['private_monthly_fixed']:,}원 / "
        f"종신형 월 {s['private_monthly_life']:,}원 / 총 월 현금흐름 {s['total_monthly_cashflow']:,}원 "
        f"(충족률 {s['coverage_pct']}%, 물가반영 실질 {s['real_coverage_pct']}%) / 연간 세액공제 환급 {s['annual_tax_refund']:,}원"
        for s in sim_result["scenarios"]
    )

    prompt = f"""당신은 청년층의 노후 준비를 돕는 친절하고 객관적인 재무 데이터 분석가입니다.
아래는 국민연금공단 원자료와 통계청 생명표를 바탕으로 Python이 직접 계산한 결과입니다.
숫자를 새로 계산하거나 바꾸지 말고, 반드시 제공된 수치만 인용하여 한국어로 3단락(1. 현재 국민연금 진단, 2. 추가 납입 시나리오 비교, 3. 세액공제 및 실행 팁)의 맞춤형 해석 리포트를 마크다운 형식으로 작성하세요.

[설명 수준 지침 - {level_info['label']}]
{level_info['instruction']}

[사용자 조건]
- 현재 나이: 만 {p['current_age']}세 / 은퇴 희망 나이: 만 {p['retirement_age']}세 (적립 기간 {m['years_to_retire']}년)
- 성별 기준: {p['gender']} (은퇴 시점 기대여명 {m['life_expectancy_years']}년)
- 선택 국민연금 유형: {p['pension_type']} (원자료 1인당 월평균 {m['nps_monthly']:,}원)
- 희망 노후 월 생활비: {p['target_monthly_living']:,}원
- 개인연금 예상 연 수익률: {p['annual_return_rate']}% / 물가상승률: {p['inflation_rate']}%
- 세액공제율: {m['tax_credit_rate_pct']}%

[핵심 계산 결과]
- 국민연금 생활비 충족률: {m['nps_coverage_pct']}%
- 월 부족분(현재가치): {m['monthly_shortfall']:,}원 (은퇴 시점 물가반영 월 부족분: {m['future_monthly_shortfall']:,}원)
- 기대여명 기준 총 부족 자금(현재가치): {m['total_shortfall_today']:,}원

[개인연금 납입 시나리오]
{scenario_lines}
"""

    try:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(model=model_name, contents=prompt)
        text = (response.text or "").strip()
        if not text:
            raise ValueError("Gemini API가 빈 응답을 반환했습니다.")
        logger.info("Gemini API(%s) 리포트 생성 성공 (길이: %d자)", model_name, len(text))
        return text, "gemini"
    except Exception as exc:
        logger.warning("Gemini API 호출 실패, 기본 리포트로 대체합니다: %s", exc)
        return build_fallback_report(sim_result), "fallback_error"


# ---------------------------------------------------------------------------
# 5. Flask Routes
# ---------------------------------------------------------------------------
@app.route("/", methods=["GET"])
def index():
    pension_types = [
        {
            "name": k,
            "description": v["description"],
            "avg_monthly": v["avg_monthly"],
            "recipients": v["recipients"],
            "share_pct": v.get("share_pct", 0.0),
            "growth_pct": v.get("growth_pct", 0.0),
        }
        for k, v in NPS_DATA["records"].items()
        if k != "전체 평균"
    ]
    default_params, _ = validate_inputs({
        "current_age": 28,
        "retirement_age": 65,
        "target_monthly_living": 2500000,
        "custom_monthly_add": 300000,
        "private_payout_years": 22,
    })
    initial_insights = run_simulation(default_params)["demographic_insights"]

    return render_template(
        "index.html",
        pension_types=pension_types,
        life_expectancy_table=LIFE_DATA["life_expectancy"],
        life_survivors_table=LIFE_DATA["survivors"],
        life_pyramid_series=LIFE_DATA["pyramid_series"],
        initial_insights=initial_insights,
        nps_meta={
            "source": NPS_DATA["source"],
            "period_range": NPS_DATA["period_range"],
            "latest_period": NPS_DATA["latest_period"],
            "overall_avg": NPS_DATA["overall_avg_monthly"],
        },
    )


@app.route("/analyze", methods=["POST"])
def analyze():
    payload = request.get_json(silent=True)
    logger.info("POST /analyze 요청 수신: %s", payload)

    params, err = validate_inputs(payload)
    if err:
        logger.warning("입력 검증 오류: %s", err)
        return jsonify({"ok": False, "error": err}), 400

    try:
        sim_result = run_simulation(params)
        logger.info(
            "원자료 계산 완료: 유형=%s, 국민연금=%d원, 충족률=%.1f%%, 기대여명=%.2f년",
            params["pension_type"],
            sim_result["core_metrics"]["nps_monthly"],
            sim_result["core_metrics"]["nps_coverage_pct"],
            sim_result["core_metrics"]["life_expectancy_years"],
        )

        sim_result["ok"] = True
        return jsonify(sim_result), 200
    except Exception as exc:
        logger.exception("분석 처리 중 서버 오류 발생: %s", exc)
        return jsonify({"ok": False, "error": "시뮬레이션 계산 중 오류가 발생했습니다. 입력값을 다시 확인해 주세요."}), 500


def build_app_knowledge_context(user_ctx: dict) -> str:
    """우리 앱의 원자료(CSV), 법정 산식, 사용자 현재 입력·결과를 요약한 컨텍스트."""
    nps_lines = "\n".join(
        f"  - {k}: 수급자 {v['recipients']:,}명({v.get('share_pct', 0)}%), 1년 증감 {v.get('growth_pct', 0):+.1f}%, 월평균 {v['avg_monthly']:,}원 ({v['description']})"
        for k, v in NPS_DATA["records"].items()
        if k != "전체 평균"
    )
    life_lines = []
    for age in (55, 60, 65, 70):
        all_le = round(LIFE_DATA["life_expectancy"]["전체"].get(age, 0), 1)
        m_le = round(LIFE_DATA["life_expectancy"]["남자"].get(age, 0), 1)
        f_le = round(LIFE_DATA["life_expectancy"]["여자"].get(age, 0), 1)
        life_lines.append(f"  - 만 {age}세: 전체 {all_le}년(약 {round(age + all_le, 1)}세), 남자 {m_le}년, 여자 {f_le}년")

    cur_ctx = ""
    if isinstance(user_ctx, dict) and user_ctx:
        cur_ctx = (
            f"\n[현재 사용자 화면 입력·결과]\n"
            f"- 현재 나이: 만 {user_ctx.get('current_age', 28)}세 / 은퇴 희망: 만 {user_ctx.get('retirement_age', 65)}세 / 성별 기준: {user_ctx.get('gender', '전체')}\n"
            f"- 희망 노후 월 생활비: {int(user_ctx.get('target_monthly_living', 2500000)):,}원\n"
            f"- 국민연금 계산 모드: {user_ctx.get('nps_calc_mode', 'formula')} ({user_ctx.get('pension_type', '완전노령연금')}) / 예상 국민연금: {int(user_ctx.get('nps_monthly', 0)):,}원\n"
            f"- 퇴직연금(IRP) 월 수령: {int(user_ctx.get('irp_monthly', 0)):,}원 / 개인연금 월 수령: {int(user_ctx.get('priv_monthly', 0)):,}원\n"
            f"- 합산 월 수령액(은퇴 직후): {int(user_ctx.get('total_monthly', 0)):,}원"
        )

    return f"""[우리 앱 원자료 & 법정 산식 요약]
1. 국민연금공단 노령종류별 지급현황 ({NPS_DATA['period_range']}, 최신월 {NPS_DATA['latest_period']}):
  - 전체 수급자: {NPS_DATA['total_recipients']:,}명 (1년 +{NPS_DATA['recipient_growth_pct']}%), 월 총 지급액: {NPS_DATA['total_amount']:,}원, 전체 평균: {NPS_DATA['overall_avg_monthly']:,}원
{nps_lines}

2. 통계청 생명표 (2024년 기준):
{chr(10).join(life_lines)}

3. 계산 공식:
  - 국민연금(2026년 개정): 1.29 × (A {NPS_A_VALUE_2026:,}원 + B) × 가입기간 지급률 ÷ 12 (소득대체율 43%, B값 39만~637만 원, 조기 -6%/년, 연기 +7.2%/년)
  - 퇴직연금(IRP)·개인연금: 적립기 월복리 → 인출기 보수적 공시이율 연 2.5%(물가반영 실질이율) 균등 인출 × 94.5%(연금소득세 5.5% 차감)
  - 세액공제: 연금저축(600만)+IRP 합산 연 900만 원 한도, 총급여 5,500만 원 이하 16.5% / 초과 13.2%
{cur_ctx}"""


def answer_from_app_data(question: str, user_ctx: dict) -> str:
    """API 키가 없거나 호출 실패 시 앱 원자료·수식·현재 사용자 입력값을 활용해 자연어 질문에 맞춤 답변 생성."""
    import re

    q = (question or "").strip()
    ql = q.lower()

    cur_age = int(user_ctx.get("current_age") or 28)
    retire_age = int(user_ctx.get("retirement_age") or 65)
    gender = str(user_ctx.get("gender") or "전체")
    if gender not in LIFE_DATA["life_expectancy"]:
        gender = "전체"
    target = int(user_ctx.get("target_monthly_living") or 2_500_000)
    avg_income = int(user_ctx.get("avg_monthly_income") or 3_500_000)
    nps_months = int(user_ctx.get("nps_months") or 240)
    ret_rate = float(user_ctx.get("annual_return_rate") or 4.5)
    inf_rate = float(user_ctx.get("inflation_rate") or 2.0)
    monthly_add = int(user_ctx.get("custom_monthly_add") or 0)
    nps_m = int(user_ctx.get("nps_monthly") or 0)
    irp_m = int(user_ctx.get("irp_monthly") or 0)
    priv_m = int(user_ctx.get("priv_monthly") or 0)
    total_m = int(user_ctx.get("total_monthly") or (nps_m + irp_m + priv_m))
    req_100 = int(user_ctx.get("required_monthly_for_100pct") or 0)

    # 0) 인사 / 감사 / 정체성
    if any(k in ql for k in ("안녕", "하이", "반가", "헬로", "hello", "hi")) and len(q) <= 18:
        return (
            f"안녕하세요! 현재 설정하신 **만 {cur_age}세 · {retire_age}세 은퇴(희망 생활비 {target:,}원)** 기준으로 언제든 분석해 드릴 수 있어요.\n\n"
            f"연금 상품 비교, 내 결과 요약, 연령대별 준비 전략, 세액공제, 타임라인 그래프 해석 등 궁금한 내용을 편하게 물어보세요!"
        )
    if any(k in q for k in ("고마", "감사", "수고", "굿", "좋아", "최고")) and len(q) <= 20:
        return "도움이 되어 기쁩니다! 다른 조건(은퇴 나이·월 납입액·수익률 등)을 바꿔보시면서 궁금한 점이 생기면 언제든 물어보세요."
    if any(k in q for k in ("누구", "뭐 하는", "뭐할 수", "기능 뭐", "도움말")):
        return (
            f"저는 **국민연금공단({NPS_DATA['latest_period']})**과 **통계청 2024년 생명표** 원자료를 기반으로 답하는 연금 컨설팅 AI예요.\n\n"
            f"- **내 결과 분석**: 국민·퇴직·개인연금 합계와 부족분/초과분 계산\n"
            f"- **맞춤 전략**: 20~50대 연령대별 노후 준비, 연금저축 vs IRP 비교\n"
            f"- **원자료·산식 해설**: 1.29 계수, 8종 노령연금 격차, 기대여명·생존확률, 5.5% 세금·세액공제\n"
            f"- **화면 기능 안내**: 타임라인 빗금(부족/초과), 실질·명목가치, 자율 프리셋 등"
        )

    # 1) 특정 노령연금 유형 질문 (8종 세부 매칭)
    for t_name, desc in PENSION_TYPE_DESCRIPTIONS.items():
        if t_name == "전체 평균":
            continue
        short_name = t_name.replace("노령연금", "")
        if t_name in q or (len(short_name) >= 2 and short_name in q and ("연금" in q or "뭐" in q or "얼마" in q or "설명" in q or "알려" in q or "차이" in q)):
            rec = NPS_DATA["records"].get(t_name)
            if rec:
                return (
                    f"**{t_name}**은(는) {desc}\n\n"
                    f"📊 **원자료({NPS_DATA['latest_period']}) 실제 현황**\n"
                    f"- 수급자 수: **{rec['recipients']:,}명** (전체의 {rec['share_pct']}%, 1년 증감 {rec['growth_pct']:+.1f}%)\n"
                    f"- 1인당 월평균 수령액: **{rec['avg_monthly']:,}원**"
                )

    # 2) 앱 화면 기능 / 타임라인 빗금 / 그래프 / 사용법 질문
    if any(k in q for k in ("빗금", "빨간", "파란", "타임라인", "그래프", "차트", "사용법", "어떻게 쓰", "계산 근거", "프리셋", "고갈")):
        return (
            f"시뮬레이터 화면의 핵심 시각화와 기능 안내입니다.\n\n"
            f"- **2번 타임라인 그래프 빗금**: 전체 합계 실선과 희망 생활비(빨간 점선)의 간극입니다. **연한 빨간 빗금**은 생활비 **부족 구간**, **연한 파란 빗금**은 **초과 여유 구간**을 뜻합니다.\n"
            f"- **ⓘ 계산 근거 버튼**: 국민·퇴직·개인연금 카드 우측 상단을 누르면 적용된 공식·세율·원자료 평균 대비 위치를 바로 확인할 수 있습니다.\n"
            f"- **빠른 프리셋 & 자율 프리셋**: 상단에서 통계청 기준 20~50대 평균값을 원클릭 적용하거나, 내 설정을 최대 5개까지 저장해 비교할 수 있습니다."
        )

    # 3) 연금저축 vs IRP vs 연금보험 상품 비교
    if ("연금저축" in q and ("irp" in ql or "퇴직" in q or "보험" in q)) or any(k in q for k in ("상품 비교", "뭐가 좋", "뭘 먼저", "어디에 넣", "펀드", "연금보험")):
        return (
            f"**사적연금 주요 상품 비교**입니다.\n\n"
            f"- **연금저축펀드(ETF)**: 연 **600만 원** 세액공제 한도, 위험자산 100% 투자 가능, 중도 인출/유연성이 좋아 **20~30대 첫 시작**으로 많이 활용됩니다.\n"
            f"- **IRP(개인형 퇴직연금)**: 연금저축과 합산해 **연 900만 원**까지 세액공제(단, 위험자산 70% 한도·중도 인출 제한). 세액공제 극대화에 유리합니다.\n"
            f"- **연금저축보험 / 일반 연금보험**: 공시이율 기반 안정형이며, 일반 연금보험은 **10년 이상 유지 시 이자 비과세** 및 종신 수령이 강점입니다."
        )

    # 4) 연령대별 맞춤 전략 (20대/30대/40대/50대 또는 일반 준비 방법)
    if any(k in q for k in ("20대", "30대", "40대", "50대", "사회초년", "어떻게 준비", "노후 준비", "전략", "시작")):
        if "20대" in q or "사회초년" in q or (cur_age < 30 and not any(x in q for x in ("30대", "40대", "50대"))):
            return (
                f"**20대 노후 준비 전략** (통계청 20대 월평균 소득 **271만 원** 기준)\n\n"
                f"- **시간이 최대 무기**: 65세 은퇴까지 약 40년 복리가 작용하므로 소액(**월 15만 원** 수준)이라도 연금저축펀드로 일찍 시작하는 것이 핵심입니다.\n"
                f"- **세액공제 활용**: 총급여 5,500만 원 이하라면 납입액의 **16.5%**를 연말정산으로 돌려받아 실질 부담을 줄일 수 있습니다."
            )
        if "30대" in q or (30 <= cur_age < 40 and not any(x in q for x in ("20대", "40대", "50대"))):
            return (
                f"**30대 직장인 전략** (통계청 30대 월평균 소득 **397만 원** 기준)\n\n"
                f"- **3층 연금 균형**: 국민연금 가입기간을 꾸준히 유지하면서 연금저축 + IRP로 월 **30만 원 이상** 적립해 세액공제를 챙기세요.\n"
                f"- **최소 생활비(253만 원) 방어**: 현재 설정({total_m:,}원)으로 부족한 부분을 연금저축·IRP 추가 납입으로 메우는 시뮬레이션을 해보세요."
            )
        if "40대" in q or (40 <= cur_age < 50 and not any(x in q for x in ("20대", "30대", "50대"))):
            return (
                f"**40대 중년층 전략** (통계청 40대 월평균 소득 **469만 원** 기준)\n\n"
                f"- **소득 피크기 집중 적립**: 가계금융복지조사 노후 적정 생활비(**월 354만 원**)를 목표로 세액공제 한도(**연 900만 원 = 월 75만 원**)까지 활용을 검토하세요.\n"
                f"- **은퇴 공백 점검**: 실제 평균 은퇴(63세)와 국민연금 수령(65세) 사이 2년 공백을 IRP·개인연금으로 채우는 설계가 중요합니다."
            )
        return (
            f"**50대 은퇴예정자 전략** (통계청 50대 월평균 소득 **445만 원** 기준)\n\n"
            f"- **인출 설계와 안정성**: 수익률을 보수적(연 3.5~4%)으로 낮춰 점검하고, 통계청 기대여명(63세 기준 약 23년)에 맞춰 **수령 기간을 20년 이상** 길게 잡아야 80세 이후 소득 절벽을 막을 수 있습니다.\n"
            f"- 퇴직금(IRP)은 일시금보다 **연금 수령(5.5% 연금소득세)**이 절세에 유리합니다."
        )

    # 5) 계수 1.29 / 1.2 / 국민연금 계산식 질문
    if "1.29" in q or "1.2" in q or "계수" in q or "산식" in q or "공식" in q or "a값" in ql or "b값" in ql or "소득대체율" in q:
        return (
            f"우리 앱의 국민연금 계산식은 **2026년 개정 국민연금법 제51조**를 따릅니다.\n\n"
            f"- **공식**: `1.29 × (A + B) × 가입기간 지급률 ÷ 12`\n"
            f"- **계수 1.29**: 2026년부터 소득대체율이 40%→**43%**로 상향되면서 기존 `1.2`에서 변경된 법정 계수입니다.\n"
            f"- **A값**: 전체 가입자 평균소득월액 **{NPS_A_VALUE_2026:,}원** / **B값**: 현재 입력하신 소득 **{avg_income:,}원**(39만~637만 원 상하한)\n"
            f"- **현재 설정 가입기간**: **{nps_months}개월({nps_months // 12}년)** 기준이며, 20년 초과 시 1년마다 +5%p씩 늘어납니다."
        )

    # 6) 은퇴 시기 / 가입기간 / 수익률 변경 시 영향 질문
    if any(k in q for k in ("은퇴", "늦추", "당기", "가입기간", "가입월수", "수익률", "복리", "몇 년", "늘리", "줄이")):
        return (
            f"조건 변경 시 시뮬레이션에 반영되는 핵심 영향입니다 (현재 **{cur_age}세 → {retire_age}세 은퇴**, 수익률 **연 {ret_rate}%** 기준).\n\n"
            f"- **은퇴 나이를 늦추면**: 사적연금 **적립·복리 기간**이 늘고 인출 기간은 줄어 월 수령액이 크게 증가합니다. 국민연금도 65세 이후 수령 시 연 **+7.2%**씩 늘어납니다.\n"
            f"- **국민연금 가입기간({nps_months}개월)**: 20년(240개월) 이후부터는 **1년 추가 납입마다 지급률이 +5%p** 올라갑니다.\n"
            f"- **예상 수익률({ret_rate}%)**: 1%p만 달라져도 20~30년 장기 복리 효과로 은퇴 시점 적립금이 크게 달라집니다."
        )

    # 7) 현재 내 결과 / 부족분 / 얼마 필요 질문
    if any(k in q for k in ("내 결과", "내 연금", "부족", "얼마", "현재", "시뮬레이션", "충족", "모자라", "여유", "목표", "생활비", "필요", "합계", "요약")):
        if total_m > 0:
            gap = max(0, target - total_m)
            pct = round((total_m / target) * 100, 1) if target > 0 else 0
            if gap > 0:
                extra_msg = f" 목표 100% 달성을 위해 매월 약 **{req_100:,}원** 수준의 개인연금 추가 납입이 필요합니다." if req_100 > 0 else ""
                status = f"희망 생활비 대비 매월 **{gap:,}원**이 부족합니다.{extra_msg}"
            else:
                status = f"희망 생활비보다 매월 **{total_m - target:,}원** 여유가 있습니다!"
            return (
                f"현재 화면에 설정된 조건(만 {cur_age}세 · {retire_age}세 은퇴 · 월 추가납입 {monthly_add:,}원) 기준 요약입니다.\n\n"
                f"- **국민연금(세전)**: 월 **{nps_m:,}원**\n"
                f"- **퇴직연금(세후)**: 월 **{irp_m:,}원** · **개인연금(세후)**: 월 **{priv_m:,}원**\n"
                f"- **은퇴 직후 합계**: 월 **{total_m:,}원** (목표 {target:,}원 대비 **{pct}%**)\n\n"
                f"👉 {status}"
            )
        return (
            f"아직 시뮬레이션을 실행하지 않으셨거나 계산 전입니다.\n"
            f"왼쪽 **1. 나의 노후 조건 입력**에서 나이·생활비({target:,}원)를 확인한 뒤 **`원자료 기반 시뮬레이션 실행`** 버튼을 누르시면 국민·퇴직·개인연금 예상액과 부족분을 바로 분석해 드려요!"
        )

    # 8) 생명표 / 기대여명 / 생존확률 질문 (질문 내 특정 나이 언급 시 해당 나이 조회)
    if any(k in q for k in ("생명표", "기대여명", "수명", "생존", "종신", "장수", "오래", "몇 살", "몇 세")):
        age_match = re.search(r"(\d{2,3})\s*세", q)
        q_age = int(age_match.group(1)) if age_match else retire_age
        q_age = min(100, max(0, q_age))
        le = round(LIFE_DATA["life_expectancy"][gender].get(q_age, 21.71), 1)
        sv = LIFE_DATA["survivors"][gender]
        l_base = sv.get(q_age, 91814.0)
        p80 = round((sv.get(80, 0) / l_base) * 100, 1) if l_base > 0 and q_age < 80 else None
        p90 = round((sv.get(90, 0) / l_base) * 100, 1) if l_base > 0 and q_age < 90 else None
        prob_line = ""
        if p80 is not None and p90 is not None:
            prob_line = f"- 만 {q_age}세 생존자 중 **80세 생존확률 {p80}%** · **90세 생존확률 {p90}%**\n"
        elif p90 is not None:
            prob_line = f"- 만 {q_age}세 생존자 중 **90세 생존확률 {p90}%**\n"
        return (
            f"**통계청 2024년 생명표** 실측 기준입니다.\n\n"
            f"- **만 {q_age}세 ({gender})** 남은 기대여명: **{le}년** (예상 수명 약 **{round(q_age + le, 1)}세**)\n"
            f"{prob_line}\n"
            f"💡 퇴직·개인연금 탭의 `생명표 기대여명 연동`을 켜두시면 이 기대여명에 맞춰 수령기간이 자동 설정됩니다."
        )

    # 9) 세금 / 세액공제 / 퇴직연금 / 개인연금 질문
    if any(k in q for k in ("세금", "세액공제", "연말정산", "환급", "퇴직", "irp", "개인연금", "소득세", "절세", "5.5", "900")) or "tax" in ql:
        annual_add = monthly_add * 12
        eligible = min(annual_add, TAX_CREDIT_LIMIT_WON)
        refund_low = round(eligible * 0.165)
        refund_high = round(eligible * 0.132)
        personal_refund = (
            f"\n- **현재 월 {monthly_add:,}원 기준**: 연 {annual_add:,}원 납입 시 예상 세금 환급은 연 **{refund_low:,}원**(16.5%) ~ **{refund_high:,}원**(13.2%)입니다."
            if monthly_add > 0 else ""
        )
        return (
            f"**세제 및 사적연금(퇴직·개인연금) 적용 기준**입니다.\n\n"
            f"- **세액공제 한도**: 연금저축(최대 600만) + IRP 합산 **연 900만 원(월 75만 원)**\n"
            f"- **환급률**: 총급여 5,500만 원 이하 **16.5%** (최대 연 148.5만 원) / 초과 **13.2%** (최대 연 118.8만 원)\n"
            f"- **인출 시 세금**: 연금소득세 **5.5%**를 차감(`× 94.5%`)해 세후 실수령액으로 계산하며, 인출기 운용이율은 보수적 공시이율 **연 2.5%**를 적용합니다."
            f"{personal_refund}"
        )

    # 10) 조기수령 vs 연기수령 질문
    if "조기" in q or "연기" in q or "미리" in q or "늦게" in q:
        early_rec = NPS_DATA["records"]["조기노령연금"]
        full_rec = NPS_DATA["records"]["완전노령연금"]
        return (
            f"**국민연금 조기수령 vs 연기수령 비교**입니다.\n\n"
            f"- **조기수령**: 정해진 나이보다 1~5년 앞당겨 받는 대신 **1년당 연 6%(최대 30%)**가 평생 감액됩니다. (실제 원자료 조기노령 평균: 월 **{early_rec['avg_monthly']:,}원** vs 완전노령 **{full_rec['avg_monthly']:,}원**)\n"
            f"- **연기수령**: 1~5년 늦춰 받는 대신 **1년당 연 7.2%(최대 +36%)**가 가산되어 수령액이 늘어납니다."
        )

    # 11) 실질가치 vs 명목가치 / 물가 질문
    if "실질" in q or "명목" in q or "물가" in q or "인플레" in q or "구매력" in q:
        return (
            f"**실질가치 vs 명목가치** 차이입니다 (현재 물가상승률 가정 **연 {inf_rate}%**).\n\n"
            f"- **실질가치(기본값)**: 물가상승률을 할인해 **오늘의 구매력** 기준으로 환산한 금액입니다. 미래 화폐가치를 과대평가하지 않기 위해 기본으로 사용합니다.\n"
            f"- **명목가치**: 은퇴 시점에 통장에 찍히는 미래 화폐 액면가 그대로의 금액입니다. 상단 토글로 언제든 전환해 비교하실 수 있습니다."
        )

    # 12) 8개 노령연금 유형 전체 요약 / 인구구조 / 원자료 출처
    if any(k in q for k in ("8개", "8종", "종류", "유형", "원자료", "인구", "고령", "출처", "통계")):
        full_rec = NPS_DATA["records"]["완전노령연금"]
        red_rec = NPS_DATA["records"]["감액노령연금"]
        early_rec = NPS_DATA["records"]["조기노령연금"]
        return (
            f"우리 앱은 **국민연금공단({NPS_DATA['period_range']})**과 **통계청 2024년 생명표** 원자료를 사용합니다.\n\n"
            f"- **전체 노령연금 수급자**: **{NPS_DATA['total_recipients']:,}명** (1년 새 +{NPS_DATA['recipient_growth_pct']}% 증가)\n"
            f"- **완전노령연금(20년+)**: 월평균 **{full_rec['avg_monthly']:,}원** ({full_rec['share_pct']}%)\n"
            f"- **감액노령연금(10~19년)**: 월평균 **{red_rec['avg_monthly']:,}원** ({red_rec['share_pct']}%)\n"
            f"- **조기노령연금**: 월평균 **{early_rec['avg_monthly']:,}원** ({early_rec['share_pct']}%)\n\n"
            f"우측 상단 `☰ 메뉴 → 02 원자료 인사이트`에서 전체 8종과 생명표 분석을 자세히 보실 수 있어요!"
        )

    # 13) 기본 맥락 기반 응답 (질문을 인식 못 했을 때도 현재 사용자 설정과 함께 안내)
    summary_line = (
        f"현재 설정(만 {cur_age}세 · {retire_age}세 은퇴) 기준 예상 합산 월 수령액은 **{total_m:,}원**(목표 {target:,}원)입니다."
        if total_m > 0
        else f"현재 **만 {cur_age}세 · {retire_age}세 은퇴 · 희망 생활비 {target:,}원**이 입력되어 있습니다."
    )
    return (
        f"입력하신 **“{q[:30]}{'...' if len(q) > 30 else ''}”**에 대해 정확히 매칭되는 세부 항목을 찾지 못해 핵심 안내를 드려요.\n\n"
        f"📌 {summary_line}\n\n"
        f"아래처럼 물어보시면 바로 원자료와 계산식으로 답해드릴 수 있어요:\n"
        f"- **“내 현재 연금 결과·부족분 요약해줘”** / **“30대 노후 준비 어떻게 해야 해?”**\n"
        f"- **“연금저축이랑 IRP 차이가 뭐야?”** / **“타임라인 빨간 빗금이 무슨 뜻이야?”**\n"
        f"- **“계수 1.29 공식 설명해줘”** / **“65세 기대여명과 90세 생존확률 알려줘”**"
    )


@app.route("/chat", methods=["POST"])
def chat():
    payload = request.get_json(silent=True) or {}
    message = str(payload.get("message", "")).strip()
    history = payload.get("history") or []
    user_ctx = payload.get("context") or {}

    if not message:
        return jsonify({"ok": False, "error": "질문 내용을 입력해 주세요."}), 400

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model_name = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip() or "gemini-3.5-flash-lite"
    if model_name == "gemini-2.5-flash":
        model_name = "gemini-3.5-flash-lite"

    if api_key and api_key != "your_gemini_api_key_here":
        try:
            ctx_text = build_app_knowledge_context(user_ctx)
            hist_lines = "\n".join(
                f"{'사용자' if h.get('role') == 'user' else 'AI'}: {str(h.get('text', ''))[:300]}"
                for h in history[-6:]
                if isinstance(h, dict)
            )
            prompt = (
                f"당신은 '청년 노후 연금 비교 시뮬레이터' 사이트 내 카카오톡 스타일 AI 챗봇입니다.\n"
                f"[답변 원칙]\n"
                f"1. 아래 제공된 우리 앱의 실제 원자료(국민연금공단 CSV, 통계청 2024년 생명표 CSV), 법정 산식, 사용자 현재 입력값에서 확인할 수 있는 정보만 그대로 정확히 답변하세요(3~6줄, 핵심 숫자 강조).\n"
                f"2. 우리 앱 자료에 없는 외부 정보(예: 개별 금융사 상품 수익률·수수료·공시이율, 개인별 실제 국민연금 납입내역, 타 연금·기초연금·주택연금 세부 기준, 최신 부동산·세법 개정 세부 조항, 앱과 무관한 일반 지식 등)는 절대 추측하거나 지어내지 마세요.\n"
                f"3. 앱 안에서 알 수 없는 정보라면 반드시 먼저 '해당 정보는 현재 앱의 원자료·계산 범위에 포함되어 있지 않아 정확히 알 수 없습니다.'라고 명확히 밝힌 뒤, 아래 공식 출처 중 가장 알맞은 사이트와 구체적인 검색 키워드를 안내하세요:\n"
                f"   - 개인별 실제 납입이력·예상 수령액: 국민연금공단(nps.or.kr) → '내 연금 알아보기'\n"
                f"   - 연금저축·IRP 금융사별 실제 수익률·수수료: 금융감독원 통합연금포털 / 금융상품 한눈에(finlife.fss.or.kr)\n"
                f"   - 보험사별 연금저축보험·종신연금 공시이율·사업비: 생명보험협회 공시실(pub.insure.or.kr) / 손해보험협회 공시실(kpub.knia.or.kr)\n"
                f"   - 연말정산 세액공제·연금소득세 세부 세법: 국세청 홈택스(hometax.go.kr) → '연금계좌 세액공제'\n"
                f"   - 기타 최신 인구·물가·소득 통계: 통계청 KOSIS(kosis.kr)\n\n"
                f"{ctx_text}\n\n"
                f"[최근 대화]\n{hist_lines}\n\n"
                f"사용자 질문: {message}"
            )
            client = genai.Client(api_key=api_key)
            resp = client.models.generate_content(model=model_name, contents=prompt)
            reply_text = (resp.text or "").strip()
            if reply_text:
                return jsonify({"ok": True, "reply": reply_text, "source": "gemini"}), 200
        except Exception as exc:
            logger.warning("Gemini /chat 호출 실패, 원자료 내장 응답으로 대체: %s", exc)

    reply_text = answer_from_app_data(message, user_ctx)
    return jsonify({"ok": True, "reply": reply_text, "source": "app_data"}), 200


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    debug = os.getenv("FLASK_DEBUG", "true").lower() == "true"
    logger.info("청년 연금 비교 시뮬레이터 서버 시작 (http://127.0.0.1:%d)", port)
    app.run(host="127.0.0.1", port=port, debug=debug, use_reloader=False)
