import type es from '@/messages/es.json';

type Messages = typeof es;

/**
 * The only strings the sign-up form needs in the browser (the marketing site sends each page's
 * client components just what they read). A string the form starts reading must be added here,
 * or the page shows its key instead of the text: `signup-form.test.tsx` renders the form with
 * exactly this.
 */
export const signupMessages = (messages: Messages) => ({
  common: messages.common,
  plans: messages.plans,
  marketing: { trial: messages.marketing.trial, pricing: messages.marketing.pricing },
  // The terms box and the dialog that reads the terms in place.
  subscription: { terms: messages.subscription.terms },
});
