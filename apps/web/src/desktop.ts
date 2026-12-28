export interface DesktopBridge {
  pickDirectory: () => Promise<string | null>;
  detectClis: () => Promise<Array<{ id: string; command: string; available: boolean }>>;
  getControlPlaneUrl: () => Promise<string>;
  setControlPlaneUrl: (url: string) => Promise<void>;
}

declare global {
  interface Window {
    viocodeDesktop?: DesktopBridge;
  }
}

export function desktop(): DesktopBridge | null {
  return window.viocodeDesktop ?? null;
}
