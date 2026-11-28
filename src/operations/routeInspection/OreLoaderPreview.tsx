import { useEffect, useState } from 'react';
import type { ComponentProps } from 'react';
import { OreLoaderPanel } from './OreLoaderPanel';
import { loadOreLoaderArtifact } from './oreLoaderArtifact';
import { oreLoaderRecord } from './oreLoaderRecord';
import type { OreLoaderRecord } from './oreLoaderVisual';
import { TransferSourceError } from './chargeTransferSource';

export function OreLoaderPreview(props: Omit<ComponentProps<typeof OreLoaderPanel>, 'record' | 'error' | 'onRetry'>) {
  const [record, setRecord] = useState<OreLoaderRecord | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true; setRecord(null); setError('');
    void loadOreLoaderArtifact().then(artifact => {
      const parsed = oreLoaderRecord(artifact); if (active) setRecord(parsed);
    }).catch((reason: unknown) => { if (active) setError(reason instanceof TransferSourceError ? reason.message : '야적장 투입 자료를 읽지 못했습니다. 원본 파일과 연결을 확인한 뒤 다시 읽어 주세요.'); });
    return () => { active = false; };
  }, [attempt]);
  return <OreLoaderPanel {...props} record={record} error={error} onRetry={() => setAttempt(value => value + 1)} />;
}
