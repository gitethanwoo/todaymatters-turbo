import {
  requireOptionalNativeModule,
  EventEmitter,
  type EventSubscription,
} from "expo-modules-core";

// ── Types ────────────────────────────────────────────────────────

export interface SmsMessage {
  id: number;
  address: string;
  body: string;
  /** 1 = received (inbox), 2 = sent */
  type: number;
  /** Unix-ms timestamp */
  date: number;
  threadId: number;
}

export interface StartObservingResult {
  success: boolean;
  error?: string;
  message?: string;
  lastSeenId?: number;
  contextType?: string;
  alreadyActive?: boolean;
}

// ── Native module ────────────────────────────────────────────────

interface SmsObserverNativeModule {
  startSmsObserving(): StartObservingResult;
  stopSmsObserving(): void;
  isObserving(): boolean;
  getLastError(): string | null;
  pollNewMessages(sinceId: number): SmsMessage[];
  getMaxSmsId(): number;
}

const NativeModule =
  requireOptionalNativeModule<SmsObserverNativeModule>("SmsObserver");

const emitter = NativeModule ? new EventEmitter(NativeModule as any) : null;

// ── Public API ───────────────────────────────────────────────────

export function isSmsObserverAvailable(): boolean {
  return Boolean(NativeModule);
}

export function startObserving(): StartObservingResult {
  if (!NativeModule) return { success: false, error: "MODULE_NOT_AVAILABLE" };
  if (typeof NativeModule.startSmsObserving !== "function") {
    return { success: false, error: "FUNCTION_NOT_AVAILABLE", message: "startSmsObserving missing on native module" };
  }
  return NativeModule.startSmsObserving();
}

export function stopObserving(): void {
  if (!NativeModule) return;
  if (typeof NativeModule.stopSmsObserving !== "function") return;
  NativeModule.stopSmsObserving();
}

export function isObserving(): boolean {
  if (!NativeModule) return false;
  if (typeof NativeModule.isObserving !== "function") return false;
  return NativeModule.isObserving();
}

export function getLastError(): string | null {
  if (!NativeModule) return "MODULE_NOT_AVAILABLE";
  if (typeof NativeModule.getLastError !== "function") return "FUNCTION_NOT_AVAILABLE";
  return NativeModule.getLastError();
}

/**
 * Poll for new SMS messages since the given ID.
 * Fallback for when ContentObserver doesn't work (Android 14+ restrictions).
 */
export function pollNewMessages(sinceId: number): SmsMessage[] {
  if (!NativeModule) return [];
  if (typeof NativeModule.pollNewMessages !== "function") return [];
  return NativeModule.pollNewMessages(sinceId);
}

/**
 * Get the current max SMS _id for high-water mark tracking.
 *
 * Guards against stale APK builds where the native function may not yet exist.
 */
export function getMaxSmsId(): number {
  if (!NativeModule) return -1;
  // Guard: native function may be missing in an APK built before this method was added
  if (typeof NativeModule.getMaxSmsId !== 'function') {
    console.warn('[SmsObserver] getMaxSmsId not available in native module (stale APK?) — returning -1');
    return -1;
  }
  return NativeModule.getMaxSmsId();
}

export function addSmsListener(
  callback: (message: SmsMessage) => void
): EventSubscription | undefined {
  if (!emitter) return undefined;
  // @ts-expect-error -- EventEmitter generic typing doesn't know our event names
  return emitter.addListener("onSmsReceived", callback);
}
