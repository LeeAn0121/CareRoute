'use client';

import { useEffect, useRef, useState, type ComponentRef, type FormEvent } from 'react';
import { Container, Marker, NaverMap } from 'react-naver-maps';
import { IconX } from '@tabler/icons-react';
import { Button, IconButton, Modal } from './ui';
import MapErrorBoundary from './MapErrorBoundary';
import { captureAccountStorage } from '@/lib/accountStorage';
import { geocodeRecipientAddress, hasSavedRecipientPosition, isValidCoordinates, type Coordinates } from '@/lib/recipientLocation';
import { supabase } from '@/lib/supabase';

interface RecipientPositionModalProps {
  recipient: { id: string; name: string };
  mapReady: boolean;
  fallbackCenter: Coordinates;
  onClose: () => void;
  onSaved: (position: Coordinates) => void;
}

interface StoredPosition {
  lat: number | null;
  lng: number | null;
  address: string;
  detail_address: string | null;
}

export default function RecipientPositionModal({ recipient, mapReady, fallbackCenter, onClose, onSaved }: RecipientPositionModalProps) {
  const [initialCenter] = useState(fallbackCenter);
  const [stored, setStored] = useState<StoredPosition | null>(null);
  const [origin, setOrigin] = useState<Coordinates | null>(null);
  const [searching, setSearching] = useState(false);
  const [lookupMessage, setLookupMessage] = useState('');
  const [latInput, setLatInput] = useState('');
  const [lngInput, setLngInput] = useState('');
  const [coordinateError, setCoordinateError] = useState('');
  const [draft, setDraft] = useState<Coordinates | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [needsReload, setNeedsReload] = useState(false);
  const saveInFlight = useRef(false);
  const lookupRequest = useRef<AbortController | null>(null);
  const mapRef = useRef<ComponentRef<typeof NaverMap>>(null);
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
        if (request.signal.aborted || !scope.isCurrent()) return;
        const point = hasSavedRecipientPosition(data) ? { lat: data.lat, lng: data.lng } : null;
        setStored(data);
        setOrigin(point);
        setNeedsReload(false);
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

  useEffect(() => () => lookupRequest.current?.abort(), []);

  const centerMap = (point: Coordinates) => {
    const map = mapRef.current;
    if (map) {
      map.setCenter(point);
      map.setZoom(18);
    }
  };

  const findAddress = async () => {
    const scope = captureAccountStorage();
    if (!stored || !scope.isCurrent() || saveInFlight.current || lookupRequest.current) return;
    const request = new AbortController();
    lookupRequest.current = request;
    setSearching(true);
    setLookupMessage('');
    try {
      const point = await geocodeRecipientAddress(stored.address, stored.detail_address ?? undefined, request.signal);
      if (request.signal.aborted || !scope.isCurrent()) return;
      centerMap(point);
      setLookupMessage('주소 주변으로 이동했습니다. 실제 방문 위치를 선택해 주세요.');
    } catch {
      if (!request.signal.aborted && scope.isCurrent()) {
        setLookupMessage('주소 위치를 찾지 못했습니다. 지도에서 직접 고르거나 좌표를 입력할 수 있습니다.');
      }
    } finally {
      if (lookupRequest.current === request) {
        lookupRequest.current = null;
        if (scope.isCurrent()) setSearching(false);
      }
    }
  };

  const selectPosition = (point: Coordinates) => {
    if (saveInFlight.current || !isValidCoordinates(point)) return;
    lookupRequest.current?.abort();
    lookupRequest.current = null;
    setSearching(false);
    setLookupMessage('');
    setDraft(point);
    setLatInput(String(point.lat));
    setLngInput(String(point.lng));
    setCoordinateError('');
  };

  const clearDraft = () => {
    setDraft(null);
    setLatInput('');
    setLngInput('');
    setCoordinateError('');
  };

  const applyCoordinates = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const point = { lat: Number(latInput.trim()), lng: Number(lngInput.trim()) };
    const decimal = /^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/;
    if (![latInput, lngInput].every(value => decimal.test(value.trim())) || !isValidCoordinates(point)) {
      setCoordinateError('위도는 -90~90, 경도는 -180~180 사이의 숫자를 입력해 주세요. 0은 사용할 수 없습니다.');
      return;
    }
    selectPosition(point);
    centerMap(point);
  };

  const move = (coord: { x: number; y: number }) => {
    const point = { lat: coord.y, lng: coord.x };
    selectPosition(point);
  };

  const reload = () => {
    setError('');
    lookupRequest.current?.abort();
    lookupRequest.current = null;
    setSearching(false);
    setLookupMessage('');
    setNeedsReload(true);
    setLoading(true);
    setAttempt(value => value + 1);
  };

  const changed = draft !== null && (draft.lat !== stored?.lat || draft.lng !== stored?.lng);

  const save = async () => {
    const scope = captureAccountStorage();
    if (!draft || !stored || !changed || loading || needsReload || saveInFlight.current || !scope.isCurrent()) return;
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
      if (!isValidCoordinates(data)) {
        setNeedsReload(true);
        throw new Error('서버에서 위치 저장을 확인하지 못했습니다. 최신 저장 정보를 불러온 뒤 다시 저장해 주세요.');
      }
      onSaved(data);
    } catch (cause) {
      if (scope.isCurrent()) setError(cause instanceof Error ? cause.message : '위치를 저장하지 못했습니다.');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const mapStart = origin ?? initialCenter;
  const displayedPosition = draft ?? origin;
  const coordinateFieldsChanged = Boolean(latInput.trim() || lngInput.trim())
    && (!draft || Number(latInput.trim()) !== draft.lat || Number(lngInput.trim()) !== draft.lng);

  return (
    <Modal open title="마커 위치 수정" description="방문 위치를 선택하고 저장합니다."
      onClose={() => { if (!saveInFlight.current) onClose(); }} closeOnBackdrop={false}>
      <div className="space-y-4 px-4 py-5 text-foreground sm:px-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-xl font-black">마커 위치 수정</h2>
            <p className="mt-1 break-words text-base font-semibold">{recipient.name} 어르신</p>
          </div>
          <IconButton aria-label="위치 수정 닫기" className="min-h-11 min-w-11 shrink-0" disabled={saving} onClick={onClose}><IconX size={20} /></IconButton>
        </div>
        {loading && <p role="status" className="text-sm">저장된 위치를 불러오는 중입니다.</p>}
        {attempt > 0 && !loading && !needsReload && !error && (
          <p role="status" className="text-sm">
            {changed ? '최신 저장 정보를 확인했습니다. 선택한 위치를 다시 저장할 수 있습니다.'
              : draft ? '선택한 위치가 이미 저장되어 있습니다.' : '최신 저장 정보를 확인했습니다.'}
          </p>
        )}
        {stored && (
          <>
            <div className="rounded-xl border border-surface-border bg-surface-muted p-3">
              <p className="text-sm font-semibold">등록 주소</p>
              <p className="mt-1 break-words text-base">{[stored.address, stored.detail_address].filter(Boolean).join(' ') || '등록된 주소 없음'}</p>
            </div>
            {!origin && <p role="status" className="text-sm">저장된 마커가 없습니다. 지도에서 방문 위치를 새로 지정하세요.</p>}
            {mapReady ? (
              <>
                <p className="text-sm">실제 동이나 출입구를 누르거나 마커를 끌어 옮기세요.</p>
                <MapErrorBoundary>
                  <Container aria-label="방문 위치 지도" className="h-[min(42dvh,22rem)] min-h-32 w-full overflow-hidden rounded-2xl border border-surface-border">
                    <NaverMap ref={mapRef} defaultCenter={mapStart} defaultZoom={origin ? 18 : 15}
                      keyboardShortcuts onClick={event => move(event.coord)}>
                      {displayedPosition && (
                        <Marker ref={markerRef} position={displayedPosition} title={draft ? '수정할 방문 위치' : '저장된 방문 위치'}
                          draggable={!saving} onDragend={() => {
                            const position = markerRef.current?.getPosition();
                            if (position) move(position);
                          }} />
                      )}
                    </NaverMap>
                  </Container>
                </MapErrorBoundary>
                <div className="flex flex-wrap gap-2">
                  {stored.address && <Button type="button" variant="ghost" className="min-h-11" disabled={saving} loading={searching} onClick={() => void findAddress()}>등록 주소로 이동</Button>}
                  <Button type="button" variant="ghost" className="min-h-11" disabled={saving} onClick={() => {
                    const center = mapRef.current?.getCenter();
                    if (center) move(center);
                  }}>지도 중심에 놓기</Button>
                </div>
                {lookupMessage && <p role="status" className="text-sm">{lookupMessage}</p>}
              </>
            ) : <p role="status" className="text-sm">지도에 연결되지 않았습니다. 좌표를 알고 있다면 직접 입력할 수 있습니다.</p>}
            <p role="status" className="text-sm font-semibold">{changed ? '선택한 위치는 아직 저장되지 않았습니다.' : origin ? '저장된 위치를 표시하고 있습니다.' : '방문 위치를 선택해 주세요.'}</p>

            <details className="rounded-xl border border-surface-border">
              <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-primary">좌표 직접 입력</summary>
              <form onSubmit={applyCoordinates} className="space-y-2 px-3 pb-3">
                <div className="grid gap-2 min-[360px]:grid-cols-2">
                  <label className="min-w-0 space-y-1 text-sm font-semibold">
                    위도
                    <input className="min-h-11 w-full min-w-0 rounded-lg border border-surface-border bg-surface px-2 font-normal focus-visible:outline-2 focus-visible:outline-primary"
                      aria-invalid={Boolean(coordinateError)} inputMode="decimal" placeholder={origin ? String(origin.lat) : '예 37.5665'} value={latInput} disabled={saving}
                      onChange={event => { setLatInput(event.target.value); setCoordinateError(''); }} />
                  </label>
                  <label className="min-w-0 space-y-1 text-sm font-semibold">
                    경도
                    <input className="min-h-11 w-full min-w-0 rounded-lg border border-surface-border bg-surface px-2 font-normal focus-visible:outline-2 focus-visible:outline-primary"
                      aria-invalid={Boolean(coordinateError)} inputMode="decimal" placeholder={origin ? String(origin.lng) : '예 126.9780'} value={lngInput} disabled={saving}
                      onChange={event => { setLngInput(event.target.value); setCoordinateError(''); }} />
                  </label>
                </div>
                {coordinateError && <p role="alert" className="text-sm">{coordinateError}</p>}
                <Button type="submit" variant="ghost" className="min-h-11" disabled={saving}>입력 좌표 적용</Button>
              </form>
            </details>
            {coordinateFieldsChanged && <p role="status" className="text-sm">저장하려면 먼저 입력 좌표를 적용해 주세요.</p>}
          </>
        )}
        {error && (
          <div role="alert" className="space-y-2 rounded-xl border border-surface-border p-3 text-sm">
            <p>{error}</p>
            <Button type="button" variant="ghost" className="min-h-11" disabled={saving || loading} onClick={reload}>최신 저장 정보 불러오기</Button>
          </div>
        )}
        <div className="flex flex-wrap gap-2 border-t border-surface-border pt-3">
          {(draft || coordinateFieldsChanged) && <Button type="button" variant="ghost" className="min-h-11" disabled={saving} onClick={clearDraft}>되돌리기</Button>}
          <Button type="button" variant="ghost" className="min-h-11 grow" disabled={saving} onClick={onClose}>취소</Button>
          <Button type="button" className="min-h-11 grow" disabled={!changed || coordinateFieldsChanged || loading || needsReload} loading={saving} onClick={() => void save()}>위치 저장</Button>
        </div>
      </div>
    </Modal>
  );
}
