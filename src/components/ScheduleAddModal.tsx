import { useState } from 'react';
import { IconChevronRight, IconSearch, IconUser, IconX } from '@tabler/icons-react';
import PrivateImage from '@/components/PrivateImage';
import { IconButton, Modal } from '@/components/ui';

interface Recipient {
  id: string;
  name: string;
  address: string;
  photo_url?: string | null;
  notes?: string | null;
  recurring_weekdays?: string | null;
}

interface Props<T extends Recipient> {
  isOpen: boolean;
  onClose: () => void;
  date: Date;
  allRecipients: T[];
  onSuccess?: () => void;
  onSelectRecipient: (recipient: T) => void;
  isScheduled: (recipient: T) => boolean;
}

export default function ScheduleAddModal<T extends Recipient>({
  isOpen, onClose, date, allRecipients, onSelectRecipient, isScheduled,
}: Props<T>) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const filtered = isOpen ? allRecipients.filter(recipient => (
    !isScheduled(recipient) && (
      !query || recipient.name.toLowerCase().includes(query) || recipient.address?.toLowerCase().includes(query)
    )
  )) : [];

  const title = '방문 일정 추가';
  const dateLabel = `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일`;

  const selectRecipient = (recipient: T) => {
    onClose();
    onSelectRecipient(recipient);
  };

  return (
    <Modal open={isOpen} onClose={onClose} title={title} description={`${dateLabel}에 방문할 어르신을 선택하세요.`}>
      <div className="flex items-start justify-between gap-3 border-b border-surface-border/60 p-4 sm:p-6">
        <div className="min-w-0">
          <h2 className="text-xl font-black tracking-tight text-primary">{title}</h2>
          <p className="mt-1 break-keep text-sm font-bold text-foreground/70">{dateLabel}에 방문할 어르신을 선택하세요.</p>
        </div>
        <IconButton onClick={onClose} aria-label="닫기" className="min-h-11 min-w-11 shrink-0 rounded-[18px] bg-foreground/[0.04] hover:bg-foreground/[0.08]">
          <IconX size={20} />
        </IconButton>
      </div>

      <div className="space-y-3 p-4 sm:p-6">
        <label className="relative block">
          <span className="sr-only">어르신 성함 또는 주소 검색</span>
          <IconSearch aria-hidden="true" size={18} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-foreground/60" />
          <input
            type="search"
            className="min-h-11 w-full rounded-[20px] border border-surface-border/60 bg-surface/90 py-3 pl-11 pr-4 text-base font-bold text-foreground shadow-xs placeholder:text-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
            placeholder="어르신 성함 또는 주소 검색"
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        </label>

        {filtered.length === 0 ? (
          <p role="status" className="rounded-[18px] bg-surface-muted px-4 py-8 text-center text-sm font-bold text-foreground/70">
            {query ? '검색된 어르신이 없습니다.' : '해당 날짜에 추가할 수 있는 어르신이 없습니다.'}
          </p>
        ) : (
          <ul className="space-y-2">
            {filtered.map(recipient => (
              <li key={recipient.id}>
                <button
                  type="button"
                  onClick={() => selectRecipient(recipient)}
                  className="flex min-h-11 w-full items-center gap-3 rounded-[18px] border border-surface-border/60 bg-surface p-3 text-left shadow-xs transition hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 active:scale-[0.98] active:border-primary/40 active:bg-primary/10"
                >
                  <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[14px] bg-primary/10 text-primary">
                    <PrivateImage
                      src={recipient.photo_url}
                      alt=""
                      loading="lazy"
                      className="size-full object-cover"
                      fallback={<IconUser size={22} />}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-base font-bold text-foreground">{recipient.name} 어르신</span>
                    {recipient.address && <span className="mt-0.5 block break-words text-sm text-foreground/70">{recipient.address}</span>}
                  </span>
                  <IconChevronRight aria-hidden="true" size={20} className="shrink-0 text-primary" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
