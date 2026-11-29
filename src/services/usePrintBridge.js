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

const BRIDGE_URL = 'ws://127.0.0.1:8765';
const RECONNECT_DELAY_MS = 3000;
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
let reconnectTimer = null;
let currentStatus = 'disconnected';
let currentSelectedPrinter = readStoredPrinter();

const statusListeners = new Set();
const printerListeners = new Set();

function notifyStatus(status) {
  currentStatus = status;
  statusListeners.forEach((fn) => fn(status));
}

function notifySelectedPrinter(name) {
  currentSelectedPrinter = name || null;
  writeStoredPrinter(currentSelectedPrinter);
  printerListeners.forEach((fn) => fn(currentSelectedPrinter));
}

function nextReqId() {
  return `req_${++reqCounter}_${Date.now()}`;
}

function connectBridge() {
  if (Platform.OS !== 'web' || typeof WebSocket === 'undefined') return;
  if (
    globalWs &&
    (globalWs.readyState === WebSocket.OPEN || globalWs.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  try {
    globalWs = new WebSocket(BRIDGE_URL);
  } catch (_) {
    scheduleReconnect();
    return;
  }

  globalWs.onopen = () => {
    notifyStatus('connected');
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  globalWs.onclose = () => {
    notifyStatus('disconnected');
    globalWs = null;
    scheduleReconnect();
  };

  globalWs.onerror = () => {
    notifyStatus('disconnected');
  };

  globalWs.onmessage = (event) => {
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
}

function scheduleReconnect() {
  if (Platform.OS !== 'web' || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBridge();
  }, RECONNECT_DELAY_MS);
}

function sendRequest(payload, timeoutMs = DEFAULT_TIMEOUT_MS) {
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

if (Platform.OS === 'web' && typeof WebSocket !== 'undefined') {
  connectBridge();
}

export function usePrintBridge({ autoScanNetwork = false } = {}) {
  const [status, setStatus] = useState(currentStatus);
  const [printers, setPrinters] = useState([]);
  const [discoveredWifiPrinters, setDiscoveredWifiPrinters] = useState([]);
  const [selectedPrinter, setSelectedPrinterState] = useState(currentSelectedPrinter);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [bridgeError, setBridgeError] = useState('');

  useEffect(() => {
    const sListener = (s) => setStatus(s);
    const pListener = (p) => setSelectedPrinterState(p);
    statusListeners.add(sListener);
    printerListeners.add(pListener);

    if (globalWs && globalWs.readyState === WebSocket.OPEN) {
      setStatus('connected');
    } else if (Platform.OS === 'web') {
      connectBridge();
    }

    return () => {
      statusListeners.delete(sListener);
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
    if (globalWs && globalWs.readyState === WebSocket.OPEN) {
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
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    connectBridge();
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
