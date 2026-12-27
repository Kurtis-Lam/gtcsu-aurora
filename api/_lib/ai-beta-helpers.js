export const AI_BETA_TERMS_VERSION = '2026-12-v1';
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
