export type Coordinates = { lat: number; lng: number };

/** Reject missing, coerced, non-finite, zero and out-of-range coordinates. */
export function isValidCoordinates(value: unknown): value is Coordinates {
  if (!value || typeof value !== 'object') return false;
  const { lat, lng, locationUnresolved } = value as Record<string, unknown>;
  if (locationUnresolved === true) return false;
  return typeof lat === 'number' && typeof lng === 'number'
    && Number.isFinite(lat) && Number.isFinite(lng)
    && lat !== 0 && lng !== 0
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

type GeocodeResponse = {
  v2?: { addresses?: { x?: string | number; y?: string | number; roadAddress?: string; jibunAddress?: string }[] };
};

export function recipientLocationKey(id: string) {
  return `careroute_geocode_v2_${id}`;
}

function normalizedAddress(address: string) {
  return address.normalize('NFKC').replace(/\s*\([^)]*\)\s*$/, '').trim().replace(/\s+/g, ' ');
}

export function hasSavedRecipientPosition(value: unknown): value is Coordinates {
  return isValidCoordinates(value) && !(value.lat === 37.5665 && value.lng === 126.9780);
}

function geocodeQuery(query: string, signal?: AbortSignal): Promise<Coordinates> {
  return new Promise((resolve, reject) => {
    const abortError = () => new DOMException('주소 검색이 취소되었습니다.', 'AbortError');
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const service = typeof window !== 'undefined' ? window.naver?.maps?.Service : undefined;
    if (!service || typeof service.geocode !== 'function') {
      reject(new Error('네이버 지도 주소 검색을 준비하지 못했습니다. 잠시 후 다시 저장해주세요.'));
      return;
    }

    let settled = false;
    const finish = (error?: Error, coords?: Coordinates) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(coords!);
    };
    const onAbort = () => finish(abortError());
    const timeout = setTimeout(() => finish(new Error('주소 검색 시간이 초과되었습니다. 다시 저장해주세요.')), 6000);
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      service.geocode({ query }, (status: unknown, response: GeocodeResponse) => {
        if (settled) return;
        try {
          if (status === service.Status.OK) {
            for (const item of response?.v2?.addresses ?? []) {
              const matches = [item.roadAddress, item.jibunAddress].some(
                candidate => typeof candidate === 'string' && normalizedAddress(candidate) === query
              );
              const coords = { lat: Number(item.y), lng: Number(item.x) };
              if (matches && isValidCoordinates(coords)) {
                finish(undefined, coords);
                return;
              }
            }
          }
          finish(new Error('일치하는 주소의 좌표를 찾지 못했습니다. 주소를 다시 선택해 주세요.'));
        } catch {
          finish(new Error('주소 검색 응답을 확인할 수 없습니다. 다시 저장해주세요.'));
        }
      });
    } catch {
      finish(new Error('네이버 주소 검색에 실패했습니다. 잠시 후 다시 저장해주세요.'));
    }
  });
}

/** Accept a detailed result only when the provider returns the full address. */
export async function geocodeRecipientAddress(
  address: string,
  detailAddress?: string,
  signal?: AbortSignal,
): Promise<Coordinates> {
  if (signal?.aborted) throw new DOMException('주소 검색이 취소되었습니다.', 'AbortError');
  const base = normalizedAddress(address);
  const detail = detailAddress?.trim();
  if (!base) throw new Error('주소를 입력해주세요.');
  if (detail) {
    try {
      return await geocodeQuery(normalizedAddress(`${base} ${detail}`), signal);
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    }
  }
  return geocodeQuery(base, signal);
}
