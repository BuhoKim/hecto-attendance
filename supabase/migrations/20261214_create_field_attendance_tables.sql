-- ================================================================
-- 외부사업 근태·조정 포털 확장 테이블 (SA_field_*)
-- ================================================================

CREATE TABLE IF NOT EXISTS public.sa_field_projects (
  id         TEXT PRIMARY KEY,
  name       VARCHAR(120) NOT NULL,
  color      VARCHAR(20) NOT NULL DEFAULT '#5B88D6',
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sa_field_member_assignments (
  id           BIGSERIAL PRIMARY KEY,
  emp_no       VARCHAR(20) NOT NULL,
  team_name    VARCHAR(100) NOT NULL,
  project_id   TEXT REFERENCES public.sa_field_projects(id) ON DELETE SET NULL,
  emp_type     VARCHAR(40) NOT NULL DEFAULT '정규직',
  join_date    DATE,
  leave_date   DATE,
  from_date    DATE NOT NULL,
  to_date      DATE,
  created_by   UUID REFERENCES auth.users(id),
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sa_field_member_assign_emp ON public.sa_field_member_assignments(emp_no, from_date);

CREATE TABLE IF NOT EXISTS public.sa_field_rounds (
  id         BIGSERIAL PRIMARY KEY,
  emp_no     VARCHAR(20) NOT NULL,
  round_no   INTEGER NOT NULL,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  is_auto    BOOLEAN NOT NULL DEFAULT FALSE,
  edited_by  VARCHAR(100),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (emp_no, round_no)
);

CREATE TABLE IF NOT EXISTS public.sa_field_period_schedules (
  id            TEXT PRIMARY KEY,
  target_type   VARCHAR(20) NOT NULL CHECK (target_type IN ('member', 'team', 'project')),
  target_id     TEXT NOT NULL,
  start_date    DATE NOT NULL,
  end_date      DATE,
  in_time       VARCHAR(5) NOT NULL,
  out_time      VARCHAR(5) NOT NULL,
  weekdays_only BOOLEAN NOT NULL DEFAULT TRUE,
  reason        TEXT,
  created_by    UUID REFERENCES auth.users(id),
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sa_field_adj_requests (
  id            TEXT PRIMARY KEY,
  emp_no        VARCHAR(20) NOT NULL,
  work_date     DATE NOT NULL,
  slot          VARCHAR(10) NOT NULL DEFAULT 'pm' CHECK (slot IN ('am', 'pm', 'all')),
  hours         NUMERIC(4, 1) NOT NULL,
  reason        TEXT,
  status        VARCHAR(20) NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'cancel_pending', 'cancelled', 'rejected')),
  cancel_reason TEXT,
  cancel_at     DATE,
  decided_by    VARCHAR(100),
  decided_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sa_field_adj_emp_date ON public.sa_field_adj_requests(emp_no, work_date);

CREATE TABLE IF NOT EXISTS public.sa_field_team_days (
  id            BIGSERIAL PRIMARY KEY,
  team_name     VARCHAR(100) NOT NULL,
  work_date     DATE NOT NULL,
  schedule_text VARCHAR(120) DEFAULT '',
  note          TEXT DEFAULT '',
  updated_by    VARCHAR(100),
  updated_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (team_name, work_date)
);

CREATE TABLE IF NOT EXISTS public.sa_field_notices (
  id            TEXT PRIMARY KEY,
  team_name     VARCHAR(100) NOT NULL DEFAULT 'all',
  pinned        BOOLEAN NOT NULL DEFAULT FALSE,
  title         VARCHAR(200) NOT NULL,
  content       TEXT NOT NULL,
  author_emp_no VARCHAR(20),
  author_name   VARCHAR(100),
  author_role   VARCHAR(50),
  created_at    DATE NOT NULL DEFAULT CURRENT_DATE,
  updated_at    DATE
);

CREATE TABLE IF NOT EXISTS public.sa_field_memos (
  id         BIGSERIAL PRIMARY KEY,
  emp_no     VARCHAR(20) NOT NULL,
  work_date  DATE NOT NULL,
  memo       TEXT NOT NULL DEFAULT '',
  updated_by VARCHAR(100),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (emp_no, work_date)
);

CREATE TABLE IF NOT EXISTS public.sa_field_custom_holidays (
  holiday_date DATE PRIMARY KEY,
  name         VARCHAR(100) NOT NULL,
  created_by   VARCHAR(100),
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sa_field_settings (
  key                  TEXT PRIMARY KEY DEFAULT 'default',
  ot_break_rule        VARCHAR(20) NOT NULL DEFAULT 'none',
  approval_mode        VARCHAR(20) NOT NULL DEFAULT 'leader',
  warn_days            INTEGER NOT NULL DEFAULT 20,
  hi_hours             NUMERIC(5, 1) NOT NULL DEFAULT 20.0,
  default_round_months INTEGER NOT NULL DEFAULT 3,
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.sa_field_logs (
  id         BIGSERIAL PRIMARY KEY,
  actor_name VARCHAR(100) NOT NULL,
  message    TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.sa_field_projects           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_member_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_rounds             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_period_schedules   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_adj_requests       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_team_days          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_notices            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_memos              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_custom_holidays    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_settings           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sa_field_logs               ENABLE ROW LEVEL SECURITY;
