import { useId, useLayoutEffect, useRef, useState } from 'react';
import { IconCalendarEvent, IconX } from '@tabler/icons-react';
import { VisitScheduleConflictError } from '@/lib/visitSessions';
import { Button, IconButton, Modal } from '@/components/ui';

interface Recipient {
  id: string;
  name: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  recipient: Recipient | null;
  currentDate: Date;
  mode: 'add' | 'edit';
  initialStart: string;
  initialEnd: string;
  onSave: (start: string, end: string) => Promise<void>;
  onReload: () => Promise<string>;
  onRemove?: () => void;
  removeDisabled?: boolean;
}

const TIME_PRESETS = [
  { label: '오전', start: '09:00', end: '11:00' },
  { label: '점심', start: '11:30', end: '13:30' },
  { label: '오후', start: '14:00', end: '16:00' },
  { label: '저녁', start: '16:30', end: '18:30' },
];

const TIME_INPUT_CLASS = 'min-h-11 w-full min-w-0 rounded-[14px] border border-surface-border/60 bg-surface px-3 py-2 text-base font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30';

export default function ScheduleManageModal({
  isOpen, onClose, recipient, currentDate, mode, initialStart, initialEnd, onSave, onRemove, onReload, removeDisabled = false,
}: Props) {
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ draftId: string; message: string; conflict: boolean } | null>(null);
  const [reloadNotice, setReloadNotice] = useState('');
  const pending = useRef(false);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (!isOpen || !recipient) return null;

  const dateLabel = `${currentDate.getFullYear()}년 ${currentDate.getMonth() + 1}월 ${currentDate.getDate()}일`;

  const close = () => {
    if (!pending.current) onClose();
  };

  const save = async (draftId: string, start: string, end: string) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setSaveError(null);
    setReloadNotice('');
    try {
      await onSave(start, end);
    } catch (error) {
      if (mounted.current) {
        const message = error instanceof Error && error.message ? error.message : '일정을 저장하지 못했습니다. 다시 시도해주세요.';
        setSaveError({ draftId, message, conflict: error instanceof VisitScheduleConflictError });
      }
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const reload = async () => {
    if (pending.current || !saveError?.conflict) return;
    pending.current = true;
    setSaving(true);
    try {
      const notice = await onReload();
      if (mounted.current) {
        setSaveError(null);
        setReloadNotice(notice);
      }
    } catch (error) {
      if (mounted.current) setSaveError({ ...saveError, message: error instanceof Error ? error.message : '최신 일정을 불러오지 못했습니다.' });
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <ScheduleDraft
      key={JSON.stringify([recipient.id, dateLabel, mode])}
      recipientName={recipient.name}
      dateLabel={dateLabel}
      mode={mode}
      initialStart={initialStart}
      initialEnd={initialEnd}
      saving={saving}
      saveError={saveError}
      reloadNotice={reloadNotice}
      onReload={reload}
      onClose={close}
      onSave={save}
      onRemove={mode === 'edit' && onRemove ? () => {
        if (!pending.current && !removeDisabled) onRemove();
      } : undefined}
      removeDisabled={removeDisabled}
    />
  );
}

interface ScheduleDraftProps extends Pick<Props, 'mode' | 'initialStart' | 'initialEnd' | 'onClose' | 'onRemove' | 'removeDisabled'> {
  recipientName: string;
  dateLabel: string;
  saving: boolean;
  saveError: { draftId: string; message: string; conflict: boolean } | null;
  reloadNotice: string;
  onReload: () => Promise<void>;
  onSave: (draftId: string, start: string, end: string) => Promise<void>;
}

function ScheduleDraft({
  recipientName, dateLabel, mode, initialStart, initialEnd, saving, saveError, reloadNotice, onReload, onClose, onSave, onRemove, removeDisabled,
}: ScheduleDraftProps) {
  const id = useId();
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const title = mode === 'add' ? '방문 일정 추가' : '방문 일정 수정';
  const description = `${recipientName} 어르신 · ${dateLabel}`;
  const missingStart = Boolean(end && !start);
  const invalidEnd = Boolean(start && end && end <= start);
  const validationError = missingStart
    ? '종료 시간을 지정하려면 시작 시간을 입력해주세요.'
    : invalidEnd ? '종료 시간은 시작 시간보다 늦어야 합니다.' : '';
  const currentSaveError = saveError?.draftId === id ? saveError.message : '';
  const needsReload = saveError?.draftId === id && saveError.conflict;
  const setTimes = (nextStart: string, nextEnd: string) => {
    setStart(nextStart);
    setEnd(nextEnd);
  };

  return (
    <Modal open onClose={onClose} closeOnBackdrop={!saving} title={title} description={description}>
      <div className="flex items-start justify-between gap-3 border-b border-surface-border/60 p-4 sm:p-6">
        <div className="min-w-0 break-words">
          <h2 className="text-xl font-black tracking-tight text-primary">{title}</h2>
          <p className="mt-1 text-base font-bold text-foreground">{recipientName} 어르신</p>
        </div>
        <IconButton onClick={onClose} disabled={saving} aria-label="닫기" className="min-h-11 min-w-11 shrink-0 rounded-[18px] bg-foreground/[0.04] hover:bg-foreground/[0.08]">
          <IconX size={20} />
        </IconButton>
      </div>

      <form onSubmit={event => {
        event.preventDefault();
        if (!validationError && !needsReload) void onSave(id, start, end);
      }}>
        <fieldset disabled={saving} aria-busy={saving} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-4 sm:p-6">
          <div className="flex items-center gap-3 rounded-[18px] border border-primary/10 bg-primary/5 p-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-[14px] bg-primary/10 text-primary">
              <IconCalendarEvent aria-hidden="true" size={22} />
            </span>
            <div className="min-w-0">
              <p className="break-words text-sm font-bold text-foreground">{dateLabel}</p>
              <p className="mt-0.5 text-sm text-foreground/70">이 날짜의 방문 일정에만 적용됩니다.</p>
            </div>
          </div>

          <div className="min-w-0 space-y-3 rounded-[18px] border border-surface-border/60 bg-foreground/[0.03] p-3 dark:bg-white/[0.04]">
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <h3 className="text-sm font-bold text-foreground">방문 시간 (선택)</h3>
              {(start || end) && (
                <button
                  type="button"
                  onClick={() => setTimes('', '')}
                  className="min-h-11 rounded-[14px] px-2 text-sm font-bold text-foreground/70 hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 disabled:opacity-40"
                >
                  시간 지우기
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {TIME_PRESETS.map(preset => {
                const selected = start === preset.start && end === preset.end;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTimes(preset.start, preset.end)}
                    className={`min-h-11 min-w-0 rounded-full border px-3 py-2 text-left text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 active:scale-95 disabled:opacity-40 ${
                      selected ? 'border-primary bg-primary/10 text-foreground' : 'border-surface-border/60 bg-surface text-foreground/70 hover:bg-surface-muted'
                    }`}
                  >
                    {preset.label} {preset.start}~{preset.end}
                  </button>
                );
              })}
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-3 min-[400px]:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-sm font-bold text-foreground/70">시작 시간</span>
                <input
                  type="time"
                  value={start}
                  onChange={event => setStart(event.target.value)}
                  aria-invalid={missingStart || undefined}
                  aria-describedby={missingStart ? `${id}-time-error` : undefined}
                  className={TIME_INPUT_CLASS}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-sm font-bold text-foreground/70">종료 시간</span>
                <input
                  type="time"
                  value={end}
                  onChange={event => setEnd(event.target.value)}
                  aria-invalid={invalidEnd || undefined}
                  aria-describedby={invalidEnd ? `${id}-time-error` : undefined}
                  className={TIME_INPUT_CLASS}
                />
              </label>
            </div>

            {validationError && (
              <p id={`${id}-time-error`} role="alert" className="text-sm font-bold text-red-600 dark:text-red-400">{validationError}</p>
            )}
          </div>

          {currentSaveError && (
            <p role="alert" className="break-words rounded-[18px] border border-red-500/20 bg-red-500/10 p-3 text-sm font-bold text-red-600 dark:text-red-400">
              {currentSaveError}
            </p>
          )}
          {reloadNotice && <p role="status" className="text-sm text-foreground">{reloadNotice}</p>}
          {needsReload && <Button variant="ghost" className="min-h-11" onClick={() => void onReload()}>최신 일정 불러오기</Button>}
          <Button type="submit" fullWidth loading={saving} disabled={Boolean(validationError) || needsReload} className="min-h-11 min-w-0 whitespace-normal rounded-[18px]">
            {saving ? '저장 중...' : currentSaveError ? '다시 저장하기' : '일정 저장하기'}
          </Button>
          {onRemove && (
            <Button variant="danger-ghost" fullWidth disabled={saving || removeDisabled} onClick={onRemove} className="min-h-11 rounded-[18px] dark:text-red-400">
              일정 삭제
            </Button>
          )}
        </fieldset>
      </form>
    </Modal>
  );
}
