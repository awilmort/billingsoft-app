import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { FakeEventSource } from '@/test/event-source';

// Vitest runs without globals, so Testing Library cannot unmount rendered trees by itself.
afterEach(() => {
  cleanup();
});

// jsdom has no EventSource; the pages that listen to the API get one the tests can drive.
beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

// jsdom lacks what Radix's menus and drawers measure with; component tests that open one need it.
if (typeof window !== 'undefined') {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
}
