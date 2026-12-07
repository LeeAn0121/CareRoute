import { supabase } from './supabase';
import { VisitScheduleConflictError, type VisitStatus } from './visitSessions';

export type ScheduleShareRow = {
  recipientId: string;
  startTime: string;
  endTime: string;
};

export type ScheduleShareSnapshot = {
  dateKey: string;
  rows: {
    name: string;
    startTime: string;
    endTime: string;
    status: Exclude<VisitStatus, 'cancelled'>;
  }[];
};

export const MAX_SCHEDULE_SHARE_ROWS = 100;
const codePattern = /^[2-9A-HJ-NP-Z]{12}$/;
const timePattern = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const statuses: ReadonlySet<unknown> = new Set(['planned', 'in_progress', 'completed', 'missed']);

const messages = {
  invalid_selection: '공유할 일정을 확인할 수 없습니다. 일정 목록을 새로고침한 뒤 선택 항목과 시간을 확인해 주세요.',
  rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
  unavailable: '코드를 사용할 수 없습니다. 코드를 확인하거나 새 코드를 받아 주세요.',
};

function checkShareResponse(data: unknown, error: { code: string } | null, fallback: string) {
  if (error?.code === '42501') throw new Error('이메일이 확인된 Google 계정으로 로그인해 주세요.');
  if (error) throw new Error(fallback);
  if (data && typeof data === 'object' && 'error' in data) {
    const key = data.error;
    if (typeof key === 'string' && Object.hasOwn(messages, key)) {
      throw new Error(messages[key as keyof typeof messages]);
    }
    throw new Error(fallback);
  }
}

export function isScheduleShareTimeRange({ startTime, endTime }: ScheduleShareRow) {
  return (!startTime || (startTime.length === 5 && timePattern.test(startTime)))
    && (!endTime || (endTime.length === 5 && timePattern.test(endTime) && Boolean(startTime) && endTime > startTime));
}

export function normalizeScheduleShareCode(value: string) {
  if (value.length > 32 || !/^[A-Za-z0-9\t\n\v\f\r -]+$/.test(value)) return '';
  const code = value.replace(/[\t\n\v\f\r -]/g, '').toUpperCase();
  return codePattern.test(code) ? code : '';
}

export async function fetchScheduleShareNames(recipientIds: string[], signal: AbortSignal) {
  const batches = [];
  for (let offset = 0; offset < recipientIds.length; offset += MAX_SCHEDULE_SHARE_ROWS) {
    const ids = recipientIds.slice(offset, offset + MAX_SCHEDULE_SHARE_ROWS);
    batches.push(supabase.from('recipients').select('id,name').in('id', ids).abortSignal(signal));
  }
  const names = new Map<string, string>();
  for (const { data, error } of await Promise.all(batches)) {
    if (error) throw new Error('일정 이름을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.');
    for (const { id, name } of data ?? []) names.set(id, name);
  }
  return names;
}

export async function createScheduleShare(dateKey: string, rows: ScheduleShareRow[]) {
  const fallback = '공유 코드를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
  const requestStarted = performance.now();
  const { data, error } = await supabase.rpc('create_schedule_share', {
    p_date_key: dateKey,
    p_rows: rows.map(({ recipientId, startTime, endTime }) => ({ recipientId, startTime, endTime })),
  });
  checkShareResponse(data, error, fallback);
  const ttl = Date.parse(data?.expiresAt) - Date.parse(data?.serverNow);
  if (typeof data?.code !== 'string' || !codePattern.test(data.code) || !Number.isFinite(ttl)
    || ttl < 0 || ttl > 120_000) {
    throw new Error(fallback);
  }

  // Use the database's remaining lifetime and subtract the full request time.
  // This keeps the display conservative even with mismatched device clocks.
  return { code: data.code as string, deadline: requestStarted + ttl };
}

export async function redeemScheduleShare(input: string): Promise<ScheduleShareSnapshot> {
  const code = normalizeScheduleShareCode(input);
  if (!code) throw new Error(messages.unavailable);
  const fallback = '공유 결과를 확인하지 못했습니다. 내 일정에 추가되었는지 확인해 주세요.';
  const { data, error } = await supabase.rpc('redeem_schedule_share', { p_code: code });
  checkShareResponse(data, error, fallback);
  if (typeof data?.dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.dateKey)
    || !Array.isArray(data.rows) || data.rows.length === 0 || data.rows.length > MAX_SCHEDULE_SHARE_ROWS) {
    throw new Error(fallback);
  }
  const rows = data.rows.map((row: unknown): ScheduleShareSnapshot['rows'][number] => {
    const { name, startTime, endTime, status } = (row ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || typeof startTime !== 'string' || typeof endTime !== 'string'
      || !statuses.has(status)) {
      throw new Error(fallback);
    }
    return { name, startTime, endTime, status: status as ScheduleShareSnapshot['rows'][number]['status'] };
  });
  return { dateKey: data.dateKey, rows };
}

export async function cancelScheduleShare(code: string) {
  const { data, error } = await supabase.rpc('cancel_schedule_share', { p_code: code });
  checkShareResponse(data, error, '공유 코드를 취소하지 못했습니다. 잠시 후 다시 시도해 주세요.');
}

export type SharedVisit = {
  id: string;
  name: string;
  visit_date: string;
  scheduled_start: string | null;
  scheduled_end: string | null;
  status: VisitStatus;
  version: number;
};

export type SharedVisitAction = 'start' | 'cancel' | 'complete' | 'delete' | 'time';

export async function fetchSharedVisits(dates: string[]): Promise<SharedVisit[]> {
  const visits: SharedVisit[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from('shared_visit_schedules')
      .select('id,name,visit_date,scheduled_start,scheduled_end,status,version')
      .in('visit_date', dates).order('visit_date').order('scheduled_start').order('id').range(offset, offset + 499);
    if (error) throw error;
    visits.push(...(data ?? []));
    if (!data || data.length < 500) return visits;
  }
}

export async function mutateSharedVisit(visit: SharedVisit, action: SharedVisitAction, start?: string, end?: string): Promise<SharedVisit> {
  const { data, error } = await supabase.rpc('mutate_shared_visit_schedule', {
    p_id: visit.id, p_expected_version: visit.version, p_action: action,
    p_start_time: start || null, p_end_time: end || null,
  });
  if (error?.code === '40001') throw new VisitScheduleConflictError('다른 기기에서 일정이 변경되었습니다. 다시 불러온 일정을 확인해 주세요.');
  if (error?.code === '42501') throw new VisitScheduleConflictError('이미 삭제됐거나 접근할 수 없는 일정입니다. 목록을 확인해 주세요.');
  if (error?.code === '22023') throw new Error('현재 날짜 또는 방문 상태에서는 이 작업을 할 수 없습니다.');
  if (error) throw new Error('받은 일정을 변경하지 못했습니다. 다시 시도해 주세요.');
  const saved = Array.isArray(data) ? data[0] : data;
  if (!saved || saved.id !== visit.id) throw new Error('저장한 일정을 확인하지 못했습니다. 목록을 다시 확인해 주세요.');
  return saved;
}
