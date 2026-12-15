/**
 * Centralized Global Version & Build Metadata for SOUNDGIG STUDIO
 * Synchronized across Studio UI, Windows Desktop (Tauri v2 / Rust), and Android (Oboe / Gradle).
 */

export const APP_VERSION = "2.7.0";
export const BUILD_NUMBER = 19;
export const BUILD_DATE = "2026-12-15";
export const APP_TITLE = "SOUNDGIG STUDIO";
export const APP_ID = "com.soundgig.studio";

export function getFullVersionString() {
  return `${APP_TITLE} v${APP_VERSION} (Build ${BUILD_NUMBER} Ã¢â‚¬Â¢ ${BUILD_DATE})`;
}
