export function bugDeviceSummary(context: any) {
  if (!context) return 'Устройство не определено';
  const labels: Record<string, string> = { desktop: 'ПК', mobile: 'Телефон', tablet: 'Планшет', unknown: 'Устройство' };
  return [labels[context.deviceType] || context.deviceType, context.os, context.browser]
    .filter(value => value && !String(value).toLowerCase().startsWith('unknown'))
    .join(' · ') || 'Устройство не определено';
}
