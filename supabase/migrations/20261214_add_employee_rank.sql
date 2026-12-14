-- 네이버웍스 구성원 levelName → sa_employees.rank 동기화용 컬럼 추가
ALTER TABLE public.sa_employees ADD COLUMN IF NOT EXISTS rank VARCHAR(50);
