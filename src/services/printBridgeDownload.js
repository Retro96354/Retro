import { Linking, Platform } from 'react-native';

export function getPrintBridgeDownloadUrl() {
  const customUrl = (process.env.EXPO_PUBLIC_PRINT_BRIDGE_URL || '').trim();
  if (customUrl) return customUrl;

  const backendUrl = (process.env.EXPO_PUBLIC_BACKEND_URL || '').replace(/\/+$/, '');
  if (backendUrl) return `${backendUrl}/api/print-bridge/download`;

  return '/downloads/retro-print-bridge.exe';
}

export function downloadPrintBridgeExe() {
  const url = getPrintBridgeDownloadUrl();
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    const a = document.createElement('a');
    a.href = url;
    a.download = 'retro-print-bridge.exe'
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return;
  }
  Linking.openURL(url).catch(() => {});
}
