// ═══════════════════════════════════════════════════════════════════
// RETRO PRINT BRIDGE — CLIENT HOOK
// src/services/usePrintBridge.js
//
// Web app side — local retro-print-bridge.exe (127.0.0.1:8765) se
// connect karta hai, USB & WiFi printers detect karta hai, default
// printer save karta hai, aur silent HTML receipt print bhejta hai.
// ═══════════════════════════════════════════════════════════════════

import { useState, useEffect, useCallback } from 'react';
import { Platform } from 'react-native';

const BRIDGE_PORTS = [8765, 8766, 8767, 18765];
const BRIDGE_HOSTS = ['127.0.0.1', 'localhost'];
const WS_URLS = BRIDGE_PORTS.flatMap((p) => BRIDGE_HOSTS.map((h) => `ws://${h}:${p}`));
const HTTP_URLS = BRIDGE_PORTS.flatMap((p) => BRIDGE_HOSTS.map((h) => `http://${h}:${p}`));
const RECONNECT_DELAY_MS = 3000;
const HTTP_HEARTBEAT_MS = 5000;
const DEFAULT_TIMEOUT_MS = 15000;
const PRINT_TIMEOUT_MS = 30000;
const STORAGE_KEY = 'retro_default_printer';

function readStoredPrinter() {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(STORAGE_KEY) || null;
    }
  } catch (_) {}
  return null;
}

function writeStoredPrinter(name) {
  try {
    if (typeof localStorage !== 'undefined') {
      if (name) localStorage.setItem(STORAGE_KEY, name);
      else localStorage.removeItem(STORAGE_KEY);
    }
  } catch (_) {}
}

// ── Shared singleton state across Settings & Dashboard ────────────────────────
const pendingRequests = new Map();
let reqCounter = 0;

let globalWs = null;
let transportMode = 'none'; // 'none' | 'ws' | 'http'
let activeHttpBase = null;
let reconnectTimer = null;
let httpHeartbeatTimer = null;
let wsFallbackProbeTimer = null;
let probingNow = false;
let currentStatus = 'disconnected';
let currentError = '';
let currentSelectedPrinter = readStoredPrinter();

const statusListeners = new Set();
const errorListeners = new Set();
const printerListeners = new Set();

function notifyStatus(status) {
  currentStatus = status;
  statusListeners.forEach((fn) => fn(status));
}

function notifyError(errMsg) {
  currentError = errMsg || '';
  errorListeners.forEach((fn) => fn(currentError));
}

function notifySelectedPrinter(name) {
  currentSelectedPrinter = name || null;
  writeStoredPrinter(currentSelectedPrinter);
  printerListeners.forEach((fn) => fn(currentSelectedPrinter));
}

function nextReqId() {
  return `req_${++reqCounter}_${Date.now()}`;
}

function isTransportReady() {
  return (
    (transportMode === 'ws' && globalWs && globalWs.readyState === WebSocket.OPEN) ||
    (transportMode === 'http' && Boolean(activeHttpBase))
  );
}

function clearTimers() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (httpHeartbeatTimer) {
    clearInterval(httpHeartbeatTimer);
    httpHeartbeatTimer = null;
  }
  if (wsFallbackProbeTimer) {
    clearTimeout(wsFallbackProbeTimer);
    wsFallbackProbeTimer = null;
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 2500) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      ...options,
      mode: 'cors',
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    });
    const data = await res.json();
    return { ok: res.ok, data };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function startHttpHeartbeat() {
  if (httpHeartbeatTimer) clearInterval(httpHeartbeatTimer);
  httpHeartbeatTimer = setInterval(async () => {
    if (transportMode !== 'http' || !activeHttpBase) {
      clearInterval(httpHeartbeatTimer);
      httpHeartbeatTimer = null;
      return;
    }
    try {
      const { ok, data } = await fetchJsonWithTimeout(`${activeHttpBase}/health`, { method: 'GET' }, 2500);
      if (!ok || !data?.ok) throw new Error('unhealthy');
    } catch (_) {
      transportMode = 'none';
      activeHttpBase = null;
      clearInterval(httpHeartbeatTimer);
      httpHeartbeatTimer = null;
      notifyStatus('disconnected');
      scheduleReconnect();
    }
  }, HTTP_HEARTBEAT_MS);
}

async function probeHttpFallback() {
  if (Platform.OS !== 'web' || typeof fetch === 'undefined') return false;
  const results = await Promise.all(
    HTTP_URLS.map(async (base) => {
      try {
        const { ok, data } = await fetchJsonWithTimeout(`${base}/health`, { method: 'GET' }, 1800);
        if (
          ok &&
          data?.ok === true &&
          (data.service === 'retro-print-bridge' || data.service === 'migme-print-bridge')
        ) {
          return base;
        }
      } catch (_) {}
      return null;
    })
  );

  const matchedBase = results.find(Boolean);
  if (!matchedBase || transportMode === 'ws') return false;

  if (globalWs && globalWs.readyState !== WebSocket.OPEN) {
    try {
      globalWs.onopen = null;
      globalWs.onclose = null;
      globalWs.onerror = null;
      globalWs.onmessage = null;
      globalWs.close();
    } catch (_) {}
    globalWs = null;
  }
  transportMode = 'http';
  activeHttpBase = matchedBase;
  notifyError('');
  notifyStatus('connected');
  startHttpHeartbeat();
  return true;
}

function buildDiagnosticMessage() {
  const isHttps = typeof window !== 'undefined' && window.location?.protocol === 'https:';
  if (isHttps) {
    return 'Local Print Bridge (ports 8765/8766) se connect nahi ho paya — check karein retro-print-bridge.exe chal raha hai aur browser site settings mein "Local network access" Allow hai.';
  }
  return 'Local Print Bridge (127.0.0.1:8765/8766) respond nahi kar raha. Kripya retro-print-bridge.exe chalayein aur Dobara Connect Check Karein.';
}

function connectBridge({ force = false } = {}) {
  if (Platform.OS !== 'web') return;
  if (force) {
    clearTimers();
    if (globalWs) {
      try {
        globalWs.onopen = null;
        globalWs.onclose = null;
        globalWs.onerror = null;
        globalWs.onmessage = null;
        globalWs.close();
      } catch (_) {}
      globalWs = null;
    }
    transportMode = 'none';
    activeHttpBase = null;
    probingNow = false;
  }

  if (isTransportReady()) return;
  if (globalWs && globalWs.readyState === WebSocket.CONNECTING) return;
  if (probingNow) return;

  if (typeof WebSocket === 'undefined') {
    probingNow = true;
    probeHttpFallback()
      .then((ok) => {
        if (!ok) {
          notifyError(buildDiagnosticMessage());
          notifyStatus('disconnected');
          scheduleReconnect();
        }
      })
      .finally(() => {
        probingNow = false;
      });
    return;
  }

  const tryWsIndex = (idx) => {
    if (idx >= WS_URLS.length) {
      probingNow = true;
      probeHttpFallback()
        .then((ok) => {
          if (!ok) {
            transportMode = 'none';
            activeHttpBase = null;
            notifyError(buildDiagnosticMessage());
            notifyStatus('disconnected');
            scheduleReconnect();
          }
        })
        .finally(() => {
          probingNow = false;
        });
      return;
    }

    let ws;
    let settled = false;
    try {
      ws = new WebSocket(WS_URLS[idx]);
      globalWs = ws;
    } catch (_) {
      tryWsIndex(idx + 1);
      return;
    }

    // Parallel HTTP health scan catches non-8765 fallback ports or blocked WS within 300ms
    if (idx === 0) {
      if (wsFallbackProbeTimer) clearTimeout(wsFallbackProbeTimer);
      wsFallbackProbeTimer = setTimeout(async () => {
        if (!settled && transportMode === 'none') {
          const httpOk = await probeHttpFallback();
          if (httpOk) settled = true;
        }
      }, 300);
    }

    ws.onopen = () => {
      settled = true;
      if (wsFallbackProbeTimer) {
        clearTimeout(wsFallbackProbeTimer);
        wsFallbackProbeTimer = null;
      }
      transportMode = 'ws';
      activeHttpBase = null;
      if (httpHeartbeatTimer) {
        clearInterval(httpHeartbeatTimer);
        httpHeartbeatTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      notifyError('');
      notifyStatus('connected');
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }

      const { requestId } = msg;
      if (requestId && pendingRequests.has(requestId)) {
        const { resolve, reject, timer } = pendingRequests.get(requestId);
        clearTimeout(timer);
        pendingRequests.delete(requestId);

        if (msg.error && msg.success !== true) {
          reject(new Error(msg.error));
        } else {
          resolve(msg);
        }
      }
    };

    ws.onerror = () => {
      // onclose immediately follows onerror in browsers
    };

    ws.onclose = () => {
      if (globalWs === ws) globalWs = null;
      if (transportMode === 'http') return; // HTTP fallback already took over

      if (!settled) {
        settled = true;
        tryWsIndex(idx + 1);
        return;
      }

      transportMode = 'none';
      notifyStatus('disconnected');
      scheduleReconnect();
    };
  };

  tryWsIndex(0);
}

function scheduleReconnect() {
  if (Platform.OS !== 'web' || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBridge();
  }, RECONNECT_DELAY_MS);
}

function sendRequest(payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (transportMode === 'http' && activeHttpBase) {
    const requestId = nextReqId();
    return fetchJsonWithTimeout(
      `${activeHttpBase}/rpc`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId }),
      },
      timeoutMs
    ).then(({ ok, data }) => {
      if (!ok || (data?.error && data?.success !== true)) {
        throw new Error(data?.error || 'Print Bridge request failed');
      }
      return data;
    });
  }

  return new Promise((resolve, reject) => {
    if (!globalWs || globalWs.readyState !== WebSocket.OPEN) {
      return reject(
        new Error('Print Bridge connected nahi hai. Kripya retro-print-bridge.exe chalayein.')
      );
    }

    const requestId = nextReqId();
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error('Print Bridge timeout — response nahi aaya'));
    }, timeoutMs);

    pendingRequests.set(requestId, { resolve, reject, timer });
    globalWs.send(JSON.stringify({ ...payload, requestId }));
  });
}

if (Platform.OS === 'web') {
  connectBridge();
}

export function usePrintBridge({ autoScanNetwork = false } = {}) {
  const [status, setStatus] = useState(currentStatus);
  const [printers, setPrinters] = useState([]);
  const [discoveredWifiPrinters, setDiscoveredWifiPrinters] = useState([]);
  const [selectedPrinter, setSelectedPrinterState] = useState(currentSelectedPrinter);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [bridgeError, setBridgeError] = useState(currentError);

  useEffect(() => {
    const sListener = (s) => setStatus(s);
    const eListener = (e) => setBridgeError(e);
    const pListener = (p) => setSelectedPrinterState(p);
    statusListeners.add(sListener);
    errorListeners.add(eListener);
    printerListeners.add(pListener);

    if (isTransportReady()) {
      setStatus('connected');
      setBridgeError('');
    } else if (Platform.OS === 'web') {
      connectBridge();
    }

    return () => {
      statusListeners.delete(sListener);
      errorListeners.delete(eListener);
      printerListeners.delete(pListener);
    };
  }, []);

  const fetchPrinters = useCallback(async ({ scanNetwork = autoScanNetwork } = {}) => {
    setLoadingPrinters(true);
    setBridgeError('');
    try {
      const res = await sendRequest(
        { action: 'list-printers', scanNetwork },
        scanNetwork ? 20000 : DEFAULT_TIMEOUT_MS
      );
      const list = res.printers || [];
      setPrinters(list);
      setDiscoveredWifiPrinters(res.discoveredWifiPrinters || []);

      // Resolve effective default printer: saved in localStorage / bridge -> Windows default -> first physical
      const localPref = readStoredPrinter();
      const candidates = [res.savedPrinter, localPref, res.defaultPrinter].filter(Boolean);
      let chosen = candidates.find((name) => list.some((p) => p.name === name)) || null;
      if (!chosen && list.length > 0) {
        const physical = list.find((p) => !p.isVirtual);
        chosen = (physical || list[0]).name;
      }

      if (chosen) {
        notifySelectedPrinter(chosen);
      }
      return res;
    } catch (e) {
      setBridgeError(e.message);
      return { printers: [], discoveredWifiPrinters: [] };
    } finally {
      setLoadingPrinters(false);
    }
  }, [autoScanNetwork]);

  useEffect(() => {
    if (status === 'connected') {
      fetchPrinters({ scanNetwork: autoScanNetwork });
    } else {
      setPrinters([]);
      setDiscoveredWifiPrinters([]);
    }
  }, [status, fetchPrinters, autoScanNetwork]);

  const selectPrinter = useCallback(async (printerName) => {
    notifySelectedPrinter(printerName);
    if (isTransportReady()) {
      try {
        await sendRequest({ action: 'set-default-printer', printerName });
      } catch (_) {}
    }
  }, []);

  const addWifiPrinter = useCallback(async ({ ip, port, name }) => {
    const res = await sendRequest({ action: 'add-wifi-printer', ip, port, name }, 20000);
    await fetchPrinters({ scanNetwork: true });
    return res;
  }, [fetchPrinters]);

  const openWindowsPrinters = useCallback(async () => {
    return sendRequest({ action: 'open-printer-settings' });
  }, []);

  const printHtml = useCallback(async (htmlContent, printerOverride = null) => {
    const printer = printerOverride || currentSelectedPrinter || null;
    const res = await sendRequest(
      {
        action: 'print',
        htmlContent,
        printerName: printer,
      },
      PRINT_TIMEOUT_MS
    );
    if (!res.success) throw new Error(res.error || 'Print failed');
    return res;
  }, []);

  const testPrint = useCallback(async (printerOverride = null) => {
    const printer = printerOverride || currentSelectedPrinter || null;
    const res = await sendRequest(
      {
        action: 'test-print',
        printerName: printer,
      },
      PRINT_TIMEOUT_MS
    );
    if (!res.success) throw new Error(res.error || 'Test print failed');
    return res;
  }, []);

  const reconnect = useCallback(() => {
    connectBridge({ force: true });
  }, []);

  return {
    bridgeStatus: status,
    isConnected: status === 'connected',
    printers,
    discoveredWifiPrinters,
    selectedPrinter,
    selectPrinter,
    loadingPrinters,
    bridgeError,
    fetchPrinters,
    addWifiPrinter,
    openWindowsPrinters,
    printHtml,
    testPrint,
    reconnect,
  };
}
