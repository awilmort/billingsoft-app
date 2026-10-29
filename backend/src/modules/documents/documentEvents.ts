import type { DocumentStatus } from '@billingsoft/shared';

/** A document of an Organization reached a new status. */
export interface DocumentStatusChange {
  organizationId: string;
  documentId: string;
  status: DocumentStatus;
}

export type DocumentStatusListener = (change: DocumentStatusChange) => void;

/**
 * Tells the dashboards open on an Organization when one of its documents changes status, so they
 * ask for the new state instead of asking every few seconds. In memory: the API and the polling job
 * that learns DGII's verdicts run in one process, which is therefore the only one to tell. A second
 * API instance would need a shared channel (a change stream, a pub/sub) in its place.
 */
export function createDocumentEvents() {
  const listeners = new Map<string, Set<DocumentStatusListener>>();

  /** Calls `listener` with each change of `organizationId`'s documents; returns how to stop. */
  function subscribe(organizationId: string, listener: DocumentStatusListener): () => void {
    const subscribed = listeners.get(organizationId) ?? new Set();
    subscribed.add(listener);
    listeners.set(organizationId, subscribed);
    return () => {
      subscribed.delete(listener);
      if (subscribed.size === 0) listeners.delete(organizationId);
    };
  }

  function publish(change: DocumentStatusChange): void {
    for (const listener of listeners.get(change.organizationId) ?? []) listener(change);
  }

  return { subscribe, publish };
}

export type DocumentEvents = ReturnType<typeof createDocumentEvents>;
export type DocumentEventPublisher = Pick<DocumentEvents, 'publish'>;
