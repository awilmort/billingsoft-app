import { EMBED_MESSAGE_PREFIX, type EMBED_MESSAGES } from '@billingsoft/shared';

export type EmbedMessageType = (typeof EMBED_MESSAGES)[number];

/**
 * Tells the page that frames the component something (`window.postMessage`), to the origin its
 * session was made for and no other: what the component shows is the partner's customer's, and
 * must not reach any other page. Does nothing when the component is a page of its own.
 */
export function tellFramingPage(
  origin: string | undefined,
  type: EmbedMessageType,
  data: Record<string, unknown> = {},
): void {
  if (!origin || window.parent === window) return;
  window.parent.postMessage({ type: `${EMBED_MESSAGE_PREFIX}${type}`, ...data }, origin);
}
