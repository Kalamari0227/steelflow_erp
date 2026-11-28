import { startStoryboard } from './storyboard';

void startStoryboard().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : '열연 검증 장면을 불러오지 못했습니다';
  const host = document.getElementById('error');
  if (host) host.textContent = message;
  throw error;
});
