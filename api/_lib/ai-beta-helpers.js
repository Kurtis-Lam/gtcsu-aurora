export const AI_BETA_TERMS_VERSION = '2026-12-v1';
export const MAX_CHATS_PER_STUDENT = 25;
const MAX_TITLE = 80;

export function sanitizeChatTitle(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE);
}

export function sortUserChats(list) {
  return [...list].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    if (a.pinned && b.pinned) {
      const pinnedDiff = (Number(b.pinnedAt) || Number(b.updatedAt) || 0) - (Number(a.pinnedAt) || Number(a.updatedAt) || 0);
      if (pinnedDiff !== 0) return pinnedDiff;
    }
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });
}

/**
 * Given a student's active chats before creating 1 new chat, returns the oldest
 * chats that must be removed so total chats after creation stay <= `limit`.
 * Unpinned chats are evicted before pinned chats (oldest first in each group).
 */
export function selectChatsToPrune(list, limit = MAX_CHATS_PER_STUDENT) {
  const active = Array.isArray(list) ? list.filter((chat) => chat && chat.deletedByUser !== true) : [];
  const keepCount = Math.max(0, Number(limit) - 1);
  if (active.length <= keepCount) return [];
  const removeCount = active.length - keepCount;
  const oldestFirst = [...active].sort((a, b) => {
    const pinDiff = Number(Boolean(a.pinned)) - Number(Boolean(b.pinned));
    if (pinDiff !== 0) return pinDiff;
    const aTime = Number(a.updatedAt) || Number(a.createdAt) || 0;
    const bTime = Number(b.updatedAt) || Number(b.createdAt) || 0;
    return aTime - bTime;
  });
  return oldestFirst.slice(0, removeCount);
}

export function publicMessageView(item) {
  const clean = {
    id: item.id,
    role: item.role,
    text: item.text,
    byName: item.byName,
    byEmail: item.byEmail,
    byPhoto: item.byPhoto,
    askedBy: item.askedBy,
    createdAt: item.createdAt
  };
  if (item.ms) clean.ms = item.ms;
  if (item.startMs) clean.startMs = item.startMs;
  if (item.stopped) clean.stopped = true;
  return clean;
}
