-- ================================================================
-- 외부사업 근태·조정 포털 확장 (2026-12-21)
-- 1. sa_field_accrual_reviews: 팀장 승인 기반 초과조정 발생 심사 테이블
-- 2. sa_field_settings: 발생 승인 방식 및 적용 시작일(기존 적립분 보존)
-- 3. sa_field_member_assignments: 부서·프로젝트 이동 시 조정시간 이관 여부
-- ================================================================

CREATE TABLE IF NOT EXISTS public.sa_field_accrual_reviews (
  id              TEXT PRIMARY KEY,
  emp_no          VARCHAR(20) NOT NULL,
  work_date       DATE NOT NULL,
  projected_hours NUMERIC(4, 1) NOT NULL DEFAULT 0,
  approved_hours  NUMERIC(4, 1),
  checkout_time   VARCHAR(5),
  schedule_end    VARCHAR(5),
  status          VARCHAR(20) NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  note            TEXT DEFAULT '',
  decided_by      VARCHAR(100),
  decided_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (emp_no, work_date)
);

CREATE INDEX IF NOT EXISTS idx_sa_field_accrual_emp_date
  ON public.sa_field_accrual_reviews(emp_no, work_date);

ALTER TABLE public.sa_field_accrual_reviews ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.sa_field_settings
  ADD COLUMN IF NOT EXISTS accrual_approval_mode VARCHAR(20) NOT NULL DEFAULT 'leader',
  ADD COLUMN IF NOT EXISTS accrual_approval_start_date DATE NOT NULL DEFAULT DATE '2026-12-21';

INSERT INTO public.sa_field_settings (key, accrual_approval_mode, accrual_approval_start_date)
VALUES ('default', 'leader', DATE '2026-12-21')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.sa_field_member_assignments
  ADD COLUMN IF NOT EXISTS carry_over BOOLEAN NOT NULL DEFAULT FALSE;
