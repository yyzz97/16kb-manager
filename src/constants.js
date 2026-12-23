export const LIMIT_BYTES = 16384; // Owlbear Rodeo 16 KB metadata limit

export const WARN_RATIO = 0.70;
export const DANGER_RATIO = 0.85;

export const BADGE_WARN_RATIO = 0.80;
export const BADGE_DANGER_RATIO = 0.92;

export const LARGE_KEY_BYTES = 2048;
export const HUGE_KEY_BYTES = Math.floor(LIMIT_BYTES * 0.20); // 3276 B

export const ITEM_WARN_BYTES = 4096;
export const ITEM_DANGER_BYTES = 12288;

export const WRITE_BACK_CHECK_MS = 2000;
export const MAX_SNAPSHOTS = 20;

export const STORAGE_PREFIX = 'obr-16kb-manager:v1';
export const ACTIVITY_CHANNEL = 'com.16kb-manager/local-activity';
