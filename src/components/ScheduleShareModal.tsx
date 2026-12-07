'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import * as Checkbox from '@radix-ui/react-checkbox';
import { IconCheck, IconX } from '@tabler/icons-react';
import { Button, IconButton, Modal } from '@/components/ui';
import {
  cancelScheduleShare,
  createScheduleShare,
  fetchScheduleShareNames,
  isScheduleShareTimeRange,
  MAX_SCHEDULE_SHARE_ROWS,
  normalizeScheduleShareCode,
  redeemScheduleShare,
  type ScheduleShareRow,
  type ScheduleShareSnapshot,
} from '@/lib/scheduleSharing';
import { VISIT_STATUS_LABEL } from '@/lib/visitSessions';

type Props = {
  mode: 'send' | 'receive';
  dateKey: string;
  rows: ScheduleShareRow[];
  onClose: () => void;
  onImported: (dateKey: string, count: number) => void;
};

type PendingProps = { onPending: (pending: boolean) => void };

const card = 'rounded-[20px] border border-surface-border bg-surface-muted/40';
const errorText = 'text-sm font-semibold text-red-700 dark:text-red-300';

function formatTime(startTime: string, endTime: string) {
  if (!startTime) return '시간 미정';
  return endTime ? `${startTime} ~ ${endTime}` : startTime;
}

function ActiveCode({
  share,
  onReturn,
  onPending,
}: {
  share: Awaited<ReturnType<typeof createScheduleShare>>;
  onReturn: () => void;
} & PendingProps) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.ceil((share.deadline - performance.now()) / 1000)),
  );
  const [isCancelling, setIsCancelling] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const codeHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    codeHeading.current?.focus();
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((share.deadline - performance.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [share.deadline]);

  const formattedCode = share.code.match(/.{4}/g)?.join('-') ?? share.code;

  async function copy() {
    if (performance.now() >= share.deadline) return;
    setNotice('');
    setError('');
    try {
      await navigator.clipboard.writeText(formattedCode);
      setNotice('공유 코드를 복사했습니다.');
    } catch {
      setError('복사할 수 없습니다. 화면에 표시된 코드를 직접 전달해 주세요.');
    }
  }

  async function cancel() {
    setIsCancelling(true);
    onPending(true);
    setError('');
    try {
      await cancelScheduleShare(share.code);
      onReturn();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setIsCancelling(false);
      onPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <p role="status" className={secondsLeft === 0 ? 'text-sm font-semibold text-foreground' : 'sr-only'}>
        {secondsLeft === 0 ? '공유 코드가 만료되었습니다.' : notice}
      </p>
      {secondsLeft > 0 ? (
        <>
          <div className={`${card} space-y-2 p-4 text-center`}>
            <h3 ref={codeHeading} tabIndex={-1} className="text-sm font-bold text-foreground">공유 코드</h3>
            <p className="select-all break-words font-mono text-2xl font-bold tracking-wide text-primary">{formattedCode}</p>
            <p className="text-sm text-foreground/70">2분 동안 한 번 사용할 수 있습니다.</p>
            <p role="timer" aria-live="off" className="text-sm font-semibold tabular-nums text-foreground/70">
              남은 시간 {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11 flex-1" onClick={() => void copy()} disabled={isCancelling}>코드 복사</Button>
            <Button className="min-h-11 flex-1" variant="ghost" onClick={() => void cancel()} loading={isCancelling}>코드 취소</Button>
          </div>
          {notice && <p aria-hidden="true" className="text-sm text-foreground/70">{notice}</p>}
        </>
      ) : (
        <Button className="min-h-11" fullWidth onClick={onReturn} disabled={isCancelling}>일정 선택으로 돌아가기</Button>
      )}
      {error && <p role="alert" className={errorText}>{error}</p>}
    </div>
  );
}

function SendSchedule({ dateKey, rows, onPending }: Pick<Props, 'dateKey' | 'rows'> & PendingProps) {
  const optionId = useId();
  const [nameResult, setNameResult] = useState<{ ids: string; names: Map<string, string> | null }>();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [share, setShare] = useState<Awaited<ReturnType<typeof createScheduleShare>> | null>(null);
  const [error, setError] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const candidates = [...new Map(rows.map(row => [row.recipientId, row])).values()];
  const ids = JSON.stringify(candidates.map(row => row.recipientId));
  const names = nameResult?.ids === ids ? nameResult.names : undefined;
  const shareableRows = candidates.filter(row => Boolean(names?.get(row.recipientId)) && isScheduleShareTimeRange(row));
  const selectedRows = shareableRows.filter(row => selected.has(row.recipientId));
  const selectionLimit = Math.min(shareableRows.length, MAX_SCHEDULE_SHARE_ROWS);

  useEffect(() => {
    const recipientIds: string[] = JSON.parse(ids);
    if (recipientIds.length === 0) return;
    const request = new AbortController();
    void fetchScheduleShareNames(recipientIds, request.signal).then(
      result => { if (!request.signal.aborted) setNameResult({ ids, names: result }); },
      () => { if (!request.signal.aborted) setNameResult({ ids, names: null }); },
    );
    return () => request.abort();
  }, [ids]);

  function toggle(id: string, checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function selectAll() {
    setSelected(previous => {
      const available = shareableRows.map(row => row.recipientId);
      const next = new Set(available.filter(id => previous.has(id)));
      for (const id of available) {
        if (next.size >= MAX_SCHEDULE_SHARE_ROWS) break;
        next.add(id);
      }
      return next;
    });
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isCreating || selectedRows.length === 0 || selectedRows.length > MAX_SCHEDULE_SHARE_ROWS) return;
    setIsCreating(true);
    onPending(true);
    setError('');
    setAnnouncement('');
    try {
      setShare(await createScheduleShare(dateKey, selectedRows));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setIsCreating(false);
      onPending(false);
    }
  }

  if (share) return <ActiveCode share={share} onPending={onPending} onReturn={() => {
    setAnnouncement('일정 선택으로 돌아왔습니다.');
    setShare(null);
  }} />;

  if (candidates.length === 0) return <p className="text-sm text-foreground/70">공유할 방문 일정이 없습니다.</p>;
  if (names === undefined) return <p role="status" className="text-sm text-foreground/70">일정을 불러오는 중...</p>;
  if (names === null) return <p role="alert" className={errorText}>일정을 불러오지 못했습니다. 잠시 후 다시 열어 주세요.</p>;

  return (
    <form onSubmit={create} className="space-y-4">
      <p role="status" className="sr-only">{announcement}</p>
      <p className="text-sm font-semibold text-foreground/80"><time dateTime={dateKey}>{dateKey}</time></p>
      <fieldset disabled={isCreating}>
        <legend className="mb-2 text-sm font-bold text-foreground">공유할 방문 일정 선택</legend>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <p role="status" className="text-sm font-semibold text-foreground/75">
            {selectedRows.length}건 선택 · 공유 가능 {shareableRows.length}건
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" className="min-h-11 px-3 text-sm" onClick={selectAll} disabled={isCreating || selectedRows.length >= selectionLimit}>전체 선택</Button>
            <Button variant="ghost" className="min-h-11 px-3 text-sm" onClick={() => setSelected(new Set())} disabled={isCreating || selected.size === 0}>전체 해제</Button>
          </div>
        </div>
        {shareableRows.length > MAX_SCHEDULE_SHARE_ROWS && (
          <p className="mb-2 text-sm text-foreground/75">한 번에 최대 {MAX_SCHEDULE_SHARE_ROWS}건을 공유할 수 있습니다.</p>
        )}
        <ul className={`${card} divide-y divide-surface-border`}>
          {candidates.map(row => {
            const name = names.get(row.recipientId);
            const valid = isScheduleShareTimeRange(row);
            const checked = Boolean(name && valid && selected.has(row.recipientId));
            const disabled = isCreating || !name || !valid || (!checked && selectedRows.length >= MAX_SCHEDULE_SHARE_ROWS);
            return (
              <li key={row.recipientId}>
                <div className="relative">
                  <Checkbox.Root
                    id={optionId + row.recipientId}
                    aria-labelledby={optionId + row.recipientId + '-name'}
                    aria-describedby={optionId + row.recipientId + '-time'}
                    className="absolute left-3 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md border border-foreground/40 bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
                    checked={checked}
                    disabled={disabled}
                    onCheckedChange={value => toggle(row.recipientId, value === true)}
                  >
                    <Checkbox.Indicator><IconCheck size={17} aria-hidden="true" /></Checkbox.Indicator>
                  </Checkbox.Root>
                  <label htmlFor={optionId + row.recipientId} className={`flex min-h-12 items-center rounded-xl py-2 pr-3 pl-12 text-sm ${disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer hover:bg-primary/5'}`}>
                    <span className="min-w-0 break-words">
                      <span id={optionId + row.recipientId + '-name'} className="block font-bold text-foreground">{name || '확인할 수 없는 일정'}</span>
                      <span id={optionId + row.recipientId + '-time'} className="block text-foreground/70">{valid ? formatTime(row.startTime, row.endTime) : '방문 시간을 확인해 주세요.'}</span>
                    </span>
                  </label>
                </div>
              </li>
            );
          })}
        </ul>
      </fieldset>
      {error && <p role="alert" className={errorText}>{error}</p>}
      <Button type="submit" className="min-h-11" fullWidth loading={isCreating} disabled={selectedRows.length === 0}>
        {selectedRows.length ? `공유 코드 만들기 (${selectedRows.length}건)` : '공유 코드 만들기'}
      </Button>
    </form>
  );
}

function ReceiveSchedule({ onImported, onClose, onPending }: Pick<Props, 'onImported' | 'onClose'> & PendingProps) {
  const inputId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [code, setCode] = useState('');
  const [snapshot, setSnapshot] = useState<ScheduleShareSnapshot | null>(null);
  const [error, setError] = useState('');
  const [isReceiving, setIsReceiving] = useState(false);
  const normalized = normalizeScheduleShareCode(code);
  const invalid = !normalized && code.replace(/[\s-]/g, '').length >= 12;

  useEffect(() => {
    if (snapshot) heading.current?.focus();
  }, [snapshot]);

  async function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isReceiving || !normalized) return;
    setIsReceiving(true);
    onPending(true);
    setError('');
    try {
      const imported = await redeemScheduleShare(code);
      setSnapshot(imported);
      onImported(imported.dateKey, imported.rows.length);
      setCode('');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setIsReceiving(false);
      onPending(false);
    }
  }

  if (snapshot) {
    return (
      <section className="space-y-3">
        <h3 ref={heading} tabIndex={-1} className="font-bold text-foreground">
          <time dateTime={snapshot.dateKey}>{snapshot.dateKey}</time> 일정 {snapshot.rows.length}건을 내 일정에 추가했습니다.
        </h3>
        <ul className={`${card} divide-y divide-surface-border`}>
          {snapshot.rows.map(({ name, startTime, endTime, status }, index) => (
            <li key={index} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div className="min-w-0 break-words">
                <p className="font-bold text-foreground">{name}</p>
                <p className="text-foreground/70">{formatTime(startTime, endTime)}</p>
              </div>
              <p className="font-semibold text-foreground/80">{VISIT_STATUS_LABEL[status]}</p>
            </li>
          ))}
        </ul>
        <Button fullWidth className="min-h-11" onClick={onClose}>내 일정 보기</Button>
      </section>
    );
  }

  return (
    <form onSubmit={receive} className="space-y-4">
      <div className="space-y-2">
        <label htmlFor={inputId} className="block text-sm font-bold text-foreground">공유 코드</label>
        <input
          id={inputId}
          type="text"
          value={code}
          maxLength={32}
          aria-invalid={invalid}
          aria-describedby={invalid ? inputId + '-hint' : undefined}
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="off"
          disabled={isReceiving}
          onChange={event => {
            setCode(event.target.value);
            setError('');
          }}
          className="min-h-11 w-full rounded-[18px] border border-surface-border bg-surface px-3 font-mono text-base uppercase text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
        />
      </div>
      {invalid && <p id={inputId + '-hint'} className={errorText}>전달받은 코드 12자리를 확인해 주세요.</p>}
      {error && <p role="alert" className={errorText}>{error}</p>}
      <Button type="submit" className="min-h-11" fullWidth loading={isReceiving} disabled={!normalized}>
        내 일정에 추가
      </Button>
    </form>
  );
}

export default function ScheduleShareModal({ mode, dateKey, rows, onClose, onImported }: Props) {
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const onPending = (value: boolean) => {
    pending.current = value;
    setBusy(value);
  };
  const close = () => { if (!pending.current) onClose(); };
  const title = mode === 'send' ? '방문 일정 공유' : '방문 일정 받기';
  const description = mode === 'send'
    ? '선택한 일정의 이름, 시간, 방문 상태와 날짜를 공유합니다.'
    : '받은 공유 코드 12자리를 입력하면 해당 날짜의 내 일정에 추가됩니다.';

  return (
    <Modal open onClose={close} closeOnBackdrop={!busy} title={title} description={description}>
      <div className="flex items-start justify-between gap-3 border-b border-surface-border/60 p-6">
        <div>
          <h2 className="text-xl font-black tracking-tight text-foreground">{title}</h2>
          <p className="mt-1 text-sm text-foreground/70">{description}</p>
        </div>
        <IconButton onClick={close} disabled={busy} aria-label="닫기" className="min-h-11 min-w-11 shrink-0 rounded-[18px] bg-foreground/[0.04] hover:bg-foreground/[0.08]">
          <IconX size={20} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="p-6">
        {mode === 'send' ? <SendSchedule key={dateKey} dateKey={dateKey} rows={rows} onPending={onPending} /> : <ReceiveSchedule onImported={onImported} onClose={close} onPending={onPending} />}
      </div>
    </Modal>
  );
}
