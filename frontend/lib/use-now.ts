'use client';

import { useState } from 'react';

/** The moment the page rendered, fixed for its life: enough to count the days left to a date. */
export function useNow(): number {
  const [now] = useState(() => Date.now());
  return now;
}
