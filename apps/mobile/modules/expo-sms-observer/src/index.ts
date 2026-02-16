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

// ── Native module ────────────────────────────────────────────────

interface SmsObserverNativeModule {
  startObserving(): void;
  stopObserving(): void;
  isObserving(): boolean;
}

const NativeModule =
  requireOptionalNativeModule<SmsObserverNativeModule>("SmsObserver");

const emitter = NativeModule ? new EventEmitter(NativeModule) : null;

// ── Public API ───────────────────────────────────────────────────

export function isSmsObserverAvailable(): boolean {
  return Boolean(NativeModule);
}

export function startObserving(): void {
  if (!NativeModule) return;
  NativeModule.startObserving();
}

export function stopObserving(): void {
  if (!NativeModule) return;
  NativeModule.stopObserving();
}

export function isObserving(): boolean {
  if (!NativeModule) return false;
  return NativeModule.isObserving();
}

export function addSmsListener(
  callback: (message: SmsMessage) => void
): EventSubscription | undefined {
  if (!emitter) return undefined;
  return emitter.addListener("onSmsReceived", callback);
}
