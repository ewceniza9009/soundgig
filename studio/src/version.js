/**
 * Centralized Global Version & Build Metadata for SOUNDGIG STUDIO
 * Synchronized across Studio UI, Windows Desktop (Tauri v2 / Rust), and Android (Oboe / Gradle).
 */

export const APP_VERSION = "2.3.4";
export const BUILD_NUMBER = 12;
export const BUILD_DATE = "2026-11-30";
export const APP_TITLE = "SOUNDGIG STUDIO";
export const APP_ID = "com.soundgig.studio";

export function getFullVersionString() {
  return `${APP_TITLE} v${APP_VERSION} (Build ${BUILD_NUMBER} â€¢ ${BUILD_DATE})`;
}
