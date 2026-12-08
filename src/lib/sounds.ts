"use client";

import { useSyncExternalStore } from "react";
import { playSound, setVolume } from "jiggicons";
import type { JiggiconComponent } from "jiggicons-react";

/**
 * Icon sounds: on by default, one per-person setting (Settings, Sounds), kept
 * on this device. Off sets the Jiggicons runtime's volume to 0, so no icon in
 * the app makes a sound.
 *
 * Sounds play only for what the person just did: copying, or confirming a
 * delete. Never on hover, navigation, or for what an agent
 * or a teammate did.
 */
const KEY = "poggle:sounds";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export function applySoundsPreference(): void {
  setVolume(read() ? 1 : 0);
}

export function setSoundsEnabled(on: boolean): void {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // Private mode: the choice holds for this page only.
  }
  setVolume(on ? 1 : 0);
  for (const listener of listeners) listener();
}

export function useSoundsEnabled(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    () => true,
  );
}

/** Plays an icon's sound for something the person just did, at their chosen volume. */
export function chime(icon: JiggiconComponent): void {
  applySoundsPreference();
  void playSound(icon.icon);
}
