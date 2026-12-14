// 출입기록 조회와 외부사업 근태·조정에서 함께 쓰는 부서명
export const BUSINESS_MANAGEMENT_TEAMS = ['사업관리 1팀', '사업관리 2팀', '사업관리 3팀', '사업관리 4팀'];
export const BUSINESS_DEVELOPMENT_TEAM = '사업개발팀';
export const EXTERNAL_DEPARTMENTS = [BUSINESS_DEVELOPMENT_TEAM, ...BUSINESS_MANAGEMENT_TEAMS];

export const DIRECTOR_DEFAULT_TEAM = '사업관리 4팀';
export const isFieldDirector = ({ dept, position } = {}) =>
  String(dept || '').replace(/\s/g, '') === '외부사업실' && String(position || '').trim() === '실장';
