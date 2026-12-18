export const DEFAULT_AI_MODEL = 'openrouter/free';

export const aiModel = () => process.env.AI_MODEL?.trim() || DEFAULT_AI_MODEL;