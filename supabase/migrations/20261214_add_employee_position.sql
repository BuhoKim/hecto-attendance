-- hr_employee 직책코드(I_JIKCHAK_CODE) · 직책명(position) 동기화 및 팀장대행 리더 RLS 반영
ALTER TABLE public.sa_employees ADD COLUMN IF NOT EXISTS hr_position_code VARCHAR(10);
ALTER TABLE public.sa_employees ADD COLUMN IF NOT EXISTS position VARCHAR(50);

CREATE OR REPLACE FUNCTION SA_is_leader()
RETURNS BOOLEAN AS $$
  SELECT COALESCE(
    (SELECT position IN ('팀장', '팀장대행', '실장', '대표이사') FROM public.SA_profiles WHERE id = auth.uid()),
    FALSE
  );
$$ LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp;
