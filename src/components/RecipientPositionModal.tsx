'use client';

import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Container, Marker, NaverMap } from 'react-naver-maps';
import { IconX } from '@tabler/icons-react';
import { Button, IconButton, Modal } from './ui';
import MapErrorBoundary from './MapErrorBoundary';
import { captureAccountStorage } from '@/lib/accountStorage';
import { geocodeRecipientAddress, hasSavedRecipientPosition, isValidCoordinates, type Coordinates } from '@/lib/recipientLocation';
import { supabase } from '@/lib/supabase';

interface RecipientPositionModalProps {
  recipient: { id: string; name: string };
  onClose: () => void;
  onSaved: (position: Coordinates) => void;
}

interface StoredPosition {
  lat: number | null;
  lng: number | null;
  address: string;
  detail_address: string | null;
}

export default function RecipientPositionModal({ recipient, onClose, onSaved }: RecipientPositionModalProps) {
  const [stored, setStored] = useState<StoredPosition | null>(null);
  const [origin, setOrigin] = useState<Coordinates | null>(null);
  const [draft, setDraft] = useState<Coordinates | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const saveInFlight = useRef(false);
  const markerRef = useRef<ComponentRef<typeof Marker>>(null);

  useEffect(() => {
    const scope = captureAccountStorage();
    const request = new AbortController();
    const load = async () => {
      try {
        const { data, error } = await supabase.from('recipients')
          .select('lat,lng,address,detail_address').eq('id', recipient.id)
          .abortSignal(request.signal).single<StoredPosition>();
        if (error || !data) throw new Error('저장된 위치를 불러오지 못했습니다. 다시 시도해 주세요.');
        const point = hasSavedRecipientPosition(data)
          ? { lat: data.lat, lng: data.lng }
          : await geocodeRecipientAddress(data.address, data.detail_address ?? undefined, request.signal);
        if (request.signal.aborted || !scope.isCurrent()) return;
        setStored(data);
        setOrigin(point);
        setDraft(null);
      } catch (cause) {
        if (!request.signal.aborted && scope.isCurrent()) {
          setError(cause instanceof Error ? cause.message : '지도 위치를 불러오지 못했습니다.');
        }
      } finally {
        if (!request.signal.aborted && scope.isCurrent()) setLoading(false);
      }
    };
    void load();
    return () => request.abort();
  }, [recipient.id, attempt]);

  const move = (coord: { x: number; y: number }) => {
    const point = { lat: coord.y, lng: coord.x };
    if (!saveInFlight.current && isValidCoordinates(point)) setDraft(point);
  };

  const reload = () => {
    setError('');
    setStored(null);
    setOrigin(null);
    setDraft(null);
    setLoading(true);
    setAttempt(value => value + 1);
  };

  const changed = draft !== null && (draft.lat !== stored?.lat || draft.lng !== stored?.lng);

  const save = async () => {
    const scope = captureAccountStorage();
    if (!draft || !stored || !changed || saveInFlight.current || !scope.isCurrent()) return;
    saveInFlight.current = true;
    setSaving(true);
    setError('');
    try {
      let update = supabase.from('recipients').update(draft).eq('id', recipient.id).eq('address', stored.address);
      update = stored.detail_address === null ? update.is('detail_address', null) : update.eq('detail_address', stored.detail_address);
      update = stored.lat === null ? update.is('lat', null) : update.eq('lat', stored.lat);
      update = stored.lng === null ? update.is('lng', null) : update.eq('lng', stored.lng);
      const { data, error } = await update.select('lat,lng').maybeSingle<Coordinates>();
      if (!scope.isCurrent()) return;
      if (error) throw new Error('위치를 저장하지 못했습니다. 연결 상태를 확인하고 다시 시도해 주세요.');
      if (!isValidCoordinates(data)) throw new Error('주소나 위치가 변경되었습니다. 저장된 위치를 다시 불러와 주세요.');
      onSaved(data);
    } catch (cause) {
      if (scope.isCurrent()) setError(cause instanceof Error ? cause.message : '위치를 저장하지 못했습니다.');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!saveInFlight.current) onClose(); }} closeOnBackdrop={!saving}>
      <div className="space-y-4 px-4 py-5 sm:px-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-xl font-black text-foreground">마커 위치 수정</h2>
            <p className="mt-1 break-words text-sm text-foreground/70">{recipient.name} 어르신</p>
          </div>
          <IconButton aria-label="닫기" className="min-h-11 min-w-11 shrink-0" disabled={saving} onClick={onClose}><IconX size={20} /></IconButton>
        </div>
        {loading && <p role="status" className="text-sm text-foreground/70">저장된 위치를 불러오는 중입니다.</p>}
        {origin && (
          <>
            <p className="text-sm text-foreground/75">실제 동이나 출입구를 누르거나 마커를 끌어서 옮기세요.</p>
            <MapErrorBoundary>
              <Container className="h-[min(42dvh,22rem)] min-h-32 w-full overflow-hidden rounded-2xl border border-surface-border">
                <NaverMap defaultCenter={origin} defaultZoom={18} onClick={event => move(event.coord)}>
                  <Marker ref={markerRef} position={draft ?? origin} draggable={!saving} onDragend={() => {
                    const position = markerRef.current?.getPosition();
                    if (position) move(position);
                  }} />
                </NaverMap>
              </Container>
            </MapErrorBoundary>
            <p role="status" className="text-sm text-foreground/75">{changed ? '위치 저장을 누르면 이 위치가 적용됩니다.' : '마커를 옮기면 저장할 수 있습니다.'}</p>
          </>
        )}
        {error && (
          <div role="alert" className="space-y-2 rounded-xl border border-surface-border p-3 text-sm">
            <p>{error}</p>
            <Button type="button" variant="ghost" className="min-h-11" disabled={saving} onClick={reload}>저장된 위치 다시 불러오기</Button>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {draft && <Button type="button" variant="ghost" className="min-h-11" disabled={saving} onClick={() => setDraft(null)}>되돌리기</Button>}
          <Button type="button" variant="ghost" className="min-h-11 grow" disabled={saving} onClick={onClose}>취소</Button>
          <Button type="button" className="min-h-11 grow" disabled={!changed} loading={saving} onClick={() => void save()}>위치 저장</Button>
        </div>
      </div>
    </Modal>
  );
}
