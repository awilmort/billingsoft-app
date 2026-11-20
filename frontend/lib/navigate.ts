/**
 * Sends the browser to another site (HandyPay's checkout or portal). Apart so a test can stand in
 * for it: jsdom cannot navigate.
 */
export function goTo(url: string): void {
  window.location.assign(url);
}
