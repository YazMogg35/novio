/**
 * Fonts of the whiteboards served by Novio (the security policy blocks the CDN Excalidraw would use
 * otherwise). Set before Excalidraw is loaded: it reads this path when its module is evaluated.
 */
export function setWhiteboardAssetPath() {
  (window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH =
    `${location.origin}/excalidraw/`;
}
