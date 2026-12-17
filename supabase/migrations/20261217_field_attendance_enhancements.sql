-- ================================================================
-- 외부사업 근태·조정 포털 확장 (2026-12-17)
-- 1. sa_field_rounds: 연도별 1차 초기화를 위해 (emp_no, start_date) 고유 키로 전환
-- 2. sa_field_manual_adjustments: 차수별 조정시간 수동보정 (+/-) 이력 테이블 추가
-- ================================================================

ALTER TABLE public.sa_field_rounds
  DROP CONSTRAINT IF EXISTS sa_field_rounds_emp_no_round_no_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'sa_field_rounds_emp_no_start_date_key'
      AND conrelid = 'public.sa_field_rounds'::regclass
  ) THEN
    ALTER TABLE public.sa_field_rounds
      ADD CONSTRAINT sa_field_rounds_emp_no_start_date_key UNIQUE (emp_no, start_date);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.sa_field_manual_adjustments (
  id          TEXT PRIMARY KEY,
  emp_no      VARCHAR(20) NOT NULL,
  round_start DATE NOT NULL,
  round_no    INTEGER NOT NULL DEFAULT 1,
  hours       NUMERIC(5, 1) NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  created_by  VARCHAR(100),
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sa_field_manual_adj_emp
  ON public.sa_field_manual_adjustments(emp_no, round_start);

ALTER TABLE public.sa_field_manual_adjustments ENABLE ROW LEVEL SECURITY;
