export const rankOptions = ['선임', '책임', '수석', '상무보', '상무', '전무', '대표이사'];
export const positionOptions = ['팀원', '팀장대행', '팀장', '실장', '대표이사'];

export const JIKCHAK_CODE_TO_POSITION = {
  '02': '대표이사',
  '05': '실장',
  '11': '팀장',
  '12': '팀장대행',
  '13': '팀원',
};

export function employeePositionFromMysqlRow(row) {
  const code = String(row?.I_JIKCHAK_CODE ?? row?.i_jikchak_code ?? '').trim();
  const position = JIKCHAK_CODE_TO_POSITION[code] || null;
  return {
    positionCode: position ? code : null,
    position,
  };
}
