'use client';

import { useState, useEffect, useId, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { captureAccountStorage } from '@/lib/accountStorage';
import { geocodeRecipientAddress, hasSavedRecipientPosition, isValidCoordinates, type Coordinates } from '@/lib/recipientLocation';
import { getRecipientPhotoCanonicalUrl, requireVerifiedStorageAccount } from '@/lib/privateStorage';
import { Container, Marker, NaverMap } from 'react-naver-maps';
import MapErrorBoundary from './MapErrorBoundary';
import PrivateImage from './PrivateImage';
import { DaumPostcodeEmbed } from 'react-daum-postcode';
import { IconX, IconSearch, IconCamera, IconUser } from '@tabler/icons-react';
import { motion } from 'motion/react';
import { Button, IconButton, Modal, SelectField, TextField } from './ui';

interface Recipient {
  id: string;
  name: string;
  address: string;
  detail_address?: string | null;
  sido: string;
  sigungu: string;
  dong: string;
  lat: number;
  lng: number;
  visit_time: string;
  notes?: string | null;
  recurring_weekdays?: string | null;
  photo_url?: string | null;
  door_passcode?: string | null;
  parking_memo?: string | null;
  health_tags?: string | null;
  age?: number | null;
  care_grade?: string | null;
  assigned_caregiver_name?: string | null;
  guardian_name?: string | null;
  guardian_relation?: string | null;
  guardian_phone?: string | null;
}

const CARE_GRADE_OPTIONS = ['1등급', '2등급', '3등급', '4등급', '5등급', '인지지원등급', '등급외'];

const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'];

interface RecipientModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  recipientToEdit?: Recipient | null;
}

export default function RecipientModal({ isOpen, onClose, onSuccess, recipientToEdit }: RecipientModalProps) {
  const accountScope = captureAccountStorage();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [detailAddress, setDetailAddress] = useState('');
  const [bcode, setBcode] = useState('');
  
  const [visitDate, setVisitDate] = useState('');
  
  const [age, setAge] = useState('');
  const careGradeId = useId();
  const [careGrade, setCareGrade] = useState('');
  const [doorPasscode, setDoorPasscode] = useState('');
  const [parkingMemo, setParkingMemo] = useState('');
  const [assignedCaregiverName, setAssignedCaregiverName] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianRelation, setGuardianRelation] = useState('');
  const [guardianPhone, setGuardianPhone] = useState('');
  const [healthTags, setHealthTags] = useState<string[]>([]);
  const [customTag, setCustomTag] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [existingPhotoUrl, setExistingPhotoUrl] = useState<string | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAddressSearchOpen, setIsAddressSearchOpen] = useState(false);
  const [preview, setPreview] = useState<Coordinates | null>(null);
  const [pickedPosition, setPickedPosition] = useState<Coordinates | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState('');
  const positionRequest = useRef<AbortController | null>(null);
  const detailAddressRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // 새로 고른 파일이 있으면 그 로컬 미리보기를, 없으면 기존 저장된 사진을 보여준다.
  // object URL은 교체/언마운트 시 꼭 해제해서 메모리 누수를 막는다.
  useEffect(() => {
    if (!photoFile) {
      setPhotoPreview(existingPhotoUrl);
      return;
    }
    const url = URL.createObjectURL(photoFile);
    setPhotoPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photoFile, existingPhotoUrl]);

  useEffect(() => {
    if (isOpen) {
      if (recipientToEdit) {
        setName(recipientToEdit.name);
        setAddress(recipientToEdit.address);
        setDetailAddress(recipientToEdit.detail_address || '');
        setBcode(recipientToEdit.dong || '');
        setVisitDate(recipientToEdit.notes || '');
        setAge(recipientToEdit.age != null ? String(recipientToEdit.age) : '');
        setCareGrade(recipientToEdit.care_grade || '');

      // @ts-ignore
      setDoorPasscode(recipientToEdit.door_passcode || '');
      // @ts-ignore
      setParkingMemo(recipientToEdit.parking_memo || '');
      setAssignedCaregiverName(recipientToEdit.assigned_caregiver_name || '');
      setGuardianName(recipientToEdit.guardian_name || '');
      setGuardianRelation(recipientToEdit.guardian_relation || '');
      setGuardianPhone(recipientToEdit.guardian_phone || '');
      const savedHealthTags = recipientToEdit.health_tags || 
        (typeof window !== 'undefined' ? accountScope.getItem(`careroute_health_tags_${recipientToEdit.id}`) : null);
      setHealthTags(savedHealthTags ? savedHealthTags.split(',').filter(Boolean) : []);
      setExistingPhotoUrl(recipientToEdit.photo_url || null);
      } else {
        setName('');
        setAddress('');
        setDetailAddress('');
        setBcode('');
        
        setVisitDate('');
        setAge('');
        setCareGrade('');

      setDoorPasscode('');
      setParkingMemo('');
      setAssignedCaregiverName('');
      setGuardianName('');
      setGuardianRelation('');
      setGuardianPhone('');
      setHealthTags([]);
      setCustomTag('');
        setExistingPhotoUrl(null);
      }
      setPhotoFile(null);
      setPreview(null);
      setPickedPosition(null);
      setLocating(false);
      setLocationError('');
      setIsSubmitting(false);
    }
  }, [isOpen, recipientToEdit]);

  useEffect(() => () => positionRequest.current?.abort(), [isOpen, recipientToEdit?.id]);

  const resetPosition = () => {
    positionRequest.current?.abort();
    setPreview(null);
    setPickedPosition(null);
    setLocating(false);
    setLocationError('');
  };

  const showPosition = async () => {
    positionRequest.current?.abort();
    const request = new AbortController();
    positionRequest.current = request;
    setLocating(true);
    setLocationError('');
    try {
      const coords = await geocodeRecipientAddress(address, detailAddress, request.signal);
      if (!request.signal.aborted && accountScope.isCurrent()) setPreview(coords);
    } catch (error) {
      if (request.signal.aborted || !accountScope.isCurrent()) return;
      if (recipientToEdit?.address === address && hasSavedRecipientPosition(recipientToEdit)) {
        setPreview({ lat: recipientToEdit.lat, lng: recipientToEdit.lng });
        setLocationError('주소 검색에 실패해 기존 마커 주변을 표시합니다.');
      } else {
        setLocationError(error instanceof Error ? error.message : '지도 위치를 확인하지 못했습니다.');
      }
    } finally {
      if (!request.signal.aborted) setLocating(false);
    }
  };

  const handleComplete = (data: any) => {
    resetPosition();
    let fullAddress = (data.addressType === 'R' ? data.roadAddress : data.jibunAddress) || data.address;
    let extraAddress = '';

    if (data.addressType === 'R') {
      if (data.bname !== '') extraAddress += data.bname;
      if (data.buildingName !== '') extraAddress += extraAddress !== '' ? `, ${data.buildingName}` : data.buildingName;
      fullAddress += extraAddress !== '' ? ` (${extraAddress})` : '';
    }

    setAddress(fullAddress);
    setBcode(data.bcode);
    setIsAddressSearchOpen(false);
    // 다이얼로그 닫힘 애니메이션/포커스 복원과 충돌하지 않도록 한 틱 늦춰서 포커스
    setTimeout(() => detailAddressRef.current?.focus(), 150);
  };

  const handleSearchAddress = () => {
    setIsAddressSearchOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !address) {
      alert('이름과 주소를 입력해주세요.');
      return;
    }
    if (!bcode && (!recipientToEdit || recipientToEdit.address !== address)) {
      alert('주소의 위치 정보가 없습니다. 주소 옆 [검색] 버튼으로 주소를 다시 선택해주세요.');
      return;
    }

    setIsSubmitting(true);

    try {
      if (!accountScope.isCurrent()) throw new Error('로그인 계정을 다시 확인해주세요.');
      const verified = await requireVerifiedStorageAccount();
      if (!accountScope.isCurrent() || verified.accountId !== accountScope.accountId) throw new Error('계정이 변경되었습니다.');
      const isAddressUnchanged = recipientToEdit != null
        && recipientToEdit.address === address
        && (recipientToEdit.detail_address ?? '') === detailAddress;
      const coords = pickedPosition ?? (
        isAddressUnchanged && hasSavedRecipientPosition(recipientToEdit)
          ? { lat: recipientToEdit.lat, lng: recipientToEdit.lng }
          : await geocodeRecipientAddress(address, detailAddress)
      );

      if (!accountScope.isCurrent()) throw new Error('계정이 변경되었습니다.');
      let photoUrl = existingPhotoUrl ? getRecipientPhotoCanonicalUrl(existingPhotoUrl) : null;
      if (photoFile) {
        // 파일명(한글/공백 등 비ASCII 문자 포함 가능)은 Storage 키로 쓰기 안전하지 않으니,
        // MIME 타입에서 확장자를 뽑고 영문/숫자만 남겨 "Invalid Key" 업로드 오류를 방지한다.
        const mimeExt = photoFile.type.split('/').pop();
        const nameExt = photoFile.name.split('.').pop();
        const rawExt = (mimeExt || nameExt || 'jpg').replace(/[^a-zA-Z0-9]/g, '');
        const ext = rawExt || 'jpg';
        const path = `${accountScope.accountId}/${crypto.randomUUID()}.${ext}`;
        const { error: uploadError } = await supabase.storage.from('recipient-photos').upload(path, photoFile);
        if (uploadError) throw uploadError;
        if (!accountScope.isCurrent()) throw new Error('계정이 변경되었습니다.');
        photoUrl = getRecipientPhotoCanonicalUrl(path);
      }

      const recipientData: Record<string, any> = {
        name,
        address,
        detail_address: detailAddress || null,
        ...(bcode ? {
          sido: bcode.substring(0, 2) + '00000000',
          sigungu: bcode.substring(0, 5) + '00000',
          dong: bcode,
        } : {}),
        lat: coords.lat,
        lng: coords.lng,
        visit_time: recipientToEdit?.visit_time || '00:00:00',
        notes: recipientToEdit?.notes || null, // Preserve existing specific dates
        recurring_weekdays: recipientToEdit?.recurring_weekdays || null,
        photo_url: photoUrl,
        door_passcode: doorPasscode.trim() || null,
        parking_memo: parkingMemo.trim() || null,
        health_tags: healthTags.length > 0 ? healthTags.join(',') : null,
        age: age.trim() ? parseInt(age.trim(), 10) : null,
        care_grade: careGrade.trim() || null,
        assigned_caregiver_name: assignedCaregiverName.trim() || null,
        guardian_name: guardianName.trim() || null,
        guardian_relation: guardianRelation.trim() || null,
        guardian_phone: guardianPhone.trim() || null,
      };

      const tagsStr = healthTags.length > 0 ? healthTags.join(',') : null;

      // 일부 환경에서는 아직 마이그레이션이 적용되지 않아 age/care_grade/health_tags 컬럼이 없을 수 있다.
      // 해당 컬럼을 참조하는 오류가 나면 그 컬럼만 제거하고 재시도한다.
      const OPTIONAL_COLUMNS = ['health_tags', 'age', 'care_grade', 'assigned_caregiver_name', 'guardian_name', 'guardian_relation', 'guardian_phone'];
      const stripMissingColumn = (error: any): boolean => {
        const col = OPTIONAL_COLUMNS.find(
          (c) => recipientData[c] !== undefined && (error?.message?.includes(c) || error?.details?.includes(c))
        );
        if (!col) return false;
        delete recipientData[col];
        return true;
      };

      if (!accountScope.isCurrent()) throw new Error('계정이 변경되었습니다.');
      if (recipientToEdit?.id) {
        let { error } = await supabase.from('recipients').update(recipientData).eq('id', recipientToEdit.id).select('id').single();
        while (error && stripMissingColumn(error)) {
          if (!accountScope.isCurrent()) throw new Error('계정이 변경되었습니다.');
          const retry = await supabase.from('recipients').update(recipientData).eq('id', recipientToEdit.id).select('id').single();
          error = retry.error;
        }
        if (error) throw error;
        if (typeof window !== 'undefined') {
          if (tagsStr) {
            accountScope.setItem(`careroute_health_tags_${recipientToEdit.id}`, tagsStr);
          } else {
            accountScope.removeItem(`careroute_health_tags_${recipientToEdit.id}`);
          }
        }
      } else {
        const newId = crypto.randomUUID();
        recipientData.id = newId;
        let insertRes = await supabase.from('recipients').insert([recipientData]).select('id').single();
        while (insertRes.error && stripMissingColumn(insertRes.error)) {
          if (!accountScope.isCurrent()) throw new Error('계정이 변경되었습니다.');
          insertRes = await supabase.from('recipients').insert([recipientData]).select('id').single();
        }
        if (insertRes.error) throw insertRes.error;
        if (typeof window !== 'undefined' && tagsStr) {
          accountScope.setItem(`careroute_health_tags_${newId}`, tagsStr);
        }
      }

      if (accountScope.isCurrent()) onSuccess();
    } catch (error: any) {
      alert(`오류가 발생했습니다: ${error.message}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={() => { if (!isSubmitting && !isAddressSearchOpen) onClose(); }}
      closeOnBackdrop={!isSubmitting && !isAddressSearchOpen}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 sm:px-6 pt-4 sm:pt-6 pb-3 bg-surface">
        <div className="min-w-0">
          <h2 className="text-[20px] font-black text-foreground tracking-tight">
            {recipientToEdit ? '어르신 정보 수정' : '새 어르신 등록'}
          </h2>
          <p className="text-[12px] font-bold text-foreground/50">방문 관리에 필요한 필수 정보를 입력해주세요</p>
        </div>
        <IconButton onClick={onClose} disabled={isSubmitting} className="size-11 shrink-0 rounded-full bg-foreground/[0.04] hover:bg-foreground/[0.08]" aria-label="닫기">
          <IconX size={18} />
        </IconButton>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="flex flex-col gap-4 px-5 sm:px-6 py-3">
          {/* Avatar Upload Pebble */}
          <div className="flex flex-col items-center justify-center my-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                disabled={isSubmitting}
                className="w-24 h-24 rounded-[28px] overflow-hidden bg-primary/5 flex items-center justify-center border-2 border-dashed border-surface-border/80 transition-colors hover:border-primary shadow-2xs"
                aria-label="사진 등록 (카메라 또는 앨범 선택)"
              >
                {photoPreview ? (
                  <PrivateImage src={photoPreview} alt="" className="w-full h-full object-cover" fallback={<IconUser size={32} className="text-foreground/45" />} />
                ) : (
                  <div className="flex flex-col items-center gap-1 text-foreground/45">
                    <IconUser size={32} />
                    <span className="text-[11px] font-black">사진 등록</span>
                  </div>
                )}
              </button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                onClick={() => photoInputRef.current?.click()}
                disabled={isSubmitting}
                className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-primary text-primary-foreground flex items-center justify-center border-2 border-surface shadow-md"
                aria-label="사진 촬영/선택"
              >
                <IconCamera size={15} />
              </motion.button>
              {photoPreview && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.9 }}
                  onClick={() => { setPhotoFile(null); setExistingPhotoUrl(null); if (photoInputRef.current) photoInputRef.current.value = ''; }}
                  disabled={isSubmitting}
                  className="absolute -top-1 -right-1 w-6 h-6 rounded-full bg-surface text-red-500 shadow-md border border-surface-border flex items-center justify-center"
                  aria-label="사진 제거"
                >
                  <IconX size={13} strokeWidth={2.5} />
                </motion.button>
              )}
              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onClick={(e) => { (e.target as HTMLInputElement).value = ''; }}
                onChange={(e) => setPhotoFile(e.target.files?.[0] || null)}
              />
            </div>
            <p className="text-[11px] font-bold text-foreground/50 mt-1.5 text-center">
              카메라 촬영 또는 앨범에서 사진 선택
            </p>
          </div>

          {/* Grouped Inset: Basic Info */}
          <div className="bg-foreground/[0.03] dark:bg-white/[0.04] p-4 rounded-[26px] border border-surface-border/40 flex flex-col gap-3.5">
            <p className="text-[13px] font-black text-primary tracking-tight pl-1">기본 정보</p>
            <TextField
              label="성함"
              required
              placeholder="예: 김순자"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => {
                if (!recipientToEdit && name.trim() && !address) {
                  handleSearchAddress();
                }
              }}
              disabled={isSubmitting}
            />

            <div className="flex items-end gap-2">
              <div className="flex-1 min-w-0">
                <TextField label="기본 주소" required value={address} placeholder="도로명 또는 지번 주소" disabled />
              </div>
              <Button
                type="button"
                onClick={handleSearchAddress}
                disabled={isSubmitting}
                startIcon={<IconSearch size={18} />}
                className="mb-[1px] shrink-0 whitespace-nowrap rounded-[18px] px-4 sm:px-5 font-black text-sm"
              >
                검색
              </Button>
            </div>

            <TextField
              label="상세 주소 (동/호수, 층 등)"
              placeholder="예: 101동 302호"
              value={detailAddress}
              onChange={(e) => { resetPosition(); setDetailAddress(e.target.value); }}
              disabled={isSubmitting}
              inputRef={detailAddressRef}
            />

            {address && (
              <div className="space-y-2">
                {!preview && <Button type="button" variant="ghost" className="min-h-11" disabled={isSubmitting} loading={locating} onClick={() => void showPosition()}>지도에서 방문 위치 확인</Button>}
                {locationError && <p role="status" className="text-sm text-foreground/70">{locationError}</p>}
                {preview && (
                  <>
                    <p className="text-sm text-foreground/75">아파트 동이나 출입구의 위치를 지도에서 눌러 지정하세요.</p>
                    <MapErrorBoundary>
                      <Container className="h-64 w-full overflow-hidden rounded-2xl border border-surface-border">
                        <NaverMap defaultCenter={preview} defaultZoom={18} onClick={({ coord }) => {
                          const point = { lat: coord.y, lng: coord.x };
                          if (!isSubmitting && isValidCoordinates(point)) setPickedPosition(point);
                        }}>
                          <Marker position={pickedPosition ?? preview} />
                        </NaverMap>
                      </Container>
                    </MapErrorBoundary>
                    <p role="status" className="text-sm font-semibold text-foreground">{pickedPosition ? '지정한 위치는 어르신 정보를 저장하면 반영됩니다.' : '지도에서 위치를 선택하세요.'}</p>
                    <Button type="button" variant="ghost" className="min-h-11" disabled={isSubmitting} onClick={resetPosition}>지도 위치 지정 취소</Button>
                  </>
                )}
              </div>
            )}

            <div className="flex gap-3">
              <div className="flex-1">
                <TextField
                  label="나이"
                  type="number"
                  placeholder="예: 82"
                  value={age}
                  onChange={(e) => setAge(e.target.value)}
                  disabled={isSubmitting}
                />
              </div>
              <div className="flex-1">
                <label htmlFor={careGradeId} className="mb-1.5 block pl-1 text-[13px] font-bold text-foreground/70">장기요양등급</label>
                <SelectField
                  id={careGradeId}
                  label="장기요양등급"
                  value={careGrade}
                  disabled={isSubmitting}
                  onValueChange={setCareGrade}
                  options={[{ value: '', label: '선택 안 함' }, ...CARE_GRADE_OPTIONS.map(grade => ({ value: grade, label: grade }))]}
                />
              </div>
            </div>
          </div>

          {/* Grouped Inset: Health Tags */}
          <div className="bg-foreground/[0.03] dark:bg-white/[0.04] p-4 rounded-[26px] border border-surface-border/40 flex flex-col gap-3">
            <p className="text-[13px] font-black text-primary tracking-tight pl-1">건강 및 케어 특이사항</p>
            <div className="flex flex-wrap gap-1.5">
              {['치매', '당뇨', '고혈압', '거동불편', '청각장애', '시각장애', '와상'].map(tag => {
                const isActive = healthTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      if (isActive) setHealthTags(prev => prev.filter(t => t !== tag));
                      else setHealthTags(prev => [...prev, tag]);
                    }}
                    className={`px-3 py-1.5 rounded-full text-[12px] font-black border transition-all active:scale-95 ${
                      isActive 
                        ? 'bg-red-500/15 text-red-600 border-red-500/30 shadow-2xs' 
                        : 'bg-surface text-foreground/60 border-surface-border/60 hover:bg-surface-muted'
                    }`}
                  >
                    #{tag}
                  </button>
                );
              })}
            </div>
            <div className="flex gap-2 pt-1">
              <input
                type="text"
                placeholder="직접 태그 입력 (예: 식사보조)"
                value={customTag}
                onChange={(e) => setCustomTag(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (customTag.trim() && !healthTags.includes(customTag.trim())) {
                      setHealthTags(prev => [...prev, customTag.trim()]);
                      setCustomTag('');
                    }
                  }
                }}
                className="flex-1 min-w-0 px-4 py-2.5 text-[13px] font-bold border border-surface-border/60 rounded-[16px] bg-surface/90 focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
              <button
                type="button"
                onClick={() => {
                  if (customTag.trim() && !healthTags.includes(customTag.trim())) {
                    setHealthTags(prev => [...prev, customTag.trim()]);
                    setCustomTag('');
                  }
                }}
                className="shrink-0 whitespace-nowrap px-4 py-2.5 bg-primary/10 hover:bg-primary/15 text-primary rounded-[16px] text-[13px] font-black active:scale-95 transition-all"
              >
                추가
              </button>
            </div>
            {healthTags.filter(t => !['치매', '당뇨', '고혈압', '거동불편', '청각장애', '시각장애', '와상'].includes(t)).length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-1">
                {healthTags.filter(t => !['치매', '당뇨', '고혈압', '거동불편', '청각장애', '시각장애', '와상'].includes(t)).map(tag => (
                  <div key={tag} className="flex items-center gap-1.5 px-3 py-1 rounded-full text-[12px] font-black bg-red-500/15 text-red-600 border border-red-500/30">
                    <span>#{tag}</span>
                    <button type="button" onClick={() => setHealthTags(prev => prev.filter(t => t !== tag))} className="text-red-400 hover:text-red-700">
                      <IconX size={13} strokeWidth={2.5} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 보호자 비상연락처: 응급 상황 시 바로 연락할 수 있도록 */}
          <div className="bg-foreground/[0.03] dark:bg-white/[0.04] p-4 rounded-[26px] border border-surface-border/40 flex flex-col gap-3">
            <p className="text-[13px] font-black text-primary tracking-tight pl-1">보호자 비상연락처</p>
            <div className="flex gap-3">
              <div className="flex-1">
                <TextField
                  label="보호자 성함 (선택)"
                  placeholder="예: 홍길동"
                  value={guardianName}
                  onChange={(e) => setGuardianName(e.target.value)}
                  disabled={isSubmitting}
                />
              </div>
              <div className="flex-1">
                <TextField
                  label="관계 (선택)"
                  placeholder="예: 자녀"
                  value={guardianRelation}
                  onChange={(e) => setGuardianRelation(e.target.value)}
                  disabled={isSubmitting}
                />
              </div>
            </div>
            <TextField
              label="연락처 (선택)"
              placeholder="예: 010-1234-5678"
              value={guardianPhone}
              onChange={(e) => setGuardianPhone(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

          {/* 담당 요양보호사: 여러 명이 함께 쓸 때 이 어르신을 누가 맡고 있는지 기록 */}
          <div className="bg-foreground/[0.03] dark:bg-white/[0.04] p-4 rounded-[26px] border border-surface-border/40 flex flex-col gap-3">
            <p className="text-[13px] font-black text-primary tracking-tight pl-1">담당자</p>
            <TextField
              label="담당 요양보호사 (선택)"
              placeholder="예: 홍길동"
              value={assignedCaregiverName}
              onChange={(e) => setAssignedCaregiverName(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

          {/* Grouped Inset: Door & Parking Info */}
          <div className="bg-foreground/[0.03] dark:bg-white/[0.04] p-4 rounded-[26px] border border-surface-border/40 flex flex-col gap-3">
            <p className="text-[13px] font-black text-primary tracking-tight pl-1">현장 출입 편의 정보</p>
            <TextField
              label="공동현관 비밀번호 (선택)"
              placeholder="예: 🔔1234#"
              value={doorPasscode}
              onChange={(e) => setDoorPasscode(e.target.value)}
              disabled={isSubmitting}
            />
            <TextField
              label="주차 꿀팁 메모 (선택)"
              placeholder="예: 빌라 뒤편 1층 지정 주차구역"
              value={parkingMemo}
              onChange={(e) => setParkingMemo(e.target.value)}
              disabled={isSubmitting}
            />
          </div>

        </div>

        {/* 하단 고정 액션 바: 폼이 길어도 저장 버튼이 항상 화면 안에 보이도록 sticky + 홈 인디케이터 안전영역 확보 */}
        <div className="sticky bottom-0 z-10 px-5 sm:px-6 pt-3 pb-[calc(var(--app-safe-bottom)+1rem)] bg-surface/95 supports-[backdrop-filter]:bg-surface/85 backdrop-blur-xl border-t border-surface-border/40">
          <Button type="submit" fullWidth loading={isSubmitting} className="whitespace-nowrap py-3.5 text-[16px] font-black rounded-[22px] shadow-lg shadow-primary/20">
            {recipientToEdit ? '수정 내용 저장하기' : '어르신 등록 완료'}
          </Button>
        </div>
      </form>

      {/* 주소 검색: window.open 팝업 대신 다이얼로그에 임베드해서 연다.
          PWA를 홈 화면에 설치해 standalone 모드로 실행 중이면 팝업창이
          열리지 않거나 opener와의 콜백 연결이 끊기는 경우가 흔하기 때문. */}
      <Modal open={isAddressSearchOpen} onClose={() => setIsAddressSearchOpen(false)}>
        <div className="flex items-center justify-between px-5 pt-5 pb-2">
          <h2 className="text-lg font-extrabold text-primary">주소 검색</h2>
          <IconButton onClick={() => setIsAddressSearchOpen(false)} aria-label="닫기">
            <IconX size={20} />
          </IconButton>
        </div>
        <div style={{ height: 'min(500px, 65dvh)' }}>
          {isAddressSearchOpen && (
            <DaumPostcodeEmbed
              scriptUrl="https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js"
              onComplete={handleComplete}
              autoClose={false}
              style={{ width: '100%', height: '100%' }}
            />
          )}
        </div>
      </Modal>
    </Modal>
  );
}
