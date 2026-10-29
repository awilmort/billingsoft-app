import { describe, expect, it, vi } from 'vitest';
import { createDocumentEvents, type DocumentStatusChange } from './documentEvents';

const change = (organizationId: string): DocumentStatusChange => ({
  organizationId,
  documentId: 'doc-1',
  status: 'accepted',
});

describe('createDocumentEvents', () => {
  it('tells the subscribers of the Organization, and no other', () => {
    const events = createDocumentEvents();
    const mine = vi.fn();
    const other = vi.fn();
    events.subscribe('org-a', mine);
    events.subscribe('org-b', other);

    events.publish(change('org-a'));

    expect(mine).toHaveBeenCalledWith(change('org-a'));
    expect(other).not.toHaveBeenCalled();
  });

  it('tells every subscriber of the Organization', () => {
    const events = createDocumentEvents();
    const first = vi.fn();
    const second = vi.fn();
    events.subscribe('org-a', first);
    events.subscribe('org-a', second);

    events.publish(change('org-a'));

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it('stops telling a subscriber that unsubscribed', () => {
    const events = createDocumentEvents();
    const listener = vi.fn();
    const unsubscribe = events.subscribe('org-a', listener);

    unsubscribe();
    events.publish(change('org-a'));

    expect(listener).not.toHaveBeenCalled();
  });

  it('publishes to nobody without failing', () => {
    expect(() => createDocumentEvents().publish(change('org-a'))).not.toThrow();
  });
});
