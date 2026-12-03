'use client';

import { createContext, useContext } from 'react';

/** What the certification screens need to know about where they are shown. */
export interface EmbedContextValue {
  /** Shown inside another product's pages (the embeddable component), not on the dashboard. */
  embedded: boolean;
}

const DASHBOARD: EmbedContextValue = { embedded: false };

const EmbedContext = createContext<EmbedContextValue>(DASHBOARD);

export const EmbedProvider = EmbedContext.Provider;

/**
 * Where the certification screens are shown. They are the dashboard's own, reused by the embeddable
 * component: embedded, they never name BillingSoft, send nobody to dashboard pages and offer
 * only the automated certification.
 */
export const useEmbed = () => useContext(EmbedContext);
