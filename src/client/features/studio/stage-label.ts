export function stageLabel(stage?: string) {
  if (!stage) return '—';
  if (stage === 'queued') return 'В очереди';
  if (stage === 'starting') return 'Запуск worker';
  if (stage === 'probe') return 'Проверка медиа';
  if (stage === 'thumbnails') return 'Кадры обложки';
  if (stage.startsWith('transcode-')) return `Кодирование ${stage.replace('transcode-', '')}`;
  if (stage === 'packaging') return 'Сборка HLS';
  if (stage === 'ready') return 'Готово';
  if (stage === 'source-only') return 'Исходное качество';
  if (stage === 'failed') return 'Ошибка обработки';
  if (stage === 'cancel-requested') return 'Отмена…';
  if (stage === 'cancelled') return 'Отменено';
  return stage;
}
