'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchSharedVisits, type SharedVisit, type SharedVisitAction } from './scheduleSharing';
import { fetchVisitSessions, localDateKey, sessionKey, type VisitSession } from './visitSessions';

export function useVisitDay() {
  const [today, setToday] = useState(localDateKey);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      setToday(localDateKey());
      const next = new Date(); next.setHours(24, 0, 0, 80);
      timer = setTimeout(update, Math.max(80, next.getTime() - Date.now()));
    };
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); window.removeEventListener('focus', update); };
  }, []);
  return today;
}

export function useVisitSessions(today: string, selected: string, month = selected) {
  const [sessions, setSessions] = useState<Record<string, VisitSession>>({});
  const [sharedVisits, setSharedVisits] = useState<SharedVisit[]>([]);
  const [sharedError, setSharedError] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadedDate, setLoadedDate] = useState<string | null>(null);
  const [loadedMonth, setLoadedMonth] = useState<string | null>(null);
  const generation = useRef(0);
  const invalidate = useCallback(() => { ++generation.current; }, []);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true);
    try {
      const dates = new Set([today, selected]);
      const monthStart = new Date(`${month.slice(0, 7)}-01T12:00:00`);
      const monthDays = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
      for (let day = 1; day <= monthDays; day++) dates.add(localDateKey(new Date(monthStart.getFullYear(), monthStart.getMonth(), day)));
      for (const anchor of [today, selected]) {
        for (let offset = -6; offset <= 7; offset++) {
          const date = new Date(`${anchor}T12:00:00`); date.setDate(date.getDate() + offset);
          dates.add(localDateKey(date));
        }
      }
      const [normal, shared] = await Promise.allSettled([fetchVisitSessions([...dates]), fetchSharedVisits([...dates])]);
      if (request !== generation.current) return;
      if (shared.status === 'fulfilled') setSharedVisits(shared.value);
      setSharedError(shared.status === 'rejected');
      if (normal.status === 'rejected') throw normal.reason;
      const rows = normal.value;
      setSessions(previous => {
        const next = Object.fromEntries(Object.entries(previous).filter(([, value]) => !dates.has(value.visit_date)));
        for (const row of rows) next[sessionKey(row.recipient_id, row.visit_date)] = row;
        return next;
      });
      setLoadedDate(selected);
      setLoadedMonth(month.slice(0, 7));
      setError('');
    } catch { if (request === generation.current) setError('방문 기록을 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.'); }
    finally { if (request === generation.current) setLoading(false); }
  }, [today, selected, month]);
  useEffect(() => {
    const initial = setTimeout(() => void refresh(), 0);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('online', onVisible);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(onVisible, 60_000);
    return () => { invalidate(); clearTimeout(initial); clearInterval(timer); window.removeEventListener('online', onVisible); window.removeEventListener('focus', onVisible); document.removeEventListener('visibilitychange', onVisible); };
  }, [invalidate, refresh]);
  // Mutations can complete after the user changes the date. Always refresh
  // the latest committed view instead of the date captured by the click.
  const latestRefresh = useRef(refresh);
  useLayoutEffect(() => { latestRefresh.current = refresh; }, [refresh]);
  const refreshCurrent = useCallback(() => latestRefresh.current(), []);
  const apply = (row: VisitSession) => {
    invalidate();
    setLoading(false);
    setSessions(previous => ({ ...previous, [sessionKey(row.recipient_id, row.visit_date)]: row }));
  };
  const applyShared = (row: SharedVisit, action: SharedVisitAction) => {
    invalidate();
    setLoading(false);
    setSharedVisits(previous => action === 'delete'
      ? previous.filter(item => item.id !== row.id)
      : previous.map(item => item.id === row.id ? row : item));
  };
  return { sharedVisits, sharedError, applyShared, sessions, error, loading, loadedDate, loadedMonth, refresh: refreshCurrent, apply };
}
