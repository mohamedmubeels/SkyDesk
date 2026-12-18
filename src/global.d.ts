import type { SkyDeskBarApi, SkyDeskOverlayApi } from "../electron/shared/ipc";

declare global {
  interface Window {
    skydeskBar?: SkyDeskBarApi;
    skydeskOverlay?: SkyDeskOverlayApi;
  }
}

export {};
